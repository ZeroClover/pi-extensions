# telemetry-history Specification

## Purpose

Keeps per-run telemetry in the session so that the per-model references and the session totals survive resume, reload and branch navigation, defines how typical speed, the smoothed per-model averages, the current model and the session totals are derived from the request records, and exposes the data to other extensions over Pi's event bus.

## Requirements

### Requirement: Telemetry is persisted per run
When a run settles, the system SHALL append one session entry with `customType: "pi-tps"` containing the run record: wall-clock start, elapsed time, aborted flag and the records of its measured requests (settled, burst and aborted ones). Errored and deferred requests SHALL NOT appear in it. A run without any measured request SHALL NOT produce an entry. The entry SHALL NOT enter model context.

#### Scenario: Settled run
- **WHEN** a run with three measured requests settles
- **THEN** one `pi-tps` custom entry holding the run record with three request records is appended to the session

#### Scenario: Run that only errored
- **WHEN** the only request of a run ends in a provider error and the run settles without a retry
- **THEN** no entry is appended

### Requirement: Persistence can be disabled
When the configuration sets `persist` to false, no `pi-tps` entries SHALL be appended; the runs SHALL then live in memory only, start empty on every session start and not follow `/tree` navigation.

#### Scenario: Persistence off
- **WHEN** `persist` is false and three runs settle, then the user runs `/reload`
- **THEN** the session file holds no `pi-tps` entries and the idle readout shows `- TPS | TTFT -` after the reload

### Requirement: Record format is independent of other extensions
The `pi-tps` record format SHALL be owned by this package; entries written by other TPS extensions (for example `customType: "tps"`) SHALL be ignored during reconstruction.

#### Scenario: Foreign entries on the branch
- **WHEN** the branch holds entries with `customType: "tps"` from another extension
- **THEN** reconstruction skips them and the averages and session totals reflect only `pi-tps` entries

### Requirement: Record schema is versioned
Each run record SHALL carry a `version` field; the current version is 2. Entries with any other version, including version 1 written before this change, SHALL be ignored during reconstruction.

#### Scenario: Future record
- **WHEN** a session contains a `pi-tps` entry with a higher version
- **THEN** reconstruction skips it without error

#### Scenario: Version-1 record
- **WHEN** a session resumed after this change holds version-1 entries only
- **THEN** the idle readout shows the empty state until the first run settles

### Requirement: Reconstruction on session start and branch change
On `session_start` and `session_tree` the system SHALL rebuild the session totals, per-model averages and typical speeds from the `pi-tps` entries on the current branch only, replaying the request records in order. With `persist` false none of these are rebuilt from entries.

#### Scenario: Resume
- **WHEN** a session with five settled runs is resumed
- **THEN** the idle readout shows the totals of the five runs and the same TPS reference and TTFT average as before the restart

#### Scenario: Branch switch
- **WHEN** the user navigates with `/tree` to a branch holding two runs
- **THEN** the session totals, TPS reference and averages reflect those two runs only

### Requirement: Status snapshots are broadcast
Every readout state change, and every ticker refresh while a run is active, SHALL be emitted on the event bus channel `pi-tps:status` with a snapshot of phase `waiting`, `streaming`, `working` or `idle`. Live and working snapshots SHALL carry their model's averages; idle snapshots SHALL carry the current model's averages and, when the branch holds runs, the session totals and the last run's outcome. `null` SHALL be emitted only when the session shuts down. Hiding the built-in readout with `/tps` SHALL NOT change the broadcasts. A `pi-tps:request` event SHALL cause the current snapshot to be re-emitted. Payloads are read-only for subscribers.

#### Scenario: Late subscriber
- **WHEN** another extension subscribes after a run settled and emits `pi-tps:request`
- **THEN** it receives the current snapshot immediately

#### Scenario: Idle after a run
- **WHEN** the first run of a session settles
- **THEN** the snapshot has phase `idle`, totals of one run and the averages of the model that served it

