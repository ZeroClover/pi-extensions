import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Pi, reply, type TempBin, tempBin, text, toolCall, waitFor } from "../../../tools/e2e/src/index.ts";
import { exaSearch } from "./fixtures/backends.ts";
import { cancelledSearch, command, isAlive, runCount, slowVault, writtenPid } from "./fixtures/credentials.ts";
import { type FixtureServer, startServer } from "./fixtures/server.ts";
import { CODEMODE, PACKAGE, startWebAccess } from "./fixtures/session.ts";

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

describe("credentials parallel calls", () => {
	// provider-routing: Timeouts and cancellation (Key command already running).
	it("keeps a key command running for a parallel call when the call that started it times out", async () => {
		const counter = await slowVault(bin, "slow", 3.5);
		server.route("/search", exaSearch([{ url: "https://example.com/a" }]));
		server.route("/gap/search", { ...exaSearch([{ url: "https://example.com/g" }]), delayMs: 2000 });
		pi = await startWebAccess({
			extensions: [PACKAGE, CODEMODE],
			tools: ["codemode", "web_search", "web_fetch"],
			config: {
				providers: {
					vault: { type: "exa", apiKey: "!slow", baseUrl: server.url, timeoutMs: 3000 },
					gap: { type: "exa", apiKey: "gap-key-0123456789", baseUrl: `${server.url}/gap` },
				},
			},
			env: { PATH: bin.path() },
		});
		// Scripts have no timers, so a slow search on another provider puts 2 s between the two calls.
		const code = [
			'const settle = (search) => search.then((r) => "ok " + r.provider, (e) => e.message);',
			'const first = settle(tools.web_search({ query: "a", provider: "vault" }));',
			'await tools.web_search({ query: "gap", provider: "gap" });',
			'const second = await settle(tools.web_search({ query: "b", provider: "vault" }));',
			"return { first: await first, second };",
		].join("\n");
		pi.provider.respond(reply(toolCall("codemode", { code })), reply(text("done")));
		await pi.prompt("search twice");
		expect({ output: pi.toolResults()[0]?.split("Output:\n")[1], runs: await runCount(counter) }).toEqual({
			output: '{"first":"web_search: provider vault failed: timeout after 3000 ms","second":"ok vault"}',
			runs: 1,
		});
	});

	// provider-routing: Timeouts and cancellation (Cancelled call and no later call). The lower bound on the child's
	// life tells this apart from ending the command as soon as nobody waits for it, which would prompt again next time.
	it("leaves a cancelled call's key command running until its deadline, then ends it", async () => {
		const pids = join(bin.dir, "cancelled-pids");
		await bin.write("cancelled-vault", `#!/bin/sh\nsleep 30 &\necho $! >> '${pids}'\nwait\n`);
		pi = await startWebAccess({
			config: {
				providers: { vault: { type: "exa", apiKey: "!cancelled-vault", baseUrl: server.url, timeoutMs: 1500 } },
			},
			env: { PATH: bin.path() },
		});
		const startedAt = performance.now();
		await cancelledSearch(pi, () => writtenPid(pids) !== undefined);
		const child = await waitFor("the command to report its child", () => writtenPid(pids));
		await waitFor("the command's child to exit", () => !isAlive(child), 4000);
		expect(performance.now() - startedAt).toBeGreaterThanOrEqual(1400);
		expect(await command(pi)).toContain(
			"vault (exa; key from apiKey): failed: key command `cancelled-vault` timed out after 1500 ms",
		);
	});
});
