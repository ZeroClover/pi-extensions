import { type AssistantMessage, type AssistantMessageDiagnostic, isContextOverflow } from "@earendil-works/pi-ai";
import { isRecord, type RetryConfig } from "./config.ts";
import { extractHint, formatDuration, type Hint } from "./hints.ts";
import {
	ALLOWANCE,
	type Category,
	CODEX_NO_RESET_PATTERN,
	DETERMINISTIC_RULES,
	GOOGLE_DETERMINISTIC_RULES,
	isDeterministic,
	isMappedStatus,
	OTHER_TRANSIENT_RULES,
	type Rule,
	SPECIFIC_STATUSES,
	THROTTLE_RULES,
	ULTRA_EVIDENCE,
} from "./vocabulary.ts";

/** An HTTP response observed through `after_provider_response`. */
export interface Capture {
	status: number;
	headers: Readonly<Record<string, string>>;
}

export interface Classification {
	category: Category;
	retryable: boolean;
	reason: string;
	/** The accepted provider hint; present only when the failure is retryable on it. */
	hint?: Hint;
}

/**
 * Three-digit HTTP code in a status position (start of text, or after `status`, `HTTP`, `code`, or `(`),
 * ignoring token counts, ports, timestamps, and millisecond fields.
 */
const STATUS_IN_TEXT =
	/(?:^|\bstatus(?:[ _]?code)?["']?\s*[:=]?\s*|\bHTTP(?:\/\d(?:\.\d)?)?\s*:?\s*|\bcode["']?\s*[:=]?\s*|\()(\d{3})(?!\d|\.\d|[a-z])/gi;

/** LiteLLM's gateway-envelope rule: a 5xx whose body carries a 429 is a rate limit. */
const WRAPPED_429 = /"code"\s*:\s*429(?!\d)|RESOURCE_EXHAUSTED/;

function recogniseStatus(
	text: string,
	diagnostics: readonly AssistantMessageDiagnostic[] | undefined,
	capture: Capture | undefined,
): number | undefined {
	let status = capture?.status;
	if (status === undefined && diagnostics) {
		for (const { details } of diagnostics) {
			if (!details) continue;
			const { status: diagStatus } = details;
			if (typeof diagStatus === "number" && isMappedStatus(diagStatus)) {
				status = diagStatus;
				break;
			}
		}
	}
	if (status === undefined) {
		STATUS_IN_TEXT.lastIndex = 0;
		for (let match = STATUS_IN_TEXT.exec(text); match !== null; match = STATUS_IN_TEXT.exec(text)) {
			const candidate = Number(match[1]);
			if (isMappedStatus(candidate)) {
				status = candidate;
				break;
			}
		}
	}
	if (status !== undefined && status >= 500 && status <= 599 && WRAPPED_429.test(text)) return 429;
	return status;
}

/**
 * Joins diagnostic codes/types omitted from rendered error text (`details.errorCode`, `details.error.code`,
 * `details.error.type`, `error.code`) onto `text`, allocating nothing when none are present.
 */
function buildWordText(text: string, diagnostics: readonly AssistantMessageDiagnostic[] | undefined): string {
	if (!diagnostics || diagnostics.length === 0) return text;
	let wordText = text;
	const append = (value: unknown): void => {
		if ((typeof value === "string" && value !== "") || typeof value === "number") wordText += `\n${value}`;
	};
	for (const { details, error: diagError } of diagnostics) {
		if (details) {
			const { errorCode, error } = details;
			append(errorCode);
			if (isRecord(error)) {
				const { code, type } = error;
				append(code);
				append(type);
			}
		}
		append(diagError?.code);
	}
	return wordText;
}

type Evidence = readonly [Category, string];

function firstMatch<C extends Category>(
	rules: readonly Rule<C>[],
	text: string,
	skip?: (category: C) => boolean,
): Evidence | undefined {
	for (const [category, pattern] of rules) {
		if (skip?.(category)) continue;
		const match = pattern.exec(text);
		if (match) return [category, match[0]];
	}
	return undefined;
}

function categorise(message: AssistantMessage, text: string, status: number | undefined): Evidence {
	const isServerStatus = status !== undefined && status >= 500 && status <= 599;
	const discardInvalidRequest = isServerStatus || status === 408 || status === 409 || status === 429;
	const rawError = message.errorMessage ?? "";

	// A Google block can include a free-form explanation after its reason. Classify the adapter's own message first.
	if (message.api === "google-generative-ai" || message.api === "google-vertex") {
		const google = firstMatch(
			GOOGLE_DETERMINISTIC_RULES,
			rawError,
			(category) => category === "invalid_request" && discardInvalidRequest,
		);
		if (google) return google;
	}

	const throttleMatch = status === 429 || status === 529 ? undefined : firstMatch(THROTTLE_RULES, text);
	const throttled = status === 429 || status === 529 || throttleMatch !== undefined;
	// Pi's overflow patterns include `too many tokens`, which throttling messages also use.
	if (!throttled && isContextOverflow(message)) return ["context_overflow", "Pi's overflow patterns"];

	// Matched on the error text alone: diagnostic codes joined to `text` would break its anchor.
	const codex = CODEX_NO_RESET_PATTERN.exec(rawError);
	if (codex) return ["rate_limit", codex[0]];

	const deterministic = firstMatch(
		DETERMINISTIC_RULES,
		text,
		(category) =>
			(category === "invalid_request" && discardInvalidRequest) || (category === "context_overflow" && throttled),
	);
	if (deterministic) return deterministic;

	const specific = status === undefined ? undefined : SPECIFIC_STATUSES[status];
	if (status !== undefined && specific) return [specific, `HTTP ${status}`];

	const transient = throttleMatch ?? firstMatch(OTHER_TRANSIENT_RULES, text);
	if (transient) return transient;

	return isServerStatus ? ["server_error", `HTTP ${status}`] : ["unknown", "no known pattern"];
}

/** Classifies a failed model request and resolves its retry decision. */
export function classify(
	message: AssistantMessage,
	capture: Capture | undefined,
	config: Pick<RetryConfig, "patterns" | "maxRetryAfterMs">,
): Classification {
	const text = message.errorMessage ?? "";
	const diagnostics = message.diagnostics;
	const errorCapture = capture && capture.status >= 400 ? capture : undefined;
	const status = recogniseStatus(text, diagnostics, errorCapture);
	const wordText = buildWordText(text, diagnostics);
	const [category, evidence] = categorise(message, wordText, status);
	const base = `${category}: ${evidence}`;

	const found = extractHint({
		ultraAllowance:
			category === "quota" &&
			ALLOWANCE.test(text) &&
			(message.api === "google-interactions" || message.provider === "google-ai-ultra" || ULTRA_EVIDENCE.test(text)),
		capture: errorCapture,
		diagnostics,
		text,
		now: Date.now(),
	});
	if (found && config.maxRetryAfterMs > 0 && found.delayMs > config.maxRetryAfterMs) {
		return {
			category,
			retryable: false,
			reason: `provider asked to wait ${formatDuration(found.delayMs)}, limit is ${formatDuration(config.maxRetryAfterMs)}`,
		};
	}

	const nonRetryable = config.patterns.nonRetryable.find((pattern) => pattern.test(wordText));
	if (nonRetryable)
		return { category, retryable: false, reason: `${base}; matches nonRetryable pattern ${nonRetryable}` };

	const retryReason = (): string =>
		found ? `${base}; provider asked to wait ${formatDuration(found.delayMs)} (${found.source})` : base;
	const retry = (reason: string): Classification =>
		found ? { category, retryable: true, reason, hint: found } : { category, retryable: true, reason };

	const retryable = config.patterns.retryable.find((pattern) => pattern.test(wordText));
	if (retryable) return retry(`${retryReason()}; matches retryable pattern ${retryable}`);

	if (category === "quota") {
		return found
			? retry(retryReason())
			: { category, retryable: false, reason: "quota or billing limit without a reset time" };
	}
	return isDeterministic(category) ? { category, retryable: false, reason: base } : retry(retryReason());
}
