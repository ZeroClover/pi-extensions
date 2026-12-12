import type { AssistantMessageDiagnostic } from "@earendil-works/pi-ai";

export interface Hint {
	delayMs: number;
	source: string;
}

/** Added to every honoured hint so the retry lands after the provider's deadline, not on it. */
export const HINT_GRACE_MS = 250;

function formatParts(total: number, major: string, minor: string): string {
	const hi = Math.floor(total / 60);
	const lo = total % 60;
	return lo === 0 ? `${hi}${major}` : `${hi}${major} ${lo}${minor}`;
}

/**
 * Short human duration: `250ms`, `1.3s`, `45s`, `5m`, `5m 30s`, `2h`, `1h 15m`.
 * Sub-minute values below 10 s keep one decimal so a provider's `1.284s` does not read as `1s`.
 */
export function formatDuration(ms: number): string {
	if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
	const seconds = ms / 1000;
	if (seconds < 10) return `${Number(seconds.toFixed(1))}s`;
	if (seconds < 60) return `${Math.round(seconds)}s`;
	const totalSeconds = Math.round(seconds);
	return totalSeconds < 3600
		? formatParts(totalSeconds, "m", "s")
		: formatParts(Math.round(totalSeconds / 60), "h", "m");
}

/** Whole seconds left, rounded up, for the countdown: `30s` … `1s`. */
export function formatRemaining(ms: number): string {
	return `${Math.max(1, Math.ceil(ms / 1000))}s`;
}

// Compact Go-style segments (`1.5s`, `6m0s`, `250ms`, `12d 4h`, `5h 18m`) or number + unit word (`12 minutes`).
const COMPACT_RUN = String.raw`(?:\d+(?:\.\d+)?(?:ms|d|h|m|s))+(?![a-z])`;
const DURATION = String.raw`${COMPACT_RUN}(?:\s+${COMPACT_RUN})*|\d+(?:\.\d+)?\s*(?:milliseconds?|seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)\b`;
const DURATION_EXACT = new RegExp(`^(?:${DURATION})$`, "i");
const DURATION_SEGMENT = /(\d+(?:\.\d+)?)\s*([a-z]+)/gi;
const NUMBER = /^\d+(?:\.\d+)?$/;
const HTTP_DATE = /^[a-z]{3},/i;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const ANTHROPIC_RESET_HEADER = /^anthropic-ratelimit-[a-z-]+-reset$/;

function unitMs(raw: string): number {
	const u = raw.toLowerCase();
	if (u === "ms" || u.startsWith("milli")) return 1;
	if (u[0] === "s") return 1000;
	if (u[0] === "m") return 60_000;
	if (u[0] === "h") return 3_600_000;
	return 86_400_000;
}

function parseDuration(text: string): number | undefined {
	const trimmed = text.trim();
	if (!DURATION_EXACT.test(trimmed)) return undefined;
	let total = 0;
	DURATION_SEGMENT.lastIndex = 0;
	for (let match = DURATION_SEGMENT.exec(trimmed); match !== null; match = DURATION_SEGMENT.exec(trimmed)) {
		total += Number(match[1]) * unitMs(match[2] ?? "");
	}
	return total;
}

/** Epoch in ms (> 10^12) or seconds (> 10^9), else a relative duration in seconds. */
function epochOrSeconds(value: number, now: number): number {
	if (value > 1e12) return value - now;
	if (value > 1e9) return value * 1000 - now;
	return value * 1000;
}

function parseDate(trimmed: string, pattern: RegExp, now: number): number | undefined {
	if (!pattern.test(trimmed)) return undefined;
	const time = Date.parse(trimmed);
	return Number.isNaN(time) ? undefined : time - now;
}

function parseMs(value: string): number | undefined {
	const trimmed = value.trim();
	return NUMBER.test(trimmed) ? Number(trimmed) : undefined;
}

function parseSecondsOrDuration(value: string): number | undefined {
	const trimmed = value.trim();
	return NUMBER.test(trimmed) ? Number(trimmed) * 1000 : parseDuration(trimmed);
}

/** `retry-after`: seconds, or an HTTP-date (weekday guard keeps Date.parse from accepting bare words). */
function parseRetryAfter(value: string, now: number): number | undefined {
	const trimmed = value.trim();
	return NUMBER.test(trimmed) ? Number(trimmed) * 1000 : parseDate(trimmed, HTTP_DATE, now);
}

function parseReset(value: string, now: number): number | undefined {
	const trimmed = value.trim();
	return NUMBER.test(trimmed) ? epochOrSeconds(Number(trimmed), now) : undefined;
}

function parseTimestamp(value: string, now: number): number | undefined {
	return parseDate(value.trim(), ISO_TIMESTAMP, now);
}

function usable(delayMs: number | undefined): delayMs is number {
	return delayMs !== undefined && Number.isFinite(delayMs) && delayMs > 0;
}

type Parser = (value: string, now: number) => number | undefined;
type Candidate = (delayMs: number | undefined, source: string) => Hint | undefined;

/**
 * Single-pass header scan (no intermediate maps/arrays). `retry-after-ms` and `retry-after` apply to every error
 * status; window-reset headers describe quota windows and apply only to 429.
 */
