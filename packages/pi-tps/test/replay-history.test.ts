import { expect, it } from "vitest";
import { plainStatus } from "../../../tools/e2e/src/index.ts";
import { ENTRY_TYPE, lastIdle, persistedRuns, requestSnapshot, runRecords } from "./fixtures.ts";
import { answer, replay, series } from "./replay.ts";

// telemetry-history: v2 branch reconstruction, including pre-sustained rates and obsolete cluster flags.
it("retains historical billing and latency but never imports an old speed or fallback", async () => {
	const r = await replay();
	const seed = await r.one({ ...answer(series(1, 150, 0, 10)), cost: 0.5 });
	const run = runRecords(r.pi)[0];
	if (!run) throw Error("No recorded run");
	const old = {
		...seed,
		model: "legacy",
		generationMs: 5000,
		rateScope: undefined,
		rateBasis: undefined,
		ttftMs: 300,
		outputTokens: 100,
	};
	const key = r.pi.session.sessionManager.appendCustomEntry(ENTRY_TYPE, {
		...run,
		requests: [
			{ ...old, tps: 800 },
			{ ...old, burst: true, burstReason: "cluster", throughputTps: 900 },
			{ ...old, throughputTps: 750, rateBasis: "unknown" },
		].map((x) => ({ ...x, requested: { provider: "replay", model: "coder" } })),
	});
	r.pi.session.sessionManager.appendCustomEntry(ENTRY_TYPE, {
		...run,
		requests: [
			{ ...seed, generationMs: 5000, rateBasis: undefined, tps: 888, ttftMs: 750 },
			{ ...seed, rateBasis: undefined, throughputTps: 999 },
		],
	});
	const fresh = await r.one(answer(series(21, 100, 100, 10)));
	expect(fresh).toMatchObject({ rateBasis: "sustained", activeTps: 100 });
	await r.reopen();
	expect(requestSnapshot(r.pi)).toMatchObject({
		stableTps: 100,
		average: { tps: 100, ttftMs: 287.5 },
		stats: { settled: 2, rated: 1 },
		session: { requests: 7, cost: 3, visibleOutputTokens: 540 },
	});
	expect(requestSnapshot(r.pi)?.average.burstTps).toBeUndefined();
	await r.pi.session.navigateTree(key);
	const legacy = requestSnapshot(r.pi);
	expect(legacy?.stats).toEqual({ settled: 0, rated: 0, ttftMs: { p10: 300, p50: 300, p95: 300 } });
	expect(legacy).not.toHaveProperty("stableTps");
	expect(legacy?.average).toEqual({ ttftMs: 300 });
});

// telemetry-history: raw nearest ranks are independent of smoothing, persistence, visibility and model changes.
it("publishes immutable raw distributions including tail delays while the readout is hidden", async () => {
	const r = await replay({ persist: false, enabled: false });
	expect(requestSnapshot(r.pi)?.stats).toBeUndefined();
	await r.one(answer(series(11, 100, 100, 10)));
	const first = requestSnapshot(r.pi);
	for (let i = 1; i < 20; i++) await r.one(answer(series(11, i >= 18 ? 10000 : 100, 100, i >= 18 ? 200 : 10)));
	const snapshot = requestSnapshot(r.pi);
	expect(snapshot?.stats).toEqual({
		settled: 20,
		rated: 20,
		coverage: 1,
		tps: { p10: 100, p50: 100, p95: 2000 },
		ttftMs: { p10: 100, p50: 100, p95: 10000 },
	});
	expect(snapshot?.stableTps).toBe(100);
	expect(snapshot?.average.tps).toBeCloseTo(144);
	expect(first?.stats).toMatchObject({ settled: 1, rated: 1, tps: { p95: 100 } });
	expect(first?.average.tps).toBe(100);
	await r.one({ ...answer([], 0), end: 500 });
	await r.one(answer(series(1, 100, 0, 90)));
	expect(requestSnapshot(r.pi)?.stats).toMatchObject({ settled: 22, rated: 20, coverage: 20 / 22 });
	expect(persistedRuns(r.pi)).toEqual([]);
	await r.pi.session.setModel(r.pi.provider.models[1]);
	expect(requestSnapshot(r.pi)).not.toHaveProperty("stableTps");
	expect(requestSnapshot(r.pi)?.stats).toBeUndefined();
	await r.reopen();
	expect(requestSnapshot(r.pi)).not.toHaveProperty("stableTps");
	expect(requestSnapshot(r.pi)?.stats).toBeUndefined();
});

