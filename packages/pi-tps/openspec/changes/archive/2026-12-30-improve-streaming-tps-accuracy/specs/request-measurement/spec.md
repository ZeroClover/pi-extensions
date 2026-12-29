# Spec Delta

## ADDED Requirements

### Requirement: Confirmed summaries are not timed reasoning
Explicit provider summary evidence or the corroborated Claude display inference below SHALL select visible-only timing from detection through settlement, including active and burst checks. Preserve thinking phases, TTFT and reported billing. Exclude summary estimates from counts, rates and training, omit thinking TPS, and never infer summary status from chunk size, timing or model name alone. Absent positive reasoning usage, omit the summary thinking count and do not train either ratio.

#### Scenario: Recognizable summary evidence
- **WHEN** the active request supplies a Responses reasoning summary text delta, summary part addition or closure, or first-choice Chat Completions reasoning_details containing a reasoning.summary entry with a nonempty string summary
- **THEN** mark it confirmed, unlike a reasoning text delta, encrypted data, an empty reasoning item or malformed detail

#### Scenario: Explicit summarized thinking mode
- **WHEN** the active Anthropic Messages attempt serves a recognized Claude 4 or 5 model, requests enabled or adaptive thinking with display summarized and produces a nonempty thinking delta
- **THEN** mark it as summary on that delta, not for the request setting alone, hidden thinking, an unrelated attempt, a disabled mode, Claude 3.7, opaque aliases or non-Claude models on the same protocol; the display-based classification is an inference, not server confirmation

#### Scenario: Long pause before a summary
- **WHEN** thought starts at 8 s, a confirmed summary arrives at 10 s, then ten equal visible batches arrive 10 ms apart, usage output 900 including 800 reasoning
- **THEN** count 90 timed visible tokens over 90 ms, report 1,000 TPS and keep 900 output and 800 reasoning; summary-only time produces no live speed

#### Scenario: Summary followed by no breakdown
- **WHEN** a confirmed summary precedes visible content and reported output has no positive reasoning breakdown
- **THEN** use raw visible estimates for speed (including outputTps), preserve reported output and do not turn summary length into billed reasoning; with no output usage estimate only visible output

#### Scenario: Late evidence and reset
- **WHEN** an explicit summary signal follows earlier reasoning or visible content, then a new request streams ordinary reasoning
- **THEN** subsequent snapshots and settlement of the first use only visible timing even across the transition; the next request does not inherit summary status

### Requirement: Cumulative rate during delivery
Whenever live TPS is available the system SHALL also compute cumulative TPS using the same timed positive estimates, current factors, first-batch exclusion and eligibility before clipping to 5 seconds. Divide by the full time from the selected origin to the snapshot, including current silence. During qualifying leading reasoning both rates coincide. Neither live estimate SHALL replace the settled rate or enter averages.

#### Scenario: Silence after a burst of regular delivery
- **WHEN** 200 estimated tokens after the opening batch arrive uniformly in 2 s and the next 6 s are silent before message end
- **THEN** at 8 s rolling speed is zero and cumulative speed is 25 TPS; settlement with matching usage and no further content is 100 TPS

#### Scenario: Missing evidence
- **WHEN** only the first visible batch has arrived or hidden thinking is open
- **THEN** neither rate is available

## MODIFIED Requirements

### Requirement: Timed reasoning evidence
Inclusive timing SHALL require that the first thinking block precedes visible content and itself streams. A prior hidden block or confirmed summary disqualifies it. Measure from that block’s TTFT boundary through its last thinking delta. Require separated timing over half or more of that span and either ≥1 s span or ≥50 ms with five thinking batches, four separated gaps and 32 positive raw estimated tokens. Otherwise use visible-only delivery. Never qualify from block closure or tool delays.

#### Scenario: Long queued reasoning
- **WHEN** 7,001 one-token thinking deltas drain 0.15 ms apart beginning at the start event before a simultaneous final 20-token tool call
- **THEN** the 1.05 s drain does not qualify, the tool alone is unrated and no primary speed enters history

