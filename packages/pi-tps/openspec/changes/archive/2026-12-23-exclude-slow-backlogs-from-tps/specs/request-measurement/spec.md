# Spec Delta

## ADDED Requirements

### Requirement: Pace inside a backlog window
Only a backlog window opened by an output delta SHALL extend; one opened by a thinking delta lasts 300 ms. The rates that decide the extension SHALL use the intervals of live TPS, each interval's tokens spread evenly over it, up to and including the one ending at the latest delta. The opening delta and the deltas read together with it (each less than 1 ms after the previous one) SHALL NOT count toward these rates.

#### Scenario: Flush in one network read
- **WHEN** output resumes after a stall with 180 one-token deltas less than 1 ms apart and continues at its earlier pace
- **THEN** none of the 180 tokens counts toward a rate and the window lasts 300 ms

#### Scenario: Latest delta belongs to the drain
- **WHEN** 10 tokens arrive every 100 ms for 4 s, output stalls until 6.0 s, and 140 tokens arrive at 6.4 s and again at 6.8 s
- **THEN** live TPS right after each of the two deltas is at most 100

### Requirement: Backlog window extends while a known pace is exceeded
When at least 1 s of output counted in the request before a backlog window opened, that output's rate SHALL be the reference. The window SHALL then end with the last 300 ms span that starts a multiple of 100 ms after the window opened, ends at most 1.5 s after it, and holds more tokens than 2.5 times the reference yields in a full 300 ms, and never before 300 ms.

#### Scenario: Recovery after packet loss
- **WHEN** output at 60 tokens per second stops for 4.9 s and, after it resumes, about 355 tokens arrive in the first second and 60 per second from then on
- **THEN** the window extends over the drain and the settled TPS is about 60

#### Scenario: Fast flush
- **WHEN** output at 50 tokens per second stalls for 2 s, resumes with 100 tokens within 100 ms, and continues at 50 tokens per second
- **THEN** the window lasts 300 ms

#### Scenario: Generation paused
- **WHEN** output at 100 tokens per second stops for 3 s and resumes at 100 tokens per second without a backlog
- **THEN** the window lasts 300 ms and the settled TPS is 100

### Requirement: Backlog window without a known pace
Otherwise the window SHALL end at the multiple of 100 ms, 400 ms to 1.5 s after it opened, that shows the largest drop in the arrival rate, if that drop is by more than a factor of 2.5, and at 300 ms if not. The drop SHALL compare the output from 300 ms after the opening up to that point with the output of up to 1.5 s after it, and at least 600 ms of output SHALL follow the point.

#### Scenario: Backlog released over a second
- **WHEN** the first output delta opens a window, output arrives at 400 tokens per second for 1 s and at 60 from then on
- **THEN** the window ends 1.0 s after the first output delta

#### Scenario: Answer ends before the pace shows
- **WHEN** output arrives at 400 tokens per second for 1 s and at 60 for the last 0.4 s of the answer
- **THEN** the window lasts 300 ms, because less than 600 ms of output follows the drop

#### Scenario: Stall before a pace is known
- **WHEN** 10 tokens arrive every 100 ms for 1.2 s, output stalls until 3.8 s, resumes with 10 tokens and 35 tokens every 100 ms until 4.8 s, and continues with 10 tokens every 100 ms until 7.8 s
- **THEN** settled TPS is 100, and live TPS, which counts part of the drain while it runs, is unavailable or 100 whenever a delta has just arrived once 600 ms of output have followed it

#### Scenario: Speed change later in the answer
- **WHEN** output starts at 120 tokens per second and drops to 40 after 5 s
- **THEN** the window lasts 300 ms and the output at 120 tokens per second counts

#### Scenario: Deltas merged by the network
- **WHEN** output at 60 tokens per second arrives in groups 400 ms apart from the first output delta on
- **THEN** the window lasts 300 ms

### Requirement: Backlog windows become final
A backlog window's end SHALL depend only on the request's earlier output and on the intervals of its own phase that end before the next stall and at most 3 s after the window opened, so that later changes of speed never remove output that already counted. The extension SHALL NOT change which deltas the burst criteria leave out.

#### Scenario: Speed drop after the window is final
- **WHEN** output arrives at 100 tokens per second for 4 s after the first output delta and at 20 from then on
- **THEN** the figures keep counting everything that arrived later than 300 ms after the first output delta

