import { expect, it } from "vitest";
import { plainStatus } from "../../../tools/e2e/src/index.ts";
import { newestOutputRatio, persistedRuns, requestSnapshot, runRecords, snapshots } from "./fixtures.ts";
import { answer, type Block, replay, series, type Trace } from "./replay.ts";

const thought: Block = { kind: "thinking", start: 100, chunks: series(10, 200, 100, 10), end: 4100 };
const visible: Block = { kind: "text", chunks: series(11, 4200, 100, 10) };
const data = { type: "response.reasoning_summary_text.delta" };
const basic: Trace = { blocks: [thought, visible], output: 910, reasoning: 800 };
const detail = { type: "reasoning.summary", summary: "not for storage" };
const choice = (...details: unknown[]) => ({ delta: { reasoning_details: details } });
// request-measurement: Confirmed summaries are not timed reasoning.
it("matches early summary evidence to the serving route, clears it on retry and rejects unrelated details", async () => {
	const r = await replay({}, true);
	for (const signal of [
		data,
		{ type: "response.reasoning_summary_part.added" },
		{ type: "response.reasoning_summary_part.done" },
		{ choices: [choice(null, detail)] },
		{ choices: [choice({ ...detail, summary: " ", id: null, index: 0 })] },
	]) {
		const rec = await r.one({
			...basic,
			serving: { model: "physical" },
			raw: [{ data: signal }],
			checkpoints: [1200, 5200],
			end: 5300,
		});
		expect(rec).toMatchObject({
			rateScope: "visible",
			reasoningSummary: true,
			generatedTokens: 100,
			generationMs: 1000,
			tps: 100,
			outputTokens: 910,
			thinkingTokens: 800,
			ttftMs: 100,
			thinkingMs: 4000,
		});
		expect(rec.thinkingTps).toBeUndefined();
		expect(r.checkpoints.at(-2)).not.toHaveProperty("thinkingTokens");
		expect(r.checkpoints.at(-2)).not.toHaveProperty("liveTps");
		expect(r.checkpoints.at(-1)).toMatchObject({
			liveTps: 100,
			cumulativeTps: 100,
			rateScope: "visible",
			reasoningSummary: true,
		});
	}
	for (const raw of [
		[],
		[{ data, model: "other" }],
		[{ data: { type: "response.reasoning_text.delta" } }],
		[
			{
				data: {
					choices: [
						choice(
							{ ...detail, index: "one" },
							{ ...detail, id: {} },
							{ ...detail, format: 42 },
							{ type: "reasoning.text", text: "x" },
							{ ...detail, summary: "" },
							{ ...detail, summary: 1 },
							null,
						),
						choice(detail),
					],
				},
			},
		],
	]) {
		const rec = await r.one({ ...basic, raw });
		expect(rec.rateScope).toBe("inclusive");
		expect(rec.reasoningSummary).toBeUndefined();
	}
	const [retry] = await r.prompt("again", { ...basic, raw: [{ data }], error: "429 Too Many Requests" }, basic);
	expect(retry?.rateScope).toBe("inclusive");
});
// request-measurement: Confirmed summaries are not timed reasoning.
it("requires corroborated Claude 4/5 display mode, not just the Messages defaults", async () => {
	const r = await replay();
	const api = "anthropic-messages";
	const display = { type: "adaptive", display: "summarized" };
	for (const model of [
		"claude-opus-5-6",
		"anthropic/claude-sonnet-4-20250514",
		"claude-4-opus",
		"claude-fable-5-2",
		"anthropic/claude-mythos-5.1",
	]) {
		for (const type of ["adaptive", "enabled"])
			expect((await r.one({ ...basic, serving: { model, api }, display: { ...display, type } })).reasoningSummary).toBe(
				true,
			);
	}
	for (const model of [
		"claude-3-7-sonnet",
		"~anthropic/claude-opus-latest",
		"opaque",
		"MiniMax-M2",
		"deepseek-flash",
		"qwen3",
		"opencode-go/other",
	])
		expect(
			(await r.one({ ...basic, serving: { provider: "opencode-go", model, api }, display })).reasoningSummary,
		).toBeUndefined();
	const claude = { ...basic, serving: { model: "claude-opus-5-6", api } };
	for (const t of [
		claude,
		{ ...claude, display: { ...display, type: "disabled" } },
		{ ...claude, display: { ...display, display: "omitted" } },
		{ ...claude, display, blocks: [{ ...thought, chunks: [] }, visible] },
		{ ...basic, serving: { model: "claude-opus-5-6" }, display },
	])
		expect((await r.one(t)).reasoningSummary).toBeUndefined();
});
// request-measurement: Confirmed summaries are not timed reasoning.
it("revokes prior thought evidence, retains visible boundaries and trains only with positive breakdown", async () => {
	const r = await replay({ calibration: true });
	const labelled = { ...basic, raw: [{ at: 4600, data }], checkpoints: [1200, 5200], end: 5250 };
	await r.one({ ...labelled, output: 1020 });
	expect(r.checkpoints[0]).toMatchObject({ rateScope: "inclusive", thinkingTokens: 100 });
	expect(r.checkpoints[1]).toMatchObject({ rateScope: "visible", liveTps: 100 });
	for (const usage of [{}, { reasoning: 0 }]) {
		const record = await r.one({ blocks: basic.blocks, raw: [{ data }], output: 910, ...usage });
		expect(record).toMatchObject({ outputTokens: 910, outputTps: 110, tps: 100, generatedTokens: 100 });
		expect(record.thinkingTokens).toBeUndefined();
	}
	expect(await newestOutputRatio(r.pi.agentDir, "replay/coder")).toMatchObject({ samples: 1, ratio: 2 });
	expect(await newestOutputRatio(r.pi.agentDir, "replay/coder", "thinkingProse")).toBeUndefined();
	const noUsage = await r.one({
		blocks: [{ kind: "thinking", start: 1, chunks: [], end: 90 }, thought, visible],
		raw: [{ data }],
		output: 0,
	});
	expect(noUsage).toMatchObject({ outputTokens: 220, tps: 100, estimated: true });
	const split = await r.one({
		blocks: [
			thought,
			visible,
			{ kind: "thinking", chunks: series(4, 5300, 1000, 10) },
			{ kind: "text", end: 9300, chunks: [[9200, " word".repeat(40)]] },
		],
		output: 150,
		raw: [{ at: 9300, data }],
		end: 9400,
		checkpoints: [9350],
	});
	expect(split.generationMs).toBe(5000);
	expect(r.checkpoints.at(-1)).toMatchObject({
		liveTps: expect.closeTo((85 + 40) / 5),
		cumulativeTps: expect.closeTo(140 / 5.15),
	});
	const [tool] = await r.prompt(
		"tool",
		{
			blocks: [thought, { kind: "tool", name: "unavailable", args: {}, chunks: [[4200, "{}"]] }],
			output: 901,
			reasoning: 900,
			raw: [{ data }],
		},
		answer([[10, "ok"]], 1),
	);
	expect(tool?.tps).toBeUndefined();
});
// tps-readout: Compact summary indication.
// telemetry-history: Streaming rate context.
it("keeps the sole rolling field and reference, publishes while hidden and replays only settled data", async () => {
	const r = await replay();
	await r.one(basic);
	const trace = {
		...basic,
		raw: [{ data: { choices: [choice(detail)] } }],
		checkpoints: [4100, 5200],
		tickAt: [4100, 5200],
		end: 5300,
	};
	await r.one(trace);
	const lines = plainStatus(r.pi.ui, "pi-tps").filter((l) => l.includes("⠿Σ4.0s"));
	expect(lines.some((l) => l.includes("- (≈"))).toBe(true);
	expect(lines.some((l) => l.includes("100.0 (≈") && l.split(" TPS").length === 2)).toBe(true);
	await r.pi.prompt("/tps");
	const rec = await r.one({ ...trace, tickAt: [] });
	expect(r.checkpoints.at(-1)).toMatchObject({
		rateScope: "visible",
		reasoningSummary: true,
		liveTps: 100,
		cumulativeTps: 100,
	});
	expect(runRecords(r.pi).at(-1)?.requests[0]).toEqual(rec);
	expect(snapshots(r.pi).find((s) => s.phase === "waiting")).toMatchObject({ rateScope: "visible" });
	expect(requestSnapshot(r.pi)).not.toHaveProperty("cumulativeTps");
	await r.reopen();
	const json = JSON.stringify(persistedRuns(r.pi));
	expect(json).toContain('"reasoningSummary":true');
	expect(json).not.toMatch(/cumulativeTps|not for storage|liveTps/);
	expect(requestSnapshot(r.pi)?.average.tps).toBeCloseTo((910 / 5.1 + 200) / 3);
});
// request-measurement: Cumulative rate during delivery.
it("includes silence in cumulative speed without extending settlement or counting the opening batch", async () => {
	const r = await replay();
	const chunks = series(21, 100, 100, 10);
	const rec = await r.one({ ...answer(chunks), checkpoints: [150, 2100, 5100, 8100], end: 8300 });
	expect(r.checkpoints[0]).not.toHaveProperty("cumulativeTps");
	expect(r.checkpoints.slice(1)).toMatchObject([
		{ liveTps: 100, cumulativeTps: 100 },
		{ liveTps: 40, cumulativeTps: 40 },
		{ liveTps: 0, cumulativeTps: 25 },
	]);
	expect(rec.tps).toBe(100);
	await r.one({ ...answer([...chunks, [8100, " word".repeat(60)]]), checkpoints: [8100], end: 8200 });
	expect(r.checkpoints.at(-1)).toMatchObject({ liveTps: 10, cumulativeTps: 32.5 });
	await r.one({
		blocks: [visible, { kind: "thinking", start: 5300, end: 6000, chunks: [] }],
		output: 110,
		checkpoints: [5400],
	});
	await r.one({ ...answer([[100, " word".repeat(100)]], 100), end: 500, checkpoints: [300] });
	for (const snapshot of r.checkpoints.slice(-2)) expect(snapshot).not.toHaveProperty("cumulativeTps");
});
