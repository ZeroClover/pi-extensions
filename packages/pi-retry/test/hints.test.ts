import { afterEach, describe, expect, it } from "vitest";
import { conversation, failure, type Pi, reply, text, waitFor } from "../../../tools/e2e/src/index.ts";
import { gap, notices, records, request, startRetry, userTexts } from "./fixtures.ts";

let pi: Pi | undefined;

afterEach(async () => {
	await pi?.dispose();
	pi = undefined;
});

const TEXT_HINT =
	"429 Rate limit reached for gpt-4o in organization org-abc on tokens per min (TPM): Limit 30000, Used 29000, Requested 2000. Please try again in 1.2s.";

const openGate = { retry: { enabled: false, provider: { maxRetries: 0 } }, cacheWarming: "off" } as const;
const allowance = "429 Rate limit exceeded. Monthly Google AI Ultra allowance reached";
const noReset = "pi-retry: not retrying: quota or billing limit without a reset time";

describe("Google AI Ultra", () => {
	// retry-hints: Google AI Ultra allowance resets (first qualifying hint wins).
	it.each([
		{
			headers: { "retry-after-ms": "30000", "retry-after": "300" },
			reset: "6m",
			source: "5m (header retry-after)",
			seconds: 301,
			limit: 300_000,
		},
		{ headers: { "retry-after": "30" }, reset: "7m", source: "7m (text resets in)", seconds: 421, limit: 1_800_000 },
	])("counts down the full $source before cancellation", async ({ headers, reset, source, seconds, limit }) => {
		pi = await startRetry({ settings: openGate, config: { maxRetryAfterMs: limit } });
		pi.provider.respond(failure(`${allowance} (resets in ${reset}).`, { status: 429, headers }));
		const run = pi.prompt("allowance reset");
		await waitFor("reset countdown", () => pi?.ui.currentStatus("pi-retry") !== undefined);
		const countdown = pi.ui.status("pi-retry").find((status) => status !== undefined);
		await pi.prompt("/retry cancel");
		await run;
		expect(notices(pi)).toEqual([
			expect.stringContaining(
				`pi-retry: quota (quota: Monthly Google AI Ultra allowance reached; provider asked to wait ${source}`,
			),
			"pi-retry: retry cancelled",
		]);
		expect(countdown).toBe(`retry 1/10 in ${seconds}s`);
		expect(records(pi)).toEqual([]);
		expect(pi.provider.requests).toHaveLength(1);
	});

	// retry-hints: Google AI Ultra allowance resets (compound resets and gated-off headers).
	it("rejects the entire compound reset even when its first component fits", async () => {
		pi = await startRetry({ config: { maxRetries: 0, maxRetryAfterMs: 18_000_000 } });
		for (const reset of ["(resets in 5h 18m)", "Resets in 12d 4h.", "Resets in 1d 0h."]) {
			pi.provider.respond(failure(`${allowance} ${reset}`, { status: 429, headers: { "retry-after": "300" } }));
			await pi.prompt(reset);
		}
		expect(notices(pi)).toEqual(
			["5h 18m", "292h", "24h"].map(
				(duration) => `pi-retry: not retrying: provider asked to wait ${duration}, limit is 5h`,
			),
		);
	});

	// retry-hints: Google AI Ultra allowance resets. error-classification: Final decision precedence.
	it("keeps the limit and forced stops ahead of a forced allowance retry, then backs off without a reset", async () => {
		pi = await startRetry({
			settings: openGate,
			config: { maxRetryAfterMs: 299_000, patterns: { retryable: ["allowance"], nonRetryable: ["stop"] } },
		});
		pi.provider.respond(
			failure(allowance, { status: 429, headers: { "retry-after-ms": "30000", "retry-after": "300" } }),
		);
		const run = pi.prompt("limit");
		await waitFor("limit notice", () => !!pi && notices(pi).length > 0);
		if (pi.ui.currentStatus("pi-retry")) await pi.prompt("/retry cancel");
		await run;
		expect(notices(pi)[0]).toBe("pi-retry: not retrying: provider asked to wait 5m, limit is 4m 59s");
		pi.provider.respond(failure(`${allowance}. stop`), failure(`${allowance}. Try again in 30s.`), reply(text("ok")));
		await pi.prompt("stop");
		expect(notices(pi).at(-1)).toContain("matches nonRetryable pattern");
		await pi.prompt("forced");
		expect(records(pi)).toMatchObject([
			{ category: "quota", delayMs: expect.toSatisfy((ms: number) => ms >= 75 && ms <= 100) },
		]);
		expect(records(pi)[0]).not.toHaveProperty("hintSource");
	});

	// retry-hints: Google AI Ultra allowance resets (diagnostic and text candidates).
	it("continues past short candidates within the same source", async () => {
		pi = await startRetry({ config: { maxRetries: 0 } });
		pi.provider.respond(
			failure(`${allowance}. Resets in 7m.`, {
				diagnostics: [{ type: "gateway", timestamp: 0, details: { retryAfterMs: 30000, retryDelay: "310s" } }],
			}),
			failure(`${allowance}. Resets in 1m. Resets in 7m.`),
		);
		await pi.prompt("diagnostic");
		await pi.prompt("text");
		expect(notices(pi)).toEqual([
			expect.stringContaining("5m 10s (diagnostic retryDelay)"),
			expect.stringContaining("7m (text resets in)"),
		]);
	});

	// retry-hints: Header capture gate (Google status without headers), Google AI Ultra allowance resets (ordinary hints).
	it("keeps short waits on per-minute throttles, ordinary quotas and status-only Google SDK responses", async () => {
		pi = await startRetry({ settings: openGate });
		const short = { status: 429, headers: { "retry-after": "1" } };
		const cases = [
			{
				response: failure("Rate limit exceeded for model gemini (requests per minute)", {
					...short,
					api: "google-interactions",
				}),
				category: "rate_limit",
				source: "header retry-after",
			},
			{ response: failure("insufficient_quota", short), category: "quota", source: "header retry-after" },
			{
				response: failure("You've reached today's request limit", short),
				category: "quota",
				source: "header retry-after",
			},
			...["google-generative-ai", "google-vertex"].map((api) => ({
				response: failure('{"retryDelay":"1s"}', { status: 429, api }),
				category: "rate_limit",
				source: "text retryDelay",
			})),
		];
		for (const { response, category, source } of cases) {
			const index = pi.provider.requests.length;
			pi.provider.respond(response, reply(text("ok")));
			await pi.prompt("ordinary wait");
			expect(records(pi).at(-1)).toMatchObject({ category, hintSource: source, delayMs: 1250 });
			expect(gap(pi, index)).toBeGreaterThanOrEqual(1250);
		}
	}, 15_000);

	// error-classification: Provider vocabulary. retry-hints: Google AI Ultra allowance resets.
	it("never treats a default wait as an allowance reset or permission to use the plan", async () => {
		pi = await startRetry({ settings: openGate, config: { maxRetries: 0, maxRetryAfterMs: 0 } });
		const cases = [
			failure("You've reached your monthly Google AI Ultra allowance", {
				status: 429,
				headers: { "retry-after": "30" },
			}),
			failure("You've reached today's usage limit", {
				api: "google-interactions",
				status: 429,
				headers: { "retry-after": "299" },
			}),
			failure("You've reached today's allowance. Learn more: https://ai.dev/connect", {
				status: 429,
				headers: { "retry-after-ms": "30000" },
			}),
			failure(allowance, {
				diagnostics: [
					{ type: "gateway", timestamp: 0, details: { retryAfterMs: 30000, retryAfter: "299", retryDelay: "30s" } },
				],
			}),
			failure(`${allowance}. Try again in 30s. Resets in 4m.`),
		];
		const denied = [
			failure("Rate limit exceeded (limit: 0 requests per day). gemini is not available on the Google AI Ultra plan.", {
				status: 429,
				headers: { "retry-after": "30" },
			}),
			failure("Not supported for per-user quota. gemini is not available on the Google AI Ultra plan.", {
				status: 400,
				headers: { "retry-after": "30" },
			}),
			failure("Payment Required. Your Google account does not have an eligible Google AI Ultra plan.", {
				status: 402,
				headers: { "retry-after": "30" },
			}),
		];
		for (const response of [...cases, ...denied]) {
			pi.provider.respond(response);
			await pi.prompt("check access");
		}
		expect(pi.provider.requests).toHaveLength(cases.length + denied.length);
		expect(records(pi)).toEqual([]);
		expect(notices(pi)).toEqual([
			...cases.map(() => noReset),
			...denied.map(() => expect.stringMatching(/^pi-retry: not retrying: auth:/)),
		]);
	});
});

