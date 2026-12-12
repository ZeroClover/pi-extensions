import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
	AgentBeforeSettleEvent,
	BoundaryResult,
	ExtensionAPI,
	ExtensionContext,
	ProjectedSessionEntry,
	SessionBoundaryDraft,
} from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import { type Capture, type Classification, classify } from "./classify.ts";
import { defaultConfig, type RetryConfig } from "./config.ts";
import { formatDuration, formatRemaining, HINT_GRACE_MS } from "./hints.ts";

const STATUS_KEY = "pi-retry";
const RECORD_TYPE = "pi-retry";
const SLICE_MS = 1000;
const CANCELLED_NOTICE = "pi-retry: retry cancelled";
const RETRY_USAGE = "Usage: /retry [cancel|on|off] (no argument shows the configuration and state)";
export const LAYERING_NOTICE =
	'pi-retry: Pi\'s built-in retry is enabled and runs first; set "retry": { "enabled": false } in Pi settings to let pi-retry govern every attempt';

// AWS SDK retries throttles/5xx inside one request regardless of `retry.provider.maxRetries`.
const MULTI_RESPONSE_API = "bedrock-converse-stream";

type PiSettings = ReturnType<ExtensionAPI["getSettings"]>;
type CancelSource = "command" | "escape" | "shutdown" | "switch";

interface RetryRecord {
	attempt: number;
	category: string;
	reason: string;
	delayMs: number;
	hintSource?: string;
	provider: string;
	model: string;
	outcome: "scheduled" | "cancelled";
}

interface ActiveWait {
	attempt: number;
	/** Monotonic deadline (`performance.now()`), immune to wall-clock jumps and 1 ms Date.now() truncation. */
	endsAt: number;
	reason: string;
	cancelledBy?: CancelSource;
	wake?: (() => void) | undefined;
}

type ProjectedMessage = ProjectedSessionEntry["messages"][number];

function isFailedAssistant(message: ProjectedMessage | undefined): message is AssistantMessage {
	return message?.role === "assistant" && message.stopReason === "error";
}

/** Last projected entry still contributing a message to model context, skipping earlier omissions. */
function findFailedEntry(
	entries: readonly ProjectedSessionEntry[],
): { targetId: string; message: AssistantMessage } | undefined {
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (!entry || entry.messages.length === 0) continue;
		const source = entry.sourceEntry;
		if (source.type !== "message" || !isFailedAssistant(entry.messages.at(-1))) return undefined;
		return isFailedAssistant(source.message) ? { targetId: source.id, message: source.message } : undefined;
	}
	return undefined;
}

/** Sleeps one slice; a direct wake callback avoids per-second AbortSignal listener churn. */
function sleepSlice(ms: number, active: ActiveWait): Promise<void> {
	if (active.cancelledBy) return Promise.resolve();
	return new Promise((resolve) => {
		const done = (): void => {
			clearTimeout(timer);
			active.wake = undefined;
			resolve();
		};
		const timer = setTimeout(done, Math.ceil(ms));
		active.wake = done;
	});
}

export class RetryController {
	private config: RetryConfig = defaultConfig();
	private enabled = true;
	private attempt = 0;
	private active: ActiveWait | undefined;
	/** Retry whose drafts were returned and whose retried request has not started yet. */
	private pending: RetryRecord | undefined;

	// Header-capture gate & window (`windowCount < 0` means closed; `0+` counts responses since `context`).
	private warmingSeen = false;
	private closedReason: string | undefined;
	private windowCount = -1;
	private windowFirst: Capture | undefined;
	private snapshot: Capture | undefined;

	constructor(private readonly pi: Pick<ExtensionAPI, "getSettings" | "appendEntry">) {}

	reset(config: RetryConfig): void {
		this.config = config;
		this.enabled = config.enabled;
		this.attempt = 0;
		this.pending = undefined;
		this.warmingSeen = false;
		this.closedReason = undefined;
		this.windowCount = -1;
		this.windowFirst = undefined;
		this.snapshot = undefined;
	}

	warmingDecision(): void {
		this.warmingSeen = true;
	}

	requestStart(): void {
		this.windowCount = 0;
		this.windowFirst = undefined;
		this.snapshot = undefined;
	}

	response(status: number, headers: Readonly<Record<string, string>>): void {
		if (this.windowCount < 0) return;
		if (++this.windowCount === 1 && status >= 400) this.windowFirst = { status, headers };
	}

