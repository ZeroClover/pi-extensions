# request-measurement Specification

## Purpose

Measures agent runs and the timing and generation rate of each assistant API request inside them: time to first token, thinking and output phases, live and settled tokens-per-second, stalls, and burst delivery.

## Requirements

### Requirement: Measurement uses a monotonic clock
All durations SHALL be derived from a monotonic clock with sub-millisecond resolution; wall-clock time is only recorded as a timestamp for display and persistence.

#### Scenario: System clock changes during a request
- **WHEN** the system wall clock jumps backwards while a request is streaming
- **THEN** TTFT, elapsed time and TPS are unaffected

### Requirement: A run spans one agent run until Pi settles
A run SHALL start at the first `agent_start` after the previous run settled and end at `agent_settled`, so that automatic retries, compaction and queued continuations belong to the same run. The run's elapsed time SHALL be measured on the monotonic clock from its start to `agent_settled`, and the run SHALL be marked aborted when `agent_settled` reports an abort.

#### Scenario: Tool calls
- **WHEN** a prompt leads to three requests separated by tool executions
- **THEN** the three requests belong to one run whose elapsed time covers the tool executions

#### Scenario: Automatic retry after an error
- **WHEN** a request fails, the agent ends, and Pi retries automatically
- **THEN** the retried request belongs to the same run, which ends only when Pi settles

### Requirement: A measurement covers one provider request within a turn
A measurement SHALL start at the `before_provider_request` that occurs while a turn is active and end at the `message_end` of the assistant message of that turn. Provider requests that do not belong to an active agent turn (cache warming, compaction summaries, branch summaries) SHALL be ignored.

#### Scenario: Cache warming while idle
- **WHEN** a cache-warming request is sent while no turn is active
- **THEN** no measurement starts and the readout does not change

#### Scenario: Automatic retry
- **WHEN** the provider request fails and Pi retries within the same turn
- **THEN** the measurement restarts at the last `before_provider_request` and TTFT does not include the failed attempt

#### Scenario: Model call from a tool
- **WHEN** a tool makes its own provider request after the turn's assistant message ended
- **THEN** that request is not measured

#### Scenario: Concurrent request while streaming
- **WHEN** another provider request starts while the turn's stream is already delivering deltas
- **THEN** it is ignored; requests that start between the turn's request and its first stream event cannot be told apart from a retry and restart the measurement

### Requirement: Time to first token
TTFT SHALL be the duration from the request start to the first `message_update` whose assistant event is a `text_delta`, `thinking_delta` or `toolcall_delta` with a non-empty delta, except that when the first such delta is a `thinking_delta` and its thinking block was opened by a `thinking_start` event, TTFT SHALL be the duration to that `thinking_start`. Other events without content (`text_start`, `toolcall_start`, empty deltas, `start`) SHALL NOT end the wait, and a `thinking_start` whose block never streams a non-empty delta SHALL NOT end it either.

#### Scenario: Thinking arrives first
- **WHEN** `thinking_start` arrives 1.1 s after the request and the first non-empty `thinking_delta` 1.3 s after the request
- **THEN** TTFT is 1.1 s, and the live readout shows 1.3 s counting up until that delta arrives and 1.1 s from then on

#### Scenario: Thinking block without deltas
- **WHEN** `thinking_start` arrives at 0.5 s, `thinking_end` at 8.0 s without any thinking delta, and the first `text_delta` at 8.2 s
- **THEN** TTFT is 8.2 s

#### Scenario: Empty start events
- **WHEN** `text_start` arrives 0.4 s after the request and the first non-empty `text_delta` arrives at 0.9 s
- **THEN** TTFT is 0.9 s

### Requirement: Time to first visible text
The measurement SHALL also record the duration from request start to the first non-empty `text_delta` or `toolcall_delta` as a secondary metric, available in telemetry even when it is not displayed.

#### Scenario: Thinking precedes text
- **WHEN** thinking deltas arrive from 1.0 s and the first text delta arrives at 6.0 s
- **THEN** TTFT is 1.0 s and time to first visible text is 6.0 s

### Requirement: Time to successful response headers

A request record SHALL report `headersMs` as the elapsed time from request start to the first reported HTTP success (2xx) or protocol switch (101). If the transport reports neither, the record SHALL omit the field.

#### Scenario: Provider retries a rate-limited request

- **WHEN** the provider reports HTTP 429 at 10 ms and HTTP 200 at 1200 ms within one measured request
- **THEN** the request record reports `headersMs` of 1200