#### Scenario: Hidden reasoning before a dense chain
- **WHEN** a hidden block precedes a 400-token streamed block over 200 ms and an atomic 60-token tool call, with aggregate reasoning 2,000 and output 2,060
- **THEN** only visible delivery is eligible for evaluation, the atomic tool yields no sustained rate, and all 2,060 tokens enter the end-to-end numerator

#### Scenario: Late summary with no timed reasoning
- **WHEN** an entire unlabelled summary appears with its start at 10 s followed by ten visible batches of ten tokens every 10 ms at +10 through +100 ms, usage output 900 and reasoning 800
- **THEN** TTFT remains 10 s, sustained TPS is 90 / 0.09 = 1,000 rather than 9,000 and end-to-end includes all 900

#### Scenario: Earlier observed start
- **WHEN** the same unlabelled summary arrives at 10 s after its start at 8 s
- **THEN** the 2 s observed reasoning interval qualifies and sustained TPS is 900 / 2.1

#### Scenario: Fast reasoning then an atomic tool call
- **WHEN** 400 thinking tokens stream in 200 distinct batches over 200 ms before a single 60-token tool call at +230 ms
- **THEN** the request contributes 2,000 tok/s to the primary average and is not a burst; a simultaneous flush of all the content with no earlier start has no such sample

### Requirement: Live output TPS over a sliding window
Live TPS SHALL cover the last 5 s since origin, silence included. Prorate crossing intervals; keep startup and recovery. Before clipping, guard bursts and evidence on cumulative positive arrivals over observed time, never ticker age or negative corrections. Use cumulative calibrated tokens over elapsed thought time during qualifying leading thought. Hide rates during open hidden phases. Later thought keeps the basis; visible-only rates include its time but not its tokens.

#### Scenario: Extreme rate followed by silence and recovery
- **WHEN** five batches of 300 estimated visible tokens arrive 25 ms apart, then no token arrives for another 100 ms
- **THEN** neither the last arrival nor the silence produces a live rate: 1,200 timed tokens over 100 ms still exceed 10,000 TPS
- **AND** if 60 more tokens arrive 200 ms after the fifth batch, 1,260 timed tokens over 300 ms support 4,200 live TPS

#### Scenario: Early in the stream
- **WHEN** only one batch has arrived, 0.8 s ago
- **THEN** no live rate is available

#### Scenario: First chunk is large
- **WHEN** the first output delta carries 40 tokens, then 10 tokens arrive every 250 ms
- **THEN** the initial 40 are excluded and the rate is 40 tok/s at each subsequent arrival once eligible

#### Scenario: Backlog over several reads
- **WHEN** the first output delta is followed within 100 ms by four deltas carrying 200 tokens, and from 200 ms on 10 tokens arrive every 100 ms
- **THEN** eligible live rates include all timed arrivals, not the opening batch; a concentrated start can raise the observed rate until it leaves the window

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
- **THEN** at window end, 180 timed tokens over 5 s yield 36 tok/s

#### Scenario: Flush after a stall
- **WHEN** output at 50 tokens per second pauses for 2 s and resumes with 150 tokens within 100 ms, then continues at 50 tokens per second
- **THEN** the pause and all resumed tokens stay in the window until they age out; the live rate does not reset to 50

#### Scenario: Long pause
- **WHEN** output at 60 tokens per second stops, and the pause has lasted 3.6 s
- **THEN** the 1.4 s still in the window contributes 84 tokens over 5 s, giving 16.8 tok/s, and a full 5 s without tokens gives 0

#### Scenario: Resuming after a pause
- **WHEN** continuous output resumes after a 3 s pause
- **THEN** rate uses the whole window including the pause and resumes counting immediately, with no recovery exclusion

