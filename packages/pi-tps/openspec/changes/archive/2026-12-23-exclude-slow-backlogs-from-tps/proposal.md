# Proposal

## Why

An accuracy experiment (a real Pi 1.11.0 TUI against a local SSE server that generates tokens at a known rate, 42 scenarios with 3 runs each, packet loss produced by Linux `tc netem`) shows that pi-tps settles within 1.1 % of the true rate while deltas arrive steadily, but reports wrong or no figures in four situations:

| Situation (true rate 60 tok/s unless noted) | Settled TPS | Live peak |
|---|---|---|
| 2.5 s of total packet loss, then recovery (100 ms RTT) | 77.5 (+29 %) | 221 |
| 400 buffered tokens released over 1 s when the answer starts | 90.5 (+51 %) | 261 |
| 10 s of streamed thinking, then a 3 s outage inside the answer | 70.8 (+18 %) | 62 |
| Deltas every 600 ms or slower, a 16 KB proxy buffer, or 600 tokens within 100 ms | none, not even `↯` | none |

The first three share a cause: text generated while nothing was measured is counted as if it had been generated during delivery. The backlog window lasts a fixed 300 ms, but TCP needs about 1 s to deliver a backlog after an outage (36 tokens in the first 300 ms, about 355 in the first second), and requests with a thinking phase do not leave out a stall's backlog at settlement at all. The wrong rates enter the model's average and stay there. In the fourth situation the readout stays at `- TPS` although the response streamed hundreds of tokens.

## What Changes

- The **backlog window** that opens when a phase starts or an output stall ends still lasts at least 300 ms, but extends up to 1.5 s while the backlog is visibly still draining, that is, while output arrives at more than 2.5 times the request's own pace. A drain that is longer or gentler, or that is followed by less than 600 ms of output, still inflates the rate as today. The live figure alone can still rise for a moment when a slow drain follows streamed thinking directly, or a stall with less than 1 s of counted output before it. A steady stream keeps the 300 ms window, so its figures and the 1.8 s until the first live figure do not change.
- The settled rate of a request **with a thinking phase** leaves out the backlog windows opened by output stalls, tokens and time, as requests without thinking already do. The backlog at the start of its answer still counts, because the thinking time it was generated in is in the denominator.
- A settled request that has no rate of its own but at least 50 output tokens records its **throughput** (output tokens over the whole request time). It feeds the average shown as `↯`, which the readout uses only while the model has no TPS average. The request is not marked burst and still calibrates the token estimate.
- README: the measurement rules, the meaning of `↯` and the limitations follow the new behaviour, including the settled-rate effect of slow backlogs, which it does not mention today.

## Capabilities

### New Capabilities

_None._

### Modified Capabilities

- `request-measurement`: "Live output TPS over a sliding window" (variable window length), "Settlement from provider usage" (stall backlogs of requests with a thinking phase); new requirements for the length of the backlog window and for the throughput of requests without a rate.
- `telemetry-history`: "Per-model averages" (the burst throughput average also takes the throughput of requests without a rate).

## Impact

- `src/measurement.ts` (window length, settlement, throughput), `src/history.ts` (which average a record feeds), end-to-end tests in `test/`, `README.md`.
- Records keep version 2 and their fields. `throughputTps` can now appear on a record with `burst: false`; subscribers that take its presence as a burst marker must read `burst` instead. For the same reason `average.burstTps` in `pi-tps:status` appears for models without any burst. Records written earlier are read unchanged and not recomputed.
- No new dependency, configuration key, event channel or readout field.