function headerHint(
	headers: Readonly<Record<string, string>>,
	status: number,
	now: number,
	hint: Candidate,
): Hint | undefined {
	let retryAfterMs: string | undefined;
	let retryAfter: string | undefined;
	let resetReq: string | undefined;
	let resetTok: string | undefined;
	let resetX: string | undefined;
	let resetStd: string | undefined;
	let anthropicMax = -Infinity;

	for (const rawName in headers) {
		if (!Object.hasOwn(headers, rawName)) continue;
		const value = headers[rawName];
		if (value === undefined) continue;
		const name = rawName.toLowerCase();
		if (name === "retry-after-ms") retryAfterMs = value;
		else if (name === "retry-after") retryAfter = value;
		else if (status === 429) {
			if (name === "x-ratelimit-reset-requests") resetReq = value;
			else if (name === "x-ratelimit-reset-tokens") resetTok = value;
			else if (name === "x-ratelimit-reset") resetX = value;
			else if (name === "ratelimit-reset") resetStd = value;
			else if (ANTHROPIC_RESET_HEADER.test(name)) {
				const delay = parseTimestamp(value, now);
				if (usable(delay) && delay > anthropicMax) anthropicMax = delay;
			}
		}
	}

	const pick = (value: string | undefined, parse: Parser, name: string): Hint | undefined =>
		value !== undefined ? hint(parse(value, now), `header ${name}`) : undefined;

	const fromRetry = pick(retryAfterMs, parseMs, "retry-after-ms") ?? pick(retryAfter, parseRetryAfter, "retry-after");
	if (fromRetry || status !== 429) return fromRetry;
	return (
		pick(resetReq, parseDuration, "x-ratelimit-reset-requests") ??
		pick(resetTok, parseDuration, "x-ratelimit-reset-tokens") ??
		(anthropicMax > 0 ? hint(anthropicMax, "header anthropic-ratelimit-reset") : undefined) ??
		pick(resetX, parseReset, "x-ratelimit-reset") ??
		pick(resetStd, parseReset, "ratelimit-reset")
	);
}

const DIAGNOSTIC_FIELDS: readonly (readonly [string, Parser, string])[] = [
	["retryAfterMs", parseMs, "diagnostic retryAfterMs"],
	["retryAfter", parseRetryAfter, "diagnostic retryAfter"],
	["retryDelay", parseSecondsOrDuration, "diagnostic retryDelay"],
];

function diagnosticHint(
	diagnostics: readonly AssistantMessageDiagnostic[],
	now: number,
	hint: Candidate,
): Hint | undefined {
	for (const { details } of diagnostics) {
		if (!details) continue;
		for (const [key, parse, source] of DIAGNOSTIC_FIELDS) {
			const value = details[key];
			if (typeof value !== "string" && typeof value !== "number") continue;
			const found = hint(parse(String(value), now), source);
			if (found) return found;
		}
	}
	return undefined;
}

/** Precompiled text forms in precedence order; the first that yields a usable delay wins. */
const TEXT_FORMS: readonly (readonly [RegExp, string, Parser])[] = [
	// OpenAI `try again in 1.284s` / `6m0s` / `250ms`, Pi's Codex `Try again in ~12 min.`, ChatGPT `12 minutes`.
	[new RegExp(`try again in\\s*~?\\s*(${DURATION})`, "gi"), "text try again in", parseDuration],
	// Google RetryInfo, as JSON or rendered text.
	[/retryDelay"?\s*[:=]\s*"?(\d+(?:\.\d+)?s)\b/gi, "text retryDelay", parseDuration],
	// Pi's provider-level retry when the requested delay exceeds its cap (seconds, rounded up by Pi).
	[/server requested (\d+(?:\.\d+)?)s retry delay/gi, "text server requested", (value) => Number(value) * 1000],
	// A bare number is seconds only when nothing extends it: `3 attempts`, `1e3` or a date are no hint.
	[
		new RegExp(`retry[- ]after\\s*:?\\s*(${DURATION}|\\d+(?:\\.\\d+)?(?!\\.?\\d|[:-]|[ \\t]*[a-z]))`, "gi"),
		"text retry after",
		parseSecondsOrDuration,
	],
	[new RegExp(`resets? in\\s*~?\\s*(${DURATION})`, "gi"), "text resets in", parseDuration],
	[
		/resets? at\s*:?\s*(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?|\d{10,13})/gi,
		"text resets at",
		(value, now) => (NUMBER.test(value) ? epochOrSeconds(Number(value), now) : parseTimestamp(value, now)),
	],
	[/"?resets?_at"?\s*:\s*"?(\d{10,13})\b/gi, "text resets_at", (value, now) => epochOrSeconds(Number(value), now)],
];

function textHint(text: string, now: number, ultraAllowance: boolean, hint: Candidate): Hint | undefined {
	for (const [pattern, source, parse] of TEXT_FORMS) {
		pattern.lastIndex = 0;
		for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
			const value = match[1];
			const found = value === undefined ? undefined : hint(parse(value, now), source);
			if (found) return found;
			if (!ultraAllowance) break;
		}
	}
	return undefined;
}

interface HintInput {
	ultraAllowance: boolean;
	capture?: { status: number; headers: Readonly<Record<string, string>> } | undefined;
	diagnostics?: readonly AssistantMessageDiagnostic[] | undefined;
	text: string;
	now: number;
}

/** Headers first, then diagnostics, then the error text. */
export function extractHint(input: HintInput): Hint | undefined {
	// Google sends a default Retry-After even without a reset. Skip waits under 5 min (and relayed equivalents)
	// before choosing a source, so a real reset further down the list can still win.
	const hint: Candidate = (delayMs, source) => {
		if (!usable(delayMs) || (input.ultraAllowance && delayMs < 300_000)) return undefined;
		return { delayMs: Math.round(delayMs), source };
	};
	return (
		(input.capture ? headerHint(input.capture.headers, input.capture.status, input.now, hint) : undefined) ??
		(input.diagnostics?.length ? diagnosticHint(input.diagnostics, input.now, hint) : undefined) ??
		textHint(input.text, input.now, input.ultraAllowance, hint)
	);
}
