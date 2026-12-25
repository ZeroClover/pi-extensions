import { expect, it } from "vitest";
import { lastIdle } from "./fixtures.ts";
import { answer, type Chunk, replay, series, words } from "./replay.ts";

// request-measurement: No arriving estimate, burst detection and active recovery.
it("keeps sparse whitespace unrated and omits a fully deducted active numerator", async () => {
	const r = await replay();
	const spaces = await r.one(
		answer(
			[
				[100, " "],
				[500, " "],
				[900, " "],
			],
			80,
		),
	);
	expect(spaces).toMatchObject({ generationMs: 0, generatedTokens: 0, burst: false });
	expect(spaces.throughputTps).toBeCloseTo(80 / 0.9);
	const rec = await r.one({
		blocks: [
			{ kind: "thinking", chunks: series(2, 100, 2000) },
			{
				kind: "text",
				chunks: [
					[2100, " "],
					[2700, " "],
					[2737, " "],
					[2940, words(13)],
				],
			},
		],
		output: 13,
	});
	expect(rec.tps).toBeCloseTo(13 / 2.84);
	expect(rec.activeTps).toBeUndefined();
});
// request-measurement: live evidence uses the observed span, never ticker age or window speed.
it("suppresses a provisional rate burst until delivery recovers, not merely until time passes", async () => {
	const r = await replay();
	for (const size of [250, 300]) {
		const rec = await r.one({ ...answer(series(5, 100, 25, size)), checkpoints: [200, 250], end: 400 });
		if (size === 250) {
			expect(rec.tps).toBe(10000);
			expect(r.checkpoints.at(-2)).toMatchObject({ liveTps: 10000 });
		} else {
			expect(rec.burstReason).toBe("rate");
			for (const s of r.checkpoints.slice(-2)) expect(s).not.toHaveProperty("liveTps");
		}
	}
	const recovered = await r.one({
		...answer([...series(5, 100, 25, 300), [400, words(60)]]),
		checkpoints: [250, 400],
		end: 500,
	});
	expect(r.checkpoints.at(-2)).not.toHaveProperty("liveTps");
	expect(r.checkpoints.at(-1)).toMatchObject({ liveTps: 4200 });
	expect(recovered.tps).toBe(4200);
	const thought = await r.one({
		blocks: [{ kind: "thinking", chunks: series(5, 100, 25, 300), end: 500 }],
		output: 1500,
		reasoning: 1500,
		checkpoints: [200, 400],
	});
	expect(thought.burstReason).toBe("rate");
	for (const s of r.checkpoints.slice(-2)) expect(s).not.toHaveProperty("liveTps");
});

// request-measurement: point arrivals at the origin and time without any measured tokens.
it("excludes just the opening batch even when the phase changes at the same instant", async () => {
	const r = await replay();
	const rec = await r.one({
		blocks: [
			{ kind: "text", chunks: series(1, 100, 0) },
			{ kind: "thinking", start: 100, end: 100, chunks: [] },
			{ kind: "text", chunks: [[100, words(100)], ...series(4, 120, 20, 10)] },
		],
		output: 141,
		checkpoints: [180],
		end: 200,
	});
	expect(rec.tps).toBe(1750);
	expect(r.checkpoints.at(-1)).toMatchObject({ liveTps: 1750 });
	const spaces = await r.one({
		...answer(
			[
				[100, words(1)],
				[350, " "],
				[600, " "],
				[850, " "],
				[1100, " "],
			],
			1,
		),
		checkpoints: [1100],
		end: 1200,
	});
	expect(spaces.tps).toBeUndefined();
	expect(r.checkpoints.at(-1)).not.toHaveProperty("liveTps");
});

// request-measurement: evidence gates, extreme rates, fallback and first-batch attribution.
it("separates timing, burst and fallback boundaries even on very short replies", async () => {
	const r = await replay();
	for (const [n, span, size, reason, tps] of [
		[5, 50, 8, undefined, 640],
		[5, 49, 10, undefined, undefined],
		[5, 50, 7, undefined, undefined],
		[5, 1000, 1, undefined, 4],
		[4, 48, 20, "few-batches", undefined],
		[4, 51, 20, undefined, undefined],
		[5, 40, 110, "rate", undefined],
		[5, 50, 125, undefined, 10000],
		[5, 50, 126, "rate", undefined],
	] as const) {
		const rec = await r.one(answer(series(n, 950, span / (n - 1), size)));
		expect(rec.burstReason).toBe(reason);
		expect(rec.tps).toBe(tps);
		expect(rec.generationMs).toBe(span);
		expect(rec.throughputTps !== undefined).toBe(n * size >= 50 && tps === undefined);
	}
	for (const output of [49, 50])
		for (const chunks of [[], series(1, 1000, 0, output)]) {
			const rec = await r.one({ ...answer(chunks, output), end: 1200 });
			expect(rec.burst).toBe(output === 50);
			expect(rec.throughputTps !== undefined).toBe(output === 50);
			expect(rec.tps).toBeUndefined();
			expect(rec.endToEndTps).toBeCloseTo(output / 1.2);
			expect(rec.generationMs).toBe(0);
		}
	expect(lastIdle(r.pi)?.stats).toMatchObject({ rated: 3, settled: 13 });
});