#### Scenario: No successful response headers reported

- **WHEN** the transport only reports headers from a failed HTTP attempt and subsequently delivers an assistant response
- **THEN** the request record omits `headersMs`

#### Scenario: Transport reports a successful upgrade

- **WHEN** the provider reports HTTP 101 at 30 ms and streams the response over the upgraded connection
- **THEN** the request record reports `headersMs` of 30

### Requirement: Thinking and output are measured separately
Thinking SHALL be measured as phases delimited by the provider's events: a phase opens at `thinking_start` (or at the first non-empty `thinking_delta` when no start event preceded it) and closes at `thinking_end` (or at the first following non-thinking event, or at the end of the request). The thinking time of a request SHALL be the summed wall time of its phases, silence included; thinking before the earliest exposed boundary is TTFT and SHALL NOT be guessed. Output deltas (text and tool-call) SHALL be accumulated into their own token estimate and active span as before. A request SHALL record whether its thinking was `none`, `hidden` (a phase without non-empty deltas) or `streamed`.

#### Scenario: Mixed thinking and output
- **WHEN** a request streams 4 s of thinking followed by 2 s of text
- **THEN** thinking time is 4 s, thinking TPS uses only thinking tokens over the thinking time, and output TPS uses only output tokens over the output span

#### Scenario: Summary in chunks
- **WHEN** a thinking phase opens at 1 s, streams summary chunks at 2 s, 6 s and 11 s, and closes at 12 s
- **THEN** thinking time is 11 s, no stall is recorded, and the thinking is `streamed`

#### Scenario: Hidden reasoning
- **WHEN** `thinking_start` arrives at 0.5 s and `thinking_end` at 8.0 s with no thinking delta in between
- **THEN** thinking time is 7.5 s and the thinking is `hidden`

#### Scenario: Start synthesised from the first chunk
- **WHEN** `thinking_start` and the first summary chunk arrive together at 6.0 s, further chunks follow, and the phase closes at 12.0 s
- **THEN** thinking time is 6.0 s, TTFT is 6.0 s, and the record carries no marker for the unobserved thinking before 6.0 s

#### Scenario: Several thinking phases
- **WHEN** a request streams thinking for 3 s, a tool call, thinking for 2 s and text
- **THEN** thinking time is 5 s

#### Scenario: Phase without end event
- **WHEN** thinking deltas arrive without a `thinking_start` from 1.0 s to 4.0 s and the first `text_delta` arrives at 4.5 s with no `thinking_end`
- **THEN** thinking time is 3.5 s (first thinking delta to the first text delta)

#### Scenario: No thinking
- **WHEN** a request streams only text
- **THEN** thinking time, thinking tokens and thinking TPS are absent (not zero) and the thinking is `none`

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

### Requirement: Stall detection
A gap of at least 500 ms between consecutive same-phase visible deltas SHALL count as a stall, consecutive stalled gaps forming one event. Stall time SHALL leave the active output span but stay in sustained time. TTFT, thinking, phase boundaries, time between requests and tool execution SHALL NOT count as stalls.

#### Scenario: Server pause mid-stream
- **WHEN** text deltas arrive continuously, then nothing for 1.2 s, then continue
- **THEN** one stall of 1.2 s is recorded and the active output span excludes 1.2 s

#### Scenario: Gap before first token
- **WHEN** 3 s pass between request start and the first delta
- **THEN** no stall is recorded (the gap is TTFT)

#### Scenario: Silence while thinking
- **WHEN** 4 s pass between two thinking deltas of one phase
- **THEN** no stall is recorded and the 4 s are thinking time

#### Scenario: Crossing the stall threshold
- **WHEN** otherwise identical streams have one gap of 490 or 510 ms
- **THEN** only the latter records a stall; sustained time increases by 20 ms and sustained TPS does not jump up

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

### Requirement: Burst requests report throughput
A burst request SHALL carry a burst flag and report `throughputTps` over total request time instead of generation, active, output or thinking TPS.

#### Scenario: Successful request without deltas
- **WHEN** a request settles with usage output 120 and no content delta
- **THEN** it is marked burst and reports throughput over its elapsed time

#### Scenario: Whole response in one chunk
- **WHEN** a 900-token response arrives as one delta 4 s after the request
- **THEN** the request is marked burst and its figure is 225 tokens per second throughput

