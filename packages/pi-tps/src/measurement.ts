import type { AssistantMessage, AssistantMessageEvent } from "@earendil-works/pi-ai";
import { estimateTokenCount } from "tokenx";
import type { CalibrationRatios, CalibrationSamples } from "./calibration.ts";
import type { BurstReason, LiveSnapshot, ModelRef, RequestRecord, ThinkingKind } from "./telemetry.ts";

const STALL_GAP_MS = 500;
const LIVE_WINDOW_MS = 5000;
const LIVE_MIN_COUNTED_MS = 1500;
const BACKLOG_WINDOW_MS = 300;
/** A window opened by output extends in steps, up to 1.5 s, while output arrives this much faster than the pace. */
const BACKLOG_STEP_MS = 100;
const BACKLOG_MIN_STEPS = BACKLOG_WINDOW_MS / BACKLOG_STEP_MS;
const BACKLOG_MAX_STEPS = 15;
const BACKLOG_DRAIN_FACTOR = 2.5;
/** Counted output from which the request's own pace is known. */
const BACKLOG_REFERENCE_MS = 1000;
/** Without a known pace, the output that follows a drop shows it: at least 600 ms, at most 1.5 s. */
const BACKLOG_FOLLOW_MIN_MS = 600;
const BACKLOG_FOLLOW_STEPS = 15;
const BACKLOG_BINS = BACKLOG_MAX_STEPS + BACKLOG_FOLLOW_STEPS;
const BACKLOG_BINS_MS = BACKLOG_BINS * BACKLOG_STEP_MS;
const MIN_SETTLED_SPAN_MS = 1000;
const BURST_BATCH_GAP_MS = 1;
const BURST_MIN_BATCHES = 5;
const BURST_MIN_TOKENS = 50;
const BURST_CLUSTER_WINDOW_MS = 100;
const BURST_CLUSTER_SHARE = 0.5;
const BURST_CLUSTER_MIN_SPAN_MS = 1000;
const MAX_PLAUSIBLE_TPS = 10_000;
const CLOCK_SKEW_THRESHOLD_MS = 250;
const ESTIMATOR_MAX_OPEN_CHARS = 512;
const ESTIMATOR_COMMIT_CHARS = 256;
const QUEUE_COMPACT_THRESHOLD = 64;

/** Lookup table for ASCII characters where tokenx splits segments (whitespace + ASCII punctuation). */
const ASCII_SEP = new Uint8Array(128);
for (const ch of ' \t\n\v\f\r.,!?;(){}[]<>:/\\|@#$%^&*+=`~_"-') ASCII_SEP[ch.charCodeAt(0)] = 1;

function isSeparatorCode(code: number): boolean {
	if (code < 128) return ASCII_SEP[code] === 1;
	return (
		code === 0xa0 ||
		code === 0x1680 ||
		(code >= 0x2000 && code <= 0x200a) ||
		code === 0x2028 ||
		code === 0x2029 ||
		code === 0x202f ||
		code === 0x205f ||
		code === 0x3000 ||
		code === 0xfeff
	);
}

/**
 * Incremental tokenx estimator for one content stream. Keeps only the trailing uniform segment open; commits earlier
 * segments once and splits over-long open segments (>512 chars) into 256-char chunks.
 */
class StreamEstimator {
	private open = "";
	private openIsSep = false;
	private committed = 0;
	private total = 0;

	add(delta: string): number {
		const lastIsSep = isSeparatorCode(delta.charCodeAt(delta.length - 1));
		let split = delta.length - 1;
		while (split > 0 && isSeparatorCode(delta.charCodeAt(split - 1)) === lastIsSep) split--;

		let open: string;
		if (split > 0) {
			const prefix = delta.slice(0, split);
			this.committed += estimateTokenCount(this.open.length > 0 ? this.open + prefix : prefix);
			open = delta.slice(split);
		} else if (this.open.length > 0 && lastIsSep !== this.openIsSep) {
			this.committed += estimateTokenCount(this.open);
			open = delta;
		} else {
			open = this.open.length > 0 ? this.open + delta : delta;
		}

		if (open.length > ESTIMATOR_MAX_OPEN_CHARS) {
			let offset = 0;
			while (open.length - offset > ESTIMATOR_MAX_OPEN_CHARS) {
				const idx = offset + ESTIMATOR_COMMIT_CHARS;
				const code = open.charCodeAt(idx);
				const end = code >= 0xdc00 && code <= 0xdfff ? idx - 1 : idx;
				this.committed += estimateTokenCount(open.slice(offset, end));
				offset = end;
			}
			open = open.slice(offset);
		}

		this.open = open;
		this.openIsSep = lastIsSep;
		const total = this.committed + estimateTokenCount(open);
		const increment = total - this.total;
		this.total = total;
		return increment;
	}
}

