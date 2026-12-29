import { expect, it } from "vitest";
import { lastIdle, newestOutputRatio } from "./fixtures.ts";
import { answer, type Block, type Chunk, replay, series } from "./replay.ts";

const hidden: Block = { kind: "thinking", start: 100, end: 1200, chunks: [] };
const visible: Block = { kind: "text", chunks: series(31, 3000, 100, 10) };
// request-measurement: Timed reasoning evidence. Synthetic coding commentary, not provider transcripts.
it("times dense unlabelled reasoning, not a late single chunk or hidden block, and never counts TTFT twice", async () => {
	const r = await replay();
	const sparse: Block = { kind: "thinking", chunks: [[2700, "Checking cache keys."]], end: 3000 };
	const cases: [Block[], number][] = [
		[[], 3000],
		[[hidden], 3000],
		[[sparse], 2700],
		[[{ ...sparse, start: 2500 }], 2500],
	];
	for (const [blocks, ttftMs] of cases) {
		const rec = await r.one({ blocks: [...blocks, visible], output: 1210, reasoning: 900 });
		expect(rec).toMatchObject({
			ttftMs,
			ttftTextMs: 3000,
			tps: 100,
			generatedTokens: 300,
			generationMs: 3000,
			outputTokens: 1210,
			reasoningTokens: 900,
		});
	}
	const early = await r.one({ blocks: [{ ...sparse, start: 100 }, visible], output: 1210, reasoning: 900 });
	expect(early.tps).toBeCloseTo(1210 / 5.9);
	expect(early.ttftMs).toBe(100);
	for (const [n, delta] of [
		[100, " The file path changes here; inspect the call next."],
		[20, " Reviewing the edit and checking the cached result."],
		[10, " Checking types and cache keys before testing."],
	] as const) {
		const chunks: Chunk[] = Array.from({ length: n }, (_, i) => [100 + i * 10, delta]);
		const thought: Block = { kind: "thinking", chunks };
		const rec = await r.one({ blocks: [thought, visible], output: 1210, reasoning: 900 });
		expect(rec.tps).toBeCloseTo(1210 / 5.9);
		expect(rec.generatedTokens).toBe(1210);
	}
	const dense: Block = { kind: "thinking", chunks: series(21, 1400, 10, 3) };
	const late = await r.one({ blocks: [hidden, dense, visible], output: 1210, reasoning: 0 });
	expect(late).toMatchObject({ thinking: "streamed", ttftMs: 1400, tps: 100 });
	const drain = await r.one({
		blocks: [
			{ kind: "thinking", chunks: series(7001, 100, 0.15).map<Chunk>(([t, s]) => [Math.round(t * 1024) / 1024, s]) },
			visible,
		],
		output: 7311,
		reasoning: 7001,
	});
	expect(drain.tps).toBe(100);
	const interrupted = await r.one({
		blocks: [
			{ kind: "text", chunks: series(11, 100, 10, 10) },
			{ kind: "thinking", start: 250, chunks: series(11, 300, 100, 20), end: 1350 },
			{ kind: "text", chunks: series(11, 1400, 10, 10) },
		],
		output: 440,
		reasoning: 220,
		checkpoints: [260, 1200],
	});
	expect(interrupted).toMatchObject({ generationMs: 1400, generatedTokens: 210, tps: 150, stallMs: 0 });
	expect(r.checkpoints.at(-2)).not.toHaveProperty("liveTps");
	expect(r.checkpoints.at(-1)).toMatchObject({ liveTps: expect.closeTo(100 / 1.1) });
	const missing = await r.one({ ...answer(series(51, 500, 20, 2)), output: 0 });
	expect(missing).toMatchObject({ estimated: true, outputTokens: 102, tps: 100 });
});

// request-measurement: leading streamed thought can support a small atomic tool call.
it("uses the last thought delta, not block closure, for evidence and calibrates sparse unlabelled thought separately", async () => {
	const r = await replay({ calibration: true });
	const args = { command: "printf ok" };
	const tool: Block = { kind: "tool", name: "bash", args, chunks: [[700, JSON.stringify(args)]] };
	const [record] = await r.prompt(
		"Verify the edit",
		{
			blocks: [{ kind: "thinking", chunks: series(21, 100, 20, 4) }, tool],
			output: 684,
			reasoning: 672,
			checkpoints: [500],
		},
		answer(series(1, 100, 0, 5)),
	);
	expect(record).toMatchObject({ tps: 1140, generationMs: 600, burst: false });
	expect(record?.activeTps).toBeUndefined();
	expect(r.checkpoints[0]).toMatchObject({ liveTps: 210 });
	const sparse: Block = { kind: "thinking", start: 100, end: 6000, chunks: series(4, 1100, 1000, 20) };
	const measured = await r.one({
		blocks: [sparse],
		output: 640,
		reasoning: 640,
		end: 6000,
		checkpoints: [1099, 1100, 4100],
	});
	expect(r.checkpoints[1]).not.toHaveProperty("liveTps");
	expect(r.checkpoints.slice(-2)).toMatchObject([{ liveTps: 160 }, { liveTps: 160 }]);
	expect(measured).toMatchObject({ generationMs: 4000, tps: 160, thinkingMs: 5900 });
	const [flush] = await r.prompt(
		"Retry",
		{ blocks: [{ kind: "thinking", chunks: series(80, 100, 0), end: 500 }, tool], output: 684, reasoning: 672 },
		answer(series(1, 100, 0, 5)),
	);
	expect(flush?.tps).toBeUndefined();
});

