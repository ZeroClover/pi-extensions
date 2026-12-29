/** `customType` of the session entries holding run records. */
export const TELEMETRY_CUSTOM_TYPE = "pi-tps";

/** Event-bus channel carrying a {@link StatusSnapshot}, or `null` when the session shuts down. */
export const STATUS_CHANNEL = "pi-tps:status";
/** Event-bus channel carrying each {@link RequestRecord} as its request settles or aborts. */
export const TELEMETRY_CHANNEL = "pi-tps:telemetry";
/** Event-bus channel carrying each {@link RunRecord} when its run settles; equal to the persisted entry data. */
export const RUN_CHANNEL = "pi-tps:run";
/** Emitting on this channel makes pi-tps re-emit the current snapshot on {@link STATUS_CHANNEL}. */
export const REQUEST_CHANNEL = "pi-tps:request";

export const TELEMETRY_VERSION = 2;

export type BurstReason = "few-batches" | "rate";
export type ThinkingKind = "none" | "hidden" | "streamed";

/** A provider and one of its models. */
export interface ModelRef {
	provider: string;
	model: string;
}

interface RateContext {
	rateScope?: "visible" | "inclusive";
	reasoningSummary?: true;
}

/** One measured request. Durations are milliseconds on a monotonic clock, rates are tokens per second. */
export interface RequestRecord extends RateContext {
	timestamp: number;
	provider: string;
	model: string;
	responseModel?: string;
	requested?: ModelRef;
	outcome: "settled" | "aborted";
	burst: boolean;
	burstReason?: BurstReason;
	ttftMs?: number;
	ttftTextMs?: number;
	headersMs?: number;
	elapsedMs: number;
	outputMs: number;
	generationMs: number;
	generatedTokens: number;
	rateBasis?: "sustained";
	activeTps?: number;
	endToEndTps?: number;
	stallRatio?: number;
	tps?: number;
	outputTps?: number;
	thinkingTps?: number;
	throughputTps?: number;
	thinkingMs?: number;
	thinkingTokens?: number;
	thinking: ThinkingKind;
	estimated: boolean;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	reasoningTokens?: number;
	deltaCount: number;
	stallCount: number;
	stallMs: number;
	cost?: number;
	clockSkewMs?: number;
}

/** One agent run: everything between `agent_start` and `agent_settled`. */
export interface RunRecord {
	version: typeof TELEMETRY_VERSION;
	startedAt: number;
	elapsedMs: number;
	aborted: boolean;
	requests: RequestRecord[];
}

/** Smoothed averages of one model; each is absent until the model has a positive sample of it. */
export interface Averages {
	tps?: number;
	burstTps?: number;
	ttftMs?: number;
}

export interface Percentiles {
	p10: number;
	p50: number;
	p95: number;
}
export interface ModelSummary {
	/** Typical recent delivery speed, independent of the smoothed sustained average. */
	stableTps?: number;
	average: Averages;
	stats?: { settled: number; rated: number; coverage?: number; tps?: Percentiles; ttftMs?: Percentiles };
}
/** Figures of the request in flight. */
export interface LiveSnapshot extends ModelSummary, RateContext {
	phase: "waiting" | "streaming";
	provider: string;
	model: string;
	request: number;
	elapsedMs: number;
	ttftMs?: number;
	liveTps?: number;
	cumulativeTps?: number;
	outputTokens: number;
	thinkingTokens?: number;
	thinkingMs?: number;
	thinking: ThinkingKind;
}

/** A run is active between requests, typically while tools execute. */
export interface WorkingSnapshot extends ModelSummary {
	phase: "working";
	elapsedMs: number;
	requests: number;
	outputTokens: number;
}

/** Sums over every run on the branch, aborted runs included. */
export interface SessionTotals {
	runs: number;
	elapsedMs: number;
	requests: number;
	inputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	visibleOutputTokens: number;
	thinkingTokens: number;
	cost?: number;
	lastAborted: boolean;
}

/** No run is active. */
export interface IdleSnapshot extends ModelSummary {
	phase: "idle";
	session?: SessionTotals;
}

export type StatusSnapshot = LiveSnapshot | WorkingSnapshot | IdleSnapshot;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const hasErrorCode = (error: unknown, code: string): boolean =>
	error instanceof Error && "code" in error && error.code === code;