type StreamKind = "thinking" | "text" | "toolcall";
type LiveFigures = Omit<LiveSnapshot, "average">;
type EndResult = undefined | "errored" | { record: RequestRecord; calibration?: CalibrationSamples };

/** Output arrivals after a backlog window opened, by `BACKLOG_STEP_MS`. */
interface BacklogBins {
	tokens: Float64Array;
	ms: Float64Array;
}

/** The time after a phase start or a stall in which arriving output was generated earlier. Tokens are uncalibrated. */
interface BacklogWindow {
	at: number;
	/** Provisional for the current window: derived again from `bins` at every snapshot and once more on commit. */
	end: number;
	/** The opening delta and those read together with it. */
	opening: number;
	afterStall: boolean;
	/** Tokens per ms of the output counted before the window, once there is enough of it. */
	reference: number | undefined;
	/** Absent for windows opened by thinking, whose length is fixed. */
	bins: BacklogBins | undefined;
	/** Intervals that ended after the bins. */
	laterTokens: number;
	laterMs: number;
}

interface LiveInterval {
	from: number;
	to: number;
	tokens: number;
	thinking: boolean;
	window: BacklogWindow;
}

/** Spreads an interval's tokens and time over the bins; false when it ends after them. */
function addToBins(bins: BacklogBins, at: number, interval: LiveInterval): boolean {
	const from = interval.from - at;
	const to = interval.to - at;
	if (to > BACKLOG_BINS_MS) return false;
	for (let i = Math.floor(from / BACKLOG_STEP_MS); i < BACKLOG_BINS && i * BACKLOG_STEP_MS < to; i++) {
		const inside = Math.min(to, (i + 1) * BACKLOG_STEP_MS) - Math.max(from, i * BACKLOG_STEP_MS);
		bins.tokens[i] = (bins.tokens[i] ?? 0) + (interval.tokens * inside) / (to - from);
		bins.ms[i] = (bins.ms[i] ?? 0) + inside;
	}
	return true;
}

function sumSteps(values: Float64Array, from: number, to: number): number {
	let sum = 0;
	for (let i = from; i < to; i++) sum += values[i] ?? 0;
	return sum;
}

/** How many steps a backlog window lasts, judged by the arrivals since it opened. */
function backlogSteps({ tokens, ms }: BacklogBins, reference: number | undefined): number {
	let steps = BACKLOG_MIN_STEPS;
	if (reference !== undefined) {
		// Judged over the full span even while it fills, so that a few early deltas cannot extend the window.
		const limit = BACKLOG_DRAIN_FACTOR * reference * BACKLOG_WINDOW_MS;
		for (let end = BACKLOG_MIN_STEPS; end <= BACKLOG_MAX_STEPS; end++) {
			if (sumSteps(tokens, end - BACKLOG_MIN_STEPS, end) > limit) steps = end;
		}
		return steps;
	}
	let largest = BACKLOG_DRAIN_FACTOR;
	for (let end = BACKLOG_MIN_STEPS + 1; end <= BACKLOG_MAX_STEPS; end++) {
		const followMs = sumSteps(ms, end, end + BACKLOG_FOLLOW_STEPS);
		if (followMs < BACKLOG_FOLLOW_MIN_MS) break;
		const before = sumSteps(tokens, BACKLOG_MIN_STEPS, end) / sumSteps(ms, BACKLOG_MIN_STEPS, end);
		const after = sumSteps(tokens, end, end + BACKLOG_FOLLOW_STEPS) / followMs;
		if (before > largest * after) {
			largest = before / after;
			steps = end;
		}
	}
	return steps;
}

