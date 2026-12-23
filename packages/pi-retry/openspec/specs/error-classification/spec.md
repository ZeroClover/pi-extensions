# error-classification Specification

## Purpose
Assigns every failed model request a category and a retry decision, so that deterministic failures stop immediately and transient ones are retried, across providers and API styles.

## Requirements

### Requirement: Classification inputs
A failed model request SHALL be classified from the assistant message's error text, provider, API, diagnostics, and any error-status HTTP capture attributable to that request under the retry-hints gate. Only a message with stop reason `error` is classified; aborted and successful messages SHALL never be classified or retried.

#### Scenario: Inputs consulted
- **WHEN** a failure is classified
- **THEN** the inputs are the error text, the provider id, the API, the diagnostics fields `details.status`, `details.errorCode` (Bedrock), `details.error.code` and `details.error.type` (pi-messages' parsed provider error object) and `error.code` (the thrown exception's code) when present, and the status and headers captured through `after_provider_response` only when an attributable response has status 400 or higher

#### Scenario: Error text only
- **WHEN** an assistant message has stop reason `error`, the text `429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your organization's rate limit"}}` and no diagnostics
- **THEN** the message is classified as `rate_limit` and retryable

#### Scenario: Diagnostic error code
- **WHEN** the error text is `Validation error: malformed input` and a diagnostic carries `details.errorCode: "ValidationException"`
- **THEN** the category is `invalid_request` and the failure is not retryable

#### Scenario: Deterministic type only in a nested diagnostic
- **WHEN** the error text is `429 Too Many Requests: slow down` and a diagnostic carries `details.error.type: "insufficient_quota"`
- **THEN** the category is `quota` and the failure is not retryable without an accepted hint

#### Scenario: Aborted message
- **WHEN** an assistant message has stop reason `aborted`
- **THEN** no classification is made and no retry is scheduled

#### Scenario: Anthropic resend fails without a response
- **WHEN** an Anthropic thread or strict-tool fallback leaves only the rejected attempt's HTTP 400 in the capture window and the final error is `Connection error.`
- **THEN** the category is `transport`, not `invalid_request`, and the failure is retryable without using the rejected attempt's headers

### Requirement: Category taxonomy
Each failure SHALL receive exactly one category: `rate_limit`, `overloaded`, `server_error`, `timeout`, `transport`, `quota`, `auth`, `not_found`, `invalid_request`, `content_policy`, `context_overflow`, or `unknown`.

#### Scenario: Overloaded
- **WHEN** the error text contains `overloaded_error`, `Overloaded`, `model is at capacity`, `server_busy`, `currently experiencing high demand` or HTTP status 529
- **THEN** the category is `overloaded`

