import { afterEach, describe, expect, it } from "vitest";
import { type Pi, pause, reply, startPi, tokens } from "../../../tools/e2e/src/index.ts";
import { expectNear, requestRecords } from "./fixtures.ts";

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
});