const nonNegative = (value: unknown): value is number => finite(value) && value >= 0;

const OPTIONAL_NUMBERS = [
	"ttftMs",
	"ttftTextMs",
	"headersMs",
	"tps",
	"outputTps",
	"thinkingTps",
	"throughputTps",
	"activeTps",
	"endToEndTps",
	"stallRatio",
	"thinkingMs",
	"thinkingTokens",
	"reasoningTokens",
	"cost",
	"clockSkewMs",
] as const;

function parseRequestRecord(data: unknown): RequestRecord | undefined {
	if (!isRecord(data)) return undefined;
	const {
		outcome,
		provider,
		model,
		timestamp,
		elapsedMs,
		outputMs,
		generationMs,
		generatedTokens,
		inputTokens,
		outputTokens,
		cacheReadTokens,
		cacheWriteTokens,
		deltaCount,
		stallCount,
		stallMs,
		burst,
		thinking,
		estimated,
		responseModel,
		requested,
		burstReason,
		rateBasis,
	} = data;
	if (
		(outcome !== "settled" && outcome !== "aborted") ||
		typeof provider !== "string" ||
		typeof model !== "string" ||
		!nonNegative(timestamp) ||
		!nonNegative(elapsedMs) ||
		!nonNegative(outputMs) ||
		!nonNegative(generationMs) ||
		!nonNegative(generatedTokens) ||
		!nonNegative(inputTokens) ||
		!nonNegative(outputTokens) ||
		!nonNegative(cacheReadTokens) ||
		!nonNegative(cacheWriteTokens) ||
		!nonNegative(deltaCount) ||
		!nonNegative(stallCount) ||
		!nonNegative(stallMs) ||
		typeof burst !== "boolean" ||
		typeof estimated !== "boolean" ||
		(thinking !== "none" && thinking !== "hidden" && thinking !== "streamed")
	) {
		return undefined;
	}
	const record: RequestRecord = {
		timestamp,
		provider,
		model,
		outcome,
		burst,
		elapsedMs,
		outputMs,
		generationMs,
		generatedTokens,
		thinking,
		estimated,
		inputTokens,
		outputTokens,
		cacheReadTokens,
		cacheWriteTokens,
		deltaCount,
		stallCount,
		stallMs,
	};
	if (typeof responseModel === "string") record.responseModel = responseModel;
	if (isRecord(requested)) {
		const { provider: reqProvider, model: reqModel } = requested;
		if (typeof reqProvider === "string" && typeof reqModel === "string") {
			record.requested = { provider: reqProvider, model: reqModel };
		}
	}
	if (rateBasis === "sustained") record.rateBasis = rateBasis;
	if (data["rateScope"] === "visible" || data["rateScope"] === "inclusive") record.rateScope = data["rateScope"];
	if (data["reasoningSummary"] === true) record.reasoningSummary = true;
	if (burstReason === "few-batches" || burstReason === "rate") {
		record.burstReason = burstReason;
	}
	for (const key of OPTIONAL_NUMBERS) {
		const value = data[key];
		if (value === undefined) continue;
		if (!finite(value) || (key !== "clockSkewMs" && value < 0)) return undefined;
		if (key === "stallRatio" && value > 1) return undefined;
		record[key] = value;
	}
	return record;
}

/** Validates an entry's data as a run record of the current version. Unknown versions and malformed shapes yield `undefined`. */
export function parseRunRecord(data: unknown): RunRecord | undefined {
	if (!isRecord(data)) return undefined;
	const { version, startedAt, elapsedMs, aborted, requests } = data;
	if (
		version !== TELEMETRY_VERSION ||
		!nonNegative(startedAt) ||
		!nonNegative(elapsedMs) ||
		typeof aborted !== "boolean"
	) {
		return undefined;
	}
	if (!Array.isArray(requests) || requests.length === 0) return undefined;
	const parsed: RequestRecord[] = [];
	for (const request of requests) {
		const record = parseRequestRecord(request);
		if (!record) return undefined;
		parsed.push(record);
	}
	return { version: TELEMETRY_VERSION, startedAt, elapsedMs, aborted, requests: parsed };
}
