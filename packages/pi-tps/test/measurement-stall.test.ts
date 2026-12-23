import { afterEach, describe, expect, it } from "vitest";
import { type Pi, pause, reply, startPi, tokens } from "../../../tools/e2e/src/index.ts";
import { expectNear, requestRecords, streaming } from "./fixtures.ts";

let pi: Pi | undefined;

afterEach(async () => {
	await pi?.dispose();
	pi = undefined;
});

describe("request measurement stalls", () => {
	// request-measurement: Stall detection.
	it("excludes a mid-stream network stall from the settled rate", async () => {
		pi = await startPi({ extensions: ["pi-tps"] });
		pi.provider.respond(
			reply([tokens(150, { tokensPerSecond: 100 }), pause(1500), tokens(150, { tokensPerSecond: 100 })]),
		);
		await pi.prompt("stall");

		const [record] = requestRecords(pi);
		expect(record?.burst).toBe(false);
		expect(record?.stallCount).toBe(1);
		expect(record?.stallMs).toBeGreaterThanOrEqual(1350);
		expectNear(record?.tps, 100);
	});

	// request-measurement: Backlog window extends while a known pace is exceeded.
	it("does not raise the live or settled speed while a backlog drains for a second after a stall", async () => {
		pi = await startPi({ extensions: ["pi-tps"] });
		pi.provider.respond(
			reply([
				tokens(250, { tokensPerSecond: 100 }),
				pause(2000),
				tokens(450, { tokensPerSecond: 450 }),
				tokens(150, { tokensPerSecond: 100 }),
			]),
		);
		await pi.prompt("slow drain");

		// The drain runs from about 4.5 s to 5.5 s.
		const live = streaming(pi).filter((snapshot) => snapshot.elapsedMs >= 4600 && snapshot.liveTps !== undefined);
		expect(live.filter((snapshot) => snapshot.elapsedMs < 5400).length).toBeGreaterThan(3);
		expect(live.filter((snapshot) => snapshot.elapsedMs >= 5600).length).toBeGreaterThan(3);
		for (const snapshot of live) expectNear(snapshot.liveTps, 100);
		const [record] = requestRecords(pi);
		expect(record?.burst).toBe(false);
		expectNear(record?.tps, 100);
	});
});
