# Tasks

## 1. Google AI Ultra allowance and access decisions

- [x] 1.1 Extend `test/hints.test.ts` through `startRetry`. Cite the delta requirements and reproduce the wrong notices for monthly/daily and adapter-added allowance text, a zero-limit model denial on 429, and the 400 access variant. Verify one request and no retry record on default stops, with and without a short header; use a zero budget to distinguish a stop from an attempted retry without sleeping.
- [x] 1.2 Add allowance hint regressions for 30/299/300 seconds, short equivalent waits in milliseconds, diagnostics and text, a skipped short hint before a valid one, exact header precedence and gated-off headers. Assert full `7m`, `5h 18m` and `12d 4h` via source and limit notices; cancel an accepted long wait after observing its countdown. Confirm the limit beats forced retry, both patterns still resolve to stop, and forced retry without a reset backs off.
- [x] 1.3 Update `src/vocabulary.ts`, `src/classify.ts` and `src/hints.ts` per design. Run the preceding cases red then green. Verify per-minute throttles, ordinary quota hints and Google SDK status-only responses still retry using the expected category, source, recorded delay and actual request gap for a short wait.
- [x] 1.4 Update the package README's category and wait tables. Check that the examples distinguish the Ultra minimum from the configured maximum, access denial and ordinary throttling.

## 2. Anthropic response attribution

- [x] 2.1 In `test/hints.test.ts` script each fallback diagnostic with `api: "anthropic-messages"`, warming off and provider retries off. Reproduce both a lone rejected 400 with a misleading wait followed by a connection failure, and `priorResponses` containing 400 followed by 200 then a stream error. Assert transport recovery, no stale header source or delay, `/retry` still on and a subsequent ordinary Anthropic 429 using its own header.
- [x] 2.2 Pass fallback evidence from `src/controller.ts` to `src/capture.ts` and discard affected windows before retaining status or counting responses. Verify the regressions turn green, final text/diagnostic hints remain usable, and unrelated Anthropic diagnostics, Bedrock, warming and unexpected unmarked double responses retain their respective gate behaviour.
- [x] 2.3 Exercise a successful 400 then 200 fallback with a fresh Pi session loading the package against a controlled Anthropic-compatible endpoint. Verify the fallback diagnostic, successful completion, `/retry` state and a later attributable hint. Record the result or the specific missing live check. Update the package README's header rules to match the observed request-local exclusion.

## 3. Integration verification

- [x] 3.1 Run `pnpm vitest run packages/pi-retry` from the repository root, confirm all package scenarios pass, and verify the parent-coordinated `pnpm check` result for the integrated workspace.
- [x] 3.2 Confirm the root README table still describes the extension and coordinate the package's release decision with the parent. Verify `pnpm change status` covers the published fixes for `@zeroclover/pi-retry` without a duplicate intent.
