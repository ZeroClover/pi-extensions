import { afterEach, describe, expect, it } from "vitest";
import { hiddenThinking, type Pi, reply, startPi, thinking, tokens } from "../../../tools/e2e/src/index.ts";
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
});
