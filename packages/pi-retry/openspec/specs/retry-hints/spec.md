# retry-hints Specification

## Purpose
Extracts the wait a provider asks for from headers, diagnostics and error text, normalises it to a delay, and decides whether that wait is acceptable.

## Requirements

### Requirement: Header hints
When HTTP headers are available for the failed request, a hint SHALL be read from the standard and provider-specific rate-limit headers in a fixed precedence; the first usable value wins. `retry-after-ms` and `retry-after` apply to every error status; window-reset headers apply only to 429. For Google AI Ultra allowance exhaustion, header hints under 5 minutes (`300 000 ms`) SHALL be ignored.

#### Scenario: Precedence
- **WHEN** several hint headers are present
- **THEN** they are consulted in the order `retry-after-ms` (milliseconds), `retry-after` (seconds or HTTP-date), `x-ratelimit-reset-requests` then `x-ratelimit-reset-tokens` (OpenAI durations such as `6m0s`, `1.5s`, `250ms`), `anthropic-ratelimit-*-reset` (RFC 3339, the latest wins), `x-ratelimit-reset`, `ratelimit-reset` (seconds, or an epoch in seconds or milliseconds)

#### Scenario: Window-reset header on a non-429
- **WHEN** the headers of a 503 response contain `x-ratelimit-reset-requests: 6m0s` and no retry-after
- **THEN** no header hint is produced

#### Scenario: Retry-After seconds
- **WHEN** the headers contain `retry-after: 20`
- **THEN** the hint is 20 000 ms with source `header retry-after`

#### Scenario: Retry-After date
- **WHEN** the headers contain `retry-after: Wed, 21 Oct 2026 07:28:00 GMT` and the current time is 07:27:30 GMT on that day
- **THEN** the hint is 30 000 ms

#### Scenario: OpenAI reset duration
- **WHEN** the headers contain `x-ratelimit-reset-requests: 6m0s` and no retry-after
- **THEN** the hint is 360 000 ms

#### Scenario: Epoch reset
- **WHEN** the headers contain `x-ratelimit-reset: 1760000100` and the current time is epoch second 1 760 000 040
- **THEN** the hint is 60 000 ms

#### Scenario: Google AI Ultra short default Retry-After on allowance error
- **WHEN** the capture gate is open, the failed message's API is `google-interactions`, the error text is `429 You've reached your monthly Google AI Ultra allowance in third-party apps. Learn more: https://ai.dev/connect` (classified as `quota` with no reset time in text), and the captured 429 response carries `retry-after: 30`
- **THEN** the short header hint (`30 s < 300 s`) is ignored and the failure is not retried, with the reason `quota or billing limit without a reset time`

#### Scenario: Google AI Ultra real reset header on allowance error
- **WHEN** the capture gate is open, the failed message's API is `google-interactions`, the error text is a monthly allowance failure (`quota`), and the captured 429 response carries `retry-after: 600` (10 minutes, `>= 300 s`)
- **THEN** the 600 000 ms hint is kept with source `header retry-after` and compared with `maxRetryAfterMs` as usual

#### Scenario: Google AI Ultra per-minute rate limit keeps short Retry-After
- **WHEN** the capture gate is open, the failed message's API is `google-interactions`, the error text is `429 Rate limit exceeded` (`rate_limit`, not `quota`), and the captured 429 response carries `retry-after: 1`
- **THEN** the 1 000 ms hint is used with source `header retry-after`

### Requirement: Text hints
When no header or diagnostic hint exists, a hint SHALL be read from the error text using a fixed set of recognised forms covering the providers Pi ships and common gateway wording.

