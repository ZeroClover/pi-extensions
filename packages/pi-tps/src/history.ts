import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
	type Averages,
	type ModelRef,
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
interface ModelStats {
	tps?: Smoothed;
	burstTps?: Smoothed;
	ttftMs?: Smoothed;
	view: Averages;
}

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
	stats.view[metric] = next.value;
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
		// A request without a generation rate, burst or not, contributes its throughput instead.
		const metric = record.tps === undefined ? "burstTps" : "tps";
		const rate = record.tps ?? record.throughputTps;
		const hasRate = rate !== undefined && rate > 0;
		const hasTtft = record.ttftMs !== undefined && record.ttftMs > 0;
		if (!hasRate && !hasTtft) return;
		const key = `${record.provider}/${record.model}`;
		let stats = this.models.get(key);
		if (!stats) {
			stats = { view: {} };
			this.models.set(key, stats);
		}
		if (hasRate) addSample(stats, metric, rate);
		if (hasTtft) addSample(stats, "ttftMs", record.ttftMs);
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

	averagesOf(provider: string, model: string): Averages {
		const view = this.models.get(`${provider}/${model}`)?.view;
		return view ? { ...view } : {};
	}

	currentAverages(selected: ModelRef | undefined): Averages {
		const last = this.last;
		if (!last) return selected ? this.averagesOf(selected.provider, selected.model) : {};
		const underProvider = last.requested?.provider ?? last.provider;
		const underModel = last.requested?.model ?? last.model;
		if (selected && (underProvider !== selected.provider || underModel !== selected.model)) {
			return this.averagesOf(selected.provider, selected.model);
		}
		return this.averagesOf(last.provider, last.model);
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
