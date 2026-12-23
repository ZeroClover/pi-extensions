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
	it("does not count the backlog of an outage in the answer as generated during delivery", async () => {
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
		// The answer's 2000 reported tokens are 4 times its estimate, and so is the backlog window's share of about 230
		// (200 at once, 30 in the next 300 ms): 2100 - 920 over 3.7 s.
		expectNear(records[1]?.tps, 320);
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

		// 1500 tokens less the 231 or so of the backlog window, over 1 s of thinking and 2.7 s of output.
		expectNear(requestRecords(pi)[1]?.tps, 345);
	});

	// request-measurement: Settlement from provider usage.
	it("keeps a rate when the estimated backlog exceeds the reported output", async () => {
		pi = await startPi({ extensions: ["pi-tps"] });
		const groups = Array.from({ length: 10 }, () => [tokens(30), pause(600)]).flat();
		pi.provider.respond(reply([hiddenThinking(2000), ...groups], { usage: { output: 240 } }));
		await pi.prompt("groups after hidden thinking");

		// Nine of the ten groups end a stall: a tenth of the 240 tokens remains, over 2 s of thinking.
		expectNear(requestRecords(pi)[0]?.tps, 12);
	});

	// request-measurement: Settlement from provider usage, Requests without a rate report throughput.
	it("shows a throughput instead of a speed near 0 when all of the answer arrived as backlog", async () => {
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
		expect(record?.tps).toBeUndefined();
		expect(record?.throughputTps).toBeGreaterThan(0);
	});
});
