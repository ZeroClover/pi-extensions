# Design

## Context

Pi 1.10.0's `pi-ai/dist/utils/retry.js` recognises allowance wording before transient errors. Its Google Interactions adapter reports the response before throwing an ordinary error for a terminal 429. Version 0.1.6 filters only the first header hint, missing relayed short resets and later valid candidates.

Pi's `after_provider_response` carries only status and headers. `capture.ts` treats two events as evidence of a broken session gate, but one error event as authoritative. Neither assumption holds when Anthropic resends inside the same request, even with provider retries off.

## Goals / Non-Goals

**Goals:** Preserve the distinction between a temporary throttle, a resettable allowance, and a plan restriction. Use only the settled attempt's evidence. Keep decisions observable through the existing notices, records and `/retry`.

**Non-Goals:** No raw Google body parsing, provider changes, new settings, changes to Pi's own retries or compaction, or changes to the extension's budget, scheduling, cancellation or entry format.

## Decisions

### Identify the allowance by wording before selecting a delay

Keep the rules in `src/vocabulary.ts` with source notes for `api/google-interactions-errors.js` and `utils/retry.js`. Match Pi's rendered access denial before allowance wording, and allowance wording before general quota or transient wording. Carry the allowance match into hint selection. Treat Pi's distinct Ultra markers as sufficient even through a gateway. For the less specific monthly/daily forms, recognise quota wording as Pi does; apply the special reset minimum only with Ultra evidence (Google Interactions API, Google AI Ultra provider, explicit Ultra wording or Pi's `https://ai.dev/connect` allowance guidance). A 429, `quota exceeded` or the provider name alone does not identify an allowance.

For an Ultra allowance, skip candidates under 300 seconds as they are read, then continue in the existing header, diagnostic and text order. Pi's threshold is for numeric `Retry-After`; apply it to equivalent normalised waits so a relayed default cannot resurrect the retry. Filtering only the winning hint would obscure a real reset below it in priority. A qualifying but excessive wait still stops immediately. Keep `auth` independent of allowance eligibility: a hint alone cannot grant access. Keep the verdict order: acceptance limit, forced stop, forced retry, category default.

Keep the existing parser for full multi-part reset durations. Prefer exact attributable headers over rounded text. Keep unrelated duration forms unchanged, in particular ambiguous bare numbers followed by words.

### Quarantine only fallback windows

In `api/anthropic-messages.js`, `sendThreadRequest` appends `anthropic_thread_fallback` before resending; the strict-tool loop likewise appends `anthropic_strict_tools_fallback` before trying again. Both success and error paths return that output. Pass the assistant message's API and diagnostic information from `RetryController.messageEnd` into capture finalisation. On `anthropic-messages` with either diagnostic, clear the window and snapshot before counting responses or retaining a status, for every stop reason. Leave session state untouched and use the final message's own error text and diagnostic codes/delays. Do not treat the fallback diagnostic's rejected error message as final evidence.

Counting responses or taking the last one misses a resend that fails before HTTP. Counting payload hooks misses thread resends. Excluding the entire adapter would discard valid single-response hints. Keep Bedrock exclusion, warming and provider-retry gates, and the session shutdown of capture on unexpected multiple responses in otherwise eligible windows. A request-local exclusion does not change the selected model's future eligibility in `/retry`.

## Risks / Trade-offs

- A fallback ending in a genuine HTTP error loses its header-only wait. Use final diagnostics, text or backoff; the event carries no attempt ID.
- The scripted provider attaches diagnostics only to failures. Exercise 400 then 200 with a mid-stream failure for both fallback types; separately verify a successful resend with a real Pi session and an Anthropic-compatible test endpoint. Do not fabricate Pi events or change shared tooling.
- Long waits would stall regressions. Check reasons with a zero retry budget or a deliberately lower acceptance limit, and cancel an accepted long countdown after observing its source. Measure actual retry gaps only for short waits.

## Migration Plan

No data migration. Load the updated package in a fresh session; reverting the package restores prior decisions without changing settings or session data.