#### Scenario: Proxy flush after a long wait
- **WHEN** 10 small deltas arrive in 2 ms after 6 s of silence following a normal 1 s of streaming
- **THEN** the observed earlier stream prevents treating the request as one buffered response and sustained TPS includes the silence

#### Scenario: Estimator correction at the end
- **WHEN** `123456`, `789012`, `345678`, `90` and `n` arrive 300 ms apart and the last delta lowers the running estimate
- **THEN** the request is not marked burst

#### Scenario: Genuine fast streaming
- **WHEN** 300 deltas arrive with a median gap of 3 ms over 1 s
- **THEN** the request is not marked burst

### Requirement: Burst requests do not feed calibration or TPS aggregates
Telemetry from a burst request SHALL be excluded from calibration updates and from the model's TPS average. Its throughput SHALL feed the fallback average only on marked records, alongside eligible non-burst throughputs. All settled bursts contribute their TTFT to the model's TTFT average, and their tokens and cost to session totals.

#### Scenario: Burst request ends
- **WHEN** a marked burst request settles with 900 output tokens and cost 0.01
- **THEN** the session totals include its tokens and cost, the model's TPS average is unchanged and its burst throughput average includes the request

### Requirement: Aborted requests
When the user aborts a request, the measurement SHALL produce a partial record marked aborted, from the data observed so far. It SHALL NOT feed calibration or any average; its tokens and cost SHALL count toward the session totals.

#### Scenario: Escape during streaming
- **WHEN** the user presses Escape 5 s into streaming
- **THEN** the run settles as aborted, the idle readout starts with `✗`, the session totals include the partial tokens, and the model's averages are unchanged

### Requirement: Errored and deferred requests
When the assistant message ends with `stopReason` `error` or `deferred`, the request SHALL produce no record and its live figures SHALL be cleared; the run continues.

#### Scenario: Provider error
- **WHEN** the request ends with a provider error and Pi retries
- **THEN** no record is produced for the failed request and the readout shows the working phase until the retry streams

### Requirement: Elapsed time and cost
Each settled record SHALL include total elapsed time from request start to `message_end`, token counts from usage (input, output, cache read, cache write, reasoning when present), and cost from `usage.cost` only when `usage.cost.total` is greater than zero.

#### Scenario: Model without pricing
- **WHEN** usage.cost is all zeros
- **THEN** the record has no cost and the readout omits the cost field

#### Scenario: Model with pricing
- **WHEN** usage.cost.total is 0.0123
- **THEN** the record carries cost 0.0123

### Requirement: Pace inside a backlog window
Backlog windows SHALL affect only settled `activeTps`. Each visible phase and each resumption after a stall opens one at the end of its opening batch. Exclude that batch from the pace evidence. Spread each subsequent batch's positive arrival estimate uniformly over the interval between batch endpoints. Never use an adjacent-gap chain to define a batch. Durations are clipped to actual delivery in that phase before the next stall.

#### Scenario: Flush in one network read
- **WHEN** output resumes at 100 tok/s after a stall with 180 one-token deltas at the same instant and continues at the earlier pace
- **THEN** the 180 tokens are excluded only from the active calculation; the window lasts 300 ms

#### Scenario: Latest delta belongs to the drain
- **WHEN** 10 tokens arrive every 100 ms for 4 s, output stalls until 6.0 s, and 140 tokens arrive at 6.4 s and again at 6.8 s
- **THEN** the two intervals can extend the active filter, while the live rate retains both the pause and the recovered tokens

### Requirement: Backlog window extends while a known pace is exceeded
When at least 1 s of visible output remains outside previous windows and stalls, its rate in positive estimated tokens SHALL serve as reference for active filtering. The new window ends with the last 300 ms span starting a multiple of 100 ms after opening, ending by 1.5 s, and containing more than 2.5 times the reference tokens for a full 300 ms. Its minimum is 300 ms.

#### Scenario: Recovery after packet loss
- **WHEN** output at 60 tokens per second stops for 4.9 s and, after it resumes, about 355 tokens arrive in the first second and 60 per second from then on
- **THEN** the active window extends over the drain; with sufficient steady output, active TPS is about 60, while the primary sample retains elapsed time and recovered tokens

#### Scenario: Fast flush
- **WHEN** output at 50 tokens per second stalls for 2 s, resumes with 100 tokens within 100 ms, and continues at 50 tokens per second
- **THEN** the window lasts 300 ms

