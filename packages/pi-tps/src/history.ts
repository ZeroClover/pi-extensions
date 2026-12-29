import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
	type Averages,
	type ModelRef,
	type ModelSummary,
	type Percentiles,
	parseRunRecord,
	type RequestRecord,
	type RunRecord,
	type SessionTotals,
	TELEMETRY_CUSTOM_TYPE,
	TELEMETRY_VERSION,
	type WorkingSnapshot,
} from "./telemetry.ts";

const AVERAGE_WARMUP_SAMPLES = 10;
const AVERAGE_ALPHA = 0.1;
const AVERAGE_CLAMP_FACTOR = 3;

interface Smoothed {
	value: number;
	samples: number;
}
interface SpeedSample {
	speed: number;
	weight: number;
}
interface ModelStats {
	recent: SpeedSample[];
	tps?: Smoothed;
	burstTps?: Smoothed;
	ttftMs?: Smoothed;
	settled: number;
	speeds: number[];
	delays: number[];
	view: ModelSummary;
}

// Both parts can contain slashes on custom routes.
const modelKey = (provider: string, model: string): string => JSON.stringify([provider, model]);

const visibleOutput = (record: RequestRecord): number =>
	Math.max(0, record.outputTokens - (record.thinkingTokens ?? 0));

/** Folds a positive sample into an average: plain mean for the first 10, then clamped EMA (α = 0.1). */
function smooth(current: Smoothed | undefined, sample: number): Smoothed {
	if (!current) return { value: sample, samples: 1 };
	const { value, samples } = current;
	if (samples < AVERAGE_WARMUP_SAMPLES) {
		return { value: (value * samples + sample) / (samples + 1), samples: samples + 1 };
	}
	const clamped = Math.min(value * AVERAGE_CLAMP_FACTOR, Math.max(value / AVERAGE_CLAMP_FACTOR, sample));
	return { value: value + AVERAGE_ALPHA * (clamped - value), samples: samples + 1 };
}

function addSample(stats: ModelStats, metric: keyof Averages, value: number | undefined): void {
	if (value === undefined || value <= 0) return;
	const next = smooth(stats[metric], value);
	stats[metric] = next;
	stats.view.average[metric] = next.value;
}

/** Weight brief deliveries lightly without declaring genuine fast streams to be bursts. */
function updateTypicalSpeed(model: ModelStats, record: RequestRecord, rate: number): void {
	const weight = Math.min(5000, record.generationMs - record.stallMs);
	if (weight <= 0 || rate <= 0 || !Number.isFinite(rate)) return;
	const { activeTps } = record;
	const speed = activeTps !== undefined && activeTps > 0 && Number.isFinite(activeTps) ? activeTps : rate;
	const { recent } = model;
	recent.push({ speed, weight });
	if (recent.length > 10) recent.shift();

	// Keep eviction chronological. At an exact split the lower observed speed wins.
	const sorted = [...recent].sort((a, b) => a.speed - b.speed);
	// Track weight below the split minus weight above it. Neumaier summation keeps
	// fractional ties from flipping with addition order, without a cutoff for tiny samples.
	let balance = 0,
		correction = 0;
	const add = (delta: number) => {
		const sum = balance + delta;
		correction += Math.abs(balance) >= Math.abs(delta) ? balance - sum + delta : delta - sum + balance;
		balance = sum;
	};
	for (const sample of sorted) add(-sample.weight);
	for (const sample of sorted) {
		add(2 * sample.weight);
		if (balance + correction >= 0) {
			model.view.stableTps = sample.speed;
			return;
		}
	}
}

/** Sorted raw samples are branch-local; never scan the session or sort on a live tick. */
function distribution(values: number[], sample: number | undefined): Percentiles | undefined {
	if (sample !== undefined && sample > 0) {
		let lo = 0,
			hi = values.length;
		while (lo < hi) {
			const mid = Math.floor((lo + hi) / 2);
			if ((values[mid] ?? 0) < sample) lo = mid + 1;
			else hi = mid;
		}
		values.splice(lo, 0, sample);
	}
	if (!values.length) return undefined;
	const rank = (p: number) => values[Math.ceil(p * values.length) - 1] ?? 0;
	return Object.freeze({ p10: rank(0.1), p50: rank(0.5), p95: rank(0.95) });
}
/** Branch telemetry state: per-model smoothed averages and incremental session totals. */
export class BranchHistory {
	private readonly models = new Map<string, ModelStats>();
	private last: RequestRecord | undefined;
	private totals: SessionTotals | undefined;