### Requirement: Telemetry records are broadcast
Each request record SHALL be emitted on `pi-tps:telemetry` when its request settles or aborts, and each run record SHALL be emitted on `pi-tps:run` when the run settles, whether or not persistence is enabled. The `pi-tps:run` payload SHALL equal the persisted entry data.

#### Scenario: Dashboard extension
- **WHEN** a run settles with persistence enabled
- **THEN** the `pi-tps:run` payload equals the persisted record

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
- **THEN** the TPS average exists and the readout replaces the burst average with the normal TPS reference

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

### Requirement: Averages are smoothed
The first ten samples of an average SHALL form their arithmetic mean. From the eleventh sample on, each sample SHALL first be clamped to the range from a third of to three times the current average and then folded in as `average + 0.1 × (sample − average)`. An average SHALL be updated when its request settles, before the next readout.

#### Scenario: First samples
- **WHEN** a model's first three TPS samples are 40, 50 and 60
- **THEN** its TPS average is 50

#### Scenario: Slow first request
- **WHEN** a model's first TTFT is 30 s and the next nine are 1 s
- **THEN** its TTFT average after ten samples is 3.9 s, the mean of all ten

#### Scenario: Steady state
- **WHEN** a model's TPS average is 50 after 20 samples and the next sample is 60
- **THEN** the average becomes 51

#### Scenario: Outlier
- **WHEN** a model's TTFT average is 1.0 s after 20 samples and the next TTFT is 30 s
- **THEN** the sample is clamped to 3.0 s and the average becomes 1.2 s

#### Scenario: Working readout includes the finished request
- **WHEN** a request settles with tool calls and the tools start executing
- **THEN** the working snapshot includes that request in the applicable averages and the footer uses the updated TPS reference

### Requirement: Session totals
The session totals SHALL be summed over every run record on the branch: the number of runs, their elapsed times, their request records, input tokens with cache reads and writes, cache-read tokens, visible output tokens (output minus thinking), thinking tokens, and the cost of the records that carry one, absent when none does. Aborted runs and requests SHALL be included. The outcome marker SHALL follow the last run's aborted flag.

#### Scenario: Three runs
- **WHEN** the branch holds runs of 60 s, 90 s and 102 s with 4, 7 and 3 requests
- **THEN** the totals show `3 runs in 4m 12s` and `14➤`

#### Scenario: Thinking without a count
- **WHEN** every thinking phase on the branch was hidden and no provider reported reasoning tokens
- **THEN** the totals have no thinking field

### Requirement: Records name the selected model
A request record SHALL carry `requested` (`{ provider, model }`), the model selected when the request was sent, when it differs from the serving `provider` and `model`. A record without it SHALL be read as sent under its serving model. The record version SHALL stay 2.

#### Scenario: Virtual model
- **WHEN** the selected virtual model `router/auto` sends a request that `anthropic/claude-sonnet-4` serves
- **THEN** the record has provider `anthropic`, model `claude-sonnet-4` and `requested` `{ "provider": "router", "model": "auto" }`

#### Scenario: Record written before this change
- **WHEN** a version-2 record without `requested` is read
- **THEN** it is accepted and treated as sent under its serving model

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

### Requirement: Streaming rate context
Live request snapshots and newly settled or aborted records SHALL carry `rateScope` (`visible` or `inclusive`, matching current timing) and `reasoningSummary: true` only when confirmed for the request. Live snapshots SHALL include finite `cumulativeTps` exactly when `liveTps` is present. Scope and summary evidence survive session replay; cumulative estimates SHALL NOT appear on settled records or working or idle snapshots.

#### Scenario: Hidden readout
- **WHEN** a subscriber requests status during qualifying visible delivery after an explicit summary with the footer hidden
- **THEN** it receives both rates, visible scope and summary evidence; settlement and the run retain scope and summary, not the provisional rates

#### Scenario: Initial and qualifying states
- **WHEN** a request starts with no evidence and then ordinary streamed thinking meets timing requirements
- **THEN** the waiting snapshot has visible scope and no rates; the qualifying snapshot has inclusive scope and both rates, with no summary marker

