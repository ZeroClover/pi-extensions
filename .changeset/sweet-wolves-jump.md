---
"@zeroclover/pi-tps": minor
---

Slow backlogs no longer inflate the TPS. After an outage, or when buffered text is released at the start of an answer, what arrives while the backlog drains (up to 1.5 s instead of a fixed 300 ms) is left out of the live and settled rate; steady streams keep their figures. Under heavy packet loss (around 30 %) the rate is closer than before but can still be too high. The settled rate of requests with a thinking phase now also leaves out the backlog of a stall inside the answer, so `tps`, `generatedTokens` and `generationMs` change for such requests. Answers of at least 50 tokens that cannot be rated, such as chunks 500 ms or more apart or a whole answer within 100 ms, now show their throughput as `↯` instead of `- TPS` while the model has no TPS average. **Event payload:** `throughputTps` can now appear on records with `burst: false`, and `average.burstTps` for models without any burst; read `burst` to recognise a burst.
