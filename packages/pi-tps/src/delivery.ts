import { ActiveFilter } from "./active.ts";
import type { BurstReason } from "./telemetry.ts";

const WINDOW_MS = 5000;
const MAX_TPS = 10000;
export const FALLBACK_TOKENS = 50;

/** Cadence is evidence, not a filter: every arrival still contributes time and tokens. */
class Evidence {
	batches = 0;
	gaps = 0;
	separatedMs = 0;
	tokens = 0;
	gap(ms: number, explicitStart = false): void {
		if (ms < 0.25) return;
		this.separatedMs += ms;
		if (!explicitStart) this.gaps++;
	}
	qualifies(ms: number, tokens: number, thinking = false): boolean {
		if (ms < 50 || this.separatedMs * 2 < ms) return false;
		if (thinking && ms >= 1000) return true;
		return this.batches >= 5 && this.gaps >= 4 && (tokens >= 32 || ms >= 1000);
	}
}
interface Batch {
	phase: number;
	thinking: boolean;
	start: number;
	from: number;
	visibleFrom: number;
	to: number;
	tokens: number;
	opening: boolean;
	recovery: boolean;
}

/** One anchored batch per phase per millisecond at most. Only the live window retains arrivals. */
export class Delivery {
	private readonly visible = new Evidence();
	private readonly leading = new Evidence();
	private readonly intervals: Batch[] = [];
	private head = 0;
	private tail: Batch | undefined;
	private firstVisible: Batch | undefined;
	private lastVisible = 0;
	private inStall = false;
	private arrivedThinking = 0;
	private firstThought = 0;
	private lastThought = 0;
	private readonly active = new ActiveFilter();
	stallCount = 0;
	stallMs = 0;
	outputMs = 0;

	summary = false;
	get scope() {
		return this.inclusive ? ("inclusive" as const) : ("visible" as const);
	}
	get inclusive(): boolean {
		return !this.summary && this.leading.qualifies(this.lastThought - this.firstThought, this.leading.tokens, true);
	}

	add(now: number, tokens: number, phase: number, thinking: boolean, origin: number): void {
		const prev = this.tail;
		const same = prev?.phase === phase;
		const gap = prev ? now - prev.to : 0;
		const merge = same && now - prev.start < 1;
		const recovery = !thinking && same && gap >= 500;
		if (recovery) {
			this.stallMs += gap;
			if (!this.inStall) this.stallCount++;
		} else if (!thinking && same) this.outputMs += gap;
		this.inStall = recovery;
		// Phase 1 is the first thinking block. A previous empty block or visible output disqualifies it.
		if (thinking && phase === 1 && !this.visible.batches) {
			if (!same) {
				this.firstThought = origin;
				this.leading.gap(now - origin, true);
			} else this.leading.gap(gap);
			if (!merge) this.leading.batches++;
			this.leading.tokens += tokens;
			this.lastThought = now;
		}
		if (!merge) {
			if (prev && !prev.thinking) this.active.add(prev);
			const from = prev?.to ?? origin;
			const batch = {
				phase,
				thinking,
				start: now,
				from,
				visibleFrom: this.lastVisible,
				to: now,
				tokens,
				opening: !same,
				recovery,
			};
			this.tail = batch;
			this.intervals.push(batch);
			if (!thinking) {
				this.firstVisible ??= batch;
				this.visible.batches++;
			}
			const cutoff = now - WINDOW_MS;
			while ((this.intervals[this.head]?.to ?? now) <= cutoff) this.head++;
			if (this.head >= 64) {
				this.intervals.splice(0, this.head);
				this.head = 0;
			}
		} else {
			prev.tokens += tokens;
			prev.to = now;
		}
		if (thinking) {
			this.arrivedThinking += tokens;
			return;
		}
		this.visible.tokens += tokens;
		if (this.visible.batches > 1) {
			// Consecutive visible arrivals bracket the same interval as the numerator,
			// even across intervening thought. Only within-phase gaps are stalls.
			this.visible.gap(now - this.lastVisible);
		}
		this.lastVisible = now;
	}