#### Scenario: Transport
- **WHEN** the error text contains `fetch failed`, `ECONNRESET`, `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `EPIPE`, `socket hang up`, `other side closed`, `terminated`, `stream ended before`, `ended without`, `http2 request did not get a response`, `pending stream has been canceled`, `websocket closed` or `connection reset`
- **THEN** the category is `transport`

### Requirement: Retry decision by category
`rate_limit`, `overloaded`, `server_error`, `timeout`, `transport` and `unknown` SHALL be retryable. `auth`, `not_found`, `invalid_request`, `content_policy` and `context_overflow` SHALL NOT be retryable. `quota` SHALL be retryable only when a retry hint within the accepted limit is present (see retry-hints).

#### Scenario: Unknown error is transient
- **WHEN** the error text is `Something went wrong (code 7)` and matches no known pattern
- **THEN** the category is `unknown` and the failure is retryable

#### Scenario: Quota wording
- **WHEN** the error text contains one of `insufficient_quota`, `billing`, `out of budget`, `BudgetExceededError`, `PaymentRequiredError`, `Payment Required`, `exceeded your current quota`, `usage limit`, `subscription_sharing_usage_limit_exceeded`, `subscription_sharing_workplace_individual_usage_limit_exceeded`, `GoUsageLimitError`, `FreeUsageLimitError`, `Monthly usage limit reached`, `available balance`, `"code":"1308"`, `"code":1308`, `使用上限`, the Zhipu/Z.ai codes and wording of "Zhipu/Z.ai account and plan limits", Google AI Ultra allowance wording (`reached (?:your monthly|today's) .*?(?:allowance|limit)` or `Monthly Google AI Ultra allowance reached`), other than Pi's Codex usage-limit message that carries no usable reset time (no reset at all, or ` Try again in ~0 min.`); see "Codex usage limit without a reset time"
- **THEN** the category is `quota`

#### Scenario: Quota without hint
- **WHEN** the error text contains `insufficient_quota` and no retry hint is found
- **THEN** the category is `quota` and the failure is not retryable, with the reason `quota or billing limit without a reset time`

#### Scenario: Quota with hint inside the limit
- **WHEN** the error text is `429 You exceeded your current quota ... "retryDelay": "28s"` and the accepted limit is 30 minutes
- **THEN** the category is `quota` and the failure is retryable with a 28 s delay

#### Scenario: Context overflow
- **WHEN** the error text is `prompt is too long: 213462 tokens > 200000 maximum`
- **THEN** the category is `context_overflow` and the failure is not retryable

### Requirement: Deterministic categories take precedence
A deterministic pattern SHALL take precedence over transient wording. A recognised HTTP 408, 409, 429 or 5xx status SHALL override `invalid_request` wording. Status 429 or 529, or a `rate_limit` or `overloaded` word match, SHALL suppress context-overflow detection. Quota wording SHALL override `invalid_request` wording. Pi's Codex usage-limit message without a usable reset time SHALL be `rate_limit` (see "Codex usage limit without a reset time").

#### Scenario: Auth error mentioning a status
- **WHEN** the error text is `401 {"error":{"message":"Incorrect API key provided","type":"invalid_request_error","code":"invalid_api_key"}}`
- **THEN** the category is `auth` and the failure is not retryable

#### Scenario: OpenAI 429 that says invalid_request_error
- **WHEN** the error text is `429 {"error":{"message":"Rate limit reached","type":"invalid_request_error","code":"rate_limit_exceeded"}}` with no captured status
- **THEN** the category is `rate_limit`

#### Scenario: Throttling that mentions tokens
- **WHEN** the error text is `Throttling error: Too many tokens, please wait before trying again` or `429: Too many tokens per minute`
- **THEN** the category is `rate_limit`, not `context_overflow`

#### Scenario: Gateway wraps a 429 in a 500
- **WHEN** the captured HTTP status is 500 and the body is `{"error":{"code":429,"message":"Resource has been exhausted"}}`
- **THEN** the category is `rate_limit`

#### Scenario: Low credit balance typed as an invalid request
- **WHEN** the error text is `400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}` and no hint is found
- **THEN** the category is `quota` and the failure is not retryable, with the reason `quota or billing limit without a reset time`

### Requirement: HTTP status recognition
An HTTP status SHALL be taken from the captured response or diagnostics when available; otherwise a three-digit code in the error text SHALL count as a status only in a status position, so that token counts and identifiers are not mistaken for statuses. A recognised status maps to a category.

#### Scenario: Status positions in text
- **WHEN** no status is captured and the text contains one of the mapped HTTP error codes (400, 401, 402, 403, 404, 408, 409, 413, 422, 429, 500–599) at its start (optionally followed by `:`), or after `status`, `HTTP`, `code` or `(`
- **THEN** that code is the recognised status; other three-digit numbers, including `200`, port numbers and millisecond fields, are never recognised

#### Scenario: Status map
- **WHEN** a status is recognised
- **THEN** it maps as 401/403 → `auth`; 402 → `quota`; 404 → `not_found`; 400/413/422 → `invalid_request`; 408/504/524 → `timeout`; 409/429 → `rate_limit`; 529 → `overloaded`; other 5xx → `server_error`, applied only when no transient word rule matched

#### Scenario: Token count that looks like a status
- **WHEN** the error text is `Requested 500 tokens but the limit for this key is 429 per minute` with no captured status
- **THEN** no status is recognised from the text and classification proceeds on words alone

#### Scenario: Payment required
- **WHEN** the error text is `402 Payment Required` or contains `PaymentRequiredError`
- **THEN** the category is `quota` and the failure is not retryable without an accepted hint

#### Scenario: Status in parentheses
- **WHEN** the error text is `OpenAI (503): upstream unavailable`
- **THEN** status 503 is recognised and the category is `server_error`

#### Scenario: Transient words beat a generic 5xx
- **WHEN** the error text is `503 {"error":{"code":503,"message":"The model is overloaded. Please try again later.","status":"UNAVAILABLE"}}`
- **THEN** the category is `overloaded`, not `server_error`

#### Scenario: Timestamp is not a status
- **WHEN** the error text is `2026-10-21T07:28:00.500: stream closed` with no captured status
- **THEN** no status is recognised and the category is `unknown`

#### Scenario: Proxy tunnel status relayed in the error cause
- **WHEN** Pi appends the transport cause to the error text (since Pi 1.5.1) and an HTTP proxy refused the CONNECT tunnel, as in `Connection error.: Proxy response (403) !== 200 when HTTP Tunneling (UND_ERR_ABORTED)` or `fetch failed: Proxy response (403) !== 200 when HTTP Tunneling (UND_ERR_ABORTED)`, and no deterministic wording matches
- **THEN** the proxy's code in `(NNN)` is the recognised status and maps as in "Status map", with the usual retry decision: 400, 413 and 422 → `invalid_request`, 401 and 403 → `auth`, 404 → `not_found`, none retryable; 402 → `quota`, retryable only with an accepted hint; 408, 504 and 524 → `timeout`, 409 and 429 → `rate_limit`, 529 → `overloaded`, retryable
- **AND** a code outside the map, such as 407 (Proxy Authentication Required), recognises no status, and a generic 5xx such as 500, 502 or 503 leaves the `Connection error` or `fetch failed` wording to decide, so these are `transport` and retryable
- **AND** a user pattern such as `Proxy response` in `patterns.retryable` makes them retryable, under the usual retry decision: a matching `patterns.nonRetryable` entry or a hint above the acceptance limit still stops the failure

### Requirement: Provider vocabulary
The classifier SHALL recognise errors from all Pi APIs (Anthropic, OpenAI Completions/Responses/Codex, Google Generative AI/Vertex/Interactions, Bedrock, Mistral), common gateways (OpenRouter, LiteLLM including exception classes, gRPC statuses), subscription limits, Zhipu/Z.ai business codes and every pattern in Pi 1.11's retryable and non-retryable lists. Vocabulary tables SHALL include source notes per group.

#### Scenario: Anthropic error types
- **WHEN** the error text contains one of `rate_limit_error`, `overloaded_error`, `authentication_error`, `permission_error`, `not_found_error`, `invalid_request_error`, `request_too_large`, `api_error`
- **THEN** the categories are, in order, `rate_limit`, `overloaded`, `auth`, `auth`, `not_found`, `invalid_request`, `context_overflow`, `server_error`
- **AND** the `api_error` event `{"type":"error","error":{"type":"api_error","message":"Connection closed."}}` is `transport` (see "Transport failures added in Pi 1.5.1 and 1.6")

#### Scenario: Google prompt and candidate blocks
- **WHEN** the failed message uses `google-generative-ai` or `google-vertex` and its adapter reports `Google prompt blocked: <reason>` or `Google Vertex prompt blocked: <reason>`, including any following block description or safety ratings
- **THEN** the category is `content_policy` and plain retry stops, including when the block reason is `OTHER`
- **AND** an entire candidate stop message `Provider stopped with: <reason>` from either API is `content_policy` for `SAFETY`, `BLOCKLIST`, `PROHIBITED_CONTENT`, `SPII`, `RECITATION`, `IMAGE_SAFETY`, `IMAGE_PROHIBITED_CONTENT`, `IMAGE_RECITATION`, `ESCALATION` or `MODEL_ARMOR`
- **AND** `PUP_LIMITED_DISABLED` is `auth` and `MISSING_THOUGHT_SIGNATURE` is `invalid_request` under the existing status rules
- **AND** a candidate ending in `OTHER` or `IMAGE_OTHER`, or a stream ending without a finish reason, is retryable in the absence of other deterministic evidence
- **AND** these Google rules apply only to the two Google adapter APIs, including when a custom provider selects one of them

#### Scenario: Google AI Ultra allowance and plan limits
- **WHEN** the error text comes from Pi's `google-interactions` adapter (or carries Pi 1.11's non-retryable Google AI Ultra wording) and no user pattern matches
- **THEN** `429 You've reached your monthly Google AI Ultra allowance in third-party apps. Learn more: https://ai.dev/connect`, `429 You've reached today's usage limit. Learn more: https://ai.dev/connect`, and `429 Rate limit exceeded (tokens per month) Monthly Google AI Ultra allowance reached. Use a Gemini API key until then. Learn more: https://ai.dev/connect` classify as `quota` and are not retryable without an accepted reset hint, although the status is 429 and Google's text may say `rate limit exceeded`
- **AND** `429 Rate limit exceeded (tokens per month) Monthly Google AI Ultra allowance reached (resets in 7m). Use a Gemini API key until then. Learn more: https://ai.dev/connect` classifies as `quota` with a 7-minute hint and is retryable when `maxRetryAfterMs` accepts 7 minutes, whereas `Resets in 12d 4h.` or `(resets in 5h 18m)` stops with the acceptance limit reason under the 30-minute default
- **AND** `429 Rate limit exceeded (limit: 0 requests per day) gemini-foo is not available on the Google AI Ultra plan. Choose another model.` (as well as the HTTP 400 form) classifies as `auth` and is not retryable, even on HTTP 429 and even when a retry hint is present
- **AND** `Your Google account does not have an eligible Google AI Ultra plan` is `auth` even on HTTP 402 with a short retry hint
- **AND** a per-minute `google-interactions` HTTP 429 such as `429 Rate limit exceeded` without allowance or plan-exclusion wording stays `rate_limit` and retryable

