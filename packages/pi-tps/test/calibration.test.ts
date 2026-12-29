import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Pi, pause, reply, startPi, tokens, waitFor } from "../../../tools/e2e/src/index.ts";
import { newestOutputRatio, requestRecords, streaming } from "./fixtures.ts";

const WORKER = join(import.meta.dirname, "calibration-worker.ts");
const KEY = "scripted/a";

let agentDir: string;
let pi: Pi | undefined;

beforeEach(async () => {
	agentDir = await mkdtemp(join(tmpdir(), "pi-tps-calibration-"));
});

afterEach(async () => {
	await pi?.dispose();
	pi = undefined;
	await rm(agentDir, { recursive: true, force: true });
});

function calibrationDir(): string {
	return join(agentDir, "pi-tps-calibration");
}

/** 200 streamed tokens that the provider reports as 400: a calibrating request with a ratio of 2. */
const doubled = () => reply(tokens(200, { tokensPerSecond: 200 }), { usage: { output: 400 } });

/** The largest live output count of the session's streaming snapshots: its estimate at the end of the stream. */
function liveOutput(session: Pi): number {
	return Math.max(...streaming(session).map((snapshot) => snapshot.outputTokens));
}

describe("calibration", () => {
	// token-estimation: Calibration persists across sessions.
	it("carries a learned ratio into the next session's live counts", async () => {
		pi = await startPi({ extensions: ["pi-tps"], agentDir });
		pi.provider.respond(doubled());
		await pi.prompt("first session");
		const first = liveOutput(pi);
		await pi.dispose();
		pi = undefined;
		const stored = await newestOutputRatio(agentDir, KEY);
		expect(stored?.ratio).toBeGreaterThanOrEqual(1.8);
		expect(stored?.ratio).toBeLessThanOrEqual(2.2);

		pi = await startPi({ extensions: ["pi-tps"], agentDir });
		pi.provider.respond(doubled());
		await pi.prompt("second session");
		const ratio = liveOutput(pi) / first;
		expect(ratio).toBeGreaterThanOrEqual(1.5);
		expect(ratio).toBeLessThanOrEqual(2.5);
	});

	// request-measurement: Requests without a rate report throughput.
	it("still learns the ratio from an answer with too few separated groups to rate", async () => {
		pi = await startPi({ extensions: ["pi-tps"], agentDir });
		const groups = Array.from({ length: 3 }, () => [tokens(100), pause(100)]).flat();
		pi.provider.respond(reply(groups, { usage: { output: 600 } }));
		await pi.prompt("groups");

		expect(requestRecords(pi)[0]?.tps).toBeUndefined();
		const stored = await newestOutputRatio(agentDir, KEY);
		expect(stored?.ratio).toBeGreaterThanOrEqual(1.8);
		expect(stored?.ratio).toBeLessThanOrEqual(2.2);
	});

	// token-estimation: Calibration is shared by concurrent sessions.
	it("keeps every sample when two Pi processes calibrate at the same time", async () => {
		const count = 10;
		const run = promisify(execFile);
		const barrierDir = await mkdtemp(join(tmpdir(), "pi-tps-barrier-"));
		try {
			// Both workers start their requests at the same moment, right after their sessions finish starting.
			const workers = Promise.all(
				["1", "2"].map((id) => run(process.execPath, [WORKER, agentDir, String(count), barrierDir, id])),
			);
			await waitFor("both calibration workers to finish starting", () => {
				return existsSync(join(barrierDir, "ready-1")) && existsSync(join(barrierDir, "ready-2"));
			});
			await writeFile(join(barrierDir, "go"), "");
			await workers;
		} finally {
			await rm(barrierDir, { recursive: true, force: true });
		}
		for (const slot of ["code", "prose"]) expect((await newestOutputRatio(agentDir, KEY, slot))?.samples).toBe(count);
	});

	// token-estimation: Calibration can be disabled.
	it("writes nothing to the agent directory when calibration is off", async () => {
		pi = await startPi({ extensions: ["pi-tps"], agentDir, agentFiles: { "pi-tps.json": { calibration: false } } });
		pi.provider.respond(doubled());
		await pi.prompt("go");
		await pi.dispose();
		pi = undefined;
		expect(existsSync(calibrationDir())).toBe(false);
	});
});
