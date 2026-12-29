# Tasks

## 0. Align the workspace before baseline tests

- [x] 0.1 Compare `pnpm view @earendil-works/pi-coding-agent version` with the root pin and follow “Track the latest Pi” in `docs/workflow.md` before coding. Run `pnpm install` at the repository root and verify the installed host version matches the pin and `gpt-tokenizer` resolves from pi-tps. Use Herdr Core for every Pi invocation, including tests.

## 1. Derive typical speed from branch history

- [x] 1.1 Add end-to-end cases in `test/replay-history.test.ts` or an adjacent replay suite using real Pi sessions and scripted delivery. Show the missing reference on the baseline. Cover active preference, concentrated releases against steady output, short genuine fast samples, stall subtraction including fractional remainders, five-second cap, exact half, chronological eviction at eleven with the oldest both fast and slow and full speed changes. Assert the original request rates, average, distribution and coverage separately.
- [x] 1.2 Implement the bounded per-serving-model window in `src/history.ts` and optional top-level `stableTps` via `ModelSummary` in `src/telemetry.ts`. Verify positive-weight eligibility, exclusion without eviction and old snapshot immutability using the new cases; observe each new case fail against a deliberately broken variant and pass on the fix.
- [x] 1.3 Exercise hidden and non-persistent sessions, model selection, virtual attribution, reload, resume, branch navigation and old marked/unmarked records through Pi. Verify identical live/rebuilt references for the same records and no change to the version-2 payload. Document the status field, weighting, eligibility and limitations in the package README and compare against emitted snapshots.

## 2. Display one consistent historical reference

- [x] 2.1 Extend end-to-end readout and throughput tests; update the normal marker assertion in `test/measurement-throughput.test.ts` without weakening throughput checks. Demonstrate failures for the old marker and for a colour comparison against the wrong denominator, including a pausing stream where 800 live TPS against 1,600 typical is warning, not success. Cover all four phases, no history, zero-weight history, fallback, absolute colours, TTFT, hidden thinking and summaries.
- [x] 2.2 Update `src/render.ts` to select the same reference for formatting and relative colours. Run `pnpm vitest run packages/pi-tps` from the root via Herdr Core; verify the marker, colours, unchanged live and cumulative rates, fallback precedence and non-TUI behaviour. Confirm new tests catch deliberately broken behaviour before restoring the fix.
- [x] 2.3 Update README examples, marker definitions (including ambiguous width), colour guidance for stall-inclusive live delivery and the repository extension table. Replace “The filter never changes the footer” with the visible/inclusive distinction and clarify that only the historical reference uses active rates. Update the canonical `tps-readout` Purpose to describe references rather than averages, consistent with the delta. Record the additive status field and changed readout with a minor `pnpm change` intent for `@zeroclover/pi-tps`. Check examples against the tested footer and inspect `pnpm change status`.

## 3. Verify integration

- [x] 3.1 Run `pnpm check` from the repository root under Herdr Core. Record results for lint, types, end-to-end scenarios and extension loading, including the existing fast-stream, stall, ordered-loss and thinking cases.
- [x] 3.2 Launch a fresh interactive workspace Pi through `herdr-core` using `pnpm exec pi -ne -e ./packages/pi-tps -e ./_tmpwork/<scripted-provider>.ts` with a throwaway scripted provider, offline local model and isolated `PI_CODING_AGENT_DIR` under `_tmpwork/`. With controlled history and delivery, check the real footer before and after a short concentrated reply, then a sustained speed change, model switch and reload. Compare `≈`, TTFT, colour, alignment and fallback against the readout spec; record the terminal’s ambiguous-width behaviour and observed results and clean up only owned terminals.