#### Scenario: Generation paused
- **WHEN** output at 100 tokens per second stops for 3 s and resumes at 100 tokens per second without a backlog
- **THEN** the active window lasts 300 ms, active TPS is 100 with sufficient retained output and sustained TPS reflects the pause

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
- **THEN** active TPS is 100, while live and sustained TPS include the pause and every recovery batch

#### Scenario: Speed change later in the answer
- **WHEN** output starts at 120 tokens per second and drops to 40 after 5 s
- **THEN** the window lasts 300 ms and the output at 120 tokens per second counts

#### Scenario: Deltas merged by the network
- **WHEN** output at 60 tokens per second arrives in groups 400 ms apart from the first output delta on
- **THEN** the window lasts 300 ms

### Requirement: Backlog windows become final
The active window’s end SHALL depend only on earlier visible pace and the intervals of its own phase ending before the next stall and at most 3 s after it opened. Later speed changes SHALL NOT remove earlier counted output. The window SHALL NOT affect sustained or live eligibility, burst classification, calibration or fallback throughput.

#### Scenario: Speed drop after the window is final
- **WHEN** output arrives at 100 tokens per second for 4 s after the first output delta and at 20 from then on
- **THEN** the active diagnostic retains the output after 300 ms and sustained delivery includes all timed output

#### Scenario: Interval crossing the limit
- **WHEN** a delta arrives 3.1 s after the window opened, 200 ms after the previous one
- **THEN** its interval counts toward both rates but does not change the active window’s end

#### Scenario: Burst criteria with an extended window
- **WHEN** a backlog window at the start of an answer extends to 1.0 s
- **THEN** burst evidence still uses the complete visible stream; there is no separate cluster veto

### Requirement: Requests without a rate report throughput
A settled non-burst without sustained TPS and with ≥50 visible tokens by the burst size rule SHALL record `throughputTps` as total output divided by total request seconds when positive. This does not mark a burst or change calibration rules. Rated requests and aborts SHALL NOT record `throughputTps`. The independent `endToEndTps` diagnostic is not subject to this size threshold.

#### Scenario: Deltas at least 500 ms apart
- **WHEN** a 1,200-token answer arrives in 30 batches of 40 every 600 ms over 17.4 s, the request takes 21 s
- **THEN** 1,160 timed tokens yield 66.7 sustained tok/s, no active rate and no fallback; end-to-end is about 57.1

#### Scenario: Whole answer within 100 ms
- **WHEN** 600 tokens arrive as 30 equal batches spanning 100 ms after 10 s TTFT
- **THEN** the normal rate is 5,800 tok/s, the end-to-end rate about 59.4 and there is no fallback

#### Scenario: Very few tokens
- **WHEN** a 20-token tool call settles without a rate
- **THEN** it records no fallback throughput and still reports end-to-end when elapsed time is positive

#### Scenario: Too little independent timing
- **WHEN** a 300-token settled answer arrives in three batches spanning 400 ms after 1.4 s TTFT
- **THEN** it is not a burst, has no sustained or active speed and has fallback throughput about 166.67 tok/s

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

### Requirement: Evidence of separated arrivals
Adjacent same-stream deltas ≥0.25 ms apart SHALL form separated gaps. Sum their lengths separately for leading thinking and visible output, ignoring gaps within the opening visible batch. For thinking add explicit start to first delta if ≥0.25 ms without counting it as a gap. This evidence SHALL NOT change token allocation. Check burst guards before normal eligibility; only the rate guard overrides qualifying reasoning.

#### Scenario: A single queue looks long
- **WHEN** a 900-token visible flush without thinking drains as 900 deltas 0.15 ms apart
- **THEN** it is a `few-batches` burst, not a normal sample, despite about 135 ms of client processing

#### Scenario: A few scheduler pauses during a queue drain
- **WHEN** 900 visible one-token deltas drain at 0.15 ms spacing except four intervals of 0.3 ms
- **THEN** separated time is only 1.2 ms of more than 135 ms, so the request is unrated, not a burst, and supplies no primary speed

#### Scenario: Opening backlog crosses a batch boundary
- **WHEN** 228 visible tokens arrive over 1.8 s including an opening 50 split 17/17/16 at 0/1/2 ms, followed by sustained delivery
- **THEN** 211 timed tokens yield 117.2 tok/s; the same opening delivered simultaneously gives 178 timed tokens and 98.9 tok/s

