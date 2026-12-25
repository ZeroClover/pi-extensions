# Proposal

## Why

At 2,000 tok/s a 228-token coding turn takes about 114 ms. The 0.4.0 backlog estimator needs a much longer baseline: using that filtered rate as primary hides fast turns, can reverse the effect of a pause and can lose elapsed time when adjacent arrivals chain below 1 ms.

## What Changes

- **BREAKING**: make live, settled and averaged primary TPS reflect sustained delivery after TTFT, including mid-stream pauses. Count observable early acceleration, retain the end of sub-millisecond runs and rate short streams with enough timing evidence. Do not present a single flush as measurable generation. Measure visible delivery from the end of the first batch, not its beginning. A split backlog can raise measured delivery and client scheduling can obscure some flushes.
- Keep 0.4.0’s adaptive startup and recovery filter for the independent `activeTps` diagnostic only. Omit it below one second of retained time; do not relabel sustained speed as active.
- Retain the separate `↯` fallback for bursts and for settled unrated non-bursts of at least 50 visible tokens. Never mix request throughput into normal speed statistics.
- Expose active and end-to-end rates, stall share, coverage and per-model raw speed and TTFT percentiles through existing telemetry only. Keep the footer layout and `/tps` toggle. Preserve earlier branch totals and TTFT, never mix previous rate semantics into new speed samples.
- Exercise real Pi sessions with deterministic provider schedules, multi-turn coding tasks, tools, high cache reuse, different reasoning visibility, variable first-token delays, acceleration, coalescing and 5–30% simulated packet loss with ordered retransmission.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `request-measurement`: sustained, active and request-wide rates, observable timing bounds, short-stream eligibility and burst evidence.
- `telemetry-history`: distinguish the measurement basis, preserve counts and TTFT across upgrades, and publish model distributions and coverage.
- `token-estimation`: avoid training visible speed on hidden reasoning usage.
- `tps-readout`: make the existing live and average fields use the sustained metric without adding diagnostics to the UI.

## Impact

Affects `packages/pi-tps/src/{measurement,telemetry,history,index,render,calibration}.ts` as needed, package tests and documentation. Consumers of `tps`, `liveTps`, `generationMs` and `generatedTokens` must use the new meaning for marked records. No new runtime dependencies, settings, commands, background traffic or stored content. The baseline includes the separate Pi 1.11.0 upgrade and pi-tps 0.4.0.
