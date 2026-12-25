import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { lastIdle, persistedRuns, runRecords, snapshots } from "./fixtures.ts";
import { type Chunk, replay, type Trace } from "./replay.ts";

// Provider token budgets are independent of JS string lengths. These are usage fixtures,
// not 100K tokens of padding: Pi still sends the real accumulated transcript to the adapter.
function response(
	text: string,
	output: number,
	ttft: number,
	tps: number,
	turn: number,
	name?: string,
	args?: JsonObject,
): Trace {
	const n = Math.min(100, output, text.length);
	const chunks: Chunk[] = [];
	let at = 0;
	for (let i = 0; i < n; i++) {
		// On verification, ten first attempts are lost, including adjacent segments. The
		// ordered 600 ms retransmission holds up the remaining JSON, not the next call.
		const lost = turn === 3 && [10, 11, 12, 32, 41, 53, 56, 74, 85, 97].includes(i);
		at = Math.max(at, ttft + Math.round((1000 * output * i) / (n * tps)) + (lost ? 600 : 0));
		chunks.push([at, text.slice(Math.floor((i * text.length) / n), Math.floor(((i + 1) * text.length) / n))]);
	}
	const total = 103000 + turn * 2500;
	const input = turn % 2 ? 480 : 1800;
	const cacheWrite = turn % 2 ? 150 : 500;
	return {
		blocks: [name && args ? { kind: "tool", name, args, chunks } : { kind: "text", chunks }],
		output,
		cacheWrite,
		cacheRead: total - input - cacheWrite,
		input,
	};
}
// request-measurement, telemetry-history: real coding run, tool boundaries, cache and branch totals.
it("reads, searches, patches and verifies a project, then reuses that context on a follow-up", async () => {
	const r = await replay();
	const path = "routes.mjs",
		file = join(r.pi.cwd, path);
	const before = "export const lookup = () => null;";
	const routes = Array.from({ length: 200 }, (_, i) => JSON.stringify([`/docs/${i}`, `页面 "${i}"`])).join(",\n");
	const after = `const pages = new Map([\n${routes}\n]);\nexport const lookup = path => pages.get(path) ?? null;`;
	const source = `// Generated route fixture\n${before}\n${"// reserved for generated routes\n".repeat(120)}`;
	await writeFile(file, source);
	const verify = `node --input-type=module -e 'import { lookup } from "./routes.mjs"; import assert from "node:assert/strict"; for(let i=0;i<200;i++){const key="/docs/"+i; assert.ok(lookup(key)); console.log("ok",key)} assert.equal(lookup("/api"),null)'`;
	const calls: [string, JsonObject, number, number, number][] = [
		["read", { path }, 9, 100, 50],
		["bash", { command: "grep -n lookup routes.mjs" }, 16, 2700, 200],
		["edit", { path, edits: [{ oldText: before, newText: after }] }, 3200, 950, 1500],
		["bash", { command: verify }, 228, 3000, 2000],
	];
	const traces = calls.map(([name, args, size, first, rate], i) =>
		response(JSON.stringify(args), size, first, rate, i, name, args),
	);
	const explanation =
		"I replaced the stub with a Map indexed by route. The test looked up all 200 generated paths and verified that an unknown route returns null. The existing export is unchanged.";
	traces.push(response(explanation, 42, 1400, 200, 4));
	const waits = [80, 600, 3000, 650];
	r.waits.push(...waits);
	const records = await r.prompt("Implement the route lookup and check every page.", ...traces);
	expect(records).toHaveLength(5);
	expect(r.requests).toHaveLength(5);
	const results = [
		source.trimEnd(),
		`2:${before}`,
		"Successfully replaced 1 block(s) in routes.mjs.",
		Array.from({ length: 200 }, (_, i) => `ok /docs/${i}`).join("\n"),
	];
	for (const [i, [, args]] of calls.entries()) {
		const [call, result] = r.requests[i + 1]?.messages.slice(-2) ?? [];
		expect(call).toMatchObject({ role: "assistant", content: [{ arguments: args }] });
		if (result?.role !== "toolResult" || result.content[0]?.type !== "text") throw Error("Expected a text tool result");
		expect(result.isError).toBe(false);
		expect(result.content[0].text.trimEnd()).toBe(results[i]);
	}
	expect(await readFile(file, "utf8")).toBe(source.replace(before, after));
	expect(r.tools.map((t) => (t.end ?? 0) - t.start)).toEqual(waits);
	expect(records.map((rec) => rec.ttftMs)).toEqual([100, 2700, 950, 3000, 1400]);
	expect(records.map((rec) => rec.stallCount)).toEqual([0, 0, 0, 1, 0]);
	expect(records[2]?.tps).toBeGreaterThan(1400);
	expect(records[3]?.generationMs).toBe(711);
	expect(records[3]?.tps).toBeLessThan(330);
	expect(records.map((rec) => rec.outputTokens)).toEqual([9, 16, 3200, 228, 42]);
	const elapsed = records.reduce((sum, rec) => sum + rec.elapsedMs, 0);
	expect(runRecords(r.pi)[0]?.elapsedMs).toBe(elapsed + 4330);
	expect(snapshots(r.pi).some((s) => s.phase === "working" && s.requests === 3 && s.stats?.settled === 3)).toBe(true);
	await r.prompt(
		"What happens on a miss?",
		response("The fallback is null. The verification also exercises /api as an unknown route.", 19, 10000, 1000, 5),
	);
	expect(JSON.stringify(r.requests[5]?.messages)).toContain(explanation);
	const runs = runRecords(r.pi);
	expect(persistedRuns(r.pi)).toEqual(runs);
	expect(JSON.stringify(runs)).not.toContain("routes.mjs");
	for (const rec of runs.flatMap((run) => run.requests)) {
		const hit = rec.cacheReadTokens / (rec.inputTokens + rec.cacheReadTokens + rec.cacheWriteTokens);
		expect(hit).toBeGreaterThan(0.9774);
		expect(hit).toBeLessThan(0.9946);
	}
	await r.reopen();
	expect(lastIdle(r.pi)?.session).toMatchObject({
		runs: 2,
		requests: 6,
		inputTokens: 6840,
		cacheReadTokens: 646710,
		cacheWriteTokens: 1950,
		visibleOutputTokens: 3514,
	});
});