#### Scenario: Interval crossing the limit
- **WHEN** a delta arrives 3.1 s after the window opened, 200 ms after the previous one
- **THEN** its interval counts toward the rates of the request but does not change the window's end

#### Scenario: Burst criteria with an extended window
- **WHEN** a backlog window at the start of an answer extends to 1.0 s
- **THEN** the cluster criterion still leaves out only the first 300 ms of that output phase

### Requirement: Requests without a rate report throughput
A settled request that is not burst, has no settled TPS and has at least 50 output-stream tokens, counted as for burst detection, SHALL record its throughput, `usage.output` (or its estimate) over the time from request start to end. It SHALL NOT carry a burst flag for that reason, and it SHALL update the calibration like any other non-burst request. Aborted requests SHALL NOT record a throughput.

#### Scenario: Deltas at least 500 ms apart
- **WHEN** a 1200-token answer arrives in groups of 36 tokens every 600 ms and the request takes 21 s
- **THEN** it has no settled TPS, is not marked burst and records a throughput of about 57 tokens per second

#### Scenario: Whole answer within 100 ms
- **WHEN** 600 tokens arrive in 30 batches within 100 ms after a wait of 10 s
- **THEN** the request has no settled TPS, is not marked burst and records a throughput of about 59 tokens per second

#### Scenario: Very few tokens
- **WHEN** a 20-token tool call settles without a rate
- **THEN** it records no throughput

## MODIFIED Requirements

### Requirement: Live output TPS over a sliding window
While streaming, live TPS SHALL be the generation rate over the most recent 5 s: each delta's calibrated tokens are attributed to the interval since the previous delta of the same phase, intervals are clipped to the window and the tokens prorated by the clipped share, and the rate is the summed tokens over the summed counted intervals. An interval SHALL NOT count (neither tokens nor time) when it is the first of a phase, spans a phase change, or is an output stall; a thinking interval counts whatever its length. A delta that starts a phase or ends an output stall SHALL open a backlog window at its arrival, 300 ms long unless a draining backlog extends it: no time inside it counts, and an interval reaching into it is clipped to the part after it and its tokens prorated like at the window edge. Later deltas SHALL NOT move the start of the window; when they extend it, live TPS SHALL be recomputed with the extended window. The time since the last delta SHALL count, outside any backlog window, while it is under 500 ms. Live TPS SHALL be unavailable until 1.5 s of counted time exist. While a thinking phase that has streamed a delta is open, live TPS SHALL instead be the request's calibrated thinking tokens over its thinking time so far, unavailable until that time reaches 1.5 s.

#### Scenario: Early in the stream
- **WHEN** the first output delta arrived 0.8 s ago
- **THEN** live TPS is unavailable and the readout shows a placeholder

#### Scenario: First chunk is large
- **WHEN** the first output delta carries 40 tokens, then 10 tokens arrive every 250 ms
- **THEN** live TPS is unavailable before 1.8 s after the first delta and 40 tokens per second whenever a delta has just arrived from then on, never higher at the start

#### Scenario: Backlog over several reads
- **WHEN** the first output delta is followed within 100 ms by four deltas carrying 200 tokens, and from 200 ms on 10 tokens arrive every 100 ms
- **THEN** none of the 200 tokens is counted, live TPS is unavailable before 1.8 s after the first delta and 100 tokens per second whenever a delta has just arrived from then on

#### Scenario: Window shorter than 5 s
- **WHEN** 3 s have passed since the first output delta and the deltas after it carried 5 tokens every 100 ms
- **THEN** live TPS is 50 tokens per second

#### Scenario: Window at full length
- **WHEN** 20 s have passed and the deltas arriving in the last 5 s carry 400 tokens
- **THEN** live TPS is 80 tokens per second

#### Scenario: Delta straddling the window edge
- **WHEN** a delta of 30 tokens closes a 1 s interval of which 0.4 s lie inside the window
- **THEN** that delta contributes 12 tokens and 0.4 s

#### Scenario: Stall inside the window
- **WHEN** the last 5 s hold 3 s of output deltas at 60 tokens per second and a 2 s pause
- **THEN** live TPS is 60 tokens per second

#### Scenario: Flush after a stall
- **WHEN** output at 50 tokens per second pauses for 2 s and resumes with 150 tokens within 100 ms, then continues at 50 tokens per second
- **THEN** the 150 tokens are not counted and live TPS stays 50 tokens per second

