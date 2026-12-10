# Proposal

## Why

Pi 1.9.0 adds the Google AI Ultra plan (`google-ai-ultra` provider, `google-interactions` API) along with three new non-retryable patterns in Pi's `isRetryableAssistantError` (`@earendil-works/pi-ai/dist/utils/retry.js`) and formatted reset durations (`12d 4h`, `5h 18m`, `7m`). Today `pi-retry` misclassifies Google AI Ultra monthly-allowance and model-not-on-plan HTTP 429 responses as retryable `rate_limit`, drops day units and space-separated compound durations when reading text hints, and can retry a monthly-allowance 429 on Google's short default `Retry-After` header (`< 300 s`) when header hints are enabled.

## What Changes

- Classify Pi 1.9.0's Google AI Ultra allowance exhaustion wording (`reached (?:your monthly|today's) .*?(?:allowance|limit)` and `Monthly Google AI Ultra allowance reached`) as `quota`, and plan-exclusion wording (`is not available on the Google AI Ultra plan`) as `auth` so HTTP 429 responses for either stop immediately instead of retrying as `rate_limit`.
- Extend duration parsing in hint extraction to recognise day units (`d`, `day`, `days`) and space-separated compound compact durations (`12d 4h`, `5h 18m`) as emitted by Pi's `google-interactions` adapter.
- Ignore captured header hints shorter than 5 minutes (`300 000 ms`, matching Pi's `MIN_RESET_SECONDS = 300`) on `google-interactions` `quota` failures so Google's short default `Retry-After` header does not trigger a retry on an exhausted monthly allowance when the header capture gate is open, while preserving real reset headers (`>= 300 s`) and per-minute `rate_limit` header hints.
- Document `google-interactions` (`google-ai-ultra`) in `README.md` (error categories, header-hints adapter table, and `retryProviderRequest` adapter list) and refresh current-version Pi 1.8 checks to Pi 1.9 across the package specs.

## Capabilities

### New Capabilities

### Modified Capabilities

- `error-classification`: cover Pi 1.9.0's `google-interactions` (`google-ai-ultra`) monthly/daily allowance (`quota`) and plan-exclusion (`auth`) patterns, and update the verified Pi list baseline from Pi 1.8 to Pi 1.9.
- `retry-hints`: parse day units and space-separated compound durations in text and duration hints, ignore short `< 300 s` default `Retry-After` headers on `google-interactions` `quota` failures, and document `google-interactions` error-response header delivery in the capture gate spec.
- `retry-controls`: refresh the verified Pi 1.8 shutdown delivery note to Pi 1.9.
- `retry-scheduling`: refresh the verified Pi 1.8 shutdown and terminal-loss notes to Pi 1.9.

## Impact

- Code: `packages/pi-retry/src/vocabulary.ts`, `packages/pi-retry/src/hints.ts`, `packages/pi-retry/src/classify.ts`.
- Tests: `packages/pi-retry/test/classification.test.ts`, `packages/pi-retry/test/hints.test.ts`.
- Docs & specs: `packages/pi-retry/README.md` and `packages/pi-retry/openspec/specs/{error-classification,retry-hints,retry-controls,retry-scheduling}/spec.md`.
- No configuration schema, command interface, session entry format, or dependency changes. Release impact is `patch` (recorded via `pnpm change` during implementation).
