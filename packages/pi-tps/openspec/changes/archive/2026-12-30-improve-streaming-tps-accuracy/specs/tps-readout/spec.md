# Spec Delta

## ADDED Requirements

### Requirement: Compact summary indication
For confirmed reasoning summaries the streaming footer SHALL replace the thinking count with the compact label `⠿Σ` followed by the normally formatted thinking duration when available. Keep the sole live speed field and its historical reference; show no cumulative field. During summary-only delivery use the existing missing-speed notation. This is a scope indicator, not a calibration marker.

#### Scenario: Summary to visible answer
- **WHEN** a confirmed summary spans 4 seconds before a measurable answer
- **THEN** the streaming footer shows `⠿Σ4.0s` and no live TPS value until visible evidence qualifies; the answer shows its rolling speed with that label and no extra speed field

#### Scenario: Normal answer
- **WHEN** ordinary reasoning qualifies and live and cumulative rates are present
- **THEN** only the existing live and historical speed figures appear, with standard thinking notation

## MODIFIED Requirements

### Requirement: Fixed field vocabulary
Every field SHALL use one fixed notation, the same in every state, and the README SHALL document it. There SHALL be no alternative label style, no estimate marker and no stall field.

#### Scenario: Notation of every field
- **WHEN** a field is shown
- **THEN** it uses the notation of this table:

| Field | Notation |
|---|---|
| Live TPS with the model's average | `48.6 (x̄52.3) TPS`; `- (x̄52.3) TPS` while the live rate is not available |
| Average TPS alone | `x̄52.3 TPS` |
| Burst throughput average | `↯` directly before the number: `x̄↯225.0 TPS`, `(x̄↯225.0)` |
| Live TTFT with the model's average | `TTFT 1.2s (x̄1.1s)` |
| Average TTFT alone | `TTFT x̄1.1s` |
| Input tokens, cache folded in, and the cache-read share | `↑6.2K ◎92%`; `◎` part omitted without cache reads |
| Visible output tokens | `↓1.4K` |
| Thinking | `⠿1.9K 4.0s` (count and time), `⠿4.0s` (time only, hidden thinking), `⠿Σ4.0s` (confirmed summary, `⠿Σ` without a duration), `⠿2.1K` (session total) |
| Requests | `2➤` |
| Elapsed time of the active run | `run 12.3s` |
| Runs and total run time of the session | `3 runs in 4m 12s`, `1 run in 18.4s` |
| Cost | `$0.050` |
| Outcome of the last run | `✓` (completed) or `✗` (aborted) before the first field |
| Active run | spinner frame before the first field |
| Unknown value | `-` |

#### Scenario: Uncalibrated estimate
- **WHEN** the serving model has no calibration ratio and live TPS is 48.6
- **THEN** the readout shows `48.6` and `↓1.2K` without any marker

#### Scenario: Output paused
- **WHEN** a run's output stalled for 1.2 s
- **THEN** no field shows the stall

### Requirement: Readout phases
The footer SHALL show idle outside a run, working between requests without live speed, waiting before thinking or content, and streaming during thinking or delivery. Waiting and streaming show the request number from the second request on. Streaming SHALL show measurable live sustained TPS including qualifying non-summary thinking. Normal averages and relative speed colours SHALL use sustained samples. Use `↯` only in the absence of a normal average. No extra fields or commands appear.

#### Scenario: Waiting
- **WHEN** a request has been sent, no delta has arrived and the model averages 52.3 tok/s and 1.1 s
- **THEN** the readout shows `⠋ - (x̄52.3) TPS | TTFT 1.2s (x̄1.1s)` with the TTFT counting up

#### Scenario: Streaming
- **WHEN** deltas of the second request of a run are arriving
- **THEN** the readout shows `⠙ 48.6 (x̄52.3) TPS | TTFT 1.2s (x̄1.1s) | ↓1.2K | ⠿1.9K 4.0s | 2➤`

#### Scenario: Streaming a thinking summary
- **WHEN** a thinking phase has streamed unlabelled chunks for 4 s and the model's thinking ratio is known
- **THEN** the readout shows a TPS figure, `↓0` and `⠿1.9K 4.0s`, the thinking count being the calibrated estimate

#### Scenario: Working between requests
- **WHEN** the first request of a run ended with tool calls and the tools are executing
- **THEN** the readout shows `⠹ x̄52.4 TPS | TTFT x̄1.0s | run 12.3s | 1➤ | ↓1.6K` and no live rate

#### Scenario: A tool call finishes between ticker refreshes
- **WHEN** a measurable short streamed tool call ends before the next ticker refresh
- **THEN** the working readout includes its sustained sample in the average without requiring a live frame or showing a live rate during tool execution

#### Scenario: A pause affects speed but adds no fields
- **WHEN** sustained speed is 800 tok/s, active speed is 1,600 and end-to-end throughput is 400 for a model's first rated answer
- **THEN** its idle speed reads `x̄800.0 TPS` and neither the diagnostic rates nor coverage or percentiles are displayed

#### Scenario: Fallback without a burst
- **WHEN** the only eligible fallback is a non-burst at 57 tok/s and there is no normal average
- **THEN** idle shows `x̄↯57.0 TPS`, never a normal 57 TPS. The first normal sample replaces the fallback on the footer and only normal speed informs relative colours