#### Scenario: Long pause
- **WHEN** output at 60 tokens per second stops, and the pause has lasted 3.6 s
- **THEN** the window holds 1.4 s of counted time and live TPS is unavailable; it was 60 until the pause reached 3.5 s and stays unavailable until deltas resume

#### Scenario: Resuming after a pause
- **WHEN** continuous output resumes after a 3 s pause
- **THEN** the window holds 2 s of pre-pause output when output resumes; the resumed output's first 300 ms count neither tokens nor time while pre-pause time keeps leaving the window, so the counted time falls to 1.7 s, then stays there as resumed time replaces pre-pause time, and live TPS stays available throughout; after a 4 s pause the counted time falls from 1 s to 0.7 s, stays there until the pre-pause output has left the window and then grows with the resumed output, so the figure returns after 1.8 s of resumed output

#### Scenario: Thinking phase
- **WHEN** a thinking phase of a model with thinking ratio 8 opens at 0 s and streams summary chunks of 20 estimated tokens at 1, 2, 3 and 4 s
- **THEN** live TPS is unavailable before 1.5 s and 160 tokens per second at 4 s

#### Scenario: Silence between summary chunks
- **WHEN** a thinking phase of a model with thinking ratio 8 opens at 0 s, streams chunks of 20 estimated tokens at 1 s and 2 s and nothing more until 8 s
- **THEN** live TPS is 40 tokens per second at 8 s rather than falling to 0

#### Scenario: Hidden thinking phase
- **WHEN** a thinking phase is open and has streamed no delta
- **THEN** live TPS is unavailable and the readout shows the phase's duration

#### Scenario: Slow drain after a stall
- **WHEN** 10 tokens arrive every 100 ms for 4 s, output stalls for 2 s, 35 tokens arrive every 100 ms from the resuming delta to 0.8 s after it, and then 10 tokens every 100 ms again
- **THEN** live TPS stays 100 tokens per second whenever a delta has just arrived, during the drain and after it

#### Scenario: Slow drain at the start
- **WHEN** 40 tokens arrive every 100 ms from the first output delta to 1.0 s after it, and then 6 tokens every 100 ms
- **THEN** live TPS is unavailable before 2.5 s after the first output delta and 60 tokens per second whenever a delta has just arrived from then on

### Requirement: Settlement from provider usage
At `message_end`, when `usage.output` is a finite positive number, the settled TPS SHALL be the request's generated tokens over its generation time. With an observed thinking phase, generated tokens SHALL be `usage.output` and the generation time the thinking time plus the active output span, both without the backlog windows opened by the end of an output stall: the output that arrived in those windows, the delta ending the stall and those read together with it included, and the part of the active output span inside them. That output SHALL be `usage.output` minus a positive `usage.reasoning`, times its share of the arriving output estimate; without a positive `usage.reasoning` it SHALL be its uncalibrated estimate, at most `usage.output` times that share. When the arriving output estimate is 0, neither tokens nor time SHALL be left out. Without an observed thinking phase, the output SHALL be counted by the live window's rules over the whole request (first delta of a phase, stalls and backlog windows excluded): generated tokens SHALL be `usage.output` minus the reported reasoning tokens, times the counted share of the arriving output estimate, and the generation time the counted output time; both SHALL be 0 when the arriving estimate is 0. The record SHALL carry both. Thinking tokens SHALL be `usage.reasoning` when positive, else the calibrated thinking estimate when thinking was streamed. Without `usage.output` the figures SHALL use the calibrated estimates and be marked estimated. With an observed thinking phase, a generated token count below 1 SHALL count as 0. A generation time under 1 s or a generated token count of 0 SHALL yield no settled TPS.

#### Scenario: Provider reports reasoning tokens
- **WHEN** usage reports output 1200 and reasoning 400, the thinking time is 5 s and the active output span is 10 s
- **THEN** settled TPS is 80, generated tokens are 1200, thinking tokens are 400 and visible output is 800

#### Scenario: Provider reports no reasoning breakdown
- **WHEN** usage reports output 1200 and reasoning 0, thinking was streamed and estimated at 350 tokens after calibration, the thinking time is 5 s and the active output span is 10 s
- **THEN** settled TPS is 80, thinking tokens are 350 marked estimated, and visible output is 850

#### Scenario: Hidden thinking with reasoning count
- **WHEN** usage reports output 1200 and reasoning 900, a thinking phase without deltas lasted 20 s and the active output span is 3 s
- **THEN** settled TPS is 1200 / 23 ≈ 52.2 and thinking tokens are 900

