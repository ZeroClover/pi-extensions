# Design

## Context

See [proposal.md](./proposal.md) for motivation. In Pi 1.9.0, the new `google-interactions` adapter (`@earendil-works/pi-ai/dist/api/google-interactions.js` and `google-interactions-errors.js`) serves the `google-ai-ultra` subscription provider:

- On every HTTP response, `google-interactions.js` invokes `options.onResponse({ status, headers })` before checking `res.ok`, delivering full error-response headers through `after_provider_response`. Non-final HTTP errors (per-minute 429s and 5xxs) are wrapped in `GoogleInteractionsResponseError` and retried by `retryProviderRequest` (respecting `retry.provider.maxRetries` and `retry.provider.maxRetryDelayMs`); final 429s (`not-on-plan` and `allowance`) throw plain `Error` so `retryProviderRequest` stops immediately.
- `google-interactions-errors.js` produces human-readable messages combining Google's text with Pi's hints (`Monthly Google AI Ultra allowance reached`, `is not available on the Google AI Ultra plan`) and formats reset waits (`>= 300 s`, `MIN_RESET_SECONDS = 300`) as `12d 4h`, `5h 18m`, or `7m`. It ignores `Retry-After < 300 s` on allowance errors because Google sends a short default `Retry-After` (such as `30 s`) when no reset time is available.
- `@earendil-works/pi-ai/dist/utils/retry.js` adds three patterns to `NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN`: `reached (?:your monthly|today's) .*?(?:allowance|limit)`, `Monthly Google AI Ultra allowance reached`, and `is not available on the Google AI Ultra plan`.

Today `packages/pi-retry/src/vocabulary.ts` matches none of these three patterns, `packages/pi-retry/src/hints.ts` lacks day units and space-separated compound durations, and `packages/pi-retry/src/classify.ts` accepts any positive `headerHint` on a `quota` error without filtering short default `Retry-After` headers on `google-interactions`.

## Goals / Non-Goals

**Goals:**
- Align `pi-retry`'s deterministic vocabulary, hint parsing, and header-hint handling with Pi 1.9.0's `google-interactions` adapter while preserving all existing precedence rules (user patterns, `maxRetryAfterMs`, status precedence, and per-minute 429 handling).
- Keep the implementation minimal and localized to `vocabulary.ts`, `hints.ts`, and `classify.ts` with no changes to configuration, commands, or session entry schemas.
- Verify behavior strictly through end-to-end Pi sessions in `test/classification.test.ts` and `test/hints.test.ts` per `docs/conventions.md`.

**Non-Goals:**
- Changing `formatDuration` (`src/format.ts`) to emit days: `292h` for `12d 4h` is already clear and matches existing formatting conventions.
- Excluding `google-interactions` from the header capture gate: unlike `bedrock-converse-stream`, `google-interactions` makes a single HTTP call per request when `retry.provider.maxRetries` is `0`, so its error-response headers are attributable.
- Re-implementing Pi's JSON-body quota inspection: `pi-retry` works from Pi's rendered `AssistantMessage` and `after_provider_response`.

## Decisions

### 1. Classify plan exclusion as `auth` and allowance exhaustion as `quota` in `DETERMINISTIC_RULES`
- Add `/is not available on the Google AI Ultra plan/i` to the `auth` group in `packages/pi-retry/src/vocabulary.ts`.
  - *Rationale*: Mirrors Zhipu/Z.ai codes `1311`/`1315` ("subscription plan does not yet include access"). Because `auth` is evaluated before `SPECIFIC_STATUSES` and `invalid_request` and ignores retry hints, both HTTP 429 (limit 0) and HTTP 400 forms stop immediately even if a `Retry-After` header is present.
  - *Alternative considered*: Classifying as `not_found`. Rejected because the model exists on Gemini, just not under the caller's plan entitlement (same distinction used for Zhipu `1311`).
- Add `/reached (?:your monthly|today's) .*?(?:allowance|limit)/i` and `/monthly google ai ultra allowance reached/i` to the `quota` group in `packages/pi-retry/src/vocabulary.ts`.
  - *Rationale*: Matches Pi's `NON_RETRYABLE_PROVIDER_LIMIT_ERROR_PATTERN` verbatim, overrides HTTP 429 and Google's `"rate limit exceeded"` text, and plugs into `pi-retry`'s existing `quota` rule (stop without an accepted reset hint; retry if an accepted reset hint is within `maxRetryAfterMs`).
  - *Alternative considered*: Scoping these rules to `message.api === "google-interactions"` like `GOOGLE_DETERMINISTIC_RULES`. Rejected because Pi's own `retry.js` applies these phrases unconditionally across adapters (e.g., gateways or custom providers using the same endpoint/wording), and the phrasing is specific enough not to match transient errors.

