# Design

## Context

See proposal.md, "Why", for the measured errors. The relevant current behaviour, all in `src/measurement.ts`:

- `recordArrival()` turns each counted delta into an interval `{ from, to, tokens, thinking, floor }`. `floor` is the end of the backlog window (`BACKLOG_WINDOW_MS = 300`) opened by the last uncounted arrival: the first delta of a phase, or the delta that ends an output stall. `intervals` keeps the last 5 s for `liveRate()`; `finalizeTail()` adds each finished output interval to the running totals `countedOutTokens` and `countedOutMs` used by `settle()`. State per request is bounded; nothing grows with the length of the answer.
- `settle()` uses those totals only without an observed thinking phase. With one, it divides all of `usage.output` by `thinkingMs + outputSpanMs`. `outputSpanMs` leaves out stalls, so tokens generated during a stall count without their time.
- `throughputTps` is computed for burst requests only, and `BranchHistory.foldRequest()` picks the average by `record.burst`.

The archived change `exclude-backlog-from-tps` introduced the fixed window. It measured backlogs of at most 140 ms on good links and named slower links as a known risk. It rejected gap thresholds and an online density criterion, the latter because "it needs a reference rate the window does not have yet at a phase start". This design supplies that reference: the request's earlier output after a stall, and the output that follows at a phase start.

Evidence for the numbers below comes from a delta-by-delta reference model of these rules, fed with the arrival times recorded in the experiment and with synthetic streams. With the fixed window it reproduces the settled figures of the shipped code (for example 77.8 against 77.9 recorded, 70.8 against 70.8). True rate 60 tok/s, three runs each, 24 for 30 % packet loss (three from the experiment, 21 from the live check of the implementation; the results of single runs vary too much for three to be representative):

| Recording | 300 ms window: settled / live peak | This design |
|---|---|---|
| Blackout 2.5 s | 77.3–77.8 / 222–224 | 60.4–60.6 / 61 |
| Slow drain at the start | 90.5 / 257 | 60.0 / 60 |
| Outage in the answer after thinking | 70.8 | 60.1 |
| 10 % packet loss | 59.8–61.0 / 62–66 | unchanged |
| 30 % packet loss, 200 ms RTT | 59.1–99.9, mean 71.8 / 73–155 | 58.0–99.9, mean 68.8 / 65–146 |
| Steady, coalesced up to 480 ms, change of speed | 59.5–60.0 (60), 79.1 (80) | settled rate and first live figure unchanged |

## Goals / Non-Goals

**Goals:**
- Keep every figure of a steady stream as it is, including the moment the first live figure appears.
- One window length for the live and the settled rate.
- Keep per-request state bounded and per-delta work constant.

**Non-Goals:**
- A generation rate for deltas 500 ms or more apart. A pause and slow batching look alike from the client; a request left without a rate that way gets its throughput instead (D5). The stall threshold does not change.
- Recognising a drain longer than 1.5 s, one at less than 2.5 times the normal pace, or one without a known pace that is followed by less than 600 ms of output before the answer ends or stalls. All three still inflate the rate, as today: in the last case 400 tok/s for 1 s and 60 for 0.4 s settle at 276, and nothing in the arrivals tells a backlog from a fast model that slowed down.
- Burst detection, `outputTps`, `thinkingTps` and stall accounting keep their rules. The cluster criterion's `outputBacklogEnd` stays at 300 ms: a longer exclusion would hide flushes it exists to catch.
- Configuration of the constants.

## Decisions

### D1. The window length follows the drain

The two rules are in the spec ("Backlog window extends while a known pace is exceeded", "Backlog window without a known pace"). After a stall that follows at least 1 s of counted output the earlier pace is known, so the window follows the drain while it runs; between two steps of 100 ms the live figure can exceed the pace by a few percent. At a phase start only hindsight can tell a backlog from a fast model. Without thinking before it, the live figure needs 1.5 s of counted output, so a drain of up to about 1.2 s is recognised before the first figure would appear; a drain of 1.5 s shows a high figure for up to 0.3 s. Where a live figure is already visible but no pace is known, right after streamed thinking or at a stall with less than 1 s of counted output before it, a slow drain raises the live figure until 600 ms of normal output have followed. The settled rate is right in these cases.

