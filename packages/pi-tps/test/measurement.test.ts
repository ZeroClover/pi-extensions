import { afterEach, describe, expect, it } from "vitest";
import { type Pi, pause, reply, startPi, tokens, toolCall } from "../../../tools/e2e/src/index.ts";
import { expectNear, lastIdle, persistedRuns, requestRecords, runRecords, streaming } from "./fixtures.ts";

let pi: Pi | undefined;

afterEach(async () => {
	await pi?.dispose();
	pi = undefined;
});

async function start(): Promise<Pi> {
	pi = await startPi({ extensions: ["pi-tps"] });
	return pi;
}

describe("request measurement", () => {
	// telemetry-history: Run duration includes tools, unlike per-request delivery.
	it("includes real tool time only in run elapsed time", async () => {
		const session = await start();
		session.provider.respond(
			reply(toolCall("bash", { command: "sleep 0.2; printf checked" })),
			reply(tokens(100, { tokensPerSecond: 200 })),
		);
		await session.prompt("Verify locally");
		expect(session.toolResults()).toEqual(["checked"]);
		const run = runRecords(session)[0];
		if (!run) throw Error("No measured run");
		expect(run.elapsedMs - run.requests.reduce((n, x) => n + x.elapsedMs, 0)).toBeGreaterThanOrEqual(180);
		expectNear(run.requests[1]?.tps, 200);
		expect(run.requests[1]?.stallCount).toBe(0);
	});
	// request-measurement: Time to successful response headers.
	it("records successful response and upgrade headers and omits headers from failed attempts", async () => {
		const session = await start();
		session.provider.respond(
			reply(tokens(1)),
			reply(tokens(1), { priorResponses: [{ status: 429, headers: {} }] }),
			reply(tokens(1), { status: 503 }),
			reply(tokens(1), { status: 101 }),
		);
		await session.prompt("direct success");
		await session.prompt("success after rate limiting");
		await session.prompt("only the failed attempt reported headers");
		await session.prompt("upgraded stream");

		expect(requestRecords(session).map((record) => record.headersMs)).toEqual([
			expect.any(Number),
			expect.any(Number),
			undefined,
			expect.any(Number),
		]);
	});

	// request-measurement: Time to first token, Live output TPS over a sliding window, Settlement from provider usage.
	// telemetry-history: Telemetry is persisted per run, Telemetry records are broadcast.
	it("shows the live speed while streaming, and settles, persists, and broadcasts the right speed and TTFT", async () => {
		const session = await start();
		session.provider.respond(reply([pause(300), tokens(300, { tokensPerSecond: 100 })]));
		await session.prompt("go");

		const live = streaming(session);
		const lastSecond = live.filter((snapshot) => snapshot.elapsedMs >= 2300);
		expect(lastSecond.length).toBeGreaterThan(3);
		for (const snapshot of lastSecond) expectNear(snapshot.liveTps, 100);
		const ttfts = new Set(live.map((snapshot) => snapshot.ttftMs));
		expect(ttfts.size).toBe(1);
		expect([...ttfts][0]).toBeGreaterThanOrEqual(300);

		const [record, ...others] = requestRecords(session);
		expect(others).toEqual([]);
		expect(record?.outcome).toBe("settled");
		expectNear(record?.tps, 100);
		expect(record?.ttftMs).toBeGreaterThanOrEqual(300);
		expect(record?.outputTokens).toBe(300);

		const runs = runRecords(session);
		expect(runs).toHaveLength(1);
		expect(runs[0]?.requests).toEqual([record]);
		expect(persistedRuns(session)).toEqual(runs);
	});

	// request-measurement: Backlog window without a known pace.
	it("filters a first-second backlog only in the active diagnostic", async () => {
		const session = await start();
		session.provider.respond(
			reply([pause(1000), tokens(400, { tokensPerSecond: 400 }), tokens(300, { tokensPerSecond: 60 })]),
		);
		await session.prompt("slow start");

		const live = streaming(session).filter((snapshot) => snapshot.elapsedMs >= 2800 && snapshot.liveTps !== undefined);
		expect(live.length).toBeGreaterThan(3);
		expect(live.some((s) => (s.liveTps ?? 0) > 150)).toBe(true);
		expectNear(live.at(-1)?.liveTps, 60);
		const [record] = requestRecords(session);
		expect(record?.burst).toBe(false);
		expectNear(record?.tps, 700 / 6);
		expectNear(record?.activeTps, 60);
	});

	// request-measurement: Backlog windows become final.
	it("keeps counting the fast part of an answer that slows down later", async () => {
		const session = await start();
		session.provider.respond(reply([tokens(480, { tokensPerSecond: 120 }), tokens(160, { tokensPerSecond: 40 })]));
		await session.prompt("slow down");

		expectNear(requestRecords(session)[0]?.tps, 80);
		expectNear(requestRecords(session)[0]?.activeTps, 78);
	});

	// request-measurement: Backlog windows become final, Burst detection.
	it("does not veto a sustained stream because of one dense peak", async () => {
		const session = await start();
		session.provider.respond(
			reply([tokens(100, { tokensPerSecond: 250 }), tokens(400), tokens(150, { tokensPerSecond: 100 })]),
		);
		await session.prompt("flush after a fast start");

		const [record] = requestRecords(session);
		expect(record?.burst).toBe(false);
		expectNear(record?.tps, 650 / 1.9);
	});

	// request-measurement: Burst detection, Burst requests do not feed calibration or TPS aggregates.
	it("keeps a buffered flush out of the TPS average", async () => {
		const session = await start();
		session.provider.respond(reply([pause(1500), tokens(300)]));
		await session.prompt("flush");

		const [record] = requestRecords(session);
		expect(record?.burst).toBe(true);
		expect(record?.tps).toBeUndefined();
		const average = lastIdle(session)?.average;
		expect(average?.burstTps).toBeGreaterThan(0);
		expect(average?.tps).toBeUndefined();
	});
});