class ActiveRequest {
	readonly selected: ModelRef;
	readonly startAt = performance.now();
	provider: string;
	model: string;
	ratios: CalibrationRatios;
	readonly wallTime: number;
	headersAt: number | undefined;
	messageStarted = false;
	textEst: StreamEstimator | undefined;
	thinkingEst: StreamEstimator | undefined;
	toolcallEst: StreamEstimator | undefined;
	/** Bounded 5 s sliding window of counted arrival intervals. */
	readonly intervals: LiveInterval[] = [];
	intervalHead = 0;
	lastArrivalAt: number | undefined;
	window: BacklogWindow | undefined;
	/** The latest interval while same-read deltas can still merge into it. */
	tail: LiveInterval | undefined;
	/** Running output totals outside backlog windows, complete up to the current window. */
	countedOutTokens = 0;
	countedOutMs = 0;
	/** Output totals inside the backlog windows that stalls opened. */
	stallBacklogTokens = 0;
	stallBacklogMs = 0;
	/** Online burst detection state: batches, span, arriving total, and bounded 100 ms cluster queue. */
	outputBatches = 0;
	lastOutputAt: number | undefined;
	arrivedOutput = 0;
	outputBacklogEnd: number | undefined;
	readonly cluster: { at: number; tokens: number }[] = [];
	clusterHead = 0;
	clusterTokens = 0;
	bestClusterTokens = 0;
	phase = 0;
	lastPhase: number | undefined;
	lastAt: number | undefined;
	block: { startAt: number; byEvent: boolean; streamed: boolean } | undefined;
	thinking: ThinkingKind = "none";
	thinkingMs = 0;
	firstAt: number | undefined;
	firstOutputAt: number | undefined;
	rawOutput = 0;
	rawThinking = 0;
	outputSpanMs = 0;
	deltaCount = 0;
	stallCount = 0;
	stallMs = 0;
	inStall = false;

	constructor(provider: string, model: string, ratios: CalibrationRatios, wallTime: number) {
		this.provider = provider;
		this.model = model;
		this.ratios = ratios;
		this.wallTime = wallTime;
		this.selected = { provider, model };
	}

	closeBlock(now: number): void {
		const block = this.block;
		if (!block) return;
		this.thinkingMs += now - block.startAt;
		this.block = undefined;
		this.phase++;
	}

	openBlock(now: number, byEvent: boolean): { startAt: number; byEvent: boolean; streamed: boolean } {
		this.closeBlock(now);
		const block = { startAt: now, byEvent, streamed: false };
		this.block = block;
		this.phase++;
		if (this.thinking === "none") this.thinking = "hidden";
		return block;
	}

	/** Adds the last output interval to its window once no further same-read deltas can merge into it. */
	finalizeTail(): void {
		const { tail, window } = this;
		this.tail = undefined;
		if (!tail || !window?.bins || addToBins(window.bins, window.at, tail)) return;
		window.laterTokens += tail.tokens;
		window.laterMs += tail.to - tail.from;
	}

	/** Derives the current window's end from the output so far, the unfinished tail included; returns its steps. */
	updateWindowEnd(): number {
		const { tail, window } = this;
		if (!window?.bins) return BACKLOG_MIN_STEPS;
		let { bins } = window;
		if (tail) {
			bins = { tokens: bins.tokens.slice(), ms: bins.ms.slice() };
			addToBins(bins, window.at, tail);
		}
		const steps = backlogSteps(bins, window.reference);
		window.end = window.at + steps * BACKLOG_STEP_MS;
		return steps;
	}

	/** Fixes the current window's end and adds its output to the totals. */
	commitWindow(): void {
		this.finalizeTail();
		const steps = this.updateWindowEnd();
		const { window } = this;
		this.window = undefined;
		if (!window?.bins) return;
		this.countedOutTokens += sumSteps(window.bins.tokens, steps, BACKLOG_BINS) + window.laterTokens;
		this.countedOutMs += sumSteps(window.bins.ms, steps, BACKLOG_BINS) + window.laterMs;
		if (!window.afterStall) return;
		this.stallBacklogTokens += window.opening + sumSteps(window.bins.tokens, 0, steps);
		this.stallBacklogMs += sumSteps(window.bins.ms, 0, steps);
		// The deltas merged into the last read took time, but no interval covers it.
		const { lastArrivalAt = 0, lastAt = 0 } = this;
		this.stallBacklogMs += Math.max(0, Math.min(lastAt, window.end) - lastArrivalAt);
	}

