import { afterEach, describe, expect, it } from "vitest";
import {
	hiddenThinking,
	type Pi,
	pause,
	reply,
	startPi,
	text,
	thinking,
	tokens,
} from "../../../tools/e2e/src/index.ts";
import { expectNear, requestRecords } from "./fixtures.ts";

let pi: Pi | undefined;

afterEach(async () => {
	await pi?.dispose();
	pi = undefined;
});

describe("request measurement thinking", () => {
	// request-measurement: Thinking and output are measured separately.
	it("counts thinking time in the generation rate instead of folding it into TTFT or dropping it", async () => {
		pi = await startPi({ extensions: ["pi-tps"] });
		pi.provider.respond(
			reply([thinking(200, { tokensPerSecond: 100 }), tokens(100, { tokensPerSecond: 100 })], {
				usage: { output: 300, reasoning: 200 },
			}),
			reply([hiddenThinking(1000), tokens(100, { tokensPerSecond: 100 })]),
		);
		await pi.prompt("streamed thinking");
		await pi.prompt("hidden thinking");

		const [streamed, hidden] = requestRecords(pi);
		expect(streamed?.thinking).toBe("streamed");
		expect(streamed?.thinkingMs).toBeGreaterThanOrEqual(1800);
		expect(streamed?.ttftMs).toBeLessThan(1000);
		// 300 tokens over 2 s of thinking and 1 s of output.
		expectNear(streamed?.tps, 100);
		expect(hidden?.thinking).toBe("hidden");
		expect(hidden?.thinkingMs).toBeGreaterThanOrEqual(900);
	});

	/** An answer at 100 tok/s with a 2 s outage whose backlog arrives at once. */
	const answerWithOutage = () => [
		tokens(150, { tokensPerSecond: 100 }),
		pause(2000),
		...Array.from({ length: 5 }, () => tokens(40)),
		tokens(150, { tokensPerSecond: 100 }),
	];

	// request-measurement: Settlement from provider usage.
	it("subtracts the backlog of an outage only from active speed", async () => {
		pi = await startPi({ extensions: ["pi-tps"] });
		const steps = [thinking(100, { tokensPerSecond: 100 }), ...answerWithOutage()];
		pi.provider.respond(reply(steps), reply(steps, { usage: { output: 2100, reasoning: 100 } }));
		await pi.prompt("outage after thinking");
		await pi.prompt("the same with a reasoning count");

		const records = requestRecords(pi);
		expect(records).toHaveLength(2);
		for (const record of records) {
			expect(record.burst).toBe(false);
			expect(record.stallCount).toBe(1);
		}
		expectNear(records[0]?.tps, 100);
		expectNear(records[0]?.activeTps, 100);
		// The answer's 2000 reported tokens are 4 times its estimate, and so is the backlog window's share of about 230
		// (200 at once, 30 in the next 300 ms): 2100 - 920 over 3.7 s.
		expectNear(records[1]?.activeTps, 320);
		expectNear(records[1]?.tps, 2100 / 6);
	});

	// request-measurement: Settlement from provider usage.
	it("does not mistake unreported hidden reasoning for the backlog of an outage", async () => {
		pi = await startPi({ extensions: ["pi-tps"] });
		pi.provider.respond(
			reply([hiddenThinking(1000), tokens(500, { tokensPerSecond: 100 })], { usage: { output: 1500 } }),
			reply([hiddenThinking(1000), ...answerWithOutage()], { usage: { output: 1500 } }),
		);
		await pi.prompt("calibrate");
		await pi.prompt("outage after hidden thinking");

		// No breakdown: only the visible 500 tokens over 5 s are observable.
		expectNear(requestRecords(pi)[1]?.tps, 100);
		expectNear(requestRecords(pi)[1]?.activeTps, 100);
	});

	// request-measurement: Settlement from provider usage.
	it("keeps a rate when the estimated backlog exceeds the reported output", async () => {
		pi = await startPi({ extensions: ["pi-tps"] });
		const groups = Array.from({ length: 10 }, () => [tokens(30), pause(600)]).flat();
		pi.provider.respond(reply([hiddenThinking(2000), ...groups], { usage: { output: 240 } }));
		await pi.prompt("groups after hidden thinking");

		expectNear(requestRecords(pi)[0]?.tps, 50);
		expect(requestRecords(pi)[0]?.activeTps).toBeUndefined();
	});

	// request-measurement: Settlement from provider usage, Requests without a rate report throughput.
	it("measures even fully stalled delivery from visible increments without usage", async () => {
		pi = await startPi({ extensions: ["pi-tps"] });
		const groups = Array.from({ length: 5 }, () => [pause(600), tokens(25)]).flat();
		pi.provider.respond(
			// Learns a ratio of 1.5, which makes the estimate of the next answer fractional.
			reply(tokens(100, { tokensPerSecond: 200 }), { usage: { output: 150 } }),
			reply([hiddenThinking(2000), text(" "), ...groups], { usage: { output: 0 } }),
		);
		await pi.prompt("calibrate");
		await pi.prompt("nothing but backlogs");

		const record = requestRecords(pi)[1];
		expect(record?.estimated).toBe(true);
		expect(record?.burst).toBe(false);
		expectNear(record?.tps, 125 / 3);
		expect(record?.activeTps).toBeUndefined();
		expect(record?.throughputTps).toBeUndefined();
	});
});