#### Scenario: Recognised forms
- **WHEN** the error text contains one of: OpenAI `try again in 1.2s` / `in 6m0s` / `in 250ms`; Google `"retryDelay": "28s"` or `retryDelay: 28s`; Pi's `Server requested 90s retry delay` (seconds, rounded up by Pi); Pi's Codex adapter `Try again in ~12 min.` (optional plan text, `~`, `min`, trailing punctuation); Pi's `google-interactions` adapter `Resets in 12d 4h.` / `(resets in 5h 18m)` / `(resets in 7m)` (including day units `d`/`day`/`days` and space-separated compound compact durations); generic `retry after 30 seconds`, `retry-after: 30`, `resets in 5 minutes`, `resets at <ISO 8601 or epoch>`, or a `reset_at` / `resets_at` JSON field with an epoch value
- **THEN** the corresponding delay is produced with source `text <form>`

#### Scenario: OpenAI message
- **WHEN** the error text is `Rate limit reached for gpt-4o ... Please try again in 1.284s.`
- **THEN** the hint is 1 284 ms with source `text try again in`

#### Scenario: Google RetryInfo
- **WHEN** the error text contains `{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"28s"}`
- **THEN** the hint is 28 000 ms

#### Scenario: Codex usage-limit message
- **WHEN** the error text is `You have hit your ChatGPT usage limit (plus plan). Try again in ~12 min.`
- **THEN** the hint is 720 000 ms with source `text try again in`

#### Scenario: Codex usage-limit rounded to zero
- **WHEN** the error text is Pi's Codex message ending with `Try again in ~0 min.`, which Pi renders when the reset is less than 30 s away or already past
- **THEN** no hint is produced, and the message is treated like a Codex usage limit without a reset time: `rate_limit`, retried with backoff (see error-classification "Codex usage limit without a reset time")

#### Scenario: Pi provider-retry cap message
- **WHEN** the error text is `Server requested 90s retry delay (max: 60s). 429 rate_limit_error`
- **THEN** the hint is 90 000 ms

#### Scenario: Reset timestamp
- **WHEN** the error text contains `"resets_at": 1760000100` and the current time is epoch second 1 760 000 040
- **THEN** the hint is 60 000 ms

#### Scenario: Google AI Ultra compound reset duration
- **WHEN** the error text is `429 Rate limit exceeded (tokens per month) Monthly Google AI Ultra allowance reached (resets in 5h 18m). Use a Gemini API key until then. Learn more: https://ai.dev/connect`
- **THEN** the hint is 19 080 000 ms (`5h 18m`) with source `text resets in`, so against a 30-minute limit the failure stops with the reason `provider asked to wait 5h 18m, limit is 30m`

#### Scenario: Google AI Ultra multi-day reset duration
- **WHEN** the error text is `429 You've reached your monthly Google AI Ultra allowance in third-party apps. Resets in 12d 4h. Learn more: https://ai.dev/connect`
- **THEN** the hint is 1 051 200 000 ms (`292h`) with source `text resets in`, so against a 30-minute limit the failure stops with the reason `provider asked to wait 292h, limit is 30m`

### Requirement: Diagnostic hints
When the assistant message carries diagnostics whose details include a retry delay (`retryAfterMs`, `retryAfter`, `retryDelay`) the value SHALL be used with the same unit rules as the equivalent header, ranking after header hints and before text hints.

#### Scenario: Diagnostic delay
- **WHEN** a diagnostic has details `{ "status": 429, "retryAfter": "15" }` and there are no headers
- **THEN** the hint is 15 000 ms with source `diagnostic retryAfter`

### Requirement: Hint normalisation
A hint SHALL be normalised to a non-negative delay in milliseconds measured from the moment of extraction. Absolute times in the past, zero, negative values and unparsable values SHALL yield no hint. Epoch values above 10^12 are milliseconds, above 10^9 are seconds, otherwise a relative duration in seconds.

#### Scenario: Reset in the past
- **WHEN** `retry-after` is an HTTP-date 10 s before now
- **THEN** no hint is produced and backoff applies

#### Scenario: Garbage value
- **WHEN** `retry-after` is `soon`
- **THEN** no hint is produced and backoff applies

### Requirement: Acceptance limit
A hint SHALL be compared with `maxRetryAfterMs`. A hint within the limit is honoured exactly (plus a fixed 250 ms grace). A hint above the limit SHALL make the failure non-retryable with the reason `provider asked to wait <duration>, limit is <duration>`, regardless of category and regardless of user-defined patterns (see error-classification "Final decision precedence").

