type DeterministicCategory = "context_overflow" | "auth" | "not_found" | "content_policy" | "invalid_request" | "quota";
type TransientCategory = "rate_limit" | "overloaded" | "timeout" | "transport" | "server_error";

/** Every category a failure can receive. */
export type Category = DeterministicCategory | TransientCategory | "unknown";

export type Rule<C extends Category = Category> = readonly [C, RegExp];

const anyOf = (parts: readonly string[]): RegExp => new RegExp(parts.join("|"), "i");

// Pi 1.11's utils/retry.js and api/google-interactions-errors.js: the adapter can append a monthly
// allowance to a generic throttle. The less specific wording alone doesn't identify an Ultra account.
export const ALLOWANCE =
	/reached (?:your monthly|today's) .*?(?:allowance|limit)|Monthly Google AI Ultra allowance reached/i;
export const ULTRA_EVIDENCE = /Google AI Ultra|https:\/\/ai\.dev\/connect\b/i;

/**
 * Deterministic wording, one compiled pattern per category in precedence order.
 * Pi's `isContextOverflow` runs before these, so the overflow group only adds wording Pi does not know.
 */
export const DETERMINISTIC_RULES: readonly Rule<DeterministicCategory>[] = [
	// Overflow: LiteLLM `ContextWindowExceededError` (bare class/underscore forms; prose is in Pi 1.5+),
	// OpenAI `context_length_exceeded`, Anthropic isolated `request_too_large` (also in diagnostic codes).
	["context_overflow", /context.?(?:window|length).?exceeded|(?<![a-z0-9_])request_too_large(?![a-z0-9_])/i],
	// Auth: Anthropic, OpenAI, gRPC, Bedrock, LiteLLM, Zhipu/Z.ai 429 credential restrictions (1311, 1315),
	// Google Interactions unsupported model (400/429) and ineligible Ultra account (402/403), sign-ins that only the user
	// can renew (Radius from another gateway, expired Google AI Ultra or Meta sign-in, OAuth `invalid_grant`).
	[
		"auth",
		anyOf([
			"authentication.?(?:error|failed)",
			"permission.?(?:error|denied)",
			"invalid.?api.?key|incorrect api key|invalid x-api-key|api key not valid",
			"unauthenticated|(?<![a-z])unauthori[sz]ed|access.?denied",
			String.raw`"code"\s*:\s*"?(?:1311|1315)(?![0-9])`,
			"订阅套餐暂未开放|仅限企业编程套餐|subscription plan does not yet include access|API Key is limited to enterprise coding package",
			"is not available on the Google AI Ultra plan|does not have an eligible Google AI Ultra plan",
			String.raw`sign in (?:to \S+ )?again|(?<![a-z0-9_])invalid_grant(?![a-z0-9_])`,
		]),
	],
	// Not found: Anthropic, OpenAI, gRPC, LiteLLM, Bedrock (look-behind keeps `ENOTFOUND` out).
	["not_found", /(?<![a-z])not[ _]?found|ResourceNotFound|does not exist or you do not have access/i],
	// Content policy: OpenAI `content_policy_violation`, LiteLLM, Azure `content_filter`.
	["content_policy", /content.?(?:policy|filter)/i],
	// Quota (before invalid_request because Anthropic low-credit is typed `invalid_request_error`): OpenAI,
	// LiteLLM `BudgetExceededError`, HTTP 402, ChatGPT/OpenCode subscription limits, Zhipu/Z.ai account/plan
	// limits (docs.bigmodel.cn / docs.z.ai: 1113, 1308-1310, 1313-1314, 1316-1321 + wording), Google AI Ultra.
	[
		"quota",
		anyOf([
			"insufficient_quota|exceeded your current quota|billing|out of budget|budget.?exceeded|payment.?required|usage.?limit|available balance",
			String.raw`"code"\s*:\s*"?(?:1113|13(?:0[89]|1[0346-9]|2[01]))(?![0-9])`,
			"使用上限|账户已欠费|套餐已到期|套餐已失效|公平使用策略|insufficient balance|(?:plan|enterprise) package has expired|Weekly/Monthly Limit Exhausted|Fair Usage Policy",
			ALLOWANCE.source,
		]),
	],
	// Invalid request: Anthropic/OpenAI `invalid_request_error`, gRPC `INVALID_ARGUMENT`, Bedrock, LiteLLM.
	["invalid_request", /invalid.?(?:request|argument)|validation.?(?:exception|error)|bad.?request/i],
];

/** Exact adapter messages from Pi's Google and Vertex streams, with the policy meanings of Google's FinishReason. */
export const GOOGLE_DETERMINISTIC_RULES: readonly Rule<DeterministicCategory>[] = [
	[
		"content_policy",
		/^(?:Google(?: Vertex)? prompt blocked: [^\s.]+|Provider stopped with: (?:SAFETY|BLOCKLIST|PROHIBITED_CONTENT|SPII|RECITATION|IMAGE_SAFETY|IMAGE_PROHIBITED_CONTENT|IMAGE_RECITATION|ESCALATION|MODEL_ARMOR)$)/,
	],
	["auth", /^Provider stopped with: PUP_LIMITED_DISABLED$/],
	["invalid_request", /^Provider stopped with: MISSING_THOUGHT_SIGNATURE$/],
];

/**
 * Pi's Codex adapter (`openai-codex-responses`) renders this for every 429 with a JSON error body (including
 * transient `rate_limit_exceeded`) and appends ` Try again in ~0 min.` when `resets_at` is under 30 s away or past.
 */
export const CODEX_NO_RESET_PATTERN =
	/^You have hit your ChatGPT usage limit(?: \([^)]*\))?\.(?: Try again in ~0 min\.)?$/;