	openWindow(at: number, tokens: number, thinking: boolean, afterStall: boolean): void {
		this.commitWindow();
		this.window = {
			at,
			end: at + BACKLOG_WINDOW_MS,
			opening: tokens,
			afterStall,
			reference: this.countedOutMs >= BACKLOG_REFERENCE_MS ? this.countedOutTokens / this.countedOutMs : undefined,
			bins: thinking ? undefined : { tokens: new Float64Array(BACKLOG_BINS), ms: new Float64Array(BACKLOG_BINS) },
			laterTokens: 0,
			laterMs: 0,
		};
	}

	estimate(stream: StreamKind, text: string): number {
		if (stream === "text") {
			this.textEst ??= new StreamEstimator();
			return this.textEst.add(text);
		}
		if (stream === "thinking") {
			this.thinkingEst ??= new StreamEstimator();
			return this.thinkingEst.add(text);
		}
		this.toolcallEst ??= new StreamEstimator();
		return this.toolcallEst.add(text);
	}
}

const round2 = (value: number): number => Math.round(value * 100) / 100;
const positive = (value: number | undefined): value is number =>
	value !== undefined && Number.isFinite(value) && value > 0;
const count = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);

/** State machine measuring assistant requests within active agent turns. */
export class Measurement {
	private turnActive = false;
	private turnClosed = false;
	private request: ActiveRequest | undefined;

	get active(): boolean {
		return this.request !== undefined;
	}

	turnStart(): boolean {
		this.turnActive = true;
		this.turnClosed = false;
		return this.drop();
	}

	turnEnd(): boolean {
		this.turnActive = false;
		return this.drop();
	}

	reset(): boolean {
		this.turnActive = false;
		this.turnClosed = false;
		return this.drop();
	}

	private drop(): boolean {
		const dropped = this.request !== undefined;
		this.request = undefined;
		return dropped;
	}

	requestStart(provider: string, model: string, ratios: CalibrationRatios, wallTime: number): boolean {
		if (!this.turnActive || this.turnClosed || this.request?.messageStarted) return false;
		this.request = new ActiveRequest(provider, model, ratios, wallTime);
		return true;
	}

	responseHeaders(): void {
		if (this.request && this.request.headersAt === undefined) this.request.headersAt = performance.now();
	}

	messageStart(provider: string, model: string, ratios: CalibrationRatios): void {
		const request = this.request;
		if (!request) return;
		request.messageStarted = true;
		request.provider = provider;
		request.model = model;
		request.ratios = ratios;
	}

	/** Directly dispatches a Pi `AssistantMessageEvent` without intermediate allocations. */
	onUpdate(event: AssistantMessageEvent): void {
		const request = this.request;
		if (!request) return;
		switch (event.type) {
			case "thinking_start":
				request.openBlock(performance.now(), true);
				return;
			case "thinking_end":
			case "text_start":
			case "toolcall_start":
				request.closeBlock(performance.now());
				return;
			case "thinking_delta":
				if (event.delta) this.delta(request, "thinking", event.delta);
				return;
			case "text_delta":
				if (event.delta) this.delta(request, "text", event.delta);
				return;
			case "toolcall_delta":
				if (event.delta) this.delta(request, "toolcall", event.delta);
				return;
		}
	}

	private delta(request: ActiveRequest, stream: StreamKind, text: string): void {
		const now = performance.now();
		const isThinking = stream === "thinking";
		if (isThinking) {
			const block = request.block ?? request.openBlock(now, false);
			block.streamed = true;
			request.thinking = "streamed";
		} else {
			request.closeBlock(now);
		}
		request.firstAt ??= isThinking && request.block?.byEvent ? request.block.startAt : now;

		const increment = request.estimate(stream, text);
		const arrived = increment > 0 ? increment : 0;
		request.deltaCount++;

		const samePhase = request.lastPhase === request.phase && request.lastAt !== undefined;
		const gap = request.lastAt === undefined ? 0 : now - request.lastAt;
		let counted = false;
		if (samePhase && isThinking) {
			counted = true;
		} else if (samePhase) {
			if (gap >= STALL_GAP_MS) {
				request.stallMs += gap;
				if (!request.inStall) request.stallCount++;
				request.inStall = true;
			} else {
				request.inStall = false;
				request.outputSpanMs += gap;
				counted = true;
			}
		} else {
			request.inStall = false;
		}

		if (!samePhase || gap >= BURST_BATCH_GAP_MS) recordRead(request, now, isThinking, arrived, counted, samePhase);
		else if (request.tail) request.tail.tokens += arrived;
		else if (request.window) request.window.opening += arrived;
		request.lastPhase = request.phase;
		request.lastAt = now;

		if (isThinking) {
			request.rawThinking += increment;
			return;
		}
		request.firstOutputAt ??= now;
		request.rawOutput += increment;
		request.arrivedOutput += arrived;
		if (request.lastOutputAt === undefined || now - request.lastOutputAt >= BURST_BATCH_GAP_MS) request.outputBatches++;
		request.lastOutputAt = now;
		if (!samePhase) request.outputBacklogEnd = now + BACKLOG_WINDOW_MS;
		if (arrived > 0 && now > (request.outputBacklogEnd ?? now)) {
			const { cluster } = request;
			cluster.push({ at: now, tokens: arrived });
			request.clusterTokens += arrived;
			const cutoff = now - BURST_CLUSTER_WINDOW_MS;
			while (request.clusterHead < cluster.length) {
				const head = cluster[request.clusterHead];
				if (!head || head.at >= cutoff) break;
				request.clusterTokens -= head.tokens;
				request.clusterHead++;
			}
			if (request.clusterTokens > request.bestClusterTokens) request.bestClusterTokens = request.clusterTokens;
			if (request.clusterHead >= QUEUE_COMPACT_THRESHOLD) {
				cluster.splice(0, request.clusterHead);
				request.clusterHead = 0;
			}
		}
	}

