# Design

## Context

See proposal.md for the observed skew. In `src/history.ts`, `BranchHistory.foldRequest` already sees each settlement in both live operation and version-2 replay. `src/index.ts` spreads its model summary into all status phases. `src/render.ts` currently uses `average.tps` both as a label and a colour denominator. The current readout spec even requires displaying 800 for a first answer with 1,600 active TPS. That display requirement changes; the smoothed average contract does not.

## Goals / Non-Goals

**Goals:** Provide a typical recent client delivery rate from the first usable record, including on resume. Keep work bounded per settlement and off the streaming path.

**Non-Goals:** Inferring server decode speed, detecting a proxy, rejecting genuine short fast answers, smoothing the live counter, or modifying measurement, calibration, configuration, persisted records or host APIs.

## Decisions

1. **Reuse evidence rather than classify bursts.** For each rated non-burst settlement prefer positive finite `activeTps`, which filters startup and recovery for visible delivery when enough evidence survives. Inclusive timing retains leading thought and the initial answer, removing only stalls and their recovery. A startup flush can still influence that rate. Fall back to sustained `tps`, never throughput. A hard speed threshold cannot distinguish a genuinely fast short answer from a queue releasing at the same cadence. Keep both visible and inclusive measurements, including older marked records without scope.
2. **Keep ten positive-weight samples per serving model.** Use `min(5000, max(0, generationMs - stallMs))` from the record, not wall time, TTFT or `outputMs`. This is a proxy for non-stalled delivery duration, not the exact retained active span. Subtract stalls before capping. The cap bounds a long answer's influence; the ten-request window limits how long stale rates persist. A short flush has less influence without being disqualified. Sort a copy by speed, leaving eviction order chronological. Take the first speed reaching half the weight (lower speed on a tie), not an interpolated speed. A plain median lets many short replies dominate; even a duration-weighted mean gives a concentrated block substantial influence via its token count.
3. **Keep a separate summary value.** Add optional `stableTps` to `ModelSummary` in `src/telemetry.ts`, not `Averages` or `stats`. Update the private window only on eligible settlements. Carry its scalar result across ineligible settlements when replacing the view; never expose the window. Reuse the existing model selection, rebuild and visibility paths. Keep raw distributions, settlement counts, averages and version-2 parsing independent.
4. **Use one reference consistently.** In `src/render.ts` render the normal reference in priority order: typical `≈` then, if only zero-weight rated samples exist, sustained average `x̄`. Use the same unrounded value for relative colours. Otherwise retain the throughput-only `x̄↯` or missing state, neither a relative colour denominator. TTFT remains an average. No new UI column or setting.

## Risks / Trade-offs

- Cold start or a window dominated by concentrated replies can still read high → describe `≈` as typical delivery, not guaranteed accuracy. Never discard a real speed solely because it is high.
- A change to shorter, faster replies can take longer to show up → keep live and per-request rates intact and verify both equal-weight majority and full window replacement.
- Rounded stall time can consume the recorded span or leave a fractional millisecond → apply the formula to the recorded values without an epsilon. Any positive remainder occupies a slot; a non-positive remainder does not. This keeps live and replay identical.
- A long response can still outweigh a few short ones → cap duration, test the boundary, and document that this is not an equal-request statistic.
- Live speed includes stalls but the typical rate often removes them → relative colours can warn on a routinely pausing route. Compare against the displayed reference, not a hidden average, and explain this in the colour guide.
- `≈` is East Asian ambiguous-width → document the same alignment caveat as for the arrow markers and check the actual terminal.

## Migration Plan

Rebuild from existing records in branch order with the same logic as new settlements. No migration or backfill. Rollback restores the previous display; consumers must tolerate the optional field being absent.