#### Scenario: Complete request size identifiers
- **WHEN** the error text or a diagnostic error code contains the isolated identifier `request_too_large`
- **THEN** it is `context_overflow` under the existing overflow precedence
- **AND** a longer identifier such as `plugin_request_too_large` or `request_too_large_extra` falls through to the other rules, so a 503 with only that identifier is retryable as `server_error` and a 400 is `invalid_request`

#### Scenario: Temporary provider errors added in Pi 1.6.1
- **WHEN** the error text matches one of the following provider messages and no higher-precedence evidence applies
- **THEN** `rate increased too quickly` is `rate_limit` and `admission ceiling` is `overloaded`
- **AND** `ended the response before it was complete`, `connection to the provider was reset` and `stopped before completing the response` are `transport`
- **AND** `Provider finish_reason: error` (including a trailing native finish reason), `Provider stopped with: error`, `returned an empty response`, `reported a failure while generating the response` and `Repeat the request later` are `server_error`
- **AND** every one of these categories retries with a reason naming the matched wording
- **AND** HTTP 525 in a status position, temporary provider unavailability and a generic Anthropic `api_error` still classify as `server_error`

#### Scenario: OpenAI error codes
- **WHEN** the error text contains one of `rate_limit_exceeded`, `insufficient_quota`, `invalid_api_key`, `model_not_found`, `context_length_exceeded`, `content_policy_violation`, `server_error`
- **THEN** the categories are, in order, `rate_limit`, `quota`, `auth`, `not_found`, `context_overflow`, `content_policy`, `server_error`