	snapshot(requestNumber = 1): LiveFigures | undefined {
		const request = this.request;
		if (!request) return undefined;
		const now = performance.now();
		const outFactor = request.ratios.output ?? 1;
		const thinkFactor = request.ratios.thinking ?? 1;
		const started = request.firstAt !== undefined || request.thinking !== "none";
		const snapshot: LiveFigures = {
			phase: started ? "streaming" : "waiting",
			provider: request.provider,
			model: request.model,
			request: requestNumber,
			elapsedMs: now - request.startAt,
			outputTokens: request.rawOutput * outFactor,
			thinking: request.thinking,
		};
		if (request.firstAt !== undefined) snapshot.ttftMs = request.firstAt - request.startAt;
		if (request.thinking !== "none") {
			snapshot.thinkingMs = request.thinkingMs + (request.block ? now - request.block.startAt : 0);
		}
		if (request.thinking === "streamed") snapshot.thinkingTokens = request.rawThinking * thinkFactor;
		const rate = liveRate(request, now, snapshot.thinkingMs, snapshot.thinkingTokens, outFactor, thinkFactor);
		if (rate !== undefined) snapshot.liveTps = rate;
		return snapshot;
	}

	end(message: AssistantMessage): EndResult {
		const request = this.request;
		if (!request) return undefined;
		this.request = undefined;
		this.turnClosed = true;
		const now = performance.now();
		request.closeBlock(now);
		request.commitWindow();
		if (message.stopReason === "stop" || message.stopReason === "length" || message.stopReason === "toolUse") {
			return settle(request, message, now, "settled");
		}
		return message.stopReason === "aborted" ? settle(request, message, now, "aborted") : "errored";
	}
}

/** Records the first delta of a network read: an interval since the previous read, or the start of a backlog window. */
function recordRead(
	request: ActiveRequest,
	now: number,
	thinking: boolean,
	tokens: number,
	counted: boolean,
	samePhase: boolean,
): void {
	const { window, lastArrivalAt } = request;
	request.finalizeTail();
	if (counted && window && lastArrivalAt !== undefined) {
		request.tail = { from: lastArrivalAt, to: now, tokens, thinking, window };
		request.intervals.push(request.tail);
	} else {
		request.openWindow(now, tokens, thinking, samePhase);
	}
	request.lastArrivalAt = now;

	const cutoff = now - LIVE_WINDOW_MS;
	const { intervals } = request;
	while (request.intervalHead < intervals.length) {
		const head = intervals[request.intervalHead];
		if (!head || head.to > cutoff) break;
		request.intervalHead++;
	}
	if (request.intervalHead >= QUEUE_COMPACT_THRESHOLD) {
		intervals.splice(0, request.intervalHead);
		request.intervalHead = 0;
	}
}