### Requirement: Bounded arrival batches
Deltas in the same phase SHALL share a batch only while less than 1 ms from its first arrival. The end of the last batch SHALL advance to its final arrival even at settlement. No token or elapsed interval SHALL be counted twice, and batch boundaries SHALL NOT erase late time.

#### Scenario: Transport granularity changes mid-stream
- **WHEN** 750 groups of four tokens arrive every 2 ms starting at 0, then 2,000 single tokens every 0.5 ms starting at 1498.5 ms
- **THEN** 4,996 timed tokens over 2,498 ms give 2,000 tok/s, not 3,669

#### Scenario: Uniform sub-millisecond delivery
- **WHEN** 4,000 one-token deltas arrive every 0.5 ms after either 100 or 3,000 ms of TTFT
- **THEN** both streams are rated near 2,000 tok/s without a burst flag and only the latter has the longer TTFT

### Requirement: Matching timed tokens to observed time
Inclusive timing SHALL use all output over TTFT to final content. Otherwise measure from the end of the first visible batch through the last visible delta and visible usage scaled by the positive visible estimate share after the first visible batch, zero tokens and span without visible estimates. With observed thinking, no inclusive timing and no positive breakdown, use raw visible estimates for speed. Live uses corresponding estimates and exclusions.

#### Scenario: A sparse summary and a tool
- **WHEN** thinking opens at 2 s, an unlabelled summary arrives at 3.5 s and tool arguments finish at 4 s in 20 batches spanning 300 ms, and usage including reasoning is 1,000
- **THEN** the sustained rate is 500 tok/s; neither the initial 2 s nor later tool execution is timed

#### Scenario: No exposed reasoning boundary
- **WHEN** only text streams, usage includes 900 reasoning tokens and 200 visible tokens, of which the initial batch represents 5%
- **THEN** only 190 visible tokens enter the sustained numerator

### Requirement: Short-stream evidence
For visible delivery the system SHALL require five visible batches, four separated visible gaps occupying at least half the visible span, at least 50 ms from first batch end to last visible delta, and either at least 32 timed tokens or a visible span of at least 1 s. Timed reasoning evidence independently qualifies. Require positive timed tokens and duration. Insufficient evidence SHALL leave TPS absent, never substitute the request-wide rate for a normal sample.

#### Scenario: A short coding turn
- **WHEN** 228 visible tokens arrive one every 0.5 ms beginning 1.4 s after submission
- **THEN** TTFT is 1.4 s. The first two tokens span 0.5 ms; 226 timed tokens over 113 ms yield 2,000 tok/s even without a ticker frame. No active rate or fallback is available

#### Scenario: A handful of widely spaced chunks
- **WHEN** three visible batches arrive over 400 ms without thinking
- **THEN** no sustained or active rate is available and it is not labelled a single flush

### Requirement: Diagnostic rates
Records SHALL expose `endToEndTps` for positive output over positive request seconds, including TTFT and trailing protocol delay; `stallRatio` for positive sustained time as stall duration divided by that time; and `activeTps` only when sustained TPS exists, at least 1 s survives active filtering and the retained token estimate is positive. No diagnostic replaces a primary sample.

#### Scenario: Paused stream
- **WHEN** two uniform 1 s stretches at 1,500 tok/s surround a 1.5 s pause that ends in a 1-token batch, with 3,002 total output, a 1-token opening batch and 5 s total request time
- **THEN** sustained TPS is 3001 / 3.5 ≈ 857.4, filtered active TPS is 1,500, stall ratio is 1.5 / 3.5 and end-to-end TPS is 600.4

### Requirement: Matched active intervals
Visible-only `activeTps` SHALL divide the visible token basis scaled to retained positive arrivals by retained visible seconds, excluding phase-opening windows, stalls and recovery windows. Inclusive timing instead keeps the thinking and initial answer, subtracting only stall durations, recovery windows and their corresponding visible tokens from sustained totals. Neither filter changes billing, TTFT or the sustained numerator and duration.

#### Scenario: Clean but too short for an independent baseline
- **WHEN** a qualified visible stream lasts 1.2 s and has a 300 ms initial filter
- **THEN** the primary rate is available, but the remaining 900 ms provide no active diagnostic

#### Scenario: Enough retained time
- **WHEN** 10 tokens arrive every 100 ms from 0 through 1.3 s without stalls
- **THEN** 1 s remains after filtering and both rates are 100 tok/s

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
