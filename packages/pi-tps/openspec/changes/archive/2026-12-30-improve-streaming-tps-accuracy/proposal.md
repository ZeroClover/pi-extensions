# Proposal

## Why

In 30 Pi streams, settlement matched reported output but visible estimates missed by up to 58%. A reasoning summary estimated at 61 tokens represented 1,459 billed tokens; treating that as timed reasoning made live speed unreliable.

## What Changes

- Lazily count GPT output with the appropriate GPT encoding based on serving identity, Codex API registration or an unambiguous official endpoint. Never infer GPT from generic OpenAI compatibility or a shared cloud host alone.
- Keep tokenx elsewhere; learn separate prose, CJK and code/tool ratios for visible output and independently for ordinary reasoning without reusing pooled calibration. Exclude explicitly identified summaries from reasoning rates and training.
- Keep the compact rolling footer and its historical reference. Mark summary-only reasoning, expose the timed population and an additional cumulative estimate on the event bus, and retain real provider billing. Do not change the clock, stall thresholds or window size.
- **BREAKING**: old pooled calibration snapshots are not consumed. Confirmed summaries no longer authorize reasoning-inclusive TPS. Existing session data is not rewritten. The historical average remains model-wide, so old and new scopes may mix.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `token-estimation`: model and endpoint recognition, incremental counting, class-specific learning and persistence.
- `request-measurement`: distinguish provider summaries from reasoning and compute a second, cumulative live rate.
- `telemetry-history`: expose population, summary evidence and cumulative rate without persisting live estimates.
- `tps-readout`: distinguish summary timing while keeping one speed field.

## Impact

Only pi-tps runtime, tests, manifest and documentation plus the workspace lockfile, root README table and release decision. Add gpt-tokenizer as a package dependency (about 28 MB unpacked); load only the matching encoding on demand. No new commands, network calls, provider configuration, prompt access or user settings. Event fields are additive; session format stays at version 2. Relearn calibration in a new snapshot format.