function liveRate(
	request: ActiveRequest,
	now: number,
	thinkingMs: number | undefined,
	thinkingTokens: number | undefined,
	outFactor: number,
	thinkFactor: number,
): number | undefined {
	if (request.block) {
		if (!request.block.streamed || (thinkingMs ?? 0) < LIVE_MIN_COUNTED_MS) return undefined;
		return (thinkingTokens ?? 0) / ((thinkingMs ?? 0) / 1000);
	}
	request.updateWindowEnd();
	const windowStart = now - LIVE_WINDOW_MS;
	let tokens = 0;
	let ms = 0;
	const { intervals, intervalHead } = request;
	for (let i = intervals.length - 1; i >= intervalHead; i--) {
		const iv = intervals[i];
		if (!iv || iv.to <= windowStart) break;
		const start = Math.max(iv.from, windowStart, iv.window.end);
		if (iv.to <= start) continue;
		const length = iv.to - iv.from;
		const inside = iv.to - start;
		const scaled = iv.tokens * (iv.thinking ? thinkFactor : outFactor);
		tokens += (scaled * inside) / length;
		ms += inside;
	}
	const { window, lastAt } = request;
	if (window && lastAt !== undefined && request.lastPhase === request.phase && now - lastAt < STALL_GAP_MS) {
		ms += Math.max(0, now - Math.max(lastAt, window.end));
	}
	return ms < LIVE_MIN_COUNTED_MS ? undefined : tokens / (ms / 1000);
}

function classifyBurst(request: ActiveRequest, streamTokens: number, tps: number | undefined): BurstReason | undefined {
	if (request.outputBatches < BURST_MIN_BATCHES && streamTokens >= BURST_MIN_TOKENS) return "few-batches";
	const span =
		request.lastOutputAt !== undefined && request.firstOutputAt !== undefined
			? request.lastOutputAt - request.firstOutputAt
			: 0;
	if (
		span > BURST_CLUSTER_MIN_SPAN_MS &&
		request.arrivedOutput > 0 &&
		request.bestClusterTokens / request.arrivedOutput >= BURST_CLUSTER_SHARE
	) {
		return "cluster";
	}
	return tps !== undefined && tps > MAX_PLAUSIBLE_TPS ? "rate" : undefined;
}

/** Output of a request with a thinking phase that arrived in backlog windows opened by stalls, and its time. */
function stallBacklog(
	request: ActiveRequest,
	outputTokens: number,
	reasoning: number | undefined,
	estimated: boolean,
): { tokens: number; ms: number } {
	if (request.arrivedOutput <= 0) return { tokens: 0, ms: 0 };
	const share = request.stallBacklogTokens / request.arrivedOutput;
	const ms = request.stallBacklogMs;
	if (reasoning !== undefined) return { tokens: (outputTokens - reasoning) * share, ms };
	// Without a reasoning count, the reported output and the calibration ratio learned from it can contain hidden
	// reasoning, so a reported output is reduced by the raw estimate.
	const estimate = request.stallBacklogTokens * (estimated ? (request.ratios.output ?? 1) : 1);
	return { tokens: Math.min(estimate, outputTokens * share), ms };
}