#### Scenario: Thinking phase
- **WHEN** a thinking phase of a model with thinking ratio 8 opens at 0 s and streams unlabelled summary chunks of 20 estimated tokens at 1, 2, 3 and 4 s
- **THEN** live TPS is unavailable before the first timed chunk and 160 tokens per second at 4 s

#### Scenario: Silence between summary chunks
- **WHEN** a thinking phase of a model with thinking ratio 8 opens at 0 s, streams chunks of 20 estimated tokens at 1 s and 2 s and nothing more until 8 s
- **THEN** live TPS is 40 tokens per second at 8 s rather than falling to 0

#### Scenario: Hidden thinking phase
- **WHEN** a thinking phase is open and has streamed no delta
- **THEN** live TPS is unavailable and the readout shows the phase's duration

#### Scenario: Slow drain after a stall
- **WHEN** 10 tokens arrive every 100 ms from 0 to 4 s, then 35 arrive every 100 ms from 6.0 to 6.8 s
- **THEN** the trailing 5 s at 6.8 s include 220 + 315 timed tokens over the pause and recovery, giving 107 tok/s

#### Scenario: Slow drain at the start
- **WHEN** 40 tokens arrive every 100 ms from 0 through 1 s, then 6 every 100 ms through 6 s
- **THEN** live TPS at 1 s is 400 and at 6 s is 60; the active filter never delays the live reading

### Requirement: Matching timed tokens to observed time
Inclusive timing SHALL use all output over TTFT to final content. Otherwise measure from the end of the first visible batch through the last visible delta and visible usage scaled by the positive visible estimate share after the first visible batch, zero tokens and span without visible estimates. With observed thinking, no inclusive timing and no positive breakdown, use raw visible estimates for speed. Live uses corresponding estimates and exclusions.

#### Scenario: A sparse summary and a tool
- **WHEN** thinking opens at 2 s, an unlabelled summary arrives at 3.5 s and tool arguments finish at 4 s in 20 batches spanning 300 ms, and usage including reasoning is 1,000
- **THEN** the sustained rate is 500 tok/s; neither the initial 2 s nor later tool execution is timed

#### Scenario: No exposed reasoning boundary
- **WHEN** only text streams, usage includes 900 reasoning tokens and 200 visible tokens, of which the initial batch represents 5%
- **THEN** only 190 visible tokens enter the sustained numerator

### Requirement: Burst detection
Without timed reasoning, settled responses ≥50 visible tokens SHALL be `few-batches` if no separated visible gap or if <5 batches span <50 ms. Else, with ≥50 visible tokens or timed reasoning, flag `rate` above 10,000 timed tok/s over positive time before short-stream checks. No cluster veto. Use reported output minus positive reasoning, else reported output without thinking, else raw visible estimates after untimed thinking or calibrated estimates otherwise.

#### Scenario: Too few batches
- **WHEN** a 900-token response arrives as 3 deltas within 2 ms
- **THEN** the request is marked burst

#### Scenario: Short reply
- **WHEN** a 12-token reply arrives as 3 deltas
- **THEN** the request is not marked burst and has no TPS of its own

#### Scenario: Sub-millisecond gaps
- **WHEN** 40 equal deltas of a 200-token response arrive 0.3 ms apart
- **THEN** there are ten batches; 180 timed tokens in 10.8 ms after the 0.9 ms opening batch trigger `rate` before the evidence gate, so no normal rate or calibration is recorded

#### Scenario: Several events per network read
- **WHEN** 300 deltas arrive as 60 batches of 5 events, the batches 50 ms apart and the events within a batch less than 0.1 ms apart
- **THEN** the request is not marked burst

#### Scenario: Implausible rate
- **WHEN** the settled generation TPS is 25 000
- **THEN** the request is marked burst

#### Scenario: Hidden reasoning then a short tool call
- **WHEN** usage reports output 940 and reasoning 900 after a thinking phase without deltas, and the 40 visible tokens arrived in 3 deltas
- **THEN** the request is not marked burst, because only 40 output tokens arrived