	promptStart(): void {
		this.attempt = 0;
	}

	cancel(source: CancelSource): boolean {
		if (!this.active || this.active.cancelledBy) return false;
		this.active.cancelledBy = source;
		this.active.wake?.();
		return true;
	}

	shutdown(ctx: ExtensionContext): void {
		// The waiting handler's context may be stale by the time it resumes, so clean up here.
		if (!this.cancel("shutdown")) return;
		ctx.abort();
		ctx.ui.setStatus(STATUS_KEY, undefined);
		ctx.ui.notify(CANCELLED_NOTICE, "info");
	}

	messageEnd(message: AssistantMessage): string | undefined {
		this.requestEnd(message);
		this.pending = undefined;
		if (message.stopReason === "error") return undefined;
		const attempt = this.attempt;
		this.attempt = 0;
		if (message.stopReason === "aborted" || attempt === 0) return undefined;
		return `pi-retry: succeeded on retry ${attempt}`;
	}

	settled(aborted: boolean): void {
		const pending = this.pending;
		this.pending = undefined;
		if (!aborted) return;
		this.attempt = 0;
		if (pending) this.pi.appendEntry(RECORD_TYPE, { ...pending, outcome: "cancelled" });
	}

	beforeSettle(event: AgentBeforeSettleEvent, ctx: ExtensionContext): Promise<BoundaryResult | undefined> | undefined {
		if (event.outcome !== "error" || event.continue || !this.enabled) return undefined;
		if (!isFailedAssistant(event.context.contextMessages.at(-1))) return undefined;
		if (event.entries.some((draft) => draft.type === "compaction")) return undefined;
		const target = findFailedEntry(event.context.contextEntries);
		if (!target) throw new Error("pi-retry: the failed assistant message has no session entry to omit; not retrying");

		const rawCapture = this.snapshot;
		this.snapshot = undefined;
		const capture =
			rawCapture && this.gateReason(this.pi.getSettings(), target.message.api) === undefined ? rawCapture : undefined;
		const classification = classify(target.message, capture, this.config);
		if (!classification.retryable || this.attempt >= this.config.maxRetries) {
			this.attempt = 0;
			const prefix = classification.retryable ? `giving up after ${this.config.maxRetries} retries` : "not retrying";
			ctx.ui.notify(`pi-retry: ${prefix}: ${classification.reason}`, "warning");
			return undefined;
		}
		return this.waitAndRetry(event, ctx, target, classification);
	}

	handleCommand(args: string, ctx: ExtensionContext): void {
		const subcommand = args.trim().toLowerCase();
		switch (subcommand) {
			case "": {
				const { config, active } = this;
				const { retryable, nonRetryable } = config.patterns;
				const gate = this.gateReason(this.pi.getSettings(), ctx.model?.api);
				const lines = [
					`enabled: ${this.enabled}${this.enabled === config.enabled ? "" : " (changed by /retry for this session)"}`,
					`maxRetries: ${config.maxRetries}`,
					`baseDelayMs: ${config.baseDelayMs}`,
					`maxBackoffMs: ${config.maxBackoffMs}`,
					`maxRetryAfterMs: ${config.maxRetryAfterMs}${config.maxRetryAfterMs === 0 ? " (no limit)" : ""}`,
					`patterns: ${retryable.length} retryable, ${nonRetryable.length} nonRetryable`,
					`headerHints: ${gate ? `off (${gate})` : "on"}`,
					active
						? `state: waiting, retry ${active.attempt}/${config.maxRetries} in ${formatRemaining(active.endsAt - performance.now())}: ${active.reason}`
						: "state: idle",
				];
				ctx.ui.notify(`pi-retry\n  ${lines.join("\n  ")}`, "info");
				return;
			}
			case "cancel":
				// The waiting handler aborts the run and reports `pi-retry: retry cancelled`.
				if (!this.cancel("command")) ctx.ui.notify("pi-retry: no retry is waiting", "info");
				return;
			case "on":
			case "off": {
				const on = subcommand === "on";
				this.enabled = on;
				if (!on) this.cancel("command");
				ctx.ui.notify(`pi-retry: ${subcommand} for this session`, "info");
				return;
			}
			default:
				ctx.ui.notify(RETRY_USAGE, "warning");
		}
	}