function settle(
	request: ActiveRequest,
	message: AssistantMessage,
	now: number,
	outcome: "settled" | "aborted",
): { record: RequestRecord; calibration?: CalibrationSamples } {
	const { usage } = message;
	const elapsedMs = now - request.startAt;
	const reportedOutput = positive(usage.output) ? usage.output : undefined;
	const estimatedOutput = request.rawOutput * (request.ratios.output ?? 1);
	const estimatedThinking = request.rawThinking * (request.ratios.thinking ?? 1);
	const outputTokens = reportedOutput ?? Math.round(estimatedOutput + estimatedThinking);
	const reasoning = usage.reasoning === undefined ? undefined : Math.min(count(usage.reasoning), outputTokens);
	const breakdown = reasoning !== undefined && reasoning > 0 ? reasoning : undefined;
	const phaseObserved = request.thinking !== "none";

	let thinkingTokens = breakdown;
	if (thinkingTokens === undefined && request.thinking === "streamed") {
		thinkingTokens = Math.min(Math.round(estimatedThinking), outputTokens);
	}
	const visibleOutput = Math.max(0, outputTokens - (thinkingTokens ?? 0));
	let generatedTokens = 0;
	let generationMs = 0;
	if (phaseObserved) {
		const backlog = stallBacklog(request, outputTokens, breakdown, reportedOutput === undefined);
		const remaining = outputTokens - backlog.tokens;
		// Less than one token is no speed, typically what rounding leaves when all of the output was backlog. The margin
		// keeps a whole token that floating-point sums put just below 1.
		generatedTokens = remaining > 1 - 1e-6 ? remaining : 0;
		generationMs = Math.max(0, request.thinkingMs + request.outputSpanMs - backlog.ms);
	} else if (request.arrivedOutput > 0) {
		generatedTokens = ((outputTokens - (breakdown ?? 0)) * request.countedOutTokens) / request.arrivedOutput;
		generationMs = request.countedOutMs;
	}

	let tps =
		generationMs >= MIN_SETTLED_SPAN_MS && generatedTokens > 0 ? generatedTokens / (generationMs / 1000) : undefined;
	let outputTps =
		request.outputSpanMs >= MIN_SETTLED_SPAN_MS ? visibleOutput / (request.outputSpanMs / 1000) : undefined;
	let thinkingTps =
		thinkingTokens !== undefined && phaseObserved && request.thinkingMs >= MIN_SETTLED_SPAN_MS
			? thinkingTokens / (request.thinkingMs / 1000)
			: undefined;

	const burstTokens =
		reportedOutput !== undefined
			? breakdown !== undefined
				? reportedOutput - breakdown
				: request.thinking === "none"
					? reportedOutput
					: estimatedOutput
			: estimatedOutput;
	const burstReason = outcome === "settled" ? classifyBurst(request, burstTokens, tps) : undefined;
	if (burstReason !== undefined) tps = outputTps = thinkingTps = undefined;
	const unrated = outcome === "settled" && tps === undefined && burstTokens >= BURST_MIN_TOKENS;
	const throughputTps =
		(burstReason !== undefined || unrated) && elapsedMs > 0 ? outputTokens / (elapsedMs / 1000) : undefined;

	const record: RequestRecord = {
		timestamp: request.wallTime,
		provider: message.provider,
		model: message.model,
		outcome,
		burst: burstReason !== undefined,
		elapsedMs: Math.round(elapsedMs),
		outputMs: Math.floor(request.outputSpanMs),
		generationMs,
		generatedTokens,
		thinking: request.thinking,
		estimated: reportedOutput === undefined,
		inputTokens: count(usage.input),
		outputTokens,
		cacheReadTokens: count(usage.cacheRead),
		cacheWriteTokens: count(usage.cacheWrite),
		deltaCount: request.deltaCount,
		stallCount: request.stallCount,
		stallMs: Math.round(request.stallMs),
	};
	if (message.responseModel !== undefined && message.responseModel !== message.model) {
		record.responseModel = message.responseModel;
	}
	if (request.selected.provider !== message.provider || request.selected.model !== message.model) {
		record.requested = request.selected;
	}
	if (burstReason !== undefined) record.burstReason = burstReason;
	if (request.firstAt !== undefined) record.ttftMs = Math.round(request.firstAt - request.startAt);
	if (request.firstOutputAt !== undefined) record.ttftTextMs = Math.round(request.firstOutputAt - request.startAt);
	if (request.headersAt !== undefined) record.headersMs = Math.round(request.headersAt - request.startAt);
	if (tps !== undefined) record.tps = tps;
	if (outputTps !== undefined) record.outputTps = round2(outputTps);
	if (thinkingTps !== undefined) record.thinkingTps = round2(thinkingTps);
	if (throughputTps !== undefined) record.throughputTps = round2(throughputTps);
	if (phaseObserved) record.thinkingMs = Math.floor(request.thinkingMs);
	if (thinkingTokens !== undefined) record.thinkingTokens = thinkingTokens;
	if (reasoning !== undefined) record.reasoningTokens = reasoning;
	if (positive(usage.cost.total)) record.cost = usage.cost.total;
	if (message.durationMs !== undefined) {
		const skew = message.durationMs - elapsedMs;
		if (Math.abs(skew) > CLOCK_SKEW_THRESHOLD_MS) record.clockSkewMs = Math.round(skew);
	}

	if (outcome !== "settled" || burstReason !== undefined || reportedOutput === undefined) return { record };
	const calibration: CalibrationSamples = {
		output:
			breakdown !== undefined
				? { reported: reportedOutput - breakdown, estimated: request.rawOutput }
				: { reported: reportedOutput, estimated: request.rawOutput + request.rawThinking },
	};
	if (breakdown !== undefined && request.thinking === "streamed") {
		calibration.thinking = { reported: breakdown, estimated: request.rawThinking };
	}
	return { record, calibration };
}
