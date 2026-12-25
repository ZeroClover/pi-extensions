# Spec Delta

## MODIFIED Requirements

### Requirement: Per-model averages
Version-2 requests marked `rateBasis: "sustained"` SHALL feed positive settled `tps` and, when absent, eligible settled `throughputTps` (burst or not) into separate `tps` and `burstTps` averages per serving provider/model in branch order. All settlements contribute positive TTFT. Aborts never affect averages. Unmarked records retain their totals but supply neither speed sample.

#### Scenario: Tool call too short to rate
- **WHEN** a 50 tok/s answer is followed by a tool call in three batches over 400 ms without thinking
- **THEN** the primary average remains 50; both positive TTFT samples count

#### Scenario: Aborted request
- **WHEN** the user presses Escape during a request that streamed for 3 s
- **THEN** the request is persisted with its run and the model's averages do not change

#### Scenario: Two models
- **WHEN** the branch holds requests served by `anthropic/claude-sonnet-4` and by `openai/gpt-5`
- **THEN** each model's averages use only its own requests

#### Scenario: Zero sample
- **WHEN** a settled request's first token arrived within 0.5 ms, so its recorded TTFT is 0
- **THEN** the TTFT average ignores it

#### Scenario: Burst and streamed requests
- **WHEN** a model has a burst average and then streams a request with a generation rate
- **THEN** the TPS average exists and the readout shows it instead of the burst average

#### Scenario: Model behind a slow buffer
- **WHEN** a model’s only marked settlement has no sustained rate but has non-burst throughput of 57 tok/s
- **THEN** `average.burstTps` is 57, primary TPS is absent and coverage is 0/1

#### Scenario: Short call of a rated model
- **WHEN** a model with 60 sustained tok/s settles a 60-token unrated tool call with fallback throughput of 21 tok/s
- **THEN** the primary average stays 60, only the fallback average incorporates 21 and the unrated call counts only in the denominator of coverage

#### Scenario: Record without a throughput
- **WHEN** an unmarked settlement has neither speed nor throughput
- **THEN** it contributes positive TTFT and branch totals, not coverage or speed

#### Scenario: Resume across the change
- **WHEN** a branch contains a settled unmarked version-2 record with 900 TPS, 2 s TTFT and 700 visible tokens, then a sustained request with 100 TPS, 1 s TTFT and 300 visible tokens
- **THEN** the model averages 100 TPS and 1.5 s TTFT, the branch has 1,000 visible tokens, and both requests contribute their original input, cost and elapsed totals

#### Scenario: Old bursts only
- **WHEN** only unmarked burst records are present
- **THEN** neither speed average is available but their positive TTFT samples remain

## ADDED Requirements

### Requirement: Sustained measurement records
New records on `pi-tps:telemetry` and in `pi-tps:run` SHALL carry `rateBasis: "sustained"`, the timed numerator and duration and applicable rate diagnostics. Those values SHALL survive version-2 persistence and replay without storing text, tool arguments, tool results or per-delta traces in pi-tps entries.

#### Scenario: Short request without a rate
- **WHEN** a marked request completes in one batch with 20 output tokens over 500 ms of request time
- **THEN** it has `endToEndTps` of 40, no `tps` or `activeTps`, and counts toward coverage's denominator

### Requirement: Model distributions on the event bus
`pi-tps:status` SHALL expose `stats` for the same model as `average`, present for any settlement (marked or not), absent otherwise. Over the current branch, `settled` counts marked settlements including bursts, `rated` counts their positive sustained samples and `coverage` is rated/settled when defined. `tps` and `ttftMs` SHALL each contain nearest-rank `p10`, `p50` and `p95` of raw positive samples eligible for their primary averages, omitted if empty. Never clamp percentile samples.

#### Scenario: Mixed evidence
- **WHEN** two marked rated requests, one marked burst, one marked unrated request, one unmarked settlement and one abort have positive TTFT on the same model
- **THEN** settled is 4, rated is 2 and coverage is 0.5; two speeds and five TTFT values inform percentiles

#### Scenario: Long-tail delays
- **WHEN** 18 settled requests have 100 ms TTFT, then two have 10,000 ms TTFT
- **THEN** TTFT p50 is 100 ms and p95 is 10,000 ms even while the displayed average is smoothed

#### Scenario: Only historical TTFT
- **WHEN** a model has only old settled records with positive TTFT
- **THEN** its TTFT distribution is present, settled and rated are zero, and coverage and TPS distribution are absent

#### Scenario: Snapshot lifecycle
- **WHEN** a consumer requests a snapshot while the footer is hidden, during tool execution, after model selection, after reopening or after branch navigation
- **THEN** the statistics reflect the same model and settled branch history as the averages, never count the request in flight and never mutate already published snapshots