#### Scenario: Google and gRPC status names
- **WHEN** the error text contains one of `RESOURCE_EXHAUSTED`, `UNAVAILABLE`, `DEADLINE_EXCEEDED`, `PERMISSION_DENIED`, `UNAUTHENTICATED`, `NOT_FOUND`, `INVALID_ARGUMENT`, `The model is overloaded`
- **THEN** the categories are, in order, `rate_limit`, `server_error`, `timeout`, `auth`, `auth`, `not_found`, `invalid_request`, `overloaded`

#### Scenario: Bedrock exceptions
- **WHEN** the error text or a diagnostic `errorCode` contains one of `ThrottlingException`, `ServiceUnavailableException`, `ModelTimeoutException`, `ModelStreamErrorException`, `AccessDeniedException`, `ValidationException`, `ResourceNotFoundException`, or the text starts with Pi's prefixes `Throttling error:`, `Service unavailable:`, `Model stream error:`, `Internal server error:`, `Validation error:`
- **THEN** the categories are, in order, `rate_limit`, `server_error`, `timeout`, `server_error`, `auth`, `invalid_request`, `not_found`, and for the prefixes `rate_limit`, `server_error`, `server_error`, `server_error`, `invalid_request`

#### Scenario: LiteLLM proxy rate limit
- **WHEN** the error text is `litellm.RateLimitError: AnthropicException - {"type":"error","error":{"type":"rate_limit_error"}}`
- **THEN** the category is `rate_limit`

#### Scenario: LiteLLM class names
- **WHEN** the error text contains one of `litellm.ServiceUnavailableError`, `litellm.InternalServerError`, `litellm.Timeout`, `litellm.APIConnectionError`, `litellm.AuthenticationError`, `litellm.PermissionDeniedError`, `litellm.NotFoundError`, `litellm.BadRequestError`, `litellm.ContextWindowExceededError`, `litellm.ContentPolicyViolationError`, `litellm.BudgetExceededError`, `No healthy deployment available`
- **THEN** the categories are, in order, `server_error`, `server_error`, `timeout`, `transport`, `auth`, `auth`, `not_found`, `invalid_request`, `context_overflow`, `content_policy`, `quota`, `rate_limit`

