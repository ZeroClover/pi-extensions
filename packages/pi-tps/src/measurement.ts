import type { AssistantMessage, AssistantMessageEvent } from "@earendil-works/pi-ai";
import { estimateTokenCount } from "tokenx";
import { type CalibrationRatios, type CalibrationSamples, EMPTY_RATIOS } from "./calibration.ts";
import { Delivery, FALLBACK_TOKENS } from "./delivery.ts";
import { GptStreams, prepare } from "./gpt.ts";
import { Prefix } from "./prefix.ts";
import type { Encoding } from "./route.ts";
import { summaryEvent, supportsSummary } from "./summary.ts";
import type { LiveSnapshot, ModelRef, RequestRecord, ThinkingKind } from "./telemetry.ts";

const MIN_SETTLED_SPAN_MS = 1000;
const CLOCK_SKEW_THRESHOLD_MS = 250;
const ESTIMATOR_MAX_OPEN_CHARS = 512;
const ESTIMATOR_COMMIT_CHARS = 256;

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

function routeKey({ provider, model, api }: ModelRef & { api: string }) {
	return JSON.stringify([provider, model, api]);
}
type StreamKind = "thinking" | "text" | "toolcall";
type LiveFigures = Omit<LiveSnapshot, "average">;
type EndResult = undefined | "errored" | { record: RequestRecord; calibration?: CalibrationSamples };

class ActiveRequest {
	readonly selected: ModelRef;
	readonly startAt = performance.now();
	provider: string;
	model: string;
	ratios: CalibrationRatios = EMPTY_RATIOS;
	readonly visiblePrefix = new Prefix();
	readonly thoughtPrefix = new Prefix();
	readonly earlySummaries = new Set<string>();
	route: string | undefined;
	inferSummary = false;
	get outFactor() {
		return this.ratios[this.visiblePrefix.visible] ?? 1;
	}
	get thinkFactor() {
		return this.ratios[this.thoughtPrefix.thinking] ?? 1;
	}
	readonly wallTime: number;
	headersAt: number | undefined;
	messageStarted = false;
	gpt: GptStreams | undefined;
	preload?: { encoding: Encoding; result: ReturnType<typeof prepare> };
	general = true;
	textEst: StreamEstimator | undefined;
	thinkingEst: StreamEstimator | undefined;
	toolcallEst: StreamEstimator | undefined;
	readonly delivery = new Delivery();
	phase = 0;
	hadHidden = false;
	block: { startAt: number; byEvent: boolean; streamed: boolean } | undefined;
	thinking: ThinkingKind = "none";
	thinkingMs = 0;
	firstAt: number | undefined;
	firstOutputAt: number | undefined;
	rawOutput = 0;
	rawThinking = 0;
	deltaCount = 0;

	constructor(provider: string, model: string, display: boolean, wallTime: number) {
		this.provider = provider;
		this.model = model;
		this.inferSummary = display;
		this.wallTime = wallTime;
		this.selected = { provider, model };
	}