// telemetry-history: Typical speed on status snapshots.
it("rebuilds the serving model's window under a virtual selection, including older marked records", async () => {
	const r = await replay();
	const first = await r.one({ ...answer(series(21, 100, 100, 8)), serving: { provider: "a/b", model: "actual" } });
	expect(requestSnapshot(r.pi)?.stableTps).toBe(80);
	const run = runRecords(r.pi)[0];
	if (!run) throw Error("Missing stored run");
	expect(run.version).toBe(2);
	expect(persistedRuns(r.pi)).toEqual([run]);
	expect(JSON.stringify(run)).not.toContain("stableTps");
	const branch = r.pi.session.sessionManager.appendCustomEntry(ENTRY_TYPE, {
		...run,
		requests: [{ ...first, generationMs: 4000, rateScope: undefined, activeTps: undefined, tps: 70 }],
	});
	await r.one({ ...answer(series(11, 100, 100, 12)), serving: { provider: "a", model: "b/actual" } });
	expect(requestSnapshot(r.pi)?.stableTps).toBe(120);
	await r.reopen();
	expect(requestSnapshot(r.pi)?.stableTps).toBe(120);
	await r.pi.session.navigateTree(branch);
	expect(requestSnapshot(r.pi)?.stableTps).toBe(70);
});

// telemetry-history: Typical speed on status snapshots.
it.each([{ weights: [1000.1, 1000.1, 1000.1, 1000.1, 1000.1] }, { weights: [1000.1, 1000.1, 5000] }])(
	"keeps the lower median across permutations of equal fractional weights: $weights",
	async ({ weights }) => {
		const r = await replay();
		const seed = await r.one(answer(series(2, 100, 10)));
		const run = runRecords(r.pi)[0];
		if (!run) throw Error("Missing stored run");
		r.pi.session.sessionManager.appendCustomEntry(ENTRY_TYPE, {
			...run,
			requests: [...weights, ...weights.toReversed()].map((generationMs, i) => ({
				...seed,
				generationMs,
				tps: i < weights.length ? 80 : 2000,
				activeTps: undefined,
			})),
		});
		await r.reopen();
		expect(requestSnapshot(r.pi)?.stableTps).toBe(80);
	},
);

// tps-readout: fallback isolation, normal precedence and between-tick settlement.
it("uses the separate throughput series until a short sustained sample settles", async () => {
	const r = await replay();
	const footer = () => plainStatus(r.pi.ui, "pi-tps").at(-1);
	await r.one(answer(series(1, 1000, 0, 49)));
	expect(footer()).not.toContain("↯");
	await r.one(answer(series(1, 1000, 0, 50)));
	expect(footer()).toContain("↯50");
	await r.one(answer(series(3, 100, 100, 30)));
	expect(lastIdle(r.pi)?.average.burstTps).toBe(175);
	expect(lastIdle(r.pi)?.stats?.tps).toBeUndefined();
	await r.one(answer(series(228, 100, 0.5)));
	await r.one(answer(series(1, 100, 0, 100)));
	expect(footer()).not.toContain("↯");
	expect(lastIdle(r.pi)?.stats).toMatchObject({ rated: 1, settled: 5, tps: { p95: 2000 } });
	await r.pi.prompt("/tps");
	expect(requestSnapshot(r.pi)?.average.tps).toBe(2000);
	await r.pi.prompt("/tps");
	expect(footer()).toContain("2000");
});
