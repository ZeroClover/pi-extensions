import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { estimateTokenCount } from "tokenx";
import { expect, it } from "vitest";
import { newestOutputRatio } from "./fixtures.ts";
import { answer, type Chunk, replay, series, words } from "./replay.ts";

const key = "replay/coder";
// token-estimation: Separate general calibration by content.
it("reweights the entire open window, then freezes at 64 scalars regardless of cuts", async () => {
	const r = await replay({ calibration: true });
	for (const [prefix, factor] of [
		["", 1.5],
		["汉".repeat(32), 2],
		["===", 4],
	] as const) {
		const chunks: Chunk[] = [[10, prefix + words(10)], ...series(9, 110, 100, 10)];
		const raw = estimateTokenCount(prefix + words(100));
		await r.one({ ...answer(chunks, raw * (factor === 4 ? 10 : factor)), checkpoints: [910], end: 920 });
		expect(r.checkpoints.at(-1)).toMatchObject({ outputTokens: raw });
	}
	await r.reopen();
	for (const [prefix, factor] of [
		["abc汉", 2],
		["abc한", 2],
		["abcア", 2],
		["abc😀汉", 1.5],
		["汉汉===", 4],
		["```py", 4],
		["😀".repeat(48) + "汉".repeat(16) + "===", 2],
	] as const) {
		for (const parts of [[prefix], prefix.split("")]) {
			const rec = await r.one(
				answer(
					parts.map((s, i) => [10 + i, s]),
					0,
				),
			);
			expect(rec.outputTokens, prefix).toBe(Math.round(estimateTokenCount(prefix) * factor));
		}
	}
	const mixed: Chunk[] = [...series(5, 100, 250, 1), [1350, "==="]];
	await r.one({ ...answer(mixed, 0), end: 1400, checkpoints: [1100, 1350] });
	const total = estimateTokenCount(words(5) + "===");
	expect(r.checkpoints.slice(-2)).toMatchObject([
		{ liveTps: 6, outputTokens: 7.5 },
		{ liveTps: ((total - 1) * 4) / 1.25, outputTokens: total * 4 },
	]);
	const [tool] = await r.prompt(
		"tool",
		{ blocks: [{ kind: "tool", name: "unavailable", args: {}, chunks: [[10, "{}"]] }], output: 0 },
		answer([[10, "ok"]], 0),
	);
	expect(tool?.outputTokens).toBe(4 * estimateTokenCount("{}"));
});
// token-estimation: Thinking calibration ratio per provider and model.
it("trains independent thought and visible slots under both identities, never for Codex", async () => {
	const r = await replay({ calibration: true });
	const raw = estimateTokenCount("中文".repeat(60));
	const trace = {
		responseModel: "invoice",
		blocks: [
			{ kind: "thinking" as const, chunks: [[20, "中文".repeat(60)]] as Chunk[] },
			{ kind: "text" as const, chunks: series(10, 100, 100, 10) },
		],
		output: 20000 + 200,
		reasoning: 20000,
	};
	await r.one(trace);
	await r.one({
		...answer(series(10, 100, 100, 10), 500),
		serving: { model: "coder", api: "openai-codex-responses" },
		end: 1100,
		checkpoints: [1000],
	});
	expect(r.checkpoints.at(-1)).toMatchObject({ outputTokens: 100 });
	for (const id of [key, "replay/invoice"]) {
		expect(await newestOutputRatio(r.pi.agentDir, id)).toMatchObject({ ratio: 2, samples: 1 });
		expect(await newestOutputRatio(r.pi.agentDir, id, "thinkingCjk")).toMatchObject({ ratio: 100, samples: 1 });
	}
	await r.one({ ...trace, output: 0, reasoning: 0, checkpoints: [1000], end: 1100 });
	expect(r.checkpoints.at(-1)).toMatchObject({ thinkingTokens: raw * 100, outputTokens: 200, liveTps: 100 });
	for (const usage of [{ reasoning: 0 }, {}]) await r.one({ blocks: trace.blocks, output: raw + 100, ...usage });
	expect(await newestOutputRatio(r.pi.agentDir, key)).toMatchObject({ ratio: expect.closeTo(1.49), samples: 3 });
});
// token-estimation: Calibration persists across sessions.
it("starts cold on v2 and retries pending writes once after storage recovers", async () => {
	const r = await replay({ calibration: true });
	const dir = join(r.pi.agentDir, "pi-tps-calibration");
	await mkdir(dir, { recursive: true });
	await writeFile(
		join(dir, "0000000001.json"),
		JSON.stringify({ version: 2, models: { [key]: { output: { ratio: 4, samples: 1, updatedAt: 1 } } } }),
	);
	await r.reopen();
	expect((await r.one(answer(series(10, 100, 100, 10), 0))).outputTokens).toBe(100);
	await rm(dir, { recursive: true });
	await writeFile(dir, "not a directory");
	await r.one(answer(series(10, 100, 100, 10), 200));
	expect(r.pi.ui.notices.some((n) => n.level === "warning")).toBe(true);
	await rm(dir);
	await r.one(answer(series(10, 100, 100, 10), 100));
	expect(await newestOutputRatio(r.pi.agentDir, key)).toMatchObject({ samples: 2, ratio: 1.7 });
	await writeFile(join(dir, "0000000003.json"), "{");
	await r.reopen();
	expect((await r.one(answer(series(10, 100, 100, 10), 0))).outputTokens).toBe(170);
});