#### Scenario: Hint inside the limit
- **WHEN** the hint is 90 s and `maxRetryAfterMs` is 1 800 000
- **THEN** the retry delay is 90 250 ms

#### Scenario: Hint above the limit
- **WHEN** the hint is 2 h and `maxRetryAfterMs` is 1 800 000
- **THEN** no retry is scheduled and the user is told the provider asked for 2 h against a 30 min limit

#### Scenario: Limit disabled
- **WHEN** `maxRetryAfterMs` is 0
- **THEN** any hint is honoured

### Requirement: Header capture gate
Status and headers from `after_provider_response` SHALL be used only when the extension can prove that one foreground request produced exactly one response event; otherwise the capture is discarded, diagnostics and text apply, and `/retry` shows the gate state with its reason. Bedrock SHALL be excluded by API. A known Anthropic fallback SHALL exclude only its own request. Neither exclusion closes the session gate.

#### Scenario: Gate conditions
- **WHEN** the gate is evaluated for a failure
- **THEN** it is open only if Pi's `cacheWarming` setting is `off`, no `cache_warming_decision` event has fired in the session, Pi's `retry.provider.maxRetries` is 0 or unset, the API is not `bedrock-converse-stream`, and this is not an Anthropic fallback window

#### Scenario: Gate open
- **WHEN** `cacheWarming` is `off`, `retry.provider.maxRetries` is 0, the failed message's API is `mistral-conversations`, and the window holds one capture with status 429 and `retry-after: 45`
- **THEN** the 45 s hint is used

