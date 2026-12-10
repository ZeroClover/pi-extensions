import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Pi, reply, type TempBin, tempBin, text, toolCall, waitFor } from "../../../tools/e2e/src/index.ts";
import { exaSearch } from "./fixtures/backends.ts";
import { command, isAlive, writtenPid } from "./fixtures/credentials.ts";
import { type FixtureServer, startServer } from "./fixtures/server.ts";
import { call, startWebAccess } from "./fixtures/session.ts";

let pi: Pi | undefined;
let server: FixtureServer;
let bin: TempBin;

beforeEach(async () => {
	server = await startServer();
	bin = await tempBin();
});

afterEach(async () => {
	await pi?.dispose();
	pi = undefined;
	await server.close();
	await bin.remove();
});

describe("credentials timeouts", () => {
	// web-access-configuration: Key expression syntax (Key command times out).
	it("reports a key command that outlived the provider's timeout as timed out, and runs it again next time", async () => {
		const counter = join(bin.dir, "slow-runs");
		const pids = join(bin.dir, "slow-pids");
		// The command starts a child of its own, as a password manager's helper would.
		await bin.write(
			"slow-vault",
			`#!/bin/sh\necho run >> '${counter}'\nsleep 30 &\necho $! >> '${pids}'\nwait\nprintf 'slow-key-0123456789'\n`,
		);
		server.route("/search", exaSearch([]));
		pi = await startWebAccess({
			config: { providers: { slow: { type: "exa", apiKey: "!slow-vault", baseUrl: server.url, timeoutMs: 1000 } } },
			env: { PATH: bin.path() },
		});
		const first = await call(pi, "web_search", { query: "q" });
		expect(first.text).toBe("web_search: provider slow failed: timeout after 1000 ms");
		// The attempt and the command end at the same deadline; the command's exit may be reported a moment later.
		const timedOut = "slow (exa; key from apiKey): failed: key command `slow-vault` timed out after 1000 ms";
		let status = await command(pi);
		for (const started = performance.now(); !status.includes(timedOut) && performance.now() - started < 3000; ) {
			await new Promise((resolve) => setTimeout(resolve, 50));
			status = await command(pi);
		}
		expect(status).toContain(timedOut);
		// The timeout ended the command together with the process it started.
		const child = await waitFor("the command to report its child", () => writtenPid(pids));
		await waitFor("the command's child to exit", () => !isAlive(child), 1500);
		await call(pi, "web_search", { query: "q" });
		expect((await readFile(counter, "utf8")).trim().split("\n")).toEqual(["run", "run"]);
		expect(server.requests).toEqual([]);
	});

	// provider-routing: Timeouts and cancellation (Key command reaching its deadline as the attempt begins).
	it("gives a call that follows a timeout at once its full time, even as the old command's deadline expires", async () => {
		await bin.write("stuck-vault", "#!/bin/sh\nsleep 30\n");
		pi = await startWebAccess({
			config: { providers: { stuck: { type: "exa", apiKey: "!stuck-vault", baseUrl: server.url, timeoutMs: 1000 } } },
			env: { PATH: bin.path() },
		});
		const startedAt = new Map<string, number>();
		const durations: number[] = [];
		pi.session.subscribe((event) => {
			if (event.type === "tool_execution_start") startedAt.set(event.toolCallId, performance.now());
			if (event.type === "tool_execution_end")
				durations.push(performance.now() - (startedAt.get(event.toolCallId) ?? 0));
		});
		const search = () => reply(toolCall("web_search", { query: "q" }));
		pi.provider.respond(search(), search(), search(), reply(text("done")));
		await pi.prompt("search three times");
		const timedOut = "web_search: provider stuck failed: timeout after 1000 ms";
		expect(pi.toolResults()).toEqual([timedOut, timedOut, timedOut]);
		// Timers have millisecond precision, so a call measured from its start event can read just under 1000 ms.
		expect(durations.filter((duration) => duration < 990)).toEqual([]);
	});
});