/** Rate-limit and overload wording: suppresses context-overflow detection and ranks first among transient categories. */
export const THROTTLE_RULES: readonly Rule<"rate_limit" | "overloaded">[] = [
	// Rate limits: Pi's list, Anthropic, OpenAI, Bedrock, gRPC `RESOURCE_EXHAUSTED`, Google per-minute quota, LiteLLM.
	[
		"rate_limit",
		/rate.?limit|rate increased too quickly|too many requests|throttl|resource.?(?:has been )?exhausted|quota.?exceeded|no healthy deployment|retry delay/i,
	],
	// Overload: Pi's list, Anthropic 529, Google `The model is overloaded`, gateways.
	["overloaded", /overloaded|at capacity|server_busy|servers are currently busy|high demand|admission ceiling/i],
];

/** Remaining transient wording, tested in precedence order after specific HTTP statuses and `THROTTLE_RULES`. */
export const OTHER_TRANSIENT_RULES: readonly Rule<Exclude<TransientCategory, "rate_limit" | "overloaded">>[] = [
	// Timeouts: Pi's list, gRPC `DEADLINE_EXCEEDED`, Bedrock `ModelTimeoutException`, LiteLLM `Timeout`.
	["timeout", /timed? ?out|deadline.?exceeded/i],
	// Transport: Pi's network/socket/WebSocket/stream-end list, Node codes, LiteLLM `APIConnectionError`,
	// Codex proxy disconnects & WS lifetime limit, gateway SSE/stream drops, node-fetch errors.
	[
		"transport",
		anyOf([
			"fetch failed|network.?error|getaddrinfo",
			"connection.?(?:error|refused|lost|reset|closed)",
			"ECONNRESET|ECONNREFUSED|ECONNABORTED|ENOTFOUND|EAI_AGAIN|EPIPE",
			"socket hang up|socket connection was closed|other side closed",
			"upstream.?connect|reset before headers|terminated",
			"stream ended before|ended without|stream disconnected before completion|stream was interrupted|http/?2 stream failed",
			"http2 request did not get a response|pending stream has been canceled",
			"websocket.?(?:closed|error|connection.?limit.?reached)",
			"cut short after the reply had begun|ended the response before it was complete|stopped before completing the response",
			String.raw`connection to the provider was reset|upstream.?sse.?stream.?failed|request to \S+ failed, reason:`,
		]),
	],
	// Claude's strict-schema failure (Pi's list), ahead of the server-error wording that a gateway can wrap around it, such
	// as OpenRouter's `Provider finish_reason: error (native_finish_reason: …)`, so that the reason names it.
	["server_error", /schema_enforcement_failed/i],
	// Server errors: Pi's list, Anthropic `api_error`, gRPC `UNAVAILABLE`, Bedrock, OpenAI retry guidance,
	// OpenRouter/Mistral/Gemini finish errors, gateway upstream failures.
	[
		"server_error",
		anyOf([
			"server.?error|internal.?error|api_error",
			"service.?(?:is.?)?(?:temporarily.?)?unavailable|(?<![a-z])unavailable(?![a-z])",
			"model.?stream.?error|bad gateway",
			"provider.?returned.?(?:an.?)?error|unable to forward upstream|upstream.?request.?failed|upstream_stream_read_error",
			"exceeded request buffer limit while retrying upstream",
			"you can retry your request|try your request again|please retry your request|repeat the request later",
			String.raw`provider finish_reason: error\b|provider stopped with: (?:error|malformed_response)\b`,
			"returned an empty response|reported a failure while generating the response",
		]),
	],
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

const DETERMINISTIC_CATEGORIES: ReadonlySet<Category> = new Set(DETERMINISTIC_RULES.map(([category]) => category));

/** Statuses recognised from error text: the specific ones and every 5xx. */
export function isMappedStatus(status: number): boolean {
	return status in SPECIFIC_STATUSES || (status >= 500 && status <= 599);
}

export function isDeterministic(category: Category): boolean {
	return DETERMINISTIC_CATEGORIES.has(category);
}
