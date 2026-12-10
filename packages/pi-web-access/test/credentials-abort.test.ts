import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Pi, reply, type TempBin, tempBin, toolCall, waitFor } from "../../../tools/e2e/src/index.ts";
import { exaSearch } from "./fixtures/backends.ts";
import { cancelledSearch, reachMoment, runCount, slowVault } from "./fixtures/credentials.ts";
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

describe("credentials aborts", () => {
	// provider-routing: Timeouts and cancellation; a call after an abort joins the command the aborted call left
	// running and gives it its full timeout, instead of running out the old command's remaining time.
	it("gives a call after an abort its full timeout instead of the old command's remaining time", async () => {
		const counter = join(bin.dir, "stuck-runs");
		await bin.write("stuck-vault", `#!/bin/sh\necho run >> '${counter}'\nsleep 4\n`);
		pi = await startWebAccess({
			config: { providers: { stuck: { type: "exa", apiKey: "!stuck-vault", baseUrl: server.url, timeoutMs: 2000 } } },
			env: { PATH: bin.path() },
		});
		const session = pi;
		session.provider.respond(reply(toolCall("web_search", { query: "q" })));
		const aborted = session.prompt("search");
		await waitFor("the key command to start", () => existsSync(counter));
		// Escape ends the wait for the key at once, well before the provider's 2 s timeout.
		const abortedAt = performance.now();
		await session.session.abort();
		await aborted;
		expect(performance.now() - abortedAt).toBeLessThan(1000);
		const started = performance.now();
		const result = await call(session, "web_search", { query: "q" });
		expect(performance.now() - started).toBeGreaterThanOrEqual(2000);
		expect(result.text).toBe("web_search: provider stuck failed: timeout after 2000 ms");
		expect((await readFile(counter, "utf8")).trim().split("\n")).toEqual(["run"]);
	});

	// provider-routing: Timeouts and cancellation (Key command already running).
	it("lets a call after an abort use the running key command instead of timing out on a second run", async () => {
		const counter = await slowVault(bin, "slow", 3.5);
		server.route("/search", exaSearch([{ url: "https://example.com/a" }]));
		pi = await startWebAccess({
			config: { providers: { slow: { type: "exa", apiKey: "!slow", baseUrl: server.url, timeoutMs: 3000 } } },
			env: { PATH: bin.path() },
		});
		const startedAt = await cancelledSearch(pi, () => existsSync(counter));
		// 1.5 s into the command: well before its old deadline, and with 2 s of work left.
		await reachMoment(startedAt, 1500, 2500);
		const result = await call(pi, "web_search", { query: "q" });
		expect({
			error: result.isError ? result.text : undefined,
			keys: server.at("/search").map((request) => request.headers["x-api-key"]),
			runs: await runCount(counter),
		}).toEqual({ error: undefined, keys: ["cmd-key-0123456789"], runs: 1 });
	});
});