#### Scenario: Existing history
- **WHEN** a version-2 record lacks these optional fields
- **THEN** it contributes to branch totals and averages by the existing rules without guessing its scope or writing back metadata

### Requirement: Typical speed samples
Each serving provider/model on the current branch SHALL use its ten most recent eligible requests in branch order, or all if fewer. Use only settled non-burst requests (live or replayed from version 2) marked `rateBasis: "sustained"` with positive finite `tps`. The sample speed SHALL be positive finite `activeTps` if available, otherwise `tps`. Weight in ms SHALL be `min(5000, max(0, generationMs - stallMs))` using recorded fields. Zero weight SHALL NOT enter or evict a sample.

#### Scenario: Active speed and sustained fallback
- **WHEN** a rated request with 200 sustained TPS, 80 active TPS and 2,000 ms of generation without stalls is followed by one at 2,000 sustained TPS over 113 ms without active TPS or stalls
- **THEN** the reference is 80 TPS while `average.tps` is 1,100 and the two raw sustained rates still inform coverage and percentiles

#### Scenario: Cap and stall subtraction
- **WHEN** eligible requests with chosen sample speeds of 60, 80 and 100 TPS have (generation, stall) milliseconds (20000, 0), (4000, 0) and (12000, 10000) respectively
- **THEN** their weights are 5000, 4000 and 2000 and the reference is 80 TPS

#### Scenario: A long stall must not outweigh steady delivery
- **WHEN** the chosen sample speeds are 80 TPS over 3,000 ms without stalls and 40 TPS over 8,000 ms including 7,000 ms stalled
- **THEN** their weights are 3,000 and 1,000 and the reference stays at 80 TPS

#### Scenario: Fractional remaining time
- **WHEN** the recorded generation span is 2,400.4 ms with 2,400 ms of stalls on an otherwise eligible request
- **THEN** the positive remainder counts as one sample; a recorded stall duration at or above the span would instead exclude the request

#### Scenario: Ineligible records do not age the window
- **WHEN** a valid sample is followed by bursts, aborts, errors, unrated calls, unmarked records and records with no positive remaining time
- **THEN** the valid sample remains the sole contributor, regardless of the number of excluded requests

### Requirement: Typical speed on status snapshots
Every non-null `pi-tps:status` snapshot SHALL expose top-level `stableTps` for the same model as `average` when eligible samples exist, otherwise omit it. Use the smallest sample speed whose cumulative weight in ascending speed order reaches at least half the total. Update at settlement, never from in-flight values. Rebuild by the same rule on branch replay. Preserve earlier snapshots, all existing metrics and the version-2 run and request formats.

#### Scenario: Equal weight and a genuine speed change
- **WHEN** five samples at 80 TPS are followed by five at 2,000 TPS, all with equal positive weight
- **THEN** `stableTps` is 80; a sixth consecutive sample at 2,000 TPS of the same weight evicts the oldest 80 and updates the reference to 2,000 without mutating the prior snapshot

#### Scenario: Oldest sample is not the slowest
- **WHEN** five samples at 2,000 TPS are followed by five at 80 and one more at 2,000, all with equal positive weight
- **THEN** the first fast sample leaves the window and the remaining tie gives 80 TPS, not 2,000

#### Scenario: Only short fast requests
- **WHEN** a model serves only rated 113 ms requests at 2,000 TPS without active rates or stalls
- **THEN** `stableTps` is 2,000 from the first settlement, even with the footer hidden

#### Scenario: Replay and model attribution
- **WHEN** a branch is reopened, reloaded or selected with persistence on, including marked records without `rateScope` and requests served by different physical models under a virtual selection
- **THEN** each serving provider/model has its own reference reconstructed from that branch, without rewriting records or copying the value to the virtual model

#### Scenario: No history
- **WHEN** a model has no positive-weight samples, including after reload with persistence disabled
- **THEN** its snapshots omit `stableTps`; in-memory history with persistence disabled still updates after new requests settle
