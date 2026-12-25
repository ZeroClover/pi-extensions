import { afterEach, describe, expect, it } from "vitest";
import { type Pi, pause, plainStatus, reply, startPi, tokens, waitFor } from "../../../tools/e2e/src/index.ts";
import { expectNear, lastIdle, requestRecords, streaming } from "./fixtures.ts";

let pi: Pi | undefined;

afterEach(async () => {
	await pi?.dispose();
	pi = undefined;
});

/** Three flushes of 100 tokens with `ms` after each. */
const flushes = (ms: number) => Array.from({ length: 3 }, () => [tokens(100), pause(ms)]).flat();

function footer(session: Pi): string {
	return plainStatus(session.ui, "pi-tps").at(-1) ?? "";
}

describe("throughput of requests without a rate", () => {
	// request-measurement: Requests without a rate report throughput. telemetry-history: Per-model averages.
	it("shows a throughput instead of no speed for batched answers, until the model has a real rate", async () => {
		pi = await startPi({ extensions: ["pi-tps"] });
		pi.provider.respond(
			reply(flushes(600)),
			reply([pause(1000), ...flushes(40)]),
			reply(tokens(150, { tokensPerSecond: 100 })),
		);

		await pi.prompt("groups 600 ms apart");
		expect(footer(pi)).toMatch(/^✓ x̄↯\d/);
		await pi.prompt("whole answer within 100 ms");
		expect(footer(pi)).toMatch(/^✓ x̄↯\d/);

		const batched = requestRecords(pi);
		expect(batched).toHaveLength(2);
		for (const record of batched) {
			expect(record.burst).toBe(false);
			expect(record.tps).toBeUndefined();
			expectNear(record.throughputTps, 300 / (record.elapsedMs / 1000));
		}

		await pi.prompt("steady");
		expect(requestRecords(pi)[2]?.throughputTps).toBeUndefined();
		expect(footer(pi)).toMatch(/^✓ x̄\d/);
	});

	// request-measurement: Requests without a rate report throughput.
	it("records no throughput for a reply of a few tokens or an aborted request", async () => {
		pi = await startPi({ extensions: ["pi-tps"] });
		const session = pi;
		session.provider.respond(reply(tokens(20, { tokensPerSecond: 100 })), reply(tokens(600, { tokensPerSecond: 200 })));
		await session.prompt("short");
		const before = streaming(session).length;
		const run = session.prompt("abort");
		await waitFor("60 tokens to stream", () =>
			streaming(session)
				.slice(before)
				.some((snapshot) => snapshot.outputTokens >= 60),
		);
		await session.session.abort();
		await run;

		const [short, aborted] = requestRecords(session);
		expect(short?.outcome).toBe("settled");
		expect(short?.throughputTps).toBeUndefined();
		expect(aborted?.outcome).toBe("aborted");
		expect(aborted?.outputTokens).toBeGreaterThanOrEqual(60);
		expect(aborted?.endToEndTps).toBeGreaterThan(0);
		expect(lastIdle(session)?.stats).toMatchObject({ settled: 1, rated: 0 });
		expect(aborted?.throughputTps).toBeUndefined();
	});
});
