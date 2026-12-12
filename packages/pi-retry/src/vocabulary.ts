/** Every category a failure can receive. */
export type Category =
	| "rate_limit"
	| "overloaded"
	| "server_error"
	| "timeout"
	| "transport"
	| "quota"
	| "auth"
	| "not_found"
	| "invalid_request"
	| "content_policy"
	| "context_overflow"
	| "unknown";

/** Categories that never succeed on a plain retry; `quota` succeeds only after its reset time. */
type DeterministicCategory = "context_overflow" | "auth" | "not_found" | "content_policy" | "invalid_request" | "quota";
type TransientCategory = "rate_limit" | "overloaded" | "timeout" | "transport" | "server_error";

interface Rule<C extends Category = Category> {
	pattern: RegExp;
	category: C;
}

// Pi 1.10's utils/retry.js and api/google-interactions-errors.js: the adapter can append a monthly
// allowance to a generic throttle. The less specific wording alone doesn't identify an Ultra account.
export const ALLOWANCE =
	/reached (?:your monthly|today's) .*?(?:allowance|limit)|Monthly Google AI Ultra allowance reached/i;
export const ULTRA_EVIDENCE = /Google AI Ultra|https:\/\/ai\.dev\/connect\b/i;

/**
 * Deterministic wording, tested in this order of categories. Pi's `isContextOverflow` runs before these, so the
 * overflow group only adds wording Pi does not know.
 */
export const DETERMINISTIC_RULES: readonly Rule<DeterministicCategory>[] = [
	// Overflow: LiteLLM `ContextWindowExceededError`, OpenAI `context_length_exceeded`, Anthropic HTTP 413 type. Since
	// Pi 1.5, `isContextOverflow` recognises LiteLLM's prose `Context Window exceeded`; it needs the spaces, so the first
	// rule still classifies the bare class name and the underscore form.
	{ pattern: /context.?window.?exceeded/i, category: "context_overflow" },
	{ pattern: /context.?length.?exceeded/i, category: "context_overflow" },
	// Pi checks this complete identifier in the message text. It may also arrive only in a diagnostic code.
	{ pattern: /(?<![a-z0-9_])request_too_large(?![a-z0-9_])/i, category: "context_overflow" },

	// Auth: Anthropic `authentication_error` / `permission_error`, OpenAI `invalid_api_key`, gRPC `UNAUTHENTICATED` /
	// `PERMISSION_DENIED`, Bedrock `AccessDeniedException`, LiteLLM `AuthenticationError` / `PermissionDeniedError`.
	{ pattern: /authentication.?(?:error|failed)/i, category: "auth" },
	{ pattern: /permission.?(?:error|denied)/i, category: "auth" },
	{ pattern: /invalid.?api.?key|incorrect api key|invalid x-api-key|api key not valid/i, category: "auth" },
	{ pattern: /unauthenticated|(?<![a-z])unauthori[sz]ed/i, category: "auth" },
	{ pattern: /access.?denied/i, category: "auth" },
	// Zhipu/Z.ai's 429s about what a credential may do, which waiting cannot fix: a model outside the plan (1311) and an
	// API key of the wrong product type (1315). Same sources as the quota group below.
	{ pattern: /"code"\s*:\s*"?(?:1311|1315)(?![0-9])/i, category: "auth" },
	{
		pattern:
			/订阅套餐暂未开放|仅限企业编程套餐|subscription plan does not yet include access|API Key is limited to enterprise coding package/i,
		category: "auth",
	},
	// Google Interactions appends these for unsupported models (400/429) and ineligible accounts (402/403).
	{
		pattern: /is not available on the Google AI Ultra plan|does not have an eligible Google AI Ultra plan/i,
		category: "auth",
	},

	// Not found: Anthropic `not_found_error`, OpenAI `model_not_found`, gRPC `NOT_FOUND`, LiteLLM `NotFoundError`,
	// Bedrock `ResourceNotFoundException`. The look-behind keeps `ENOTFOUND` (a DNS failure) out.
	{ pattern: /(?<![a-z])not[ _]?found/i, category: "not_found" },
	{ pattern: /ResourceNotFound/i, category: "not_found" },
	{ pattern: /does not exist or you do not have access/i, category: "not_found" },

	// Content policy: OpenAI `content_policy_violation`, LiteLLM `ContentPolicyViolationError`, Azure `content_filter`.
	{ pattern: /content.?policy/i, category: "content_policy" },
	{ pattern: /content.?filter/i, category: "content_policy" },

	// Quota: Pi's non-retryable list without its plain `quota exceeded` (Google uses it for per-minute limits), OpenAI
	// `insufficient_quota` and its billing text, LiteLLM `BudgetExceededError`, HTTP 402 wording, ChatGPT (including
	// the workplace `subscription_sharing_workplace_individual_usage_limit_exceeded`) and OpenCode subscription limits,
	// Zhipu/Z.ai's account and plan limits from https://docs.bigmodel.cn/cn/faq/api-code and
	// https://docs.z.ai/api-reference/api-code: codes 1113, 1308 (#11537, Pi 1.5), 1309, 1310, 1313, 1314 and 1316-1321,
	// and their wording, which some adapters render without the code.
	// Tested before invalid_request: Anthropic's low-credit error is typed `invalid_request_error`.
	{ pattern: /insufficient_quota/i, category: "quota" },
	{ pattern: /exceeded your current quota/i, category: "quota" },
	{ pattern: /billing/i, category: "quota" },
	{ pattern: /out of budget|budget.?exceeded/i, category: "quota" },
	{ pattern: /payment.?required/i, category: "quota" },
	{ pattern: /usage.?limit/i, category: "quota" },
	{ pattern: /available balance/i, category: "quota" },
	{
		pattern: /"code"\s*:\s*"?(?:1113|1308|1309|1310|1313|1314|1316|1317|1318|1319|1320|1321)(?![0-9])/i,
		category: "quota",
	},
	{
		pattern:
			/使用上限|账户已欠费|套餐已到期|套餐已失效|公平使用策略|insufficient balance|(?:plan|enterprise) package has expired|Weekly\/Monthly Limit Exhausted|Fair Usage Policy/i,
		category: "quota",
	},
	// Google AI Ultra plan (`google-interactions`, Pi 1.9, #12614): monthly or daily allowance reached (HTTP 429).
	{ pattern: ALLOWANCE, category: "quota" },

	// Invalid request: Anthropic/OpenAI `invalid_request_error`, gRPC `INVALID_ARGUMENT`, Bedrock `ValidationException`
	// and Pi's `Validation error:` prefix, LiteLLM `BadRequestError`.
	{ pattern: /invalid.?request/i, category: "invalid_request" },
	{ pattern: /invalid.?argument/i, category: "invalid_request" },
	{ pattern: /validation.?(?:exception|error)/i, category: "invalid_request" },
	{ pattern: /bad.?request/i, category: "invalid_request" },
];

/** Exact adapter messages from Pi's Google and Vertex streams, with the policy meanings of Google's FinishReason. */
export const GOOGLE_DETERMINISTIC_RULES: readonly Rule<DeterministicCategory>[] = [
	{ pattern: /^Google(?: Vertex)? prompt blocked: [^\s.]+/, category: "content_policy" },
	{
		pattern:
			/^Provider stopped with: (?:SAFETY|BLOCKLIST|PROHIBITED_CONTENT|SPII|RECITATION|IMAGE_SAFETY|IMAGE_PROHIBITED_CONTENT|IMAGE_RECITATION|ESCALATION|MODEL_ARMOR)$/,
		category: "content_policy",
	},
	{ pattern: /^Provider stopped with: PUP_LIMITED_DISABLED$/, category: "auth" },
	{ pattern: /^Provider stopped with: MISSING_THOUGHT_SIGNATURE$/, category: "invalid_request" },
];

/**
 * Pi's Codex adapter (`openai-codex-responses`) renders a JSON error body as this message on every 429,
 * a transient `rate_limit_exceeded` included, and on any status whose error `code`, or `type` when `code` is absent,
 * contains `usage_limit_reached`, `usage_not_included` or `rate_limit_exceeded`. It appends ` Try again in ~N min.`
 * only when the body has `resets_at`; `~0 min` means the reset is under 30 s away or already past. Anchored to the
 * whole error message, so it is matched without diagnostics and before the deterministic `usage.?limit` wording and
 * the specific statuses.
 */
export const CODEX_NO_RESET_RULE: Rule<"rate_limit"> = {
	pattern: /^You have hit your ChatGPT usage limit(?: \([^)]*\))?\.(?: Try again in ~0 min\.)?$/,
	category: "rate_limit",
};

/** Transient wording, tested in this order of categories after the specific HTTP statuses. */
export const TRANSIENT_RULES: readonly Rule<TransientCategory>[] = [
	// Rate limits: Pi's `rate.?limit` / `too many requests` / `ResourceExhausted` / `retry delay`, Anthropic
	// `rate_limit_error`, OpenAI `rate_limit_exceeded`, Bedrock `ThrottlingException` and Pi's `Throttling error:`
	// prefix, gRPC `RESOURCE_EXHAUSTED`, Google's per-minute `Quota exceeded for quota metric`, LiteLLM's router.
	{ pattern: /rate.?limit/i, category: "rate_limit" },
	{ pattern: /rate increased too quickly/i, category: "rate_limit" },
	{ pattern: /too many requests/i, category: "rate_limit" },
	{ pattern: /throttl/i, category: "rate_limit" },
	{ pattern: /resource.?(?:has been )?exhausted/i, category: "rate_limit" },
	{ pattern: /quota.?exceeded/i, category: "rate_limit" },
	{ pattern: /no healthy deployment/i, category: "rate_limit" },
	{ pattern: /retry delay/i, category: "rate_limit" },

	// Overload: Pi's list, Anthropic `overloaded_error` (HTTP 529), Google `The model is overloaded`.
	{ pattern: /overloaded/i, category: "overloaded" },
	{ pattern: /at capacity/i, category: "overloaded" },
	{ pattern: /server_busy|servers are currently busy/i, category: "overloaded" },
	{ pattern: /high demand/i, category: "overloaded" },
	{ pattern: /admission ceiling/i, category: "overloaded" },

	// Timeouts: Pi's `timed? out` / `timeout`, gRPC `DEADLINE_EXCEEDED`, Bedrock `ModelTimeoutException`, LiteLLM `Timeout`.
	{ pattern: /timed? ?out/i, category: "timeout" },
	{ pattern: /deadline.?exceeded/i, category: "timeout" },

	// Transport: Pi's network, fetch, socket, WebSocket and premature-stream-end wording, Node error codes, LiteLLM
	// `APIConnectionError`. Pi 1.4: the Codex CLI disconnect relayed by proxies (#11057), gateway stream interruptions
	// (#10920), and node-fetch system errors such as the google-vertex ADC token refresh (#10996).
	// Pi 1.5.1: dropped Anthropic streams relayed by gateways (#11879). Pi 1.6: gateway `Connection closed.`
	// (#12064), bare Node codes (#12128), the Codex WebSocket lifetime limit (#12124).
	{ pattern: /fetch failed|network.?error|getaddrinfo/i, category: "transport" },
	{ pattern: /connection.?(?:error|refused|lost|reset|closed)/i, category: "transport" },
	{ pattern: /ECONNRESET|ECONNREFUSED|ECONNABORTED|ENOTFOUND|EAI_AGAIN|EPIPE/i, category: "transport" },
	{ pattern: /socket hang up|socket connection was closed|other side closed/i, category: "transport" },
	{ pattern: /upstream.?connect|reset before headers/i, category: "transport" },
	{ pattern: /terminated/i, category: "transport" },
	{ pattern: /stream ended before|ended without/i, category: "transport" },
	{ pattern: /http2 request did not get a response|pending stream has been canceled/i, category: "transport" },
	{ pattern: /websocket.?(?:closed|error|connection.?limit.?reached)/i, category: "transport" },
	{ pattern: /cut short after the reply had begun/i, category: "transport" },
	// Pi 1.6.1: interrupted gateway and OpenRouter responses (#12227, #12206).
	{
		pattern: /ended the response before it was complete|stopped before completing the response/i,
		category: "transport",
	},
	{ pattern: /connection to the provider was reset/i, category: "transport" },
	{ pattern: /stream disconnected before completion/i, category: "transport" },
	{ pattern: /stream was interrupted|http\/?2 stream failed/i, category: "transport" },
	// Pi 1.8: gateways can report an upstream SSE failure without an HTTP status.
	{ pattern: /upstream.?sse.?stream.?failed/i, category: "transport" },
	{ pattern: /request to \S+ failed, reason:/i, category: "transport" },

	// Server errors: Pi's `server.?error` / `internal.?error` / `service.?unavailable` / gateway wording, Anthropic
	// `api_error`, gRPC `UNAVAILABLE`, Bedrock `ServiceUnavailableException` / `ModelStreamErrorException` and Pi's
	// `Model stream error:` prefix, OpenAI's "you can retry" guidance, ChatGPT's temporary unavailability, gateway
	// upstream failures relayed as Responses `response.failed` events and codes (#10920, Pi 1.4).
	{ pattern: /server.?error|internal.?error|api_error/i, category: "server_error" },
	{
		pattern: /service.?(?:is.?)?(?:temporarily.?)?unavailable|(?<![a-z])unavailable(?![a-z])/i,
		category: "server_error",
	},
	{ pattern: /model.?stream.?error/i, category: "server_error" },
	{ pattern: /bad gateway/i, category: "server_error" },
	{
		pattern:
			/provider.?returned.?(?:an.?)?error|unable to forward upstream|upstream.?request.?failed|upstream_stream_read_error/i,
		category: "server_error",
	},
	{ pattern: /exceeded request buffer limit while retrying upstream/i, category: "server_error" },
	{ pattern: /you can retry your request|try your request again|please retry your request/i, category: "server_error" },
	// Pi 1.6.1: OpenRouter and Mistral finish errors, gateway generation failures (#12206, #12227, #12407).
	{ pattern: /provider finish_reason: error\b|provider stopped with: error\b/i, category: "server_error" },
	// Pi 1.8: Gemini and Vertex can stop on a malformed response.
	{ pattern: /provider stopped with: malformed_response\b/i, category: "server_error" },
	{ pattern: /returned an empty response|reported a failure while generating the response/i, category: "server_error" },
	{ pattern: /repeat the request later/i, category: "server_error" },
];

/** HTTP statuses that decide the category before transient wording does. */
export const SPECIFIC_STATUSES: Readonly<Record<number, Category>> = {
	400: "invalid_request",
	401: "auth",
	402: "quota",
	403: "auth",
	404: "not_found",
	408: "timeout",
	409: "rate_limit",
	413: "invalid_request",
	422: "invalid_request",
	429: "rate_limit",
	504: "timeout",
	524: "timeout",
	529: "overloaded",
};

/** Statuses recognised from error text: the specific ones and every 5xx. */
export function isMappedStatus(status: number): boolean {
	return status in SPECIFIC_STATUSES || (status >= 500 && status <= 599);
}

export function isDeterministic(category: Category): category is DeterministicCategory {
	return DETERMINISTIC_RULES.some((rule) => rule.category === category);
}
