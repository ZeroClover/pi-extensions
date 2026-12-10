import { afterEach, describe, expect, it } from "vitest";
import { failure, type Pi, reply, text } from "../../../tools/e2e/src/index.ts";
import { gap, notices, records, startRetry } from "./fixtures.ts";

let pi: Pi | undefined;

afterEach(async () => {
	await pi?.dispose();
	pi = undefined;
});

describe("provider-requested header waits", () => {
	// retry-hints: Header hints, Header capture gate.
	it("honours a retry-after header when Pi's settings make it attributable", async () => {
		pi = await startRetry({ settings: { retry: { enabled: false }, cacheWarming: "off" } });
		pi.provider.respond(
			failure("429 Too Many Requests", { status: 429, headers: { "retry-after": "1" } }),
			reply(text("ok")),
		);
		await pi.prompt("header hint");
		expect(records(pi).at(-1)).toMatchObject({ hintSource: "header retry-after", delayMs: 1250 });
		expect(gap(pi, 0)).toBeGreaterThanOrEqual(1250);
	});

	// retry-hints: Header capture gate ("Bedrock adapter").
	it("keeps header hints on for the session after a Bedrock throttle the AWS SDK retried", async () => {
		pi = await startRetry({ settings: { retry: { enabled: false }, cacheWarming: "off" } });
		const throttle = { status: 429, headers: { "retry-after": "1" } };
		pi.provider.respond(
			failure("Throttling error: Too many requests, please wait before trying again.", {
				...throttle,
				priorResponses: [throttle],
				api: "bedrock-converse-stream",
			}),
			reply(text("ok")),
		);
		await pi.prompt("bedrock throttle");
		const bedrock = records(pi).at(-1);
		expect(bedrock).not.toHaveProperty("hintSource");
		expect(bedrock).toMatchObject({ delayMs: expect.toSatisfy((ms: number) => ms <= 100) });

		pi.provider.respond(failure("429 Too Many Requests", throttle), reply(text("ok")));
		await pi.prompt("header hint after bedrock");
		expect(records(pi).at(-1)).toMatchObject({ hintSource: "header retry-after", delayMs: 1250 });
	});

	// retry-hints: Header capture gate ("Codex adapter"). error-classification: Provider vocabulary ("Codex usage limit
	// without a reset time").
	it("honours a retry-after header on a Codex 429 that Pi renders as a usage limit without a reset time", async () => {
		pi = await startRetry({ settings: { retry: { enabled: false }, cacheWarming: "off" } });
		pi.provider.respond(
			failure("You have hit your ChatGPT usage limit.", {
				status: 429,
				headers: { "retry-after": "1" },
				api: "openai-codex-responses",
			}),
			reply(text("ok")),
		);
		await pi.prompt("codex 429");
		expect(records(pi).at(-1)).toMatchObject({
			category: "rate_limit",
			hintSource: "header retry-after",
			delayMs: 1250,
		});
		expect(gap(pi, 0)).toBeGreaterThanOrEqual(1250);
	});

	// retry-hints: Header hints ("Google AI Ultra short default Retry-After on allowance error",
	// "Google AI Ultra real reset header on allowance error", "Google AI Ultra per-minute rate limit keeps short Retry-After").
	it("ignores short default Retry-After headers on Google AI Ultra allowance errors while keeping real resets and per-minute waits", async () => {
		pi = await startRetry({
			settings: { retry: { enabled: false }, cacheWarming: "off" },
			config: { maxRetries: 0 },
		});

		// Short default Retry-After (< 300s) on a monthly-allowance 429 is ignored so the quota error stops.
		pi.provider.respond(
			failure(
				"429 You've reached your monthly Google AI Ultra allowance in third-party apps. Learn more: https://ai.dev/connect",
				{ status: 429, headers: { "retry-after": "30" }, api: "google-interactions" },
			),
		);
		await pi.prompt("short default retry-after on allowance");
		expect(notices(pi).at(-1)).toBe("pi-retry: not retrying: quota or billing limit without a reset time");

		// A real reset header (>= 300s) on a monthly-allowance 429 is kept from `header retry-after`.
		pi.provider.respond(
			failure(
				"429 You've reached your monthly Google AI Ultra allowance in third-party apps. Resets in 10m. Learn more: https://ai.dev/connect",
				{ status: 429, headers: { "retry-after": "600" }, api: "google-interactions" },
			),
		);
		await pi.prompt("real reset header on allowance");
		expect(notices(pi).at(-1)).toMatch(
			/^pi-retry: giving up after 0 retries: quota: .+; provider asked to wait 10m \(header retry-after\)$/,
		);

		// A 7m text reset without headers is accepted within the default 30m limit.
		pi.provider.respond(
			failure(
				"429 Rate limit exceeded (tokens per month) Monthly Google AI Ultra allowance reached (resets in 7m). Use a Gemini API key until then. Learn more: https://ai.dev/connect",
				{ status: 429, api: "google-interactions" },
			),
		);
		await pi.prompt("accepted 7m text reset");
		expect(notices(pi).at(-1)).toMatch(
			/^pi-retry: giving up after 0 retries: quota: .+; provider asked to wait 7m \(text resets in\)$/,
		);

		await pi.dispose();
		pi = await startRetry({ settings: { retry: { enabled: false }, cacheWarming: "off" } });

		// A per-minute rate limit on google-interactions still honours a short Retry-After header.
		pi.provider.respond(
			failure("429 Rate limit exceeded", {
				status: 429,
				headers: { "retry-after": "1" },
				api: "google-interactions",
			}),
			reply(text("ok")),
		);
		await pi.prompt("per-minute retry-after");
		expect(records(pi).at(-1)).toMatchObject({
			category: "rate_limit",
			hintSource: "header retry-after",
			delayMs: 1250,
		});
		expect(gap(pi, 0)).toBeGreaterThanOrEqual(1250);
	});
});
