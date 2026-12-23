# Spec Delta

## MODIFIED Requirements

### Requirement: Per-model averages
The system SHALL keep per serving provider and model a TPS average, a burst throughput average and a TTFT average over the settled requests on the branch in chronological order. A settled non-burst request with at least 1 s of generation time SHALL contribute its generation rate, a settled request without a generation rate its throughput when it recorded one (burst or not) to the burst throughput average, and every settled request its TTFT, each only when positive. Aborted requests SHALL NOT contribute. The record format SHALL stay at version 2.

#### Scenario: Tool call too short to rate
- **WHEN** a model's settled requests are a 10 s answer at 50 tok/s and a tool call with 0.4 s of generation time
- **THEN** the TPS average is 50 and both requests contribute their TTFT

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
- **WHEN** a model's only settled request was not a burst, had no generation rate and recorded a throughput of 57 tok/s
- **THEN** the model has a burst throughput average of 57 and no TPS average, and the idle readout shows `x̄↯57.0 TPS`

#### Scenario: Short call of a rated model
- **WHEN** a model with a TPS average of 60 settles a 60-token tool call without a generation rate and with a throughput of 21 tok/s
- **THEN** the TPS average stays 60 and the readout keeps showing it, while the model's burst throughput average includes 21

#### Scenario: Record without a throughput
- **WHEN** the branch holds a record written before this change with neither a rate nor a throughput
- **THEN** it contributes only its TTFT
