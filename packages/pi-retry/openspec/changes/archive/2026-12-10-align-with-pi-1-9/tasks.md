# Tasks

## 1. Google AI Ultra error classification

- [x] 1.1 Add end-to-end classification rows in `packages/pi-retry/test/classification.test.ts` covering Pi 1.9's Google AI Ultra error messages (`429 You've reached your monthly Google AI Ultra allowance in third-party apps. Learn more: https://ai.dev/connect`, `429 You've reached today's usage limit. Learn more: https://ai.dev/connect`, `429 Rate limit exceeded (tokens per month) Monthly Google AI Ultra allowance reached. Use a Gemini API key until then. Learn more: https://ai.dev/connect` -> `quota` stopped; `429 Rate limit exceeded (limit: 0 requests per day) gemini-foo is not available on the Google AI Ultra plan. Choose another model.` and the HTTP 400 form -> `auth` stopped; guard: `429 Rate limit exceeded` -> `rate_limit` retried). Run `pnpm exec vitest run packages/pi-retry/test/classification.test.ts` before editing `src/` and observe the new non-retryable rows fail while the guard passes.
- [x] 1.2 Add the three Pi 1.9 Google AI Ultra rules to `DETERMINISTIC_RULES` in `packages/pi-retry/src/vocabulary.ts` (`is not available on the Google AI Ultra plan` under `auth`; `reached (?:your monthly|today's) .*?(?:allowance|limit)` and `Monthly Google AI Ultra allowance reached` under `quota`) and update the `quota`/`auth` category examples in `packages/pi-retry/README.md`. Re-run `pnpm exec vitest run packages/pi-retry/test/classification.test.ts` and verify all rows pass.

## 2. Duration hints and `google-interactions` header filtering

- [x] 2.1 Add end-to-end hint cases in `packages/pi-retry/test/hints.test.ts` covering: (a) space-separated compound and day-unit text hints (`(resets in 5h 18m)` -> rejected at `5h 18m`, `Resets in 12d 4h.` -> rejected at `292h`, `(resets in 7m)` accepted when `maxRetryAfterMs` allows it), (b) `google-interactions` monthly-allowance 429 with open capture gate and short default `retry-after: 30` (stops as `quota or billing limit without a reset time`), (c) `google-interactions` monthly-allowance 429 with open capture gate and real `retry-after: 600` (honours `header retry-after` or rejects cleanly against a smaller `maxRetryAfterMs`), and (d) `google-interactions` per-minute 429 (`rate_limit`) with `retry-after: 1` (honours the 1 s header hint with 250 ms grace). Run `pnpm exec vitest run packages/pi-retry/test/hints.test.ts` before editing `src/` and observe the new cases fail against the existing code.
- [x] 2.2 Update `packages/pi-retry/src/hints.ts` (`UNIT_MS`, `COMPACT_SEGMENT`, `DURATION`, and the `retry-after` comment) to parse day units (`d`, `day`, `days`) and space-separated compound compact durations, and update `packages/pi-retry/src/classify.ts` (and `extractHint` in `src/hints.ts`) to ignore captured header hints shorter than `300_000 ms` when `message.api === "google-interactions"` and `category === "quota"` (falling back to diagnostics and text hints). Re-run `pnpm exec vitest run packages/pi-retry/test/hints.test.ts` and verify all cases pass.
- [x] 2.3 Update `packages/pi-retry/README.md` to document `Google Interactions (google-ai-ultra)` in the Header hints adapter table (full error-response headers delivered, `< 5 min` `Retry-After` ignored on `quota` errors) and in the `retryProviderRequest` adapter list. Verify `README.md` matches the delta specs and `node_modules/@earendil-works/pi-ai/dist/api/google-interactions.js`.

## 3. Integration and release intent

- [x] 3.1 Record a `patch` release intent for `@zeroclover/pi-retry` with `pnpm change --bump patch --summary "..." @zeroclover/pi-retry` summarizing Google AI Ultra error classification and compound/day reset-duration handling for users, and verify with `pnpm change status` and `pnpm change check`.
- [x] 3.2 Run `pnpm check` from the repository root and verify Biome lint, TypeScript strict typecheck, all Vitest suites, and Pi extension loading pass with zero errors.

## Workflow follow-up

- Archive the change (`cd packages/pi-retry && openspec archive align-with-pi-1-9`) after implementation and review, and verify the resulting main specs under `packages/pi-retry/openspec/specs/`.