#### Scenario: Gateway and stream failures added in Pi 1.4
- **WHEN** the error text contains one of `stream disconnected before completion`, `stream was interrupted`, `HTTP/2 stream failed`, `request to https://oauth2.googleapis.com/token failed, reason:`, `upstream_request_failed`, `upstream_stream_read_error`
- **THEN** the categories are, in order, `transport`, `transport`, `transport`, `transport`, `server_error`, `server_error`, every one is retryable, and the reason names the matched wording instead of `no known pattern`

#### Scenario: Transport failures added in Pi 1.5.1 and 1.6
- **WHEN** the error text is one of `Connection closed.`, `write ECONNABORTED`, `Codex error: Responses websocket connection limit reached (60 minutes). Create a new websocket connection to continue.`, `websocket_connection_limit_reached`, `Claude Code's stream from Anthropic was cut short after the reply had begun`
- **THEN** the category is `transport`, every one is retryable, and the reason names the matched wording instead of `no known pattern`
- **AND** `{"type":"error","error":{"type":"api_error","message":"Connection closed."}}` is `transport`, not `server_error`, and `connect ETIMEDOUT 10.0.0.1:443` stays `timeout`
- **AND** the usual precedence still applies when the text carries more: deterministic wording, a specific status of the status map, or rate-limit, overload or timeout wording decides first, so `401 Connection closed.` is `auth` (`HTTP 401`) and not retryable, and `rate limit: Connection closed.` is `rate_limit`; a generic 5xx does not, so `503 Connection closed.` is `transport` with status 503 recognised

#### Scenario: Output that never matched a strict schema, added in Pi 1.11
- **WHEN** the error text contains `schema_enforcement_failed` and no higher-precedence evidence applies, as in `Claude's output did not match a strict schema (schema_enforcement_failed); the request can be sent again` (Anthropic), `Provider stopped with: schema_enforcement_failed` (Bedrock), `Provider finish_reason: schema_enforcement_failed` (OpenAI Completions) or `Provider finish_reason: error (native_finish_reason: schema_enforcement_failed)` (OpenRouter)
- **THEN** the category is `server_error`, the failure is retryable, and the notice and the session record name `schema_enforcement_failed`, not `no known pattern` or other `server_error` wording in the same text

#### Scenario: Subscription limits
- **WHEN** the error text contains one of `usage limit`, `subscription_sharing_usage_limit_exceeded`, `subscription_sharing_workplace_individual_usage_limit_exceeded`, `GoUsageLimitError`, `FreeUsageLimitError`, `Monthly usage limit reached`, `available balance`, `"code":"1308"`, `"code":1308`, `使用上限`, the Zhipu/Z.ai codes and wording of "Zhipu/Z.ai account and plan limits", Google AI Ultra allowance wording (`reached (?:your monthly|today's) .*?(?:allowance|limit)` or `Monthly Google AI Ultra allowance reached`), other than Pi's Codex usage-limit message that carries no usable reset time (no reset at all, or ` Try again in ~0 min.`); see "Codex usage limit without a reset time"
- **THEN** the category is `quota`

#### Scenario: Codex usage limit without a reset time
- **WHEN** the whole error message (the error text itself, apart from any diagnostics) is Pi's Codex message `You have hit your ChatGPT usage limit.` or `You have hit your ChatGPT usage limit (<plan> plan).`, optionally followed by ` Try again in ~0 min.`. Pi's Codex adapter renders the message for every HTTP 429 with a JSON error body, including a transient `rate_limit_exceeded`, and for any status whose error `code`, or `type` when `code` is absent, contains `usage_limit_reached`, `usage_not_included` or `rate_limit_exceeded`. It adds a reset time only when the body has `resets_at`, and writes `~0 min` when that reset is less than 30 s away or already past.
- **THEN** the category is `rate_limit` and the reason names the matched message. The retry decision then follows the usual rules: with no header, diagnostic or text hint the failure is retried with backoff; an accepted header hint (Codex over SSE) sets the delay; a hint above the acceptance limit or a `nonRetryable` user pattern stops the retry.
- **AND** the same holds when the message carries diagnostics, such as the transport diagnostic Pi attaches after a WebSocket-to-SSE fallback
- **AND** the same message followed by `Try again in ~12 min.` stays `quota` with a 12-minute hint

