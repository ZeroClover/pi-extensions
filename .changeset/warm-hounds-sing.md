---
"@zeroclover/pi-tps": minor
---

Breaking telemetry change: `tps`, `liveTps`, `generationMs` and `generatedTokens` now measure sustained client delivery, including stalls, even on short streams. New records carry `rateBasis: "sustained"`; the `cluster` burst reason is removed. Move adaptive startup and recovery exclusions to activeTps. Keep request throughput separate for flushes and insufficient timing; queued events cannot reveal server speed. Add end-to-end speed, stall share, coverage and percentiles to telemetry. Retain historical totals and TTFT without mixing old speeds.
