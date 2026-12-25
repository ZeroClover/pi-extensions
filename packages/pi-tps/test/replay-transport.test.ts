import { expect, it } from "vitest";
import { lastIdle, runRecords } from "./fixtures.ts";
import { answer, type Chunk, replay, series, words } from "./replay.ts";

/** 100 logical segments; lose exactly pct first transmissions. Ordered retransmission
 * blocks later segments until recovery. This is not independent SSE deletion or a TCP model. */
function losses(pct: number, j: number) {
	let seed = 456 + 31 * j;
	const order = Array.from({ length: 100 }, (_, i) => i);
	for (let i = 99; i > 0; i--) {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		const k = Math.floor((seed / 2 ** 32) * (i + 1));
		const a = order[i],
			b = order[k];
		if (a === undefined || b === undefined) throw Error("Missing segment");
		order[i] = b;
		order[k] = a;
	}
	return new Set(order.slice(0, pct));
}
function deliver(n: number, lost: Set<number>, delay: number) {
	const chunks: Chunk[] = [];
	const arrivals = new Map<number, number>();
	let last = 0,
		stall = 0;
	for (let i = 0; i < 100; i++) {
		const emitted = Math.floor((n * (i + 1)) / 100),
			size = emitted - Math.floor((n * i) / 100);
		const at = Math.max(last, 1400 + emitted / 2 + (lost.has(i) ? delay : 0));
		if (last && at - last >= 500) stall += at - last;
		chunks.push([at, words(size)]);
		arrivals.set(at, emitted);
		last = at;
	}
	// Non-simultaneous emissions in these traces are at least 1 ms apart.
	const first = chunks[0]?.[0] ?? 0;
	const timed = n - (arrivals.get(first) ?? 0);
	const span = last - first;
	return { chunks, first, last, stall, timed, span, groups: arrivals.size };
}
// request-measurement: Ordered recovery, coverage and delivery-time accounting.
it.each([228, 4000])(
	"compares 100 seeded ordered-loss schedules at %i tokens against the delivered stream",
	async (n) => {
		const r = await replay();
		let adjacent = false,
			firstLost = false,
			lastLost = false,
			maxStall = 0;
		for (const pct of [0, 5, 10, 20, 30])
			for (let j = 0; j < 20; j++) {
				const lost = losses(pct, j);
				expect(lost.size).toBe(pct);
				adjacent ||= [...lost].some((i) => lost.has(i + 1));
				firstLost ||= lost.has(0);
				lastLost ||= lost.has(99);
				const { chunks, first, last, stall, timed, span, groups } = deliver(n, lost, j % 2 ? 200 : 600);
				maxStall = Math.max(maxStall, stall);
				const rec = await r.one(answer(chunks, n));
				expect(groups).toBeGreaterThanOrEqual(5);
				expect(rec).toMatchObject({
					ttftMs: Math.round(first),
					elapsedMs: Math.round(last),
					generatedTokens: timed,
					generationMs: span,
					outputTokens: n,
					deltaCount: 100,
					stallMs: Math.round(stall),
					burst: false,
				});
				expect(rec.tps).toBeCloseTo((timed * 1000) / span);
				expect(rec.throughputTps).toBeUndefined();
				expect(r.pi.session.messages.at(-1)).toMatchObject({ role: "assistant", content: [{ text: words(n) }] });
			}
		expect([adjacent, firstLost, lastLost]).toEqual([true, true, true]);
		expect(maxStall).toBeGreaterThan(500);
		expect(lastIdle(r.pi)).toMatchObject({
			stats: { rated: 100, settled: 100 },
			session: { requests: 100, visibleOutputTokens: n * 100 },
		});
	},
);

// request-measurement: Burst detection and error isolation.
it("does not turn a collapsed or sparse transport into a normal sample; retries start clean", async () => {
	const r = await replay({}, true);
	const loss = losses(30, 2);
	for (const i of [0, 3]) {
		const { chunks } = deliver(228, new Set([i]), 600);
		const rec = await r.one(answer(chunks));
		expect(rec.tps).toBeUndefined();
		expect(rec.burst).toBe(i === 0);
		expect(rec.throughputTps).toBeGreaterThan(0);
	}
	const partial = deliver(4000, loss, 600).chunks.slice(0, 66);
	const records = await r.prompt(
		"inspect",
		{ ...answer(partial), error: "503 Service Unavailable: connection reset during stream" },
		answer(series(228, 100, 0.5)),
	);
	expect(records).toHaveLength(1);
	expect(r.requests).toHaveLength(4);
	const [retry] = records;
	expect(retry).toMatchObject({ ttftMs: 100, generationMs: 113, stallMs: 0, tps: 2000 });
	expect(runRecords(r.pi)).toHaveLength(3);
	expect(lastIdle(r.pi)).toMatchObject({ stats: { rated: 1, settled: 3 }, session: { visibleOutputTokens: 684 } });
});