	rebuild(entries: readonly SessionEntry[]): void {
		this.models.clear();
		this.last = undefined;
		this.totals = undefined;
		for (const entry of entries) {
			if (entry.type !== "custom" || entry.customType !== TELEMETRY_CUSTOM_TYPE) continue;
			const run = parseRunRecord(entry.data);
			if (!run) continue;
			for (const record of run.requests) this.foldRequest(record);
			this.foldRun(run);
		}
	}

	foldRequest(record: RequestRecord): void {
		this.last = record;
		if (record.outcome !== "settled") return;
		const key = modelKey(record.provider, record.model);
		let model = this.models.get(key);
		if (!model) {
			model = { settled: 0, recent: [], speeds: [], delays: [], view: { average: {} } };
			this.models.set(key, model);
		}
		const marked = record.rateBasis === "sustained";
		if (marked) model.settled++;
		const rate = marked && !record.burst ? record.tps : undefined;
		const speeds = distribution(model.speeds, rate);
		const delays = distribution(model.delays, record.ttftMs);
		const { settled } = model,
			rated = model.speeds.length;
		model.view = {
			...model.view,
			average: { ...model.view.average },
			stats: {
				settled,
				rated,
				...(settled ? { coverage: rated / settled } : {}),
				...(speeds ? { tps: speeds } : {}),
				...(delays ? { ttftMs: delays } : {}),
			},
		};
		addSample(model, "ttftMs", record.ttftMs);
		if (marked) {
			if (rate !== undefined) {
				addSample(model, "tps", rate);
				updateTypicalSpeed(model, record, rate);
			} else addSample(model, "burstTps", record.throughputTps);
		}
		// These nested values are shared across ticks and event-bus subscribers.
		Object.freeze(model.view.average);
		Object.freeze(model.view.stats);
	}

	foldRun(run: RunRecord): void {
		if (!this.totals) {
			this.totals = {
				runs: 0,
				elapsedMs: 0,
				requests: 0,
				inputTokens: 0,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				visibleOutputTokens: 0,
				thinkingTokens: 0,
				lastAborted: false,
			};
		}
		const t = this.totals;
		t.runs++;
		t.elapsedMs += run.elapsedMs;
		t.requests += run.requests.length;
		t.lastAborted = run.aborted;
		for (const record of run.requests) {
			t.inputTokens += record.inputTokens;
			t.cacheReadTokens += record.cacheReadTokens;
			t.cacheWriteTokens += record.cacheWriteTokens;
			t.visibleOutputTokens += visibleOutput(record);
			t.thinkingTokens += record.thinkingTokens ?? 0;
			if (record.cost !== undefined) t.cost = (t.cost ?? 0) + record.cost;
		}
	}

	summaryOf(provider: string, model: string): ModelSummary {
		const view = this.models.get(modelKey(provider, model))?.view;
		return view ?? { average: {} };
	}

	currentSummary(selected: ModelRef | undefined): ModelSummary {
		const last = this.last;
		if (!last) return selected ? this.summaryOf(selected.provider, selected.model) : { average: {} };
		const underProvider = last.requested?.provider ?? last.provider;
		const underModel = last.requested?.model ?? last.model;
		if (selected && (underProvider !== selected.provider || underModel !== selected.model)) {
			return this.summaryOf(selected.provider, selected.model);
		}
		return this.summaryOf(last.provider, last.model);
	}

	sessionSnapshot(): SessionTotals | undefined {
		return this.totals ? { ...this.totals } : undefined;
	}
}

/** Tracks the active agent run from the first `agent_start` after settling to `agent_settled`. */
export class RunTracker {
	private run: { startAt: number; startedAt: number; requests: RequestRecord[]; outputTokens: number } | undefined;

	get requestCount(): number {
		return this.run?.requests.length ?? 0;
	}

	start(wallTime: number): boolean {
		if (this.run) return false;
		this.run = { startAt: performance.now(), startedAt: wallTime, requests: [], outputTokens: 0 };
		return true;
	}

	add(record: RequestRecord): void {
		if (!this.run) return;
		this.run.requests.push(record);
		this.run.outputTokens += visibleOutput(record);
	}

	snapshot(): Omit<WorkingSnapshot, "average"> | undefined {
		const run = this.run;
		if (!run) return undefined;
		return {
			phase: "working",
			elapsedMs: performance.now() - run.startAt,
			requests: run.requests.length,
			outputTokens: run.outputTokens,
		};
	}

	settle(aborted: boolean): RunRecord | undefined {
		const run = this.run;
		this.run = undefined;
		if (!run || run.requests.length === 0) return undefined;
		return {
			version: TELEMETRY_VERSION,
			startedAt: run.startedAt,
			elapsedMs: Math.round(performance.now() - run.startAt),
			aborted,
			requests: run.requests,
		};
	}

	discard(): void {
		this.run = undefined;
	}
}