describe("Anthropic response attribution", () => {
	const api = "anthropic-messages";
	const rejected = { status: 400, headers: { "retry-after": "30" } };
	const throttle = { api, status: 429, headers: { "retry-after": "1" } };
	for (const type of ["anthropic_thread_fallback", "anthropic_strict_tools_fallback"]) {
		const fallback = { type, timestamp: 0, error: { message: "400 invalid_request_error: retry after 30s" } };
		// error-classification: Classification inputs. retry-hints: Header capture gate (Anthropic fallbacks).
		it.each([
			{ stage: "connection", error: "Connection error.", response: rejected },
			{ stage: "stream", error: "Connection closed.", response: { priorResponses: [rejected], status: 200 } },
		])(
			`ignores the rejected response on ${type} $stage failure and honours the next throttle`,
			async ({ error, response }) => {
				pi = await startRetry({ settings: openGate, config: { maxRetryAfterMs: 2000 } });
				pi.provider.respond(failure(error, { api, ...response, diagnostics: [fallback] }), reply(text("recovered")));
				await pi.prompt("fallback");
				expect(records(pi)).toMatchObject([
					{ category: "transport", delayMs: expect.toSatisfy((ms: number) => ms >= 75 && ms <= 100) },
				]);
				expect(records(pi)[0]).not.toHaveProperty("hintSource");
				expect(notices(pi).at(-1)).toBe("pi-retry: succeeded on retry 1");
				await pi.prompt("/retry");
				expect(pi.ui.notices.at(-1)?.message).toContain("headerHints: on");
				pi.provider.respond(
					failure("Too Many Requests", {
						...throttle,
						diagnostics: [{ type: "provider_transport_failure", timestamp: 0 }],
					}),
					reply(text("ok")),
				);
				await pi.prompt("ordinary throttle");
				expect(records(pi).at(-1)).toMatchObject({
					category: "rate_limit",
					hintSource: "header retry-after",
					delayMs: 1250,
				});
				expect(gap(pi, 2)).toBeGreaterThanOrEqual(1250);
			},
		);
	}

	// retry-hints: Header capture gate (Anthropic fallback without a final HTTP response).
	it("uses final diagnostic and text waits even when the rejected attempt asked for longer", async () => {
		pi = await startRetry({ settings: openGate, config: { maxRetries: 0 } });
		const fallback = { type: "anthropic_thread_fallback", timestamp: 0 };
		pi.provider.respond(
			failure("Connection error. Try again in 2s.", { api, ...rejected, diagnostics: [fallback] }),
			failure("Connection error.", {
				api,
				...rejected,
				diagnostics: [fallback, { type: "gateway", timestamp: 0, details: { retryAfter: 3 } }],
			}),
		);
		await pi.prompt("final text");
		await pi.prompt("final diagnostic");
		expect(notices(pi)).toEqual([
			expect.stringContaining("transport: Connection error; provider asked to wait 2s (text try again in)"),
			expect.stringContaining("transport: Connection error; provider asked to wait 3s (diagnostic retryAfter)"),
		]);
	});

	// retry-hints: Response capture window (Unexpected second capture).
	it("still closes the gate for unmarked double responses after a recognised fallback", async () => {
		pi = await startRetry({ settings: openGate, config: { maxRetries: 0 } });
		const double = { api, priorResponses: [rejected], status: 200 };
		pi.provider.respond(
			failure("Connection closed.", {
				...double,
				diagnostics: [{ type: "anthropic_strict_tools_fallback", timestamp: 0 }],
			}),
			failure("Connection closed.", double),
			failure("Too Many Requests", throttle),
		);
		await pi.prompt("known");
		await pi.prompt("/retry");
		expect(pi.ui.notices.at(-1)?.message).toContain("headerHints: on");
		await pi.prompt("unexpected");
		await pi.prompt("/retry");
		expect(pi.ui.notices.at(-1)?.message).toContain("headerHints: off (several responses arrived for one request)");
		await pi.prompt("later");
		expect(notices(pi).at(-1)).toBe("pi-retry: giving up after 0 retries: rate_limit: Too Many Requests");
	});
});