	private gateReason(settings: PiSettings, api?: string): string | undefined {
		if (this.closedReason) return this.closedReason;
		if (settings.cacheWarming !== "off") return "cacheWarming is not off";
		if (this.warmingSeen) return "a cache-warming decision occurred in this session";
		if ((settings.retry?.provider?.maxRetries ?? 0) !== 0) return "retry.provider.maxRetries is not 0";
		if (api === MULTI_RESPONSE_API) return `${api} retries inside one request`;
		return undefined;
	}

	private requestEnd({ api, diagnostics }: AssistantMessage): void {
		const count = this.windowCount;
		const first = this.windowFirst;
		this.windowCount = -1;
		this.windowFirst = undefined;
		this.snapshot = undefined;
		// Fast path for normal single-200 or pre-HTTP turns: neither snapshot nor multi-response gate closure applies.
		if (count < 0 || (count <= 1 && !first)) return;
		if (this.gateReason(this.pi.getSettings(), api) !== undefined) return;
		// Anthropic can resend even with provider retries off. The rejection may be the only response
		// if the resend never reaches HTTP, so discard this window before counting its responses.
		if (
			api === "anthropic-messages" &&
			diagnostics?.some(
				({ type }) => type === "anthropic_thread_fallback" || type === "anthropic_strict_tools_fallback",
			)
		) {
			return;
		}
		if (count > 1) {
			this.closedReason = "several responses arrived for one request";
			return;
		}
		this.snapshot = first;
	}

	private async waitAndRetry(
		event: AgentBeforeSettleEvent,
		ctx: ExtensionContext,
		target: { targetId: string; message: AssistantMessage },
		classification: Classification,
	): Promise<BoundaryResult | undefined> {
		const { config } = this;
		const attempt = this.attempt + 1;
		const delayMs = classification.hint
			? classification.hint.delayMs + HINT_GRACE_MS
			: Math.round(
					Math.min(config.baseDelayMs * 2 ** (attempt - 1), config.maxBackoffMs) * (0.75 + 0.25 * Math.random()),
				);
		const hinted = classification.hint !== undefined;
		const progress = `retry ${attempt}/${config.maxRetries}`;
		ctx.ui.notify(
			`pi-retry: ${classification.category} (${classification.reason}); ${progress} in ${formatDuration(delayMs)}`,
			"info",
		);

		const active: ActiveWait = { attempt, endsAt: performance.now() + delayMs, reason: classification.reason };
		this.active = active;
		const unsubscribe = ctx.ui.onTerminalInput((data) => {
			// Not consumed: Pi's own Escape handling still requests the run abort.
			if (matchesKey(data, "escape")) this.cancel("escape");
			return undefined;
		});
		let cancelled = false;
		try {
			for (;;) {
				if (active.cancelledBy) {
					cancelled = true;
					break;
				}
				if (!hinted && ctx.hasPendingMessages()) break;
				const remaining = active.endsAt - performance.now();
				if (remaining <= 0) break;
				ctx.ui.setStatus(STATUS_KEY, `${progress} in ${formatRemaining(remaining)}`);
				await sleepSlice(Math.min(SLICE_MS, remaining), active);
			}
		} finally {
			unsubscribe();
			if (this.active === active) this.active = undefined;
			// After a shutdown the handler's context may be stale; the shutdown handler has cleaned up.
			if (active.cancelledBy !== "shutdown") ctx.ui.setStatus(STATUS_KEY, undefined);
		}

		if (cancelled) {
			this.attempt = 0;
			if (active.cancelledBy !== "shutdown") {
				// Without the abort Pi would still continue on queued messages before the provider's deadline.
				ctx.abort();
				ctx.ui.notify(CANCELLED_NOTICE, "info");
			}
			return undefined;
		}

		const record: RetryRecord = {
			attempt,
			category: classification.category,
			reason: classification.reason,
			delayMs,
			...(classification.hint ? { hintSource: classification.hint.source } : {}),
			provider: target.message.provider,
			model: target.message.model,
			outcome: "scheduled",
		};
		this.attempt = attempt;
		this.pending = record;
		const entries: SessionBoundaryDraft[] = [
			...event.entries,
			{ type: "context_edit", targetId: target.targetId, replacement: null },
			{ type: "custom", customType: RECORD_TYPE, data: record },
		];
		return { entries, continue: true };
	}
}