### 2. Support day units and space-separated compound compact durations in `src/hints.ts`
- Add `d: 86_400_000`, `day: 86_400_000`, `days: 86_400_000` to `UNIT_MS` in `packages/pi-retry/src/hints.ts`.
- Extend `COMPACT_SEGMENT` to `/(\d+(?:\.\d+)?)(ms|d|h|m|s)/g`.
- Extend `DURATION` so compact durations accept space-separated runs of compact segments with a negative letter lookahead on each run:
  `(?:\d+(?:\.\d+)?(?:ms|d|h|m|s))+(?![a-z])(?:\s+(?:\d+(?:\.\d+)?(?:ms|d|h|m|s))+(?![a-z]))*`
  and extend the word branch to include `days?`.
  - *Rationale*: Handles Pi's `google-interactions-errors.js` `formatDuration` outputs (`12d 4h`, `5h 18m`, `7m`) as well as contiguous Go-style durations (`6m0s`, `1h2m`, `1d2h`) and word durations (`2 days`, `12 minutes`). Requiring `(?![a-z])` after each run prevents partial matches into trailing words such as `5m 10days` or `5m 10 apples`.
  - *Note on `retry-after` bare-number comment (`src/hints.ts:187`)*: Update the comment, which previously listed `2 days` as an unrecognized unit; `2 days` now parses as 48 h (rejected by the default 30 m limit rather than ignored), while `3 attempts`, `1e3`, and dates remain unmatched.
  - *Alternative considered*: Adding a dedicated `TEXT_FORMS` entry only for `google-interactions`'s `resets in`. Rejected because extending `DURATION` keeps a single parser for `resets in`, `try again in`, `retry after`, and duration headers without duplicating unit math.

### 3. Filter short `< 300 s` captured header hints on `google-interactions` `quota` failures
- In `packages/pi-retry/src/classify.ts`, when `message.api === "google-interactions"` and `category === "quota"`, ignore a header hint whose `delayMs < 300_000` (`GOOGLE_INTERACTIONS_MIN_QUOTA_HEADER_MS = 300_000`, matching `MIN_RESET_SECONDS = 300` in Pi's `google-interactions-errors.js`). If a header hint is discarded, fall through to diagnostics and text hints (via `extractHint`, or by applying the filter inside `classify` / `extractHint` before falling back to diagnostics/text).
  - *Rationale*: On `google-interactions`, Google sends a short default `Retry-After` (e.g. `30 s`) on monthly-allowance 429s that carry no real reset time. Filtering `< 300 000 ms` header hints specifically for `google-interactions` + `quota`:
    1. Prevents retrying monthly-allowance exhaustion on Google's spurious default `Retry-After` when the capture gate is open;
    2. Preserves exact-second header precision when Google sends a real reset (`>= 300 s`, e.g. `retry-after: 600` or an HTTP-date);
    3. Keeps short `Retry-After` headers working normally for `google-interactions` per-minute `rate_limit` 429s.
  - *Alternative considered*: Ignoring all header hints on `google-interactions` `quota` failures (relying solely on `Resets in ...` text). Rejected because Pi rounds text resets up to whole minutes and only parses numeric `retry-after` seconds (not HTTP-dates), whereas the 300 s threshold is a three-line guard that matches Pi's exact semantics while keeping header accuracy.
  - *Implementation note*: `extractHint` currently returns the first hint from headers -> diagnostics -> text. Either pass an optional minimum header threshold (`minHeaderDelayMs`) or filter the `headerHint` result before falling back to `diagnosticHint`/`textHint`, so a discarded short header still allows a valid diagnostic or text hint to be read.

### 4. Documentation and spec version baselines
- Update `packages/pi-retry/README.md`:
  - Add Google AI Ultra allowance wording to the `quota` row and plan-exclusion wording to the `auth` row (`README.md:109-110`).
  - Add `Google Interactions (google-ai-ultra)` to the `delivered` row of the Header hints table (`README.md:150`) and to the `retryProviderRequest` adapter list (`README.md:162`), noting that `google-interactions` ignores `< 5 min` `Retry-After` headers on quota errors.
- Refresh `Pi 1.8` verification baselines to `Pi 1.9` in `error-classification`, `retry-hints`, `retry-controls`, and `retry-scheduling` specs while keeping historical `since Pi 1.4` / `1.5` / `1.5.1` / `1.6` / `1.6.1` / `1.7` labels intact.

## Risks / Trade-offs

- [Google sends a default `Retry-After` >= 300 s on an allowance error without a real reset] → Pi's own `google-interactions-errors.js` uses the same `MIN_RESET_SECONDS = 300` boundary to decide whether `Retry-After` is a real reset; `pi-retry` aligns with Pi and still caps any wait at `maxRetryAfterMs` (default 30 m).
- [A future provider emits `"reached your monthly ... limit"` for a non-quota error] → Unlikely; if encountered, users can override via `patterns.retryable` (or `patterns.nonRetryable`).
- [Space-separated compact durations accidentally joining an unrelated following token] → Each segment run requires a valid unit (`ms|d|h|m|s`) not followed by `[a-z]`, stopping cleanly at punctuation or ordinary words.