describe("provider-requested waits", () => {
	// retry-hints: Text hints, Acceptance limit, Header capture gate. retry-scheduling: Cancellable wait.
	// retry-controls: Queued messages.
	it("waits as long as the provider asks, also when the user types meanwhile, and never past the limit", async () => {
		// A 3 s limit (design D6 says 1 s) so that the 1.2 s hints of this session are accepted and the 5 s one is not.
		pi = await startRetry({ config: { maxRetryAfterMs: 3000 } });

		pi.provider.respond(failure(TEXT_HINT, { status: 429 }), reply(text("ok")));
		await pi.prompt("text hint");
		expect(gap(pi, 0)).toBeGreaterThanOrEqual(1450);
		expect(records(pi).at(-1)).toMatchObject({ hintSource: "text try again in", delayMs: 1450 });

		pi.provider.respond(failure("429 Too Many Requests. Please try again in 5s.", { status: 429 }));
		await pi.prompt("over the limit");
		expect(pi.provider.requests).toHaveLength(3);
		expect(notices(pi).at(-1)).toBe("pi-retry: not retrying: provider asked to wait 5s, limit is 3s");

		// Pi's default cacheWarming shares the response hook with warming requests, so headers are not attributable.
		pi.provider.respond(
			failure("429 Too Many Requests", { status: 429, headers: { "retry-after": "1" } }),
			reply(text("ok")),
		);
		await pi.prompt("header without the gate");
		const unattributed = records(pi).at(-1);
		expect(unattributed).not.toHaveProperty("hintSource");
		// The backoff of `baseDelayMs: 100`, not the header's 1 s.
		expect(unattributed).toMatchObject({ delayMs: expect.toSatisfy((ms: number) => ms <= 100) });
		await pi.prompt("/retry");
		expect(pi.ui.notices.at(-1)?.message).toContain("headerHints: off (cacheWarming is not off)");

		pi.provider.respond(failure(TEXT_HINT, { status: 429 }), reply(text("ok")));
		const run = pi.prompt("hinted wait with a message");
		await waitFor("the hinted wait", () => pi?.ui.currentStatus("pi-retry") !== undefined);
		await pi.session.steer("one more thing");
		await run;
		const failed = pi.provider.requests.length - 2;
		expect(gap(pi, failed)).toBeGreaterThanOrEqual(1450);
		expect(userTexts(conversation(request(pi, failed + 1))).at(-1)).toBe("one more thing");
	});

	// retry-hints: Text hints ("Google AI Ultra compound reset duration", "Google AI Ultra multi-day reset duration").
	it("parses space-separated compound and day-unit reset durations from Google AI Ultra messages", async () => {
		pi = await startRetry({ config: { maxRetries: 1 } });

		pi.provider.respond(
			failure(
				"429 Rate limit exceeded (tokens per month) Monthly Google AI Ultra allowance reached (resets in 5h 18m). Use a Gemini API key until then. Learn more: https://ai.dev/connect",
				{ status: 429, api: "google-interactions" },
			),
		);
		await pi.prompt("compound hour-minute reset");
		expect(pi.provider.requests).toHaveLength(1);
		expect(notices(pi).at(-1)).toBe("pi-retry: not retrying: provider asked to wait 5h 18m, limit is 30m");

		pi.provider.respond(
			failure(
				"429 You've reached your monthly Google AI Ultra allowance in third-party apps. Resets in 12d 4h. Learn more: https://ai.dev/connect",
				{ status: 429, api: "google-interactions" },
			),
		);
		await pi.prompt("multi-day reset");
		expect(pi.provider.requests).toHaveLength(2);
		expect(notices(pi).at(-1)).toBe("pi-retry: not retrying: provider asked to wait 292h, limit is 30m");

		pi.provider.respond(
			failure("429 Rate limit exceeded. Resets in 1s 200ms.", { status: 429, api: "google-interactions" }),
			reply(text("ok")),
		);
		await pi.prompt("short compound reset");
		expect(records(pi).at(-1)).toMatchObject({ hintSource: "text resets in", delayMs: 1450 });
		expect(gap(pi, 2)).toBeGreaterThanOrEqual(1450);
	});
});
