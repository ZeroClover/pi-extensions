# Proposal

## Why

A few short, concentrated deliveries can pull the footer far above the speed users normally see during sustained work. On one 47-request branch the smoothed rate reached 233.7 TPS while the median of available active rates was 74.3 TPS. Arrival times alone cannot prove whether a short fast response was buffered.

## What Changes

- Show typical delivery speed (`≈`) in the existing historical TPS slot and use the same reference for relative live TPS colours. Keep the live number, TTFT and throughput fallback intact.
- Use a time-weighted median of the last ten eligible requests per serving provider/model on the current branch. Prefer the active rate when available, otherwise keep the sustained rate. Remove stall time from weights and cap each at five seconds.
- Add an optional `stableTps` to status snapshots. Preserve the smoothed averages, raw percentiles, coverage and recorded requests. Reconstruct the reference from existing history without migration.
- Do not classify more responses as bursts, limit fast models, or change token counting, calibration or per-request measurement.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `telemetry-history`: derive a branch-local typical rate alongside the existing averages and expose it on status snapshots.
- `tps-readout`: display and colour against that rate without adding a field to the footer.

## Impact

Scoped to pi-tps history, status types, rendering, end-to-end scenarios and documentation. The new marker replaces `x̄` for the typical speed only; consumers of the old average can continue using `average.tps`. No new dependency, configuration, event channel or persisted field.