// request-measurement: Live output TPS and sustained settlement, no cluster veto.
it("weights time rather than instantaneous peaks and leaves trailing protocol latency outside generation", async () => {
	const r = await replay();
	for (const first of [100, 950, 2700, 3000, 10000])
		for (const fastFirst of [false, true]) {
			const fast = series(125, first + (fastFirst ? 0 : 2000) + 2, 2, 4),
				slow = series(400, first + (fastFirst ? 250 : 0) + 5, 5);
			const rec = await r.one({
				...answer([...series(1, first, 0), ...(fastFirst ? [...fast, ...slow] : [...slow, ...fast])]),
				end: first + 8250,
				checkpoints: [first + 2250, first + 7250],
			});
			expect(rec).toMatchObject({ ttftMs: first, tps: 400, generationMs: 2250, generatedTokens: 900, burst: false });
			expect(rec.endToEndTps).toBeCloseTo(901000 / (first + 8250));
			expect(r.checkpoints.slice(-2)).toMatchObject([{ liveTps: 400 }, { liveTps: 0 }]);
		}
	for (const rate of [50, 200, 1000, 1500, 2000]) {
		const step = 3000 / rate;
		const measured = await r.one(answer(series(101, 100, step, 3)));
		expect(measured.tps).toBe(rate);
		expect(measured.generatedTokens).toBe(300);
	}
	const peak = await r.one(answer([...series(76, 100, 10), ...series(45, 852, 2, 4), ...series(75, 950, 10)]));
	expect(peak.tps).toBeCloseTo(330 / 1.59);
	expect(peak.burst).toBe(false);
});

// request-measurement: silence and proportional clipping across recovery.
it("counts silence and clips the crossing batch instead of resetting after recovery", async () => {
	const r = await replay();
	const rec = await r.one({
		...answer([...series(31, 100, 100, 6), [5100, words(150)], ...series(10, 5200, 100, 6)]),
		checkpoints: [3100, 5099, 5100, 6100, 9200, 11100],
		end: 11500,
	});
	for (const [i, rate] of [60, 180 / 4.999, 66, 66, (150 * 0.45 + 60) / 5, 0].entries())
		expect(r.checkpoints[i]).toMatchObject({ liveTps: expect.closeTo(rate, 5) });
	expect(rec).toMatchObject({ stallMs: 2000, stallCount: 1, tps: 65, activeTps: 60, stallRatio: 1 / 3 });
});

// request-measurement: Adaptive active filter and independent stall thresholds.
it("keeps the primary rate continuous across 500 ms and filters only the active diagnostic", async () => {
	const r = await replay();
	for (const gap of [490, 510]) {
		const rec = await r.one(
			answer([...series(101, 100, 10, 10), [1100 + gap, words(10)], ...series(100, 1110 + gap, 10, 10)]),
		);
		expect(rec.tps).toBeCloseTo(2010000 / (2000 + gap));
		expect(rec.stallCount).toBe(Number(gap >= 500));
		expect(rec.activeTps).toBeCloseTo(gap === 490 ? 1710 / 2.19 : 1000);
	}
	for (const n of [12, 13]) {
		const rec = await r.one(answer(series(n + 1, 100, 100, 10)));
		expect(rec.tps).toBe(100);
		expect(rec.activeTps).toBe(n === 12 ? undefined : 100);
	}
	const startup = await r.one(answer([...series(1, 100, 0), ...series(200, 105, 5, 2), ...series(100, 1150, 50, 3)]));
	expect(startup.tps).toBeCloseTo(700 / 6);
	expect(startup.activeTps).toBeCloseTo(60);
	const paused = await r.one(
		answer([...series(1, 100, 0), ...series(100, 110, 10, 15), [2600, words(1)], ...series(100, 2610, 10, 15)]),
	);
	expect(paused.tps).toBeCloseTo(3001 / 3.5);
	expect(paused.activeTps).toBeCloseTo(1500);
	const repeated: Chunk[] = [...series(21, 100, 100, 10)];
	for (const start of [3100, 6100]) repeated.push(...series(10, start, 100, 40), ...series(11, start + 1000, 100, 10));
	const recovered = await r.one(answer(repeated));
	expect(recovered).toMatchObject({ stallCount: 2, stallMs: 2000, tps: 1220 / 8 });
	expect(recovered.activeTps).toBeCloseTo(100);
	const stalled = await r.one(answer(series(10, 100, 600, 30)));
	expect(stalled).toMatchObject({ stallCount: 1, stallRatio: 1, tps: 50, burst: false });
	expect(stalled.activeTps).toBeUndefined();
	expect(stalled.throughputTps).toBeUndefined();
	const sparse = await r.one({ ...answer(series(30, 3600, 600, 40)), end: 21000 });
	expect(sparse).toMatchObject({ generatedTokens: 1160, generationMs: 17400, stallRatio: 1 });
	expect(sparse.tps).toBeCloseTo(1160 / 17.4);
	expect(sparse.endToEndTps).toBeCloseTo(1200 / 21);
});