#### Scenario: Reasoning count without a phase, short answer
- **WHEN** usage reports output 940 and reasoning 900, no thinking phase was observed, and the 40 visible tokens arrived in 3 batches
- **THEN** the request is not marked burst, because the threshold count is 940 − 900 = 40

#### Scenario: Short tool call after unreported thinking
- **WHEN** usage reports output 624 and reasoning 0 after streamed thinking estimated at 500 tokens, and a tool call estimated at 20 tokens arrived in one batch
- **THEN** the request is not marked burst, because the threshold uses the output stream's 20 tokens rather than the residual 124

#### Scenario: Chunked summary then a tool call
- **WHEN** unlabelled summary chunks of 20 estimated tokens arrive at 2 s, 6 s and 11 s and a 20-token tool call at 12 s, with usage output 1500 and reasoning 1480
- **THEN** the request is not burst, timed from the first observed thinking boundary at 2 s to the tool delta at 12 s, and updates both the TPS average and thinking ratio

#### Scenario: Summary delivered in one piece
- **WHEN** one summary chunk of 300 estimated tokens arrives at 8 s and 200 visible tokens then stream in 80 deltas over 4 s
- **THEN** the request is not marked burst

#### Scenario: Buffered chain of thought and answer
- **WHEN** 2000 tokens of thinking and 400 visible tokens arrive together in 4 deltas 15 s after the request
- **THEN** the request is burst when those four deltas arrive together without earlier timed reasoning evidence and only throughput is reported

#### Scenario: Backlog when the answer starts
- **WHEN** a thinking phase closes, 400 of 650 estimated output tokens arrive in 20 deltas within 100 ms of the first text delta, and the remaining 250 stream in 25 deltas over the following 2 s
- **THEN** the request is not burst; arrival concentration alone is not burst evidence

#### Scenario: Several short output phases
- **WHEN** two output phases separated by 2 s of thinking each receive 10 tokens at 0, 100, 200, 300 and 400 ms after their first output delta
- **THEN** the request is not burst and the intervening thinking time stays in the sustained span

#### Scenario: Flush after normal streaming
- **WHEN** an output phase streams 100 tokens evenly over 1 s, stalls for 6 s and then 300 tokens arrive within 50 ms
- **THEN** the request is not burst; the six-second gap and recovered tokens count toward sustained delivery

### Requirement: Settlement from provider usage
At message end sustained `tps` SHALL equal `generatedTokens` divided by `generationMs` in seconds for eligible non-bursts. Use positive finite usage output, otherwise calibrated estimates and `estimated: true`. Cap positive reasoning at output, else estimate streamed thinking except for confirmed summaries. Count from the selected origin through the last eligible delta including stalls and phase transitions, not trailing usage delay. Use the matching token basis below.

#### Scenario: Provider reports reasoning tokens
- **WHEN** a streamed thinking phase begins at TTFT and lasts 5 s, followed immediately by 10 s of continuous output, usage output 1200 and reasoning 400
- **THEN** settled TPS is 80, generated tokens are 1200, thinking tokens are 400 and visible output is 800

#### Scenario: Provider reports no reasoning breakdown
- **WHEN** usage reports output 1200 and reasoning 0, thinking streamed from TTFT is estimated at 350 tokens after calibration and 5 s of thinking lead directly to 10 s of continuous output
- **THEN** settled TPS is 80, thinking tokens are estimated at 350 and visible output is 850

#### Scenario: Hidden thinking with reasoning count
- **WHEN** usage reports output 1200 and reasoning 900, a hidden phase lasts 20 s before 300 visible tokens arrive in 30 equal batches over 3 s
- **THEN** TTFT includes the hidden phase, thinking tokens remain 900, sustained TPS is 290 / 3 and the hidden tokens and time are not counted again

