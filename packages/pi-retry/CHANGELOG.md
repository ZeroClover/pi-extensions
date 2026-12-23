# @zeroclover/pi-retry

## 0.1.9

### Patch Changes

- Stops at once when a provider needs you to sign in again, for example after a Google AI Ultra or gcloud sign-in expires or when a Radius sign-in belongs to another gateway, instead of retrying for about five minutes. Names Claude's schema_enforcement_failed in retry notices.

## 0.1.8

### Patch Changes

- Reduce per-turn and retry-classification overhead by skipping settings lookups on normal turns, precompiling retry-hint patterns, and consolidating internal modules.

## 0.1.7

### Patch Changes

- Ignore stale Anthropic fallback responses without losing later retry hints. Stop on Google AI Ultra eligibility denials and skip reset hints under five minutes on Ultra allowance errors.

## 0.1.6

### Patch Changes

- Stop retrying Google AI Ultra allowance and plan-exclusion 429 errors, parse day and space-separated compound reset durations, and ignore short default Retry-After headers on Google Interactions quota errors.

## 0.1.5

### Patch Changes

- Retry notices and session records identify upstream SSE stream failures as transport errors and malformed Gemini or Vertex responses as server errors.

## 0.1.4

### Patch Changes

- Stop retrying when Google or Vertex AI blocks a prompt or response, restricts the account, or reports a missing required thought signature.
- Match `request_too_large` as a complete error code so a 503 carrying `plugin_request_too_large` can be retried. Retry notices now identify more rate limits, overloaded providers, and interrupted streams.

## 0.1.3

### Patch Changes

- Failures Pi added to its retry list in 1.5.1 and 1.6 (connection closed, ECONNABORTED, the Codex WebSocket connection limit, streams cut short by a gateway) are classified as transport instead of unknown or server_error. The README documents Pi 1.6 behavior: a proxy that refuses the tunnel with 400, 401, 403, 404, 413 or 422, or 402 without a hint, is not retried; cancel the wait before quitting Pi to exit promptly and avoid a last-moment retry.

## 0.1.2

### Patch Changes

- Zhipu/Z.ai plan and balance limits now count as quota and stop, unless a retry hint is accepted, instead of being retried until `maxRetries` runs out: codes 1113, 1308-1310, 1313, 1314 and 1316-1321, or their wording, such as `使用上限`.
- Zhipu/Z.ai model and API key restrictions (codes 1311 and 1315) now count as auth and stop.

## 0.1.1

### Patch Changes

- Header hints now stay on for the rest of the session after a Bedrock throttle that the AWS SDK retried. Before, one such throttle turned them off on every adapter.
- Codex requests served over SSE now honour `retry-after` headers.
- Pi's Codex message "You have hit your ChatGPT usage limit." is now a rate limit and is retried with backoff when it has no reset time, or when its reset time is "Try again in ~0 min.". Pi renders this message for every Codex 429, transient rate limits included.
- The gateway and stream errors that Pi 1.4 added to its retry list now get a category (`transport` or `server_error`) and a reason instead of `unknown`. Anthropic's low-credit error now reads as `quota` instead of `invalid_request`.
- README corrected for Pi 1.4. It now also explains how Codex errors relayed in the response stream are classified: a usage limit there is not retried, because Pi drops its reset time, while a rate limit is retried with backoff.

## 0.1.0

### Minor Changes

- First release: retries failed model requests after Pi gives up on them, re-sending the request on the same context with the failed attempt hidden from the model and kept in the session.
- Errors are classified by provider-neutral rules covering Anthropic, OpenAI, Google, Bedrock, Mistral, OpenRouter, LiteLLM and gRPC wording. Deterministic failures (auth, not found, invalid request, content policy, context overflow, quota without a reset time) stop at once; rate limits, overload, server errors, timeouts, transport failures and unrecognised errors are retried. `patterns` in the configuration force or forbid a retry for your own wording.
- A wait the provider asks for (from response headers, diagnostics or the error text, such as `retry-after` or "try again in 90s") is honoured up to `maxRetryAfterMs` (30 minutes by default); a longer one stops with the requested duration. Other failures back off exponentially with jitter.
- `/retry` shows the configuration and the current wait, `/retry cancel` ends a wait, and `/retry off` / `/retry on` turn retries off or on for the session; Escape also ends a wait. Configuration lives in `pi-retry.json` in Pi's agent directory. Turn off Pi's built-in retry (`"retry": { "enabled": false }`) so pi-retry governs every attempt.