	closeBlock(now: number): void {
		const block = this.block;
		if (!block) return;
		if (!block.streamed) this.hadHidden = true;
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

	estimate(stream: StreamKind, index: number, text: string): number {
		if (this.gpt) return this.gpt.add(stream, index, text);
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

	requestStart(provider: string, model: string, display: boolean, wallTime: number): boolean {
		if (!this.turnActive || this.turnClosed || this.request?.messageStarted) return false;
		this.request = new ActiveRequest(provider, model, display, wallTime);
		return true;
	}

	preload(encoding: Encoding) {
		if (this.request) this.request.preload = { encoding, result: prepare(encoding) };
	}
	providerEvent(event: ModelRef & { api: string; data: unknown }) {
		const request = this.request;
		if (!request || request.delivery.summary || !summaryEvent(event.data)) return;
		const key = routeKey(event);
		if (!request.messageStarted) request.earlySummaries.add(key);
		else if (request.route === key) request.delivery.summary = true;
	}
	responseHeaders(): void {
		if (this.request && this.request.headersAt === undefined) this.request.headersAt = performance.now();
	}

	async messageStart(message: AssistantMessage, encoding: Encoding | undefined, ratios: CalibrationRatios) {
		const { provider, model } = message;
		const request = this.request;
		if (!request) return;
		request.messageStarted = true;
		request.route = routeKey(message);
		request.inferSummary &&= supportsSummary(model, message.api);
		request.delivery.summary = request.earlySummaries.has(request.route);
		request.earlySummaries.clear();
		request.provider = provider;
		request.model = model;
		request.ratios = encoding ? EMPTY_RATIOS : ratios;
		if (!encoding) return;
		request.general = false;
		if (message.stopReason === "error" || message.stopReason === "aborted") return;
		const create = await (request.preload?.encoding === encoding ? request.preload.result : prepare(encoding));
		if (request !== this.request) return;
		if (!create) return "unavailable";
		request.gpt = new GptStreams(create);
		return undefined;
	}

	/** Directly dispatches a Pi `AssistantMessageEvent` without intermediate allocations. */
	onUpdate(event: AssistantMessageEvent): void {
		const request = this.request;
		if (!request) return;
		switch (event.type) {
			case "thinking_start":
				request.openBlock(performance.now(), true);
				return;
			case "text_end":
			case "toolcall_end":
			case "thinking_end":
				request.gpt?.end(event.type.slice(0, -4), event.contentIndex);
				if (event.type === "thinking_end") request.closeBlock(performance.now());
				return;
			case "text_start":
			case "toolcall_start":
				request.closeBlock(performance.now());
				return;
			case "thinking_delta":
				if (event.delta) this.delta(request, "thinking", event.contentIndex, event.delta);
				return;
			case "text_delta":
				if (event.delta) this.delta(request, "text", event.contentIndex, event.delta);
				return;
			case "toolcall_delta":
				if (event.delta) this.delta(request, "toolcall", event.contentIndex, event.delta);
				return;
		}
	}

	private delta(request: ActiveRequest, stream: StreamKind, index: number, text: string): void {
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

		if (isThinking && request.inferSummary) request.delivery.summary = true;
		if (request.general) {
			if (isThinking) request.thoughtPrefix.add(text);
			else request.visiblePrefix.add(text, stream === "toolcall" && request.firstOutputAt === undefined);
		}
		const increment = isThinking && request.delivery.summary ? 0 : request.estimate(stream, index, text);
		const arrived = increment > 0 ? increment : 0;
		request.deltaCount++;

		request.delivery.add(now, arrived, request.phase, isThinking, request.firstAt);
		if (isThinking) request.rawThinking += increment;
		else {
			request.firstOutputAt ??= now;
			request.rawOutput += increment;
		}
	}

	snapshot(requestNumber = 1): LiveFigures | undefined {
		const request = this.request;
		if (!request) return undefined;
		const now = performance.now();
		const { outFactor, thinkFactor, delivery } = request;
		const started = request.firstAt !== undefined || request.thinking !== "none";
		const snapshot: LiveFigures = {
			phase: started ? "streaming" : "waiting",
			provider: request.provider,
			model: request.model,
			request: requestNumber,
			rateScope: delivery.scope,
			...(delivery.summary ? { reasoningSummary: true } : {}),
			elapsedMs: now - request.startAt,
			outputTokens: request.rawOutput * outFactor,
			thinking: request.thinking,
		};
		if (request.firstAt !== undefined) snapshot.ttftMs = request.firstAt - request.startAt;
		if (request.thinking !== "none") {
			snapshot.thinkingMs = request.thinkingMs + (request.block ? now - request.block.startAt : 0);
		}
		if (!delivery.summary && request.thinking === "streamed")
			snapshot.thinkingTokens = request.rawThinking * thinkFactor;
		if (request.block && !request.block.streamed) return snapshot;
		const factor = (request.thinking === "none" && !delivery.summary) || delivery.inclusive ? outFactor : 1;
		const rate = request.delivery.live(
			now,
			factor,
			thinkFactor,
			request.phase === 1 && request.firstOutputAt === undefined,
		);
		if (rate) Object.assign(snapshot, rate);
		return snapshot;
	}

	end(message: AssistantMessage): EndResult {
		const request = this.request;
		if (!request) return undefined;
		this.request = undefined;
		this.turnClosed = true;
		const now = performance.now();
		request.closeBlock(now);
		if (message.stopReason === "stop" || message.stopReason === "length" || message.stopReason === "toolUse") {
			return settle(request, message, now, "settled");
		}
		return message.stopReason === "aborted" ? settle(request, message, now, "aborted") : "errored";
	}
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
	const { delivery } = request;
	const { summary } = delivery;
	const estimatedOutput = request.rawOutput * request.outFactor;
	const estimatedThinking = summary ? 0 : request.rawThinking * request.thinkFactor;
	const outputTokens = reportedOutput ?? Math.round(estimatedOutput + estimatedThinking);
	const reasoning = usage.reasoning === undefined ? undefined : Math.min(count(usage.reasoning), outputTokens);
	const breakdown = reasoning !== undefined && reasoning > 0 ? reasoning : undefined;
	const phaseObserved = request.thinking !== "none";

	let thinkingTokens = breakdown;
	if (!summary && thinkingTokens === undefined && request.thinking === "streamed") {
		thinkingTokens = Math.min(Math.round(estimatedThinking), outputTokens);
	}
	const visibleOutput =
		summary && breakdown === undefined ? request.rawOutput : Math.max(0, outputTokens - (thinkingTokens ?? 0));
	const visibleTokens =
		breakdown !== undefined
			? outputTokens - breakdown
			: phaseObserved || summary
				? request.rawOutput
				: (reportedOutput ?? estimatedOutput);
	const { generationMs, generatedTokens, tps, activeTps, burstReason } = delivery.settle(
		outputTokens,
		visibleTokens,
		breakdown,
		reportedOutput === undefined ? request.outFactor : 1,
		outcome === "settled",
	);
	const outputTps =
		!burstReason && delivery.outputMs >= MIN_SETTLED_SPAN_MS ? (visibleOutput * 1000) / delivery.outputMs : undefined;
	const thinkingTps =
		!summary &&
		!burstReason &&
		thinkingTokens !== undefined &&
		phaseObserved &&
		request.thinkingMs >= MIN_SETTLED_SPAN_MS
			? (thinkingTokens * 1000) / request.thinkingMs
			: undefined;
	const endToEndTps = elapsedMs > 0 ? (outputTokens * 1000) / elapsedMs : 0;
	const fallback =
		outcome === "settled" && tps === undefined && (burstReason !== undefined || visibleTokens >= FALLBACK_TOKENS);

	const record: RequestRecord = {
		timestamp: request.wallTime,
		rateBasis: "sustained",
		rateScope: delivery.scope,
		...(summary ? { reasoningSummary: true } : {}),
		provider: message.provider,
		model: message.model,
		outcome,
		burst: burstReason !== undefined,
		elapsedMs: Math.round(elapsedMs),
		outputMs: Math.floor(delivery.outputMs),
		generationMs,
		generatedTokens,
		thinking: request.thinking,
		estimated: reportedOutput === undefined,
		inputTokens: count(usage.input),
		outputTokens,
		cacheReadTokens: count(usage.cacheRead),
		cacheWriteTokens: count(usage.cacheWrite),
		deltaCount: request.deltaCount,
		stallCount: delivery.stallCount,
		stallMs: Math.round(delivery.stallMs),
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
	if (activeTps !== undefined) record.activeTps = activeTps;
	if (generationMs > 0) record.stallRatio = Math.min(1, delivery.stallMs / generationMs);
	if (positive(endToEndTps)) {
		record.endToEndTps = endToEndTps;
		if (fallback) record.throughputTps = round2(endToEndTps);
	}
	if (phaseObserved) record.thinkingMs = Math.floor(request.thinkingMs);
	if (thinkingTokens !== undefined) record.thinkingTokens = thinkingTokens;
	if (reasoning !== undefined) record.reasoningTokens = reasoning;
	if (positive(usage.cost.total)) record.cost = usage.cost.total;
	if (message.durationMs !== undefined) {
		const skew = message.durationMs - elapsedMs;
		if (Math.abs(skew) > CLOCK_SKEW_THRESHOLD_MS) record.clockSkewMs = Math.round(skew);
	}

	if (
		!request.general ||
		outcome !== "settled" ||
		burstReason !== undefined ||
		reportedOutput === undefined ||
		((request.hadHidden || summary) && breakdown === undefined)
	)
		return { record };
	const calibration: CalibrationSamples = {};
	if (request.firstOutputAt !== undefined)
		calibration[request.visiblePrefix.visible] =
			breakdown !== undefined
				? { reported: reportedOutput - breakdown, estimated: request.rawOutput }
				: { reported: reportedOutput, estimated: request.rawOutput + request.rawThinking };
	if (!summary && breakdown !== undefined && request.thinking === "streamed") {
		calibration[request.thoughtPrefix.thinking] = { reported: breakdown, estimated: request.rawThinking };
	}
	return { record, calibration };
}
