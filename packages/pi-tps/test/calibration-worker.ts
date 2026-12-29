// Started with plain `node` by calibration.test.ts: one Pi session in its own process that settles `count`
// calibrating requests against the shared agent directory given as the first argument. Both workers signal readiness
// in `barrierDir` and wait for `go`, so their publications run in lockstep and collide.
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { reply, startPi, text, tokens } from "../../../tools/e2e/src/index.ts";

const [agentDir, countText, barrierDir, workerId] = process.argv.slice(2);
if (agentDir === undefined || countText === undefined || barrierDir === undefined || workerId === undefined) {
	throw new Error("usage: node calibration-worker.ts <agent-dir> <count> <barrier-dir> <worker-id>");
}
const pi = await startPi({ extensions: ["pi-tps"], agentDir, mode: "rpc" });
try {
	await writeFile(join(barrierDir, `ready-${workerId}`), "");
	const go = join(barrierDir, "go");
	while (!existsSync(go)) {
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	for (let i = 0; i < Number(countText); i++) {
		// 60 streamed tokens, reported as 120: a calibrating sample with a ratio of 2.
		pi.provider.respond(
			reply([text(i % 2 ? "===" : " "), tokens(60, { tokensPerSecond: 600 })], { usage: { output: 120 } }),
		);
		await pi.prompt(`request ${i}`);
	}
} finally {
	await pi.dispose();
}
