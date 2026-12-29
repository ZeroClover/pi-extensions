# @zeroclover/pi-tps

## 0.7.0

### Minor Changes

- Shows typical recent delivery speed (≈) in the footer and uses it for relative TPS colours to reduce the influence of short buffered replies. Adds optional stableTps to status snapshots without changing live rates, averaging rules or stored records. Keeps model histories separate when provider or model names contain slashes.

## 0.6.0

### Minor Changes

- Live counts use a GPT tokenizer for recognized GPT models, Codex routes and identifiable OpenAI endpoints. The matching vocabulary loads on demand.
- Other models learn separate estimates for prose, CJK text and code. Calibration starts fresh after the upgrade; session history is preserved. Restart all Pi sessions together to avoid mixing calibration formats.
- The footer marks identified reasoning summaries with `⠿Σ` and measures visible delivery instead of treating a summary as a stream of reasoning tokens.
- Event subscribers can read `cumulativeTps` alongside the rolling speed, plus `rateScope` and `reasoningSummary`. The footer still shows just the rolling speed and its historical reference.

## 0.5.0

### Minor Changes

- The footer now measures sustained delivery at the client, including pauses. Fast replies can be measured in under a second. Waiting for the first token or for a tool to run does not lower the rate.
- A buffered flush or a reply with too little timing evidence can still show request throughput (`↯`) instead of a normal average. Client arrival times cannot reveal the server's decode speed.
- **Breaking telemetry change:** `tps`, `liveTps`, `generationMs` and `generatedTokens` use the new timing rules. New records carry `rateBasis: "sustained"`. The `cluster` burst reason is removed. Earlier records still count towards totals and TTFT, but no longer contribute speed samples.
- The adaptive startup and recovery filter now applies only to `activeTps`. Telemetry also reports `endToEndTps`, `stallRatio`, measurement coverage and per-model TPS and TTFT percentiles.

## 0.4.0

### Minor Changes

- Slow backlogs no longer inflate the TPS. After an outage, or when buffered text is released at the start of an answer, what arrives while the backlog drains (up to 1.5 s instead of a fixed 300 ms) is left out of the live and settled rate. Steady streams keep their figures. Under heavy packet loss (around 30 %) the rate is closer than before but can still be too high.
- The settled rate of requests with a thinking phase now also leaves out the backlog of a stall inside the answer, so `tps`, `generatedTokens` and `generationMs` change for such requests.
- Answers of at least 50 tokens that cannot be rated, such as chunks 500 ms or more apart or a whole answer within 100 ms, now show their throughput as `↯` instead of `- TPS` while the model has no TPS average.
- **Event payload:** `throughputTps` can now appear on records with `burst: false`, and `average.burstTps` for models without any burst. Read `burst` to recognise a burst.

## 0.3.3

### Patch Changes

- Reduce streaming and status-rendering overhead with bounded incremental TPS and burst tracking, pre-parsed config colors and overrides, zero-I/O idle calibration shutdown, and consolidated internal modules.

## 0.3.2

### Patch Changes

- After a provider retries a failed HTTP attempt, `headersMs` measures the time from request start to the successful response. The field is omitted when the provider reports only failed attempts.

## 0.3.1

### Patch Changes

- A response's calibration samples are stored with one write instead of up to four, so less synchronous disk I/O runs when a response ends.

## 0.3.0

### Minor Changes

- The live TPS leaves out delivery backlogs: everything that arrives in the first 300 ms of a phase or after a pause (text generated during TTFT, a thinking phase or the pause) no longer counts, so the figure no longer starts far above the steady rate and then decays. It appears 1.8 s after output starts instead of 1.5 s.
- While a thinking phase streams, the live TPS is the thinking tokens so far over the thinking time so far, so it no longer drops towards 0 in the silences between summary chunks.
- An answer that starts with the backlog of a thinking phase is no longer marked as burst (`cluster`); a flush after a long stall still is.
- The settled rate of a request without a thinking phase counts its output by the same rules, so the backlog generated during TTFT no longer inflates it or the model's TPS average. Its `generatedTokens` and `generationMs` hold the counted figures (`generatedTokens` can be fractional); answers with less than 1.3 s of output have no rate of their own.

## 0.2.0

### Minor Changes

- Redesigned readout: while a request streams, its live TPS and TTFT are shown beside the serving model's smoothed averages (`68.3 (x̄52.3) TPS | TTFT 0.6s (x̄1.1s)`) and coloured by how they compare with them; between requests the line shows the averages and the run's progress; when idle it shows the current model's averages with totals over every run of the session (runs and their time, requests, input and cache share, output, thinking, cost) instead of the last run's summary.
- Averages are kept per provider and model and smoothed so that one slow or fast request barely moves them; they are rebuilt from the session's records, so they survive resume, `/reload` and `/tree`. Behind a virtual model they follow the physical model that served the requests.
- One fixed notation replaces the `text` and `symbols` label styles; the stall field and the `~` estimate marker are gone, and an unknown value reads `-`.
- **Breaking configuration:** `labels`, `summaryMode` and `thresholds` are removed (each now gives one warning) in favour of `tps` and `ttft` settings with a `mode` (`relative`, the default, or `absolute`) and `relative` / `absolute` threshold lists; override values become `{ "tps"?, "ttft"? }`. New keys: `separator`, `separatorColor`, `burstColor` and `calibration` (`false` disables token calibration). To keep the previous TPS colouring, move `thresholds` to `tps.absolute` and set `tps.mode` to `"absolute"`.
- `/tps` only shows or hides the readout; `/tps mode` is removed.
- **Breaking event payload:** the `pi-tps:status` snapshot now has the phases `waiting`, `streaming`, `working` and `idle`, with the model's averages and, when idle, the session totals. Request records keep version 2 and gain an optional `requested` model.

## 0.1.1

### Patch Changes

- The README's license link now opens the license on npmjs.com and in installed copies of the package; it pointed outside the package before.

## 0.1.0

### Minor Changes

- First public release: a tokens-per-second readout in Pi's footer. While a request streams it shows the live generation rate (thinking included), while tools run it shows the run's progress, and when the run settles it shows one summary: TPS, time to first token, output and thinking tokens, thinking time, stalls, and cost. It detects burst delivery, calibrates streamed token estimates per provider and model, and `/tps` toggles the readout or switches the idle summary.
