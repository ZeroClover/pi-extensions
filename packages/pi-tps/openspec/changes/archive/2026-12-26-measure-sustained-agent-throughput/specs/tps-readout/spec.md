# Spec Delta

## MODIFIED Requirements

### Requirement: Readout phases
The footer SHALL show idle outside a run, working between requests without live speed, waiting before thinking or content, and streaming during thinking or delivery. Waiting and streaming show the request number from the second request on. Streaming SHALL show measurable live sustained TPS including streamed thinking. Normal averages and relative speed colours SHALL use sustained samples. Use `↯` only in the absence of a normal average. No extra fields or commands appear.

#### Scenario: Waiting
- **WHEN** a request has been sent, no delta has arrived and the model averages 52.3 tok/s and 1.1 s
- **THEN** the readout shows `⠋ - (x̄52.3) TPS | TTFT 1.2s (x̄1.1s)` with the TTFT counting up

#### Scenario: Streaming
- **WHEN** deltas of the second request of a run are arriving
- **THEN** the readout shows `⠙ 48.6 (x̄52.3) TPS | TTFT 1.2s (x̄1.1s) | ↓1.2K | ⠿1.9K 4.0s | 2➤`

#### Scenario: Streaming a thinking summary
- **WHEN** a thinking phase has streamed summary chunks for 4 s and the model's thinking ratio is known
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
