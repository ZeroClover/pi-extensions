import { expect, it } from "vitest";
import { lastIdle, requestSnapshot } from "./fixtures.ts";
import { answer, type Chunk, replay, series, words } from "./replay.ts";

// request-measurement: bounded batches and matched visible intervals.
it("delivers literal thought, overlapping arrivals and fragmented JSON through Pi before the next request", async () => {
	const r = await replay();
	const args = { command: 'printf "hello 世界"' };
	const json = JSON.stringify(args);
	const thought = "Check the escaped path before editing.";
	const [call, reply] = await r.prompt(
		"Inspect quoting",
		{
			blocks: [
				{ kind: "thinking", chunks: [[100, thought]] },
				{
					kind: "tool",
					name: "bash",
					args,
					chunks: [1000, 1000.5, 1001, 1001, 1001].map((at, i) => [
						at,
						json.slice(i * 5, i === 4 ? undefined : i * 5 + 5),
					]),
				},
			],
			output: 27,
		},
		answer(series(228, 100, 0.5)),
	);
	expect(call).toMatchObject({ ttftMs: 100, ttftTextMs: 1000, deltaCount: 6, elapsedMs: 1001 });
	expect(r.pi.toolResults()).toEqual(["hello 世界"]);
	expect(r.requests[1]?.messages.slice(-3)).toMatchObject([
		{ role: "user", content: expect.anything() },
		{ role: "assistant", content: [{ thinking: thought }, { arguments: args }] },
		{ role: "toolResult", content: [{ text: "hello 世界" }] },
	]);
	expect(JSON.stringify(r.requests[0]?.messages)).toContain("Inspect quoting");
	expect(reply).toMatchObject({ generationMs: 113, generatedTokens: 226, tps: 2000, ttftMs: 100, burst: false });
});

// request-measurement: Sustained delivery, anchored batches, burst guard.
it("rates the 72 screenshot-sized traces independent of first-token delay and payload grouping", async () => {
	const r = await replay();
	for (const n of [228, 289, 317, 435, 526, 571, 593, 622, 745, 831, 1300, 1700])
		for (const ttft of [100, 1400, 3000])
			for (const size of [1, 8]) {
				const chunks: Chunk[] = [];
				for (let i = 0; i < n; i += size) {
					const count = Math.min(size, n - i);
					chunks.push([ttft + (i + count - size) / 2, words(count)]);
				}
				const record = await r.one(answer(chunks));
				const timed = n - Math.max(size, 2);
				expect(record).toMatchObject({
					outputTokens: n,
					ttftMs: ttft,
					ttftTextMs: ttft,
					generatedTokens: timed,
					generationMs: timed / 2,
					deltaCount: chunks.length,
					burst: false,
					tps: 2000,
				});
				expect(record.throughputTps).toBeUndefined();
			}
	expect(lastIdle(r.pi)).toMatchObject({ average: { tps: 2000 }, stats: { rated: 72, settled: 72, coverage: 1 } });
});

// request-measurement: Anchored batch endpoints.
it("keeps the tail when switching from four tokens every 2 ms to one every 0.5 ms", async () => {
	const r = await replay();
	const record = await r.one(answer([...series(750, 100, 2, 4), ...series(2000, 1598.5, 0.5)]));
	expect(record).toMatchObject({ generationMs: 2498, generatedTokens: 4996, tps: 2000 });
});

// request-measurement: separated evidence; synchronous queue drains are not decode samples.
it("rejects queued flushes even with isolated scheduler yields and keeps truly fast arrivals", async () => {
	const r = await replay();
	for (const step of [0, 0.005, 0.06, 0.15, 0.5])
		for (const n of [200, 900, 2000]) {
			const trace = series(n, 100, step).map<Chunk>(([at, s]) => [Math.round(at * 1024) / 1024, s]);
			const record = await r.one(answer(trace));
			if (step === 0.5) expect(record.tps).toBe(2000);
			else {
				expect(record.tps).toBeUndefined();
				expect(record.throughputTps).toBeGreaterThan(0);
			}
		}
	const jitter = series(900, 100, 0.15).map<Chunk>(([t, s], i) => [
		Math.round((t + Math.floor(i / 200) * 0.15) * 1024) / 1024,
		s,
	]);
	const queued = await r.one(answer(jitter));
	expect(queued.tps).toBeUndefined();
	expect(queued.burst).toBe(false);
	expect(requestSnapshot(r.pi)).toMatchObject({ stats: { rated: 3, settled: 16 } });
});
