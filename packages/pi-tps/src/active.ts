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
/** Output arrivals after a backlog window opened, by `BACKLOG_STEP_MS`. */
interface BacklogBins {
	tokens: Float64Array;
	ms: Float64Array;
}

interface BacklogWindow {
	at: number;
	reference: number | undefined;
	bins: BacklogBins;
	afterStall: boolean;
	laterTokens: number;
	laterMs: number;
}
interface Interval {
	from: number;
	to: number;
	tokens: number;
}
/** Spreads an interval's tokens and time over the bins; false when it ends after them. */
function addToBins(bins: BacklogBins, at: number, interval: Interval): boolean {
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

/** Settlement-only 0.4 pace filter. Consume finalized visible batches, never live snapshots. */
export class ActiveFilter {
	private window: BacklogWindow | undefined;
	tokens = 0;
	ms = 0;
	recoveryTokens = 0;
	recoveryMs = 0;

	add(batch: Interval & { start: number; opening: boolean; recovery: boolean }): void {
		if (batch.opening || batch.recovery) {
			this.finish();
			this.window = {
				at: batch.to,
				reference: this.ms >= BACKLOG_REFERENCE_MS ? this.tokens / this.ms : undefined,
				bins: { tokens: new Float64Array(BACKLOG_BINS), ms: new Float64Array(BACKLOG_BINS) },
				afterStall: batch.recovery,
				laterTokens: 0,
				laterMs: 0,
			};
			if (batch.recovery) {
				this.recoveryTokens += batch.tokens;
				this.recoveryMs += batch.to - batch.start;
			}
			return;
		}
		const w = this.window;
		if (w && !addToBins(w.bins, w.at, batch)) {
			w.laterTokens += batch.tokens;
			w.laterMs += batch.to - batch.from;
		}
	}
	finish(): void {
		const w = this.window;
		if (!w) return;
		this.window = undefined;
		const steps = backlogSteps(w.bins, w.reference);
		this.tokens += sumSteps(w.bins.tokens, steps, BACKLOG_BINS) + w.laterTokens;
		this.ms += sumSteps(w.bins.ms, steps, BACKLOG_BINS) + w.laterMs;
		if (w.afterStall) {
			this.recoveryTokens += sumSteps(w.bins.tokens, 0, steps);
			this.recoveryMs += sumSteps(w.bins.ms, 0, steps);
		}
	}
}