Alternatives considered, by replay:
- *A fixed window of 1.2 s.* Fixes both recordings, but delays every live figure by 0.9 s, drops the rate of every answer under 2.2 s, and leaves a 1.5 s drain at +25 %.
- *The drop rule for every window.* Settles correctly, but the live figure peaks at 2.4 times the pace during a drain after a stall, although the earlier pace is known.
- *The reference rule alone.* Leaves the slow start at +51 %.
- *Counting the stall's time together with its backlog.* Exact when generation continued, but reads low when the server itself paused; the client cannot tell which it was, and leaving out both is right in either case.

### D2. Constants: factor 2.5, at most 1.5 s, 100 ms steps, 600 ms of following output

| Factor / limit | 30 % loss, mean settled error | Fluctuating 4 s stream, bias ± spread |
|---|---|---|
| 300 ms (today) | +20 % | +0.2 ± 5.7 % |
| 2 / 1.5 s | +10 % | −5.1 ± 13.0 % |
| **2.5 / 1.5 s** | **+15 %** | **−3.6 ± 12.3 %** |
| 3 / 1.5 s | +18 % | −2.5 ± 11.3 % |
| 2 / 2 s | +9 % | −6.9 ± 14.9 % |

The fluctuating stream redraws its speed every 500 ms from a log-normal distribution (σ = 0.7; 2000 seeded streams), a deliberately rough case; at σ = 0.4 over 8 s the chosen values give −0.1 ± 2.0 % (today +0.1 ± 1.6 %). Fluctuation is more common than a slow drain or a link that loses 30 % of its packets, so 2 is too low although it does better there; 3 barely improves on today's result under heavy loss. It also leaves room for lumpy delivery: groups of deltas up to 480 ms apart put at most 1.6 times the pace into a 300 ms span.

### D3. Bounded state: a window object with 100 ms bins

An uncounted output arrival opens a window object `{ at, end, opening, reference?, afterStall, bins, later }`.

- `opening` holds the tokens of the opening delta and of every delta merged into the same read. Today `recordArrival()` drops those merged tokens, because an uncounted arrival has no interval to add them to. That is harmless while the backlog is only left out of a sum, but D4 subtracts it: in the recorded outage after thinking, 181 of the 199 backlog tokens arrive in the opening read, and without them the rate stays at 70.9.
- `bins` holds tokens and time per 100 ms for the first 3 s after `at` (30 entries). `finalizeTail()` spreads each finished output interval that ends within these 3 s over them; intervals inside the first 300 ms, which are not recorded today, are needed too. An interval that ends later goes whole into the sums `later`: it is shorter than 500 ms, so it starts after the latest possible `end`, and the bins that decide `end` can no longer change.
- `end` is derived from the bins at each snapshot, not per delta. The derivation overlays the unfinished tail interval on a copy of the bins, since `liveRate()` already counts it; otherwise a delta of the drain would show as a spike until the next one arrives.
- The known-pace rule compares a span's tokens with the reference over the full 300 ms, also while the span is still filling, so `end` only ever grows during a drain and a few deltas in a nearly empty span cannot extend it. The drop rule divides by the time the intervals cover.
- When the window is replaced or the request ends, `finalizeTail()` runs, `end` is derived once more, and the sums after it are committed to `countedOutTokens` and `countedOutMs`; the next window reads its reference from them. A snapshot's `end` is never committed.
- Intervals refer to their window object instead of a copied `floor`, so `liveRate()` picks up an extended `end` for intervals that are already in the 5 s list. The trailing time counts from `max(lastAt, end)`.
- `end` is always a multiple of 100 ms after `at`, so summing whole bins is exact.
- Windows opened by thinking deltas keep a fixed 300 ms `end` and no bins: their live rate is cumulative, and their deltas follow the cadence of a summary rather than a pace.

A longer window can take the counted time below 1.5 s, so a live figure may return to `-` for a moment. That is preferred to showing a figure known to be wrong.