#### Scenario: Reasoning count without a thinking phase
- **WHEN** usage reports output 1210 and reasoning 900, no thinking phase was observed, and 10 estimated output tokens arrive every 100 ms from the first output delta at 0 s to 3.0 s
- **THEN** 300 counted tokens over 3 s yield 100 tok/s, 900 reasoning tokens have no duration and total output stays 1210, not estimated

#### Scenario: No thinking
- **WHEN** usage reports output 610 and reasoning 0, no thinking phase was observed, and 10 estimated output tokens arrive every 100 ms from the first output delta at 0 s to 6.0 s
- **THEN** 600 counted tokens over 6 s yield 100 tok/s and there are no thinking tokens

#### Scenario: Backlog without thinking
- **WHEN** no thinking phase was observed, usage reports output 600, the first output delta carries 100 estimated tokens and 10 estimated tokens follow every 100 ms until 5.0 s
- **THEN** the 100 opening tokens are excluded and the remaining 500 over 5 s give 100 tok/s

#### Scenario: No arriving estimate
- **WHEN** usage reports output 100, no thinking phase was observed, and five whitespace-only output deltas whose estimates add nothing arrive 400 ms apart
- **THEN** generated tokens and generation time are 0, the request has no settled TPS, and its record is valid

#### Scenario: Inconsistent usage
- **WHEN** usage reports reasoning 500 for output 300, or a negative or non-finite count
- **THEN** reasoning is capped at the output and invalid counts are treated as 0

#### Scenario: Very short response
- **WHEN** streamed thinking starts at TTFT and lasts 0.3 s, directly followed by 0.4 s of output with 200 tokens in 20 batches
- **THEN** the request has a settled TPS and contributes to the model average, including the 0.3 s when leading thinking qualifies

#### Scenario: Thinking-heavy tool call
- **WHEN** streamed thinking lasts 3 s from TTFT and the next 0.4 s contain a streamed tool call
- **THEN** the request has a settled TPS over 3.4 s and contributes to the model average

#### Scenario: Backlog after thinking
- **WHEN** usage reports output 1000, streamed thinking lasts 6 s from TTFT and is immediately followed by 60% of output in 100 ms and the rest over 2 s
- **THEN** settled TPS is 1000 / 8.1; all output is inside the timed span

#### Scenario: Stall in the answer after thinking
- **WHEN** 10 s of qualifying streamed thinking lead immediately to 6 tokens every 100 ms from visible time 0 through 2.9 s, 186 tokens at 6 s and 6 every 100 ms from 6.1 through 9.9 s, with output 1200 and reasoning 600
- **THEN** sustained TPS is 1200 / 19.9, while active TPS excludes 204 recovery tokens and 3.4 s and is 996 / 16.5

#### Scenario: Stall in the answer after unreported hidden thinking
- **WHEN** the same 600-token visible stream follows 10 s of hidden thinking, usage reports output 1200 without a breakdown and the stored output ratio is 2
- **THEN** sustained TPS is 594 / 9.9 = 60 and active TPS is 60 from the retained visible intervals; neither includes hidden usage or time

#### Scenario: Estimate above the reported output
- **WHEN** 2 s of hidden thinking precede ten groups of 30 raw estimated tokens every 600 ms and reported output is 240 without a breakdown
- **THEN** visible sustained speed is the raw estimate 270 / 5.4 = 50, billing stays at 240 and no active time remains

#### Scenario: Slow drain after a stall without thinking
- **WHEN** 10 tokens arrive every 100 ms from 0 to 4 s, then 35 every 100 ms from 6 to 6.8 s and 10 every 100 ms from 6.9 to 8.9 s
- **THEN** sustained TPS is 925 / 8.9 while the recovery filter keeps the active rate at 100

#### Scenario: Slow drain at the start without thinking
- **WHEN** 40 tokens arrive every 100 ms from 0 through 1 s, then 6 every 100 ms through 6 s
- **THEN** sustained TPS is 700 / 6 ≈ 116.7 and active TPS is 60, independent of earlier TTFT