#### Scenario: Warming enabled
- **WHEN** `cacheWarming` is `idle` (Pi's default) or `streaming`
- **THEN** no header capture is used while the setting stays so, and the failure falls back to diagnostics and text

#### Scenario: Warming decision
- **WHEN** a `cache_warming_decision` event has fired in the session
- **THEN** no header capture is used for the rest of the session, whatever `cacheWarming` is set to afterwards, and the failure falls back to diagnostics and text

#### Scenario: Provider-level retries enabled
- **WHEN** `retry.provider.maxRetries` is 2 and the window holds a 429 capture followed by a 200 capture before a mid-stream failure
- **THEN** no header capture is used

#### Scenario: Bedrock adapter
- **WHEN** the gate conditions on Pi's settings hold, the failed message's API is `bedrock-converse-stream`, and the window holds two 429 captures with `retry-after: 1`, as the AWS SDK's own retry and its final attempt produce
- **THEN** no header capture is used for this failure, the gate is not closed for the session, and a later failure on another adapter with one 429 capture and `retry-after: 1` still gets the 1 s header hint

#### Scenario: Codex adapter
- **WHEN** the gate conditions on Pi's settings hold, the failed message's API is `openai-codex-responses`, its error text is Pi's Codex message `You have hit your ChatGPT usage limit.`, and the window holds one capture with status 429 and `retry-after: 1`
- **THEN** the category is `rate_limit` and the 1 s header hint is used

#### Scenario: Error responses in Pi 1.7
- **WHEN** the capture gate is open on Pi 1.10 and one failed HTTP response from Anthropic, OpenAI Completions, OpenAI Responses, Azure Responses or Google Interactions (`google-interactions`) contains `Retry-After: 1`
- **THEN** the plugin uses the one-second header hint and applies the usual 250 ms grace (subject to the Ultra allowance minimum of 5 minutes)
- **AND** on Google Generative AI and Google Vertex the error response event supplies the HTTP status and empty headers, so timing comes from diagnostics, text or backoff

#### Scenario: Google status without headers
- **WHEN** the gate is open and Google Generative AI or Google Vertex reports a single 429 with empty headers and an error text containing `"retryDelay":"1s"`
- **THEN** the status still establishes `rate_limit` and the retry uses the text hint, not a header

#### Scenario: Anthropic fallback with multiple HTTP responses
- **WHEN** an `anthropic-messages` thread or strict-tool fallback reports a rejected request followed by another HTTP response, including 400 then 200, with the session gate otherwise open
- **THEN** neither response contributes status or headers to classification, whether the resend succeeds or fails during streaming
- **AND** `/retry` still reports `headerHints: on` and a later ordinary Anthropic 429 with `retry-after: 1` still yields the one-second header hint

#### Scenario: Anthropic fallback without a final HTTP response
- **WHEN** the only HTTP event is the rejection before a thread or strict-tool fallback, and the resend fails before receiving a response
- **THEN** the rejected status and any wait headers are discarded, final diagnostics and error text still apply, and later requests remain eligible for capture

### Requirement: Response capture window
When the gate is open, the capture SHALL be the response event received between the failed request's `context` event and its assistant `message_end`; a window with no capture, more than one capture, or a capture with status below 400 yields neither status nor headers. Captures are bound by this window, never by message object identity.

#### Scenario: Single error capture
- **WHEN** the window holds exactly one capture and its status is 503 with `retry-after: 10`
- **THEN** the hint is 10 000 ms

#### Scenario: Stale capture
- **WHEN** a request fails and only the previous request's response, whose assistant message has ended, carried `retry-after: 30`
- **THEN** the earlier header is not used for the new failure

#### Scenario: Unexpected second capture
- **WHEN** two response events arrive in one window although the gate is open and no fallback diagnostic is present
- **THEN** neither captured status nor headers are used and the gate is closed for the rest of the session

### Requirement: Google AI Ultra allowance resets
Only for allowance exhaustion with Ultra evidence (`google-interactions` API, `google-ai-ultra` provider, Google AI Ultra wording or `https://ai.dev/connect`), the extension SHALL skip delays under 300 seconds in normal source order and parse Pi's full `Resets in` durations, including parenthesised forms. The first qualifying hint remains subject to the configured limit and grace period.

#### Scenario: Ordinary allowance outside Ultra
- **WHEN** a non-Ultra provider reports `You've reached today's usage limit` without Ultra evidence and an attributable `Retry-After: 30`
- **THEN** the ordinary quota rules apply and the 30-second wait is eligible

#### Scenario: Default wait is not a reset
- **WHEN** a monthly or daily Ultra allowance message has no reset except `Retry-After: 30` or `Retry-After: 299`
- **THEN** there is no usable hint, even with the acceptance limit disabled, and the failure stops by default without a retry record
- **AND** the same applies to equivalent short millisecond, diagnostic and text waits; an explicit retry override uses backoff in the absence of a qualifying reset

#### Scenario: First qualifying hint wins
- **WHEN** an Ultra allowance response has `retry-after-ms: 30000`, `retry-after: 300` and a rounded text reset of `6m`, with a five-minute acceptance limit
- **THEN** the header in seconds wins and a retry waits 300 250 ms including grace
- **AND** with a lower limit that same hint stops the retry even under `patterns.retryable`

#### Scenario: Short header does not hide a real reset
- **WHEN** an allowance error has `retry-after: 30` and `Monthly Google AI Ultra allowance reached (resets in 7m).` with the default acceptance limit
- **THEN** it is retryable as `quota` with source `text resets in` and a delay of 420 250 ms including grace

#### Scenario: Compound text resets without attributable headers
- **WHEN** Pi renders `Resets in 12d 4h.` or `(resets in 5h 18m)` on an Ultra allowance and only the text is available
- **THEN** the requested waits are 1 051 200 000 ms and 19 080 000 ms respectively before grace, so both exceed the default limit and stop with the full requested duration in the limit reason
- **AND** a five-hour limit still rejects `5h 18m`; no prefix of a compound reset is used on its own

#### Scenario: Ordinary hints are unchanged
- **WHEN** a Google per-minute throttle or a non-Ultra `insufficient_quota` error carries an attributable `retry-after: 1` with the default limit
- **THEN** the header remains usable and the retry waits 1 250 ms including grace