### D4. Settled rate after thinking leaves out stall backlogs

For windows opened by a stall, `settle()` also sums what the window left out: `opening` and the tokens in the bins before `end`, and the time of those bins, plus the part inside the window of the time between the deltas of a last read, which no interval covers. With a thinking phase, `generatedTokens = usage.output − left-out output` and `generationMs = thinkingMs + outputSpanMs − left-out time`. With a reasoning count the left-out output is `(usage.output − usage.reasoning) × left-out estimate / arriving estimate`. Without one it is the raw left-out estimate, capped at `usage.output × left-out estimate / arriving estimate`: when the estimate exceeds the reported count, the first form is the upper bound, so the subtraction cannot consume the output that was not left out. `tps` stays absent when no generated token remains, so that a rate of 0 cannot keep D5 from reporting the throughput; a remainder below one token (with a margin for floating-point sums) counts as 0, because it is no usable speed and mostly what rounding leaves. When `usage.output` is missing, the calibrated estimate stands in for it and the left-out estimate is scaled by the same output ratio.

Without a reasoning count neither the record's visible output nor the calibrated estimate can be used. With hidden thinking the first contains the hidden reasoning. So does the second after one settled request, because calibration then compares all of `usage.output` with the streamed text (`token-estimation`, "Calibration ratio per provider and model"). Either would settle the recorded outage at 48.1 instead of 60.1. The raw estimate can be off by tens of percent, but only for the left-out part: at 1.5 real tokens per estimated one the recorded outage settles near 64 (today 70.8). When no output estimate arrived, nothing is left out. Windows opened by a phase start are not subtracted: their tokens were generated in the thinking time, which is in the denominator.

### D5. Throughput for requests without a rate

After burst classification, a settled request without `tps` and with at least `BURST_MIN_TOKENS` (50) output-stream tokens gets `throughputTps` by the formula bursts use. `foldRequest()` takes `tps` when present and otherwise `throughputTps`, into the average each belongs to.

Alternatives considered:
- *Mark these requests as burst.* Bursts do not calibrate, so ordinary short tool calls would stop calibrating the token estimate, and `burst: true` would be wrong for a slow, regular stream.
- *A rate over the whole output span, stalls included.* Exact for regular batching, but far too low for an answer with one long pause, and it would enter the TPS average.

The figure includes the wait for the first token, so it is a lower bound of the generation speed. `↯` already means exactly that. It is displayed only while the model has no TPS average, so the short calls of a normally streaming model do not surface. The average keeps its name and its `tps-readout` notation: `telemetry-history` defines what feeds it, and what the reader sees, tokens over the whole request time, is unchanged.

Unrated non-burst replies under 50 tokens stay without any figure: their time is almost entirely the wait, so the throughput would say nothing about speed. A model that has only sent such replies still shows `- TPS`.

## Risks / Trade-offs

- [A model that really generates its first 0.4–1.5 s more than 2.5 times as fast as what follows loses that part] → The rest of the answer still gives its rate; the replayed bias on strongly fluctuating streams is in D2.
- [An answer with many outages still settles too high] → With 30 % loss the settled error averages +15 % (median +8 %, at worst +66 %) against +20 % with the fixed window. About half of the excess comes from windows whose known pace was raised by earlier drains, most of the rest from drains at less than 2.5 times the pace. Accepted, since such links are rare and a lower factor would bias every fluctuating stream (D2); the README names the limitation.
- [Many stalls in one answer leave little counted time] → When less than 1 s remains, the request reports throughput.
- [The first requests of a model may show `x̄↯` where the readout showed `- TPS`] → Intended; the first rated request replaces it.
- [A subscriber treats `throughputTps` or `average.burstTps` as a burst marker] → README and changelog name `burst` as the marker.
- [The evidence uses one simulated client location and synthetic text] → The live check in tasks.md repeats the experiment against the implementation; a real provider is checked for unchanged steady behaviour.

## Migration Plan

Release intent `minor`. No format, configuration or schema changes; averages move as new requests settle.