#### Scenario: ChatGPT usage limit with reset time
- **WHEN** the error text is `You have hit your ChatGPT usage limit (plus). Try again in 12 minutes.`
- **THEN** the category is `quota`, a 12-minute hint is found, and the failure is retryable when the limit is 30 minutes

#### Scenario: Zhipu/Z.ai plan usage limit
- **WHEN** no retry-after hint is accepted, no user pattern matches, and the error text carries code 1308 as a string, with or without a status prefix, as in `429: {"code":"1308","message":"已达到 5 小时的使用上限。您的限额将在 2026-10-29 02:54:39 重置。"}` or `{"code":"1308","message":"已达到 5 小时的使用上限。您的限额将在 2026-10-29 02:54:39 重置。"}`, or as a number, as in `429 {"code":1308,"message":"x"}`, a form taken from Pi's pattern and not observed in a response, or a Pi adapter has rendered the failure without `"code"`, leaving the wording `使用上限`, as in `429 已达到 5 小时的使用上限。您的限额将在 2026-10-29 02:54:39 重置。` or `429 Too Many Requests: 已达到 5 小时的使用上限。您的限额将在 2026-10-29 02:54:39 重置。 (1308)`
- **THEN** the category is `quota`, no hint is read from the reset time in the text, which carries no time zone, and the failure is not retryable, with the reason `quota or billing limit without a reset time`, or the acceptance limit's reason when a hint above that limit is present
- **AND** a 429 that carries a longer code such as `"code":"13080"`, or a transient Zhipu/Z.ai code such as `"code":"1302"`, and no quota wording stays `rate_limit` and retryable

#### Scenario: Zhipu/Z.ai account and plan limits
- **WHEN** no retry-after hint is accepted, no user pattern matches, and the error text carries one of the codes 1113, 1309, 1310, 1313, 1314, 1316, 1317, 1318, 1319, 1320 or 1321, as in `429 {"error":{"code":"1309","message":"…"}}` or `429: {"code":"1309","message":"x"}`, or as a number, a form taken from Pi's pattern and not observed in a response, or the error text has lost the code and carries `账户已欠费`, `套餐已到期`, `套餐已失效`, `公平使用策略`, `insufficient balance`, `plan package has expired`, `enterprise package has expired`, `Weekly/Monthly Limit Exhausted` or `Fair Usage Policy`
- **THEN** the category is `quota` and the failure is not retryable, with the reason `quota or billing limit without a reset time`, or the acceptance limit's reason when a hint above that limit is present
- **AND** no hint is read from a reset time without a time zone, as in `您的限额将在 2026-11-05 02:54:39 重置` or `Resets at 2026-11-05 02:54:39.`

#### Scenario: Zhipu/Z.ai limit with an accepted hint
- **WHEN** the error text is `429 {"code":"1309","message":"Try again in 2s"}` and the accepted limit is 30 minutes
- **THEN** the category is `quota` and the failure is retryable with a 2 s delay

#### Scenario: Zhipu/Z.ai access restrictions
- **WHEN** no user pattern matches, and the error text carries code 1311 or 1315, as a string or a number, or the error text has lost the code and carries `订阅套餐暂未开放`, `仅限企业编程套餐`, `subscription plan does not yet include access` or `API Key is limited to enterprise coding package`
- **THEN** the category is `auth` and the failure is not retryable, although the status is 429, and even with an accepted hint: `429 {"code":"1311","message":"Try again in 2s"}` stops

#### Scenario: Zhipu/Z.ai codes that are not limits
- **WHEN** a 429 carries code 1302 or 1305 or their table wording (`您的账户已达到速率限制`, `该模型当前访问量过大`, `Rate limit reached for requests`, `The service may be temporarily overloaded`), or a code on neither table, such as `"code":"1312"` or `"code":"1322"`, or a longer code that only starts with a listed one, such as `"code":"13090"`, `"code":"11130"`, `"code":"13110"` or `"code":"13150"`, and no quota or access wording
- **THEN** the category is `rate_limit` and the failure is retryable
- **AND** a 500 carrying 1200, 1230 or 1234 with its Chinese table wording is `server_error` and retryable
- **AND** `400 Prompt 超长`, the official table's wording for code 1261, is `invalid_request` and not retryable, while `400 Prompt exceeds max length` and `400 Prompt too long` are context overflow through Pi's patterns