#### Scenario: Reasoning count without a thinking phase
- **WHEN** usage reports output 1210 and reasoning 900, no thinking phase was observed, and 10 estimated output tokens arrive every 100 ms from the first output delta at 0 s to 3.0 s
- **THEN** the counted output is 270 of the 310 arriving estimated tokens over 2.7 s, generated tokens are 310 × 270 / 310 = 270, settled TPS is 100, thinking tokens are 900 without a duration, the record's output tokens stay 1210, and the figure is not marked estimated

#### Scenario: No thinking
- **WHEN** usage reports output 610 and reasoning 0, no thinking phase was observed, and 10 estimated output tokens arrive every 100 ms from the first output delta at 0 s to 6.0 s
- **THEN** the counted output is 570 of 610 arriving estimated tokens over 5.7 s, generated tokens are 570, settled TPS is 100 and there are no thinking tokens

#### Scenario: Backlog without thinking
- **WHEN** no thinking phase was observed, usage reports output 600, the first output delta carries 100 estimated tokens and 10 estimated tokens follow every 100 ms until 5.0 s
- **THEN** the counted output is 470 of the 600 arriving estimated tokens over 4.7 s, generated tokens are 470 and settled TPS is 100, where all 600 tokens over the 5 s output span would give 120

#### Scenario: No arriving estimate
- **WHEN** usage reports output 100, no thinking phase was observed, and five whitespace-only output deltas whose estimates add nothing arrive 400 ms apart
- **THEN** generated tokens and generation time are 0, the request has no settled TPS, and its record is valid

#### Scenario: Inconsistent usage
- **WHEN** usage reports reasoning 500 for output 300, or a negative or non-finite count
- **THEN** reasoning is capped at the output and invalid counts are treated as 0

#### Scenario: Very short response
- **WHEN** the thinking time is 0.3 s and the active output span is 0.4 s
- **THEN** the request has no settled TPS of its own and does not contribute to the model's TPS average; its tokens still count toward the session totals

#### Scenario: Thinking-heavy tool call
- **WHEN** the thinking time is 3 s and the active output span is 0.4 s
- **THEN** the request has a settled TPS over 3.4 s and contributes to the model's TPS average

#### Scenario: Backlog after thinking
- **WHEN** usage reports output 1000, the thinking time is 6 s, and 60 % of the output arrives within 100 ms of the first text delta before the rest streams over 2 s
- **THEN** settled TPS is 1000 over 8.1 s of thinking time and active output span, the backlog's tokens counting because their generation time lies in the thinking time

#### Scenario: Stall in the answer after thinking
- **WHEN** usage reports output 1200 and reasoning 600, the thinking time is 10 s, 6 of 600 estimated output tokens arrive every 100 ms from the first text delta at 0 s to 2.9 s, nothing until a delta of 186 tokens at 6.0 s, and 6 tokens every 100 ms from then until 9.9 s
- **THEN** the 204 tokens and 0.3 s of the backlog window after the stall are left out, generated tokens are 996, the generation time is 16.5 s and settled TPS is about 60.4, where all 1200 tokens over 16.8 s would give 71.4

#### Scenario: Stall in the answer after unreported hidden thinking
- **WHEN** the same output follows 10 s of hidden thinking, usage reports output 1200 without a reasoning count, and earlier requests of the same kind have calibrated the model's output ratio to 2
- **THEN** the 204 estimated tokens are left out as they are and settled TPS is about 60.4 as well, where the calibrated estimate, which contains the hidden reasoning, would give about 48

#### Scenario: Estimate above the reported output
- **WHEN** 2 s of hidden thinking are followed by ten groups of 30 estimated tokens 600 ms apart and usage reports output 240 without a reasoning count
- **THEN** 216 tokens are left out (240 times 270 / 300) rather than all 240, and settled TPS is 12

#### Scenario: Slow drain after a stall without thinking
- **WHEN** no thinking phase was observed, 10 tokens arrive every 100 ms for 4 s, output stalls for 2 s, 35 tokens arrive every 100 ms from the resuming delta to 0.8 s after it, and then 10 tokens every 100 ms for 2.1 s
- **THEN** settled TPS is 100, where a window of 300 ms would give about 120

#### Scenario: Slow drain at the start without thinking
- **WHEN** no thinking phase was observed, 40 tokens arrive every 100 ms from the first output delta to 1.0 s after it, and then 6 tokens every 100 ms until 6.0 s
- **THEN** settled TPS is 60, where a window of 300 ms would give about 102