// request-measurement: Timed reasoning evidence before an atomic tool call.
it("does not use a hidden prefix or a long queued thought to rate an atomic tool", async () => {
	const r = await replay();
	const args = { command: "printf ok" };
	const tool: Block = { kind: "tool", name: "bash", args, chunks: [[2000, JSON.stringify(args)]] };
	const drain: Block = {
		kind: "thinking",
		chunks: series(7001, 100, 0.15).map<Chunk>(([t, s]) => [Math.round(t * 1024) / 1024, s]),
	};
	const [first, second] = await r.prompt(
		"Check twice",
		{ blocks: [hidden, { kind: "thinking", chunks: series(200, 1400, 1, 2) }, tool], output: 2060, reasoning: 2000 },
		{ blocks: [drain, tool], output: 7021, reasoning: 7001 },
		answer(series(1, 100, 0, 2)),
	);
	expect(first?.endToEndTps).toBe(1030);
	expect(second?.endToEndTps).toBe(3510.5);
	expect(first?.tps).toBeUndefined();
	expect(second?.tps).toBeUndefined();
	expect(lastIdle(r.pi)?.stats?.rated).toBe(0);
});

// request-measurement: Live output TPS over a sliding window, estimator correction at the end.
it("keeps a thinking correction out of the cumulative live burst guard", async () => {
	const r = await replay({ calibration: true });
	await r.one({ blocks: [{ kind: "thinking", chunks: series(10, 100, 100, 10) }], output: 1000, reasoning: 1000 });
	const chunks: Chunk[] = [...series(4, 100, 20, 24), [180, " 12345678901234567890"], [200, "n"]];
	const rec = await r.one({
		blocks: [{ kind: "thinking", chunks }],
		output: 990,
		reasoning: 990,
		end: 400,
		checkpoints: [200, 300],
	});
	// The last update corrects seven tokens to three, but it cannot undo an observed arrival.
	expect(rec.tps).toBe(9900);
	for (const s of r.checkpoints) {
		expect(s).toMatchObject({ thinkingTokens: 990 });
		expect(s).not.toHaveProperty("liveTps");
	}
});

// token-estimation: hidden thought cannot seed or compound a bad visible ratio.
it.each([false, true])("isolates unlabelled hidden usage across reopen (prior bias: %s)", async (biased) => {
	const r = await replay({ calibration: true });
	if (biased) await r.one(answer(series(31, 100, 100, 10), 1240));
	for (let i = 0; i < 3; i++) {
		if (i === 2) await r.reopen();
		const rec = await r.one({
			blocks: [hidden, { kind: "text", chunks: [...series(29, 3000, 100, 10), ...series(1, 6000, 0, 10)] }],
			output: 1200,
			...(i === 1 ? { reasoning: 0 } : {}),
			checkpoints: [6000],
			end: 6010,
		});
		expect(rec.tps).toBeCloseTo(290 / 3);
		expect(rec.outputTokens).toBe(1200);
		expect(rec.thinkingTokens).toBeUndefined();
		expect(r.checkpoints.at(-1)).toMatchObject({ liveTps: expect.closeTo(290 / 3) });
	}
	expect(lastIdle(r.pi)?.session?.visibleOutputTokens).toBe(3600 + (biased ? 1240 : 0));
	const clean = await r.one(answer(series(31, 100, 100, 10)));
	expect(clean.tps).toBe(100);
	await r.reopen();
	expect(await newestOutputRatio(r.pi.agentDir, "replay/coder")).toMatchObject({
		samples: biased ? 2 : 1,
		ratio: expect.closeTo(biased ? 3.1 : 1),
	});
});

// request-measurement: inclusive active diagnostic deducts only recovery, with raw or reported shares.
it("deducts recovery once including the span of the resume batch", async () => {
	const r = await replay();
	const thought: Block = { kind: "thinking", chunks: series(11, 100, 100, 10) };
	const chunks: Chunk[] = [...series(11, 1200, 100, 10), ...series(2, 3200, 0.5, 50), ...series(10, 3300.5, 100, 10)];
	for (const split of [true, false]) {
		const rec = await r.one({
			blocks: [thought, { kind: "text", chunks }],
			output: 730,
			...(split ? { reasoning: 110 } : {}),
		});
		expect(rec.tps).toBeCloseTo(730 / 4.1005);
		expect(rec.activeTps).toBeCloseTo((730 - (split ? 260 : 130)) / 2.8);
		expect(rec.stallMs).toBe(1000);
	}
});
