import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Pi, type TempBin, tempBin } from "../../../tools/e2e/src/index.ts";
import { alphaSearch, exaSearch, message, responsesStream, webSearchCall } from "./fixtures/backends.ts";
import { cancelledSearch, command, reachMoment, runCount, slowVault } from "./fixtures/credentials.ts";
import { type FixtureServer, startServer } from "./fixtures/server.ts";
import { call, GATEWAY, get, PACKAGE, piProvider, startWebAccess } from "./fixtures/session.ts";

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

describe("credentials", () => {
	// web-access-configuration: Key expression syntax (Key from a command, Command fails).
	it("runs a key command once per session and reports a failing command with its error", async () => {
		const counter = join(bin.dir, "runs");
		await bin.write("vault-key", `#!/bin/sh\necho run >> '${counter}'\nprintf 'cmd-key-0123456789\\n'\n`);
		await bin.write("locked-vault", "#!/bin/sh\necho 'vault is locked' >&2\nexit 3\n");
		server.route("/search", exaSearch([{ url: "https://example.com/a" }]));
		pi = await startWebAccess({
			config: {
				providers: {
					locked: { type: "exa", apiKey: "!locked-vault", baseUrl: server.url },
					vault: { type: "exa", apiKey: "!vault-key", baseUrl: server.url },
				},
			},
			env: { PATH: bin.path() },
		});
		const first = await call(pi, "web_search", { query: "q" });
		await call(pi, "web_search", { query: "q" });
		expect(server.at("/search").map((request) => request.headers["x-api-key"])).toEqual([
			"cmd-key-0123456789",
			"cmd-key-0123456789",
		]);
		expect((await readFile(counter, "utf8")).trim().split("\n")).toEqual(["run"]);
		expect(get(first.structured, "attempts", 0)).toEqual({
			provider: "locked",
			outcome: "skipped",
			reason: "key command `locked-vault` failed: vault is locked",
		});
		const status = await command(pi);
		expect(status).toContain(
			"locked (exa; key from apiKey): failed: key command `locked-vault` failed: vault is locked",
		);
		expect(status).toContain("vault (exa; key from apiKey): ready");
		expect(status).not.toContain("cmd-key-0123456789");
	});

	// provider-routing: Timeouts and cancellation; a key command is part of the attempt it serves.
	it("bounds a slow key command by the provider's timeout and moves on", async () => {
		server.route("/search", exaSearch([{ url: "https://example.com/a" }]));
		pi = await startWebAccess({
			config: {
				providers: {
					slow: { type: "exa", apiKey: "!sleep 4; printf slow-key-0123456789", baseUrl: server.url, timeoutMs: 1000 },
					fast: { type: "exa", apiKey: "fast-key-0123456789", baseUrl: server.url },
				},
			},
		});
		const started = performance.now();
		const result = await call(pi, "web_search", { query: "q" });
		expect(performance.now() - started).toBeLessThan(3000);
		expect(get(result.structured, "attempts")).toMatchObject([
			{ provider: "slow", outcome: "error", reason: "timeout after 1000 ms" },
			{ provider: "fast", outcome: "ok" },
		]);
		expect(server.at("/search").map((request) => request.headers["x-api-key"])).toEqual(["fast-key-0123456789"]);
	});

	// provider-routing: Timeouts and cancellation (Key command already running).
	it("moves the key command's deadline again for every call that joins it", async () => {
		const counter = await slowVault(bin, "slow", 3.2);
		server.route("/search", exaSearch([{ url: "https://example.com/a" }]));
		pi = await startWebAccess({
			config: { providers: { slow: { type: "exa", apiKey: "!slow", baseUrl: server.url, timeoutMs: 2000 } } },
			env: { PATH: bin.path() },
		});
		let joinedAt = await cancelledSearch(pi, () => existsSync(counter));
		await reachMoment(joinedAt, 800, 1500);
		joinedAt = await cancelledSearch(pi);
		await reachMoment(joinedAt, 800, 1500);
		joinedAt = await cancelledSearch(pi);
		await reachMoment(joinedAt, 800, 1500);
		const result = await call(pi, "web_search", { query: "q" });
		expect({ error: result.isError ? result.text : undefined, runs: await runCount(counter) }).toEqual({
			error: undefined,
			runs: 1,
		});
	});

	// web-access-configuration: Key expression syntax (Literal key, Environment variable).
	it("reads keys from environment variables and literals, honouring $$ and $! escapes", async () => {
		server.route("/search", exaSearch([]));
		pi = await startWebAccess({
			config: {
				providers: {
					unset: { type: "exa", apiKey: "$PI_WEB_ACCESS_UNSET_KEY", baseUrl: server.url },
					// biome-ignore lint/suspicious/noTemplateCurlyInString: `${NAME}` is the key-expression syntax under test, not a template.
					env: { type: "exa", apiKey: "${PI_WEB_ACCESS_TEST_KEY}", baseUrl: server.url },
					dollar: { type: "exa", apiKey: "$$literal-key", baseUrl: server.url },
					bang: { type: "exa", apiKey: "$!bang-key", baseUrl: server.url },
				},
			},
			env: { PI_WEB_ACCESS_TEST_KEY: "env-key-0123456789", PI_WEB_ACCESS_UNSET_KEY: undefined },
		});
		const result = await call(pi, "web_search", { query: "q", provider: "unset" });
		expect(result.text).toBe(
			"web_search: provider unset failed: no credentials: environment variable PI_WEB_ACCESS_UNSET_KEY is not set",
		);
		for (const provider of ["env", "dollar", "bang"]) await call(pi, "web_search", { query: "q", provider });
		expect(server.at("/search").map((request) => request.headers["x-api-key"])).toEqual([
			"env-key-0123456789",
			"$literal-key",
			"!bang-key",
		]);
	});

	// web-access-configuration: Credential sources (Pi provider credentials, Explicit key wins).
	// sub2api-providers: Sub2API credentials and endpoints come from Pi's provider.
	it("reuses a Pi provider's key, model headers and base URL, unless the entry has its own key", async () => {
		server.route("/v1/alpha/search", alphaSearch([{ url: "https://go.dev/dl/" }]));
		server.route("/v1/responses", responsesStream([webSearchCall(["https://go.dev/dl/"]), message("Go 1.27.3")]));
		pi = await startWebAccess({
			models: {
				gw: piProvider(`${server.url}/v1`, "gpt-test", { key: "gw-key-0123456789", headers: { "X-Extra": "1" } }),
			},
			config: {
				providers: {
					search: { type: "sub2api-search", provider: "gw", model: "gpt-test" },
					codex: { type: "sub2api-codex", provider: "gw", model: "gpt-test" },
					own: { type: "sub2api-search", provider: "gw", model: "gpt-test", apiKey: "own-key-0123456789" },
				},
			},
		});
		for (const provider of ["search", "codex", "own"]) await call(pi, "web_search", { query: "go", provider });
		const seen = server.requests.map(({ path, headers: { authorization, "x-extra": extra, originator } }) => ({
			path,
			authorization,
			extra,
			originator,
		}));
		expect(seen).toEqual([
			{ path: "/v1/alpha/search", authorization: "Bearer gw-key-0123456789", extra: "1", originator: "codex_cli_rs" },
			{ path: "/v1/responses", authorization: "Bearer gw-key-0123456789", extra: "1", originator: undefined },
			{
				path: "/v1/alpha/search",
				authorization: "Bearer own-key-0123456789",
				extra: undefined,
				originator: "codex_cli_rs",
			},
		]);
	});

	// sub2api-providers: Sub2API credentials and endpoints come from Pi's provider (Pi provider without a chat model).
	// provider-routing: Timeouts and cancellation.
	it("reuses a Pi provider that has only decision or image models, or none", async () => {
		server.route("/v1/alpha/search", alphaSearch([{ url: "https://go.dev/dl/" }]));
		const base = `${server.url}/v1`;
		const shared = { apiKey: "gw-key-0123456789", headers: { "X-Extra": "1" } };
		const decision = { type: "classifier", id: "judge", api: "openai-decisions", contextWindow: 32_768, baseUrl: base };
		const entry = { type: "sub2api-search", model: "gpt-test" };
		pi = await startWebAccess({
			extensions: [PACKAGE, GATEWAY],
			env: { FIXTURE_GATEWAY_URL: base },
			models: {
				decisions: { ...shared, baseUrl: `${server.url}/elsewhere/v1`, models: [decision] },
				images: { ...shared, models: [{ type: "image", id: "img", api: "openrouter-images", baseUrl: base }] },
				empty: { ...shared, baseUrl: base },
				slow: { baseUrl: base, oauth: "radius" },
			},
			auth: { slow: { type: "oauth", access: "expired", refresh: "r", expires: 1, gateway: server.url } },
			config: {
				providers: {
					decisions: { ...entry, provider: "decisions" },
					images: { ...entry, provider: "images" },
					empty: { ...entry, provider: "empty" },
					gateway: { ...entry, provider: "gateway" },
					slow: { ...entry, provider: "slow", timeoutMs: 1000 },
				},
			},
		});
		const status = await command(pi);
		for (const provider of ["decisions", "images", "empty", "gateway"]) {
			expect(status).toContain(`${provider} (sub2api-search, gpt-test; Pi provider ${provider}): ready`);
			const result = await call(pi, "web_search", { query: "go", provider });
			expect(result.isError, result.text).toBe(false);
		}
		expect(
			server.requests.map(({ path, headers: { authorization, "x-extra": extra } }) => ({ path, authorization, extra })),
		).toEqual(
			Array.from({ length: 4 }, () => ({
				path: "/v1/alpha/search",
				authorization: "Bearer gw-key-0123456789",
				extra: "1",
			})),
		);
		// Refreshing the sign-in takes longer than the attempt may.
		server.route("/v1/oauth/token", { status: 500, text: "late", delayMs: 3000 });
		const started = performance.now();
		const slow = await call(pi, "web_search", { query: "go", provider: "slow" });
		expect(slow.text).toBe("web_search: provider slow failed: timeout after 1000 ms");
		expect(performance.now() - started).toBeLessThan(2000);
	});

	// web-access-configuration: Inspection command (Provider that Pi does not know, Provider without a base URL).
	// sub2api-providers: Sub2API credentials and endpoints come from Pi's provider (Pi provider missing).
	it("gives the same reason in the status and in the call for an entry without an endpoint, and runs no key command", async () => {
		const marker = join(bin.dir, "ran");
		server.route("/v1/alpha/search", alphaSearch([{ url: "https://go.dev/dl/" }]));
		const entry = { type: "sub2api-search", model: "gpt-test" };
		pi = await startWebAccess({
			models: { bare: { apiKey: "gw-key-0123456789" } },
			config: {
				providers: {
					typo: { ...entry, provider: "nope", apiKey: "own-key-0123456789" },
					typoCommand: { ...entry, provider: "nope", apiKey: `!touch '${marker}'; echo own-key-0123456789` },
					bare: { ...entry, provider: "bare" },
					bareCommand: { ...entry, provider: "bare", apiKey: `!touch '${marker}'; echo own-key-0123456789` },
					standalone: { ...entry, provider: "nope", apiKey: "own-key-0123456789", baseUrl: `${server.url}/v1` },
				},
			},
		});
		const status = await command(pi);
		for (const [provider, reason] of [
			["typo", 'Pi provider "nope" not found'],
			["typoCommand", 'Pi provider "nope" not found'],
			["bare", "no base URL"],
			["bareCommand", "no base URL"],
		] as const) {
			expect(status).toMatch(new RegExp(`^ {2}${provider} \\(.*\\): failed: ${reason}$`, "m"));
			const result = await call(pi, "web_search", { query: "go", provider });
			expect(result.text).toBe(`web_search: provider ${provider} failed: ${reason}`);
		}
		expect(existsSync(marker)).toBe(false);
		expect(server.requests).toEqual([]);
		expect((await call(pi, "web_search", { query: "go", provider: "standalone" })).isError).toBe(false);
		expect(server.requests.map(({ headers: { authorization } }) => authorization)).toEqual([
			"Bearer own-key-0123456789",
		]);
	});

	// sub2api-providers: Sub2API credentials and endpoints come from Pi's provider (Pi provider missing).
	// provider-routing: Fallback on failure (Provider without credentials).
	it("skips a provider whose Pi provider does not exist, without sending a request", async () => {
		server.route("/search", exaSearch([{ url: "https://example.com/a" }]));
		pi = await startWebAccess({
			config: {
				providers: {
					gone: { type: "sub2api-search", provider: "nope", model: "gpt-test" },
					exa: { type: "exa", apiKey: "exa-key-0123456789", baseUrl: server.url },
				},
			},
		});
		const result = await call(pi, "web_search", { query: "q" });
		expect(get(result.structured, "attempts")).toEqual([
			{ provider: "gone", outcome: "skipped", reason: 'Pi provider "nope" not found' },
			{ provider: "exa", outcome: "ok", latencyMs: expect.any(Number) },
		]);
		expect(server.requests.map((request) => request.path)).toEqual(["/search"]);
	});

	// Design risk "Credential leakage through error text": keys never reach the model.
	it("redacts the key when a backend echoes it in an error", async () => {
		server.route("/search", {
			status: 401,
			json: { error: "Invalid API key exa-key-0123456789", tag: "INVALID_API_KEY" },
		});
		pi = await startWebAccess({
			config: { providers: { exa: { type: "exa", apiKey: "exa-key-0123456789", baseUrl: server.url } } },
		});
		const result = await call(pi, "web_search", { query: "q" });
		expect(result.text).toBe(
			"web_search: provider exa failed: 401 key rejected or missing: Invalid API key <redacted>",
		);
	});
});
