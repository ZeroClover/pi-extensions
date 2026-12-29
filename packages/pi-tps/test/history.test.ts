import { afterEach, describe, expect, it } from "vitest";
import { type Pi, reply, startPi, tokens } from "../../../tools/e2e/src/index.ts";
import { ENTRY_TYPE, requestSnapshot, runRecords } from "./fixtures.ts";

let pi: Pi | undefined;

afterEach(async () => {
	await pi?.dispose();
	pi = undefined;
});

/** A request long enough (1.5 s of generation) to feed the TPS average. */
const measurable = () => reply(tokens(150, { tokensPerSecond: 100 }));

describe("telemetry history", () => {
	// telemetry-history: Reconstruction on session start and branch change.
	it("restores the session totals on resume and follows the branch on navigation", async () => {
		pi = await startPi({ extensions: ["pi-tps"], session: { file: true } });
		pi.provider.respond(measurable(), measurable());
		await pi.prompt("first");
		const firstRunEnd = pi.entries().findLast((entry) => entry.type === "custom" && entry.customType === ENTRY_TYPE);
		const firstSpeed = requestSnapshot(pi)?.stableTps;
		expect(firstSpeed).toBeGreaterThan(0);
		await pi.prompt("second");
		const speed = requestSnapshot(pi)?.stableTps;
		await pi.session.reload();
		expect(requestSnapshot(pi)?.stableTps).toBe(speed);

		pi = await pi.reopen();
		const resumed = requestSnapshot(pi);
		expect(resumed?.phase).toBe("idle");
		expect(resumed?.phase === "idle" && resumed.session?.runs).toBe(2);
		expect(resumed?.stableTps).toBe(speed);
		expect(resumed?.average.tps).toBeGreaterThan(0);

		if (firstRunEnd === undefined) throw new Error("the first run left no pi-tps entry");
		await pi.session.navigateTree(firstRunEnd.id);
		const branched = requestSnapshot(pi);
		expect(branched?.stableTps).toBe(firstSpeed);
		expect(branched?.phase === "idle" && branched.session?.runs).toBe(1);
	});

	// telemetry-history: Persistence can be disabled.
	it("keeps runs out of the session file when persistence is off", async () => {
		pi = await startPi({
			extensions: ["pi-tps"],
			session: { file: true },
			agentFiles: { "pi-tps.json": { persist: false } },
		});
		pi.provider.respond(measurable());
		await pi.prompt("go");
		expect(runRecords(pi)).toHaveLength(1);
		expect(pi.entries().filter((entry) => entry.type === "custom")).toEqual([]);

		pi = await pi.reopen();
		const resumed = requestSnapshot(pi);
		expect(resumed?.phase === "idle" && resumed.session).toBeUndefined();
	});
});