	/** Use observed endpoints for eligibility, even when the live ticker fires during silence. */
	private sample(output: number, visibleTokens: number, guard: boolean) {
		const { firstVisible, visible, tail, inclusive } = this;
		const visibleSpan = firstVisible ? this.lastVisible - firstVisible.to : 0;
		const generationMs = inclusive && tail ? tail.to - this.firstThought : visible.tokens > 0 ? visibleSpan : 0;
		const generatedTokens = inclusive
			? output
			: firstVisible && visible.tokens > 0
				? (visibleTokens * (visible.tokens - firstVisible.tokens)) / visible.tokens
				: 0;
		const rate = generationMs > 0 ? (generatedTokens * 1000) / generationMs : 0;
		let burstReason: BurstReason | undefined;
		if (guard && (inclusive || visibleTokens >= FALLBACK_TOKENS)) {
			if (!inclusive && (visible.gaps === 0 || (visible.batches < 5 && visibleSpan < 50))) burstReason = "few-batches";
			else if (rate > MAX_TPS) burstReason = "rate";
		}
		const eligible = inclusive || visible.qualifies(generationMs, generatedTokens);
		const tps = !burstReason && eligible && rate > 0 && Number.isFinite(rate) ? rate : undefined;
		return { generationMs, generatedTokens, tps, burstReason };
	}

	live(now: number, outFactor: number, thinkFactor: number, leadingOpen: boolean) {
		// Match the positive increments used by the window; estimator corrections only revise totals.
		const thinkingTokens = this.arrivedThinking * thinkFactor;
		const visibleTokens = this.visible.tokens * outFactor;
		const { tps, generatedTokens } = this.sample(visibleTokens + thinkingTokens, visibleTokens, true);
		if (tps === undefined) return undefined;
		const inclusive = this.inclusive;
		const origin = inclusive ? this.firstThought : (this.firstVisible?.to ?? now);
		const cumulativeTps = (generatedTokens * 1000) / (now - origin);
		if (leadingOpen || now - origin < WINDOW_MS) return { liveTps: cumulativeTps, cumulativeTps };
		const start = now - WINDOW_MS;
		let tokens = 0;
		for (let i = this.head; i < this.intervals.length; i++) {
			const batch = this.intervals[i];
			if (!batch || batch.to <= start) continue;
			if (!inclusive && (batch.thinking || batch === this.firstVisible)) continue;
			const from = inclusive ? batch.from : batch.visibleFrom;
			const share = from >= start ? 1 : (batch.to - start) / (batch.to - from);
			tokens += share * batch.tokens * (batch.thinking ? thinkFactor : outFactor);
		}
		return { liveTps: (tokens * 1000) / WINDOW_MS, cumulativeTps };
	}

	settle(
		output: number,
		visibleTokens: number,
		breakdown: number | undefined,
		estimateFactor: number,
		settled: boolean,
	) {
		const { tail, active, visible } = this;
		if (tail && !tail.thinking) active.add(tail);
		active.finish();
		const inclusive = this.inclusive;
		const sample = this.sample(output, visibleTokens, settled);
		let ms = active.ms;
		let tokens = visible.tokens > 0 ? (visibleTokens * active.tokens) / visible.tokens : 0;
		if (inclusive) {
			ms = sample.generationMs - this.stallMs - active.recoveryMs;
			const share = visible.tokens > 0 ? active.recoveryTokens / visible.tokens : 0;
			const removed =
				breakdown !== undefined
					? (output - breakdown) * share
					: Math.min(active.recoveryTokens * estimateFactor, output * share);
			// Intervals split across bins can leave round-off after a full deduction.
			tokens = output - removed > 1e-9 ? output - removed : 0;
		}
		const filtered = ms >= 1000 ? (tokens * 1000) / ms : 0;
		const activeTps = sample.tps !== undefined && filtered > 0 && Number.isFinite(filtered) ? filtered : undefined;
		return { ...sample, activeTps };
	}
}