#### Scenario: Pi's lists are covered with documented differences
- **WHEN** an error text matches an entry of Pi 1.11's built-in retryable or non-retryable lists, and no user pattern is configured
- **THEN** the decision follows pi-retry's category, status and hint rules, not Pi's wording-only decision (Pi's overflow check, then `isRetryableAssistantError`). Pi's lists are covered, but the two decisions deliberately differ, as in these examples:
  - `quota exceeded`: Pi stops; here `rate_limit`, retried, because Google's per-minute `Quota exceeded for quota metric` resets.
  - A Gemini 429 that says `billing` and `Quota exceeded` and carries `"retryDelay": "33s"`: Pi stops; here `quota` with an accepted hint, retried.
  - A Google AI Ultra allowance 429 carrying a reset time within `maxRetryAfterMs` (such as `Resets in 7m.` against a 30-minute limit): Pi stops; here `quota` with an accepted hint, retried at the reset time.
  - `Server requested 3600s retry delay (max: 60s)`: Pi retries; here not retried, because the hint is above the acceptance limit.
  - `400 Provider returned error`: Pi retries; here `invalid_request`, not retried. The same holds when the 400 is captured or comes from diagnostics.
  - `503 model not found`: Pi retries; here `not_found`, not retried.
  - `429 You exceeded your current quota.`: Pi retries; here `quota` without a hint, not retried.
  - `500 litellm.ContextWindowExceededError`: Pi retries; here `context_overflow`, not retried. The prose form `Context Window exceeded`, which LiteLLM's pre-call check adds to the class name, is context overflow for Pi too, since Pi 1.5: Pi compacts the context and re-sends.
  - `429: Too many tokens per minute`: Pi treats it as context overflow, compacts the context and re-sends; here `rate_limit`, retried after a wait.
  - `429 已达到 5 小时的使用上限。…`, with no `"code"` in the text: Pi retries, because its 1308 entry needs `"code"`; here `quota` without a hint, not retried.
  - `429 {"code":"1309",…}` and the other Zhipu/Z.ai codes of "Zhipu/Z.ai account and plan limits" and "Zhipu/Z.ai access restrictions": Pi retries, because only 1308 is on its list; here `quota` without a hint, or `auth`, not retried.
  - A proxy refusing the CONNECT tunnel, as in `Connection error.: Proxy response (403) !== 200 when HTTP Tunneling (UND_ERR_ABORTED)`: Pi retries, because `connection.?error` matches and it ignores the number; here the proxy's code is a status (see "Proxy tunnel status relayed in the error cause"), so 400, 401, 402 without a hint, 403, 404, 413 and 422 are not retried.
  - Cause text takes part in matching: `Connection error.: getaddrinfo ENOTFOUND unauthorized.example` is `auth` here, because of `unauthorized` in the host name, and not retried; Pi retries it.
- **AND** these agree with Pi: `429 insufficient_quota`, `429: {"code":"1308",…}`, Google AI Ultra monthly allowance without a usable reset time (`quota`), and a model not available on the Google AI Ultra plan (`auth`) stop, while OpenAI's `429 … invalid_request_error … rate_limit_exceeded` is retried (`rate_limit`)
- **AND** Pi recognises 429, 500, 502, 503, 504, 520, 524 and 525 wherever no letter or digit touches the number; here a number counts only in a status position

#### Scenario: Google per-minute quota
- **WHEN** the error text is `429 Quota exceeded for quota metric 'Generate requests per minute'`
- **THEN** the category is `rate_limit` and the failure is retryable

#### Scenario: Billing quota
- **WHEN** the error text is `You exceeded your current quota, please check your plan and billing details` with no hint
- **THEN** the category is `quota` and the failure is not retryable

#### Scenario: Upstream SSE stream failure
- **WHEN** the error reads `upstream_error: upstream SSE stream failed` with no higher-priority classification evidence and default retry settings for the extension
- **THEN** the retry is scheduled as `transport` and its notice and session record identify the upstream SSE stream failure

#### Scenario: Google malformed response
- **WHEN** Google Generative AI or Google Vertex ends a candidate with the error `Provider stopped with: MALFORMED_RESPONSE` with no higher-priority classification evidence and default retry settings for the extension
- **THEN** the retry is scheduled as `server_error` and its notice and session record identify the malformed provider response

### Requirement: User-defined patterns
Patterns from the configuration (`patterns.retryable`, `patterns.nonRetryable`) SHALL be tested before the built-in vocabulary. A `nonRetryable` match makes the failure non-retryable; a `retryable` match makes it retryable even for a built-in deterministic category such as `quota` without a hint. `nonRetryable` wins over `retryable`. The category stays the built-in one, or `unknown` when none matches. Neither override lifts the retry-after acceptance limit.

#### Scenario: Custom gateway wording
- **WHEN** `patterns.retryable` contains `"backend saturated"` and the error text is `gateway: backend saturated, id=7`
- **THEN** the failure is retryable with category `unknown`

#### Scenario: Forced stop
- **WHEN** `patterns.nonRetryable` contains `"tenant suspended"` and the error text is `503 tenant suspended`
- **THEN** the failure is not retryable although 503 is a transient status

#### Scenario: Forced retry of a quota error
- **WHEN** `patterns.retryable` contains `"insufficient_quota"` and the error text contains `insufficient_quota` with no hint
- **THEN** the failure is retryable with category `quota` and backoff applies

#### Scenario: Override cannot lift the limit
- **WHEN** `patterns.retryable` matches and the hint is 2 h against a 30 min limit
- **THEN** the failure is not retryable with the limit reason

### Requirement: Final decision precedence
The retry decision SHALL be resolved in this order, first match wins: (1) a hint above the acceptance limit → not retryable; (2) a `nonRetryable` user pattern → not retryable; (3) a `retryable` user pattern → retryable; (4) the built-in category rule, where `quota` is retryable only with an accepted hint.

#### Scenario: Both overrides match
- **WHEN** the error text matches both a `retryable` and a `nonRetryable` user pattern
- **THEN** the failure is not retryable

#### Scenario: Built-in rule applies
- **WHEN** no user pattern matches, the category is `rate_limit` and the hint is 10 s
- **THEN** the failure is retryable with a 10 s delay

### Requirement: Classification result is explainable
Every classification SHALL carry the category, the retry decision, and a short human-readable reason naming the matched evidence (status, pattern or hint), which the extension uses in notifications and session records.

#### Scenario: Reason for a stop
- **WHEN** a failure is classified as `auth` from status 401
- **THEN** the reason reads `auth: HTTP 401`

### Requirement: Codex stream error events
A Codex error relayed inside the response stream reaches the classifier only as Pi's text `Codex error: <message or code>`, without status, reset time or diagnostics. The classifier SHALL classify that text by its wording: a usage limit SHALL be `quota` and a rate limit SHALL be `rate_limit`, matching the Codex CLI's own retry decision for each.

#### Scenario: Usage limit in the stream
- **WHEN** the error text is `Codex error: The usage limit has been reached`, which Pi renders from a stream `error` event whose error type is `usage_limit_reached`
- **THEN** the category is `quota`, no hint is found, and the failure is not retryable, with the reason `quota or billing limit without a reset time`

#### Scenario: Rate limit in the stream
- **WHEN** the error text is `Codex error: rate_limit_exceeded`, which Pi renders from a stream `error` event whose error code is `rate_limit_exceeded` and that carries no message
- **THEN** the category is `rate_limit` and the failure is retryable with backoff

### Requirement: Sign-ins that the user has to renew
A failure whose error text asks the user to sign in again, or carries the complete OAuth error code `invalid_grant`, SHALL be `auth`, because no retry can succeed before the user has signed in. A sign-in refresh that fails for another reason SHALL keep the category its own evidence gives.

#### Scenario: Radius sign-in from another gateway
- **WHEN** the error text is `OAuth auth derivation failed for radius: This Radius sign-in is from https://a.example, not https://b.example. Sign in to Radius again.`, or the same sentence after `OAuth refresh failed for radius: `
- **THEN** no retry is sent and the notice is `pi-retry: not retrying: auth: Sign in to Radius again`

#### Scenario: Expired or revoked sign-in
- **WHEN** the error text is `OAuth refresh failed for google-ai-ultra: Your Google AI Ultra plan sign-in is no longer valid. Run /login to sign in again.`, `OAuth refresh failed for radius: Radius OAuth token request failed: invalid_grant: refresh token expired`, or the bare `invalid_grant` that Google Vertex reports for expired gcloud credentials
- **THEN** the category is `auth` and no retry is sent
- **AND** a longer code such as `invalid_grant_service_unavailable` does not match and falls through to the other rules

#### Scenario: Refresh that failed for another reason
- **WHEN** the error text is `OAuth refresh failed for radius: fetch failed` or `OAuth refresh failed for radius: Radius OAuth token request failed: Service Unavailable`
- **THEN** the categories are `transport` and `server_error`, and both failures are retryable
