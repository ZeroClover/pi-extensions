# pi-tps

Pi's footer shows how fast output reaches you (TPS) and how long you waited for the first token (TTFT). Live figures sit beside the serving model's typical speed and average TTFT. Between requests the footer shows run progress; when idle it shows those references and branch totals.

- Measures TTFT, thinking and visible output tokens, sustained delivery speed (TPS), stalls, and burst delivery (responses buffered and flushed at once by a proxy).
- Counts streamed GPT output with [gpt-tokenizer](https://github.com/niieani/gpt-tokenizer); calibrates [tokenx](https://github.com/johannschopplich/tokenx) estimates for other routes.
- Stores one record per run in the session file so references and totals survive resume, `/reload`, and `/tree`.
- Publishes live status and settled telemetry on Pi's event bus for other extensions.

## Install

Published to npm as `@zeroclover/pi-tps` and tagged `@zeroclover/pi-tps@<version>` with release notes from `CHANGELOG.md`.

```bash
pi install npm:@zeroclover/pi-tps             # install a published version for the user
pi -e ./packages/pi-tps                       # try a repository checkout for one session
pi install /absolute/path/to/packages/pi-tps  # install a repository checkout for the user
```

## Provides

| Kind | Name | Description |
|---|---|---|
| command | `/tps` | Show or hide the readout (takes no arguments). Measurement, persistence, and event broadcasts continue while hidden. |
| status | `pi-tps` | Footer readout written with `ctx.ui.setStatus` (interactive mode only). |
| session entry | `customType: "pi-tps"` | One record per run; never sent to the model. |
| events | `pi-tps:status`, `pi-tps:telemetry`, `pi-tps:run`, `pi-tps:request` | Event-bus channels for other extensions (see [Event bus](#event-bus)). |

Visibility resets to `enabled` from the configuration on `/reload` or session switch.

## Reading the readout

The readout occupies one line in Pi's footer. It tracks a **run**: everything Pi does for one prompt from submission until Pi stops on its own, including all model requests, tool calls, automatic retries, and queued follow-ups. While a request is in flight, the line compares it against the model's usual figures; when no run is active, it shows those references alongside totals for the current branch.

### What you see

A spinner (`⠋⠙⠹…`) at the start of the line means a run is active; `✓` or `✗` means the last run has finished. With typical speed at 52.3 tok/s and average TTFT at 1.1 s, the line goes through states like these:

```text
⠋ - TPS | TTFT 1.4s
⠹ - (≈52.3) TPS | TTFT 2.0s (x̄1.1s) | 2➤
⠼ 68.3 (≈52.3) TPS | TTFT 0.6s (x̄1.1s) | ↓1.2K | ⠿1.9K 4.0s | 2➤
⠧ - (≈52.3) TPS | TTFT 4.2s (x̄1.1s) | ⠿4.0s
⠇ ≈52.4 TPS | TTFT x̄1.0s | run 12.3s | 1➤ | ↓1.6K
✓ ≈52.4 TPS | TTFT x̄1.0s | 3 runs in 4m 12s | 14➤ | ↑40K ◎88% | ↓6.2K | ⠿2.1K | $0.050
✗ ≈52.1 TPS | TTFT x̄1.0s | 4 runs in 4m 17s | 15➤ | ↑46K ◎89% | ↓6.3K | ⠿2.1K | $0.054
✓ x̄↯225.0 TPS | TTFT x̄4.0s | 2 runs in 9.1s | 2➤ | ↑6.2K | ↓1.8K | $0.0040
- TPS | TTFT -
```

1. **Waiting, first request of a model:** Request sent, `TTFT` counting up; no reference on this branch yet.
2. **Waiting:** Second request of the run; live TPS is `-` until tokens arrive, with references in parentheses.
3. **Streaming:** Thinking or answering; live figures for this request update about 10 times per second.
4. **Streaming, hidden thinking:** The model thinks without streaming its thoughts (for example OpenAI reasoning models); only thinking time is shown, and `TTFT` keeps counting until content arrives.
5. **Working:** Between requests (usually while a tool runs); shows the current model's references (already updated with the just-finished request), run elapsed time, request count, and output so far.
6. **Idle:** After three runs; shows the current model's references and branch totals across all runs.
7. **Idle after an aborted run:** Stopped with Escape; branch totals still include the aborted run.
8. **Idle with no normal sample yet:** If the only substantial replies were single flushes or too sparse to time, `↯` marks average request throughput instead.
9. **No data:** Nothing has been measured on this branch yet.

### Fields

Fields are separated by ` | ` (see `separator` in [Configuration](#configuration)), appear only when they have a value, and are ordered by priority so narrow terminals truncate from the right. See [Measurement](#measurement) for how each metric is calculated.

| Field | Shown in | Meaning |
|---|---|---|
| `68.3 (≈52.3) TPS` | Waiting, streaming | Live sustained TPS (including reliably timed thinking) of the request in flight, followed by the serving model's TPS reference in parentheses when available. Shows `-` before enough data arrives or during hidden thinking. |
| `≈52.4 TPS` | Working, idle | Typical speed of the current model. The footer falls back to `x̄` sustained average, then `x̄↯` throughput, then `- TPS`. |
| `x̄52.4 TPS`, `(x̄52.4)` | All | Smoothed sustained average when all rated samples have zero weight. |
| `x̄↯225.0 TPS`, `(x̄↯225.0)` | All | Average throughput (output tokens divided by total request time, wait included), shown in place of typical speed while the model has no request with a sustained rate. |
| `TTFT 0.6s (x̄1.1s)` | Waiting, streaming | Time to first token of the request in flight, followed by the serving model's average TTFT. Counts up while waiting (and during hidden thinking) and freezes when the first piece arrives. |
| `TTFT x̄1.0s` | Working, idle | Smoothed average TTFT of the current model (`TTFT -` when none). |
| `↓1.2K` | Streaming, working, idle | Visible output tokens (answer text and tool-call arguments, excluding thinking): live estimate for the current request while streaming, run total while working, and session total when idle. |
| `⠿1.9K 4.0s` | Streaming, idle | Reasoning tokens and thinking duration for the current request (time omitted under 0.05 s for ordinary counted thinking; `⠿4.0s` for hidden thinking, `⠿Σ4.0s` for a summary). When idle, shows session thinking tokens alone (`⠿2.1K`) if any were streamed or reported. |
| `2➤` | Waiting, streaming, working, idle | Request index in the run while in flight (shown from the 2nd on), run request count while working, and session request count when idle. Errored requests are excluded. |
| `run 12.3s` | Working | Elapsed time since the run started, including tool execution. |
| `3 runs in 4m 12s` | Idle | Completed runs (prompts) on the branch and their summed wall-clock time (`1 run in 18.4s` for one). |
| `↑40K ◎88%` | Idle | Total input tokens sent across the session (including cached tokens, since each request re-sends the conversation), with `◎` showing the share read from the prompt cache when non-zero. Omitted when no input was reported. |
| `$0.050` | Idle | Total reported cost in US dollars for requests pi-tps measured on the current branch. |

### Markers

| Marker | Meaning |
|---|---|
| `⠋⠙⠹…` | A run is active. With animation disabled, the first frame is shown without rotating. |
| `✓` | The last run finished normally. |
| `✗` | You stopped the last run with Escape. |
| `≈` | Typical recent delivery speed, not the last request’s TPS. |
| `x̄` | The figure after it is an average (`x` with combining macron U+0304). |
| `↯` | The average after it is throughput, wait included, rather than generation speed. |
| `-` | Not known yet or not measurable (for example requests too short to rate). |

### Typical speed and averages

**Typical speed** (`≈`) is a weighted median of the last 10 eligible requests for each serving provider and model on this branch. It starts with the first such request. Only settled, non-burst requests marked `rateBasis: "sustained"` with a positive sustained rate qualify, including older marked records without a scope. Use positive finite `activeTps` when available, otherwise `tps`. Both visible and inclusive timing count.

Each request gets `min(5000, max(0, generationMs − stallMs))` milliseconds of weight. This approximates time outside stalls, not the exact span retained by the active filter. Even a fractional remainder after subtracting recorded, rounded stalls counts. Zero weight takes no slot. Sort by speed and take the first speed reaching half the weight (the lower speed on a tie).

This limits the influence of short buffered releases without rejecting genuine fast streams. A first reply or a window dominated by releases can still read high, and sustained speed changes can take several replies to appear. This measures client delivery, not server generation.

Averages are tracked per provider and model over settled requests on the current branch in chronological order, so they are restored on resume, `/reload`, and `/tree`. Each average uses the plain mean of the first 10 samples and then blends new samples with weight 0.1 so a single slow or fast request barely shifts it (see [Measurement](#measurement)). Parenthesised references never include the request currently in flight.

Only sustained rates feed the TPS average. Throughput (`↯`) is a separate fallback for buffered or otherwise unmeasurable replies. Once a normal average exists it takes precedence, even after later flushes.

While a request is in flight, the readout shows the references of the **serving model**: the selected model until the provider reports the physical model behind a virtual one. When working or idle, it shows the references of the **current model**: the model you selected, or, when the branch's last request used that selection, the physical model that served it. Switching models updates the idle readout immediately.

### Colours

The live TPS (number and `TPS` label) and live TTFT (`TTFT` label and time) are coloured according to `tps.mode` and `ttft.mode` (configurable globally or per model via `overrides`):

- **`relative`** (default): compares the live figure against the displayed reference before rounding. TPS is `live / reference` as a percentage (typical speed, otherwise sustained average); TTFT is `average / live` as a percentage so a faster-than-usual first token scores above 100%. By default 75 % or more uses the theme's `success` colour, 40 % or more `warning`, anything lower `error` (green, yellow, and red in most themes). Live speed includes pauses that the typical speed may filter out. A routinely pausing stream delivering 800 TPS against ≈1600 TPS scores 50% (warning), even if its sustained average is 800.
- **`absolute`**: colours the raw value. By default, TPS is `error` below 30 tok/s, `warning` from 30, and `success` from 80; TTFT is `success` below 3 s, `warning` from 3 s, and `error` from 6 s.

Relative mode falls back to absolute thresholds while a model has no average for that metric (its first request), and for TPS when its only average is throughput. A live `-` and a live TTFT during open hidden thinking use `baseColor`. When no run is active, threshold colours are not used: `✓` uses `success`, `✗` uses `error`, `↯` uses `burstColor`, separators use `separatorColor`, and everything else (references included) uses `baseColor`.

### Number formats

Token counts below 1000 are exact; larger counts use `K`, `M`, and `B` with one decimal, dropping `.0` (`1.2K`, `40K`). Durations show one decimal below a minute (`18.4s`), then the two largest units (`1m 30s`, `2h 15m`, `3d 12h`). Speeds always show one decimal. Costs show four decimals below $0.01, three below $1, and two from $1 up.

## Configuration

Read from `~/.pi/agent/pi-tps.json` (Pi's agent directory, `getAgentDir()`) at session start; run `/reload` after editing. A missing file uses the defaults. Invalid JSON or an invalid field produces one warning per problem and falls back to the default for that field only; a bad configuration never disables the readout.

| Key | Type | Default | Meaning |
|---|---|---|---|
| `enabled` | boolean | `true` | Initial visibility of the readout |
| `persist` | boolean | `true` | Append a `pi-tps` session entry per run. When `false`, runs live only in memory, start empty each session, and do not follow `/tree` |
| `calibration` | boolean | `true` | Learn per-model token ratios (see [Estimation and calibration](#estimation-and-calibration)). When `false`, live counts use unscaled estimates and the calibration directory is neither read nor written |
| `separator` | non-empty string without control characters | `" \| "` | String drawn between fields |
| `baseColor` | colour | `"dim"` | Colour of the spinner, references, non-live labels, and other fields |
| `separatorColor` | colour | `"borderMuted"` | Colour of the field separator |
| `burstColor` | colour | `"mdLink"` | Colour of `↯` before an average throughput |
| `animation.enabled` | boolean | `true` | Rotate the spinner; when `false`, the readout redraws only when a value changes |
| `animation.intervalMs` | number `50`–`1000` | `100` | Refresh interval in ms while a run is active |
| `animation.frames` | non-empty strings without control characters | braille spinner `⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏` | Spinner frames |
| `tps.mode` | `"relative"` \| `"absolute"` | `"relative"` | How live TPS is coloured (see [Colours](#colours)) |
| `tps.relative` | threshold list (% of model's normal TPS reference) | `0→error, 40→warning, 75→success` | Bands for live TPS in relative mode |
| `tps.absolute` | threshold list (tokens/s) | `0→error, 30→warning, 80→success` | Bands for live TPS in absolute mode, or when no TPS average exists |
| `ttft.mode` | `"relative"` \| `"absolute"` | `"relative"` | How live TTFT is coloured |
| `ttft.relative` | threshold list (average TTFT as % of live TTFT) | `0→error, 40→warning, 75→success` | Bands for live TTFT in relative mode |
| `ttft.absolute` | threshold list (seconds) | `0→success, 3→warning, 6→error` | Bands for live TTFT in absolute mode, or when no TTFT average exists |
| `overrides` | object of `{ "tps"?, "ttft"? }` | `{}` | Per-provider/model `tps` and `ttft` overrides |

- **Threshold list:** an array of `{ "min": number, "color": colour }` in any order. A value takes the colour of the highest `min` not exceeding it (later entries win ties); values below the lowest `min`, or an empty list, use `baseColor`.
- **Colour:** any foreground token of the active Pi theme (`success`, `warning`, `error`, `accent`, `dim`, `muted`, `text`, …) or a hex colour (`#rgb` / `#rrggbb`, rendered in truecolor or mapped to the nearest palette colour by Pi).
- **Overrides:** map a case-insensitive pattern to optional `tps` and `ttft` objects (`mode`, `relative`, `absolute`), matched against the serving model. Only the first `/` separates provider and model, so `openrouter/anthropic/claude-*` targets OpenRouter's `anthropic/claude-*` models. When multiple patterns match, only the single most specific override applies, in this order:
  1. `provider/model` (exact provider and model)
  2. `provider/model-*` (provider with model glob; `*` matches any characters)
  3. `model` or `*/model` (exact model on any provider)
  4. `model-*` or `*/model-*` (model glob on any provider)
  5. `provider/*` (all models of a provider)
  6. `*` (all models)

  Ties within a level break by most literal characters, then earliest position in the file. Unset fields in the winning override fall back to the top-level `tps` and `ttft` (matching overrides are never merged).

**Removed keys:** `labels`, `summaryMode`, top-level `thresholds`, and array-valued overrides from earlier releases each produce one warning and are ignored. To keep the old TPS colouring, move `thresholds` to `tps.absolute` with `"tps": { "mode": "absolute" }`, and rewrite `"key": [...]` overrides as `"key": { "tps": { "mode": "absolute", "absolute": [...] } }`.

<!-- example-config: test/config.test.ts starts Pi with this block as pi-tps.json and expects no warnings -->
```json
{
	"separator": " · ",
	"baseColor": "muted",
	"animation": { "enabled": true, "intervalMs": 120 },
	"tps": {
		"mode": "relative",
		"relative": [
			{ "min": 0, "color": "error" },
			{ "min": 50, "color": "warning" },
			{ "min": 80, "color": "success" }
		]
	},
	"ttft": { "mode": "absolute" },
	"overrides": {
		"anthropic/claude-opus-*": {
			"ttft": { "absolute": [{ "min": 0, "color": "success" }, { "min": 8, "color": "warning" }, { "min": 15, "color": "error" }] }
		},
		"gpt-5*": { "tps": { "mode": "absolute" } },
		"ollama/*": {
			"tps": { "mode": "absolute", "absolute": [{ "min": 0, "color": "#ff8800" }, { "min": 15, "color": "accent" }] }
		}
	}
}
```

## Measurement

All durations use a monotonic clock (`performance.now`).

- **Run:** starts at the first `agent_start` after the previous run settled and ends at `agent_settled`. Runs in which no request was measured (for example only errors) are not recorded.
- **Request scope:** measured from `before_provider_request` during an active agent turn to that turn's assistant `message_end`. Cache warming, compaction, and branch summaries run outside turns and are ignored, as are model calls made by tools after `message_end`. A repeat `before_provider_request` before streaming starts is treated as a retry and restarts the measurement; one arriving after deltas have started is ignored.
- **Model identity:** starts under the selected model and switches to the model named in `message_start` (the physical model behind a virtual one), which then governs calibration, references, and colour overrides. The record stores the serving model and, when different, the selected model as `requested`.
- **TTFT:** request start to the first non-empty text, thinking, or tool-call delta, or to `thinking_start` when that first delta is thinking and `thinking_start` arrived earlier. An empty thinking block does not end TTFT. Time to first visible text/tool call (`ttftTextMs`) is also recorded.
- **Response headers:** `headersMs` measures from request start to the first HTTP success (2xx) or protocol switch (101) the provider reports. If an attempt is rate-limited and an internal retry succeeds, the time includes the retry delay. The field is absent when the transport does not report qualifying headers.
- **Thinking phases:** open at `thinking_start` (or at a thinking delta when no start event came first) and close at `thinking_end`, at the next non-thinking event (`text_start`, `toolcall_start`, output delta), or at request end. *Thinking time* is the summed wall time of all thinking phases, silences included. Each record marks `thinking` as `none`, `hidden` (phases without deltas), or `streamed`.
- **Output span and stalls:** the *output span* is the sum of intervals between consecutive output deltas (text and tool-call arguments) within one phase, excluding stalls. A gap of 500 ms or more between consecutive output deltas is a stall (consecutive stalled gaps form one stall event). The wait before the first delta (TTFT), gaps inside a thinking phase, and gaps across phase changes are neither part of the output span nor stalls.
- **Thinking tokens:** `usage.reasoning` when positive (capped at `usage.output`), or the calibrated estimate for ordinary streamed thinking. A reported `0` next to streamed thinking means "no breakdown" rather than "no reasoning" (OpenAI-compatible backends like Ollama and llama.cpp always report `0`). Visible output is `outputTokens` minus `thinkingTokens`.

### Sustained TPS

The main rate measures **delivery at the client**, not server decode speed. Divide `generatedTokens` by `generationMs` in seconds, using unrounded intervals on a monotonic clock. A pause lowers the rate unless later tokens make up the difference. Tool execution, waiting for the next request and trailing usage messages do not contribute.

- **Visible delivery** (text and tool arguments): group same-phase arrivals less than 1 ms from the **first** arrival of a batch. Count from the end of the opening batch to the last visible delta, including stalls. Exclude that first batch's share of positive token increments from visible usage. For example, 228 tokens arriving 0.5 ms apart start with two tokens in one batch: 226 / 0.113 = **2,000 TPS**, whether TTFT was 100 ms or 3 s. Billing still counts 228.
- **Timed thinking:** if the very first block is streamed thinking with enough evidence, count all output from its TTFT boundary to the last content delta, including the first chunk. A prior hidden block or confirmed summary disqualifies this timing. Later thinking alone cannot switch the basis: it takes time between visible deltas but contributes no visible tokens.
- **Usage:** prefer reported output, otherwise use calibrated estimates (`estimated: true`). For visible timing subtract positive reported reasoning. After observed but untimed thought without a positive breakdown, use raw visible estimates for speed only: hidden tokens cannot be assigned a duration. This does not reduce billed totals.
- **Evidence:** visible output needs at least 5 batches in total, at least 50 ms from the end of the first to the end of the last, and 32 timed tokens or a full second. Require at least 4 gaps between consecutive visible arrivals of 0.25 ms or more, together covering at least half the span. Ignore gaps within the opening visible batch. This helps distinguish real 0.5 ms delivery from Pi processing a queue.
- **Thinking evidence** ends at the last thinking delta, not block close. Require half the span in separated time and either a full second or 50 ms with 5 batches, 4 separated gaps and 32 raw estimated tokens. A wait of at least 0.25 ms from an explicit start to the first chunk contributes separated time, not a gap. A single summary arriving at its own start is insufficient.
- **Live TPS** uses estimates over the last 5 s or since the selected origin, whichever is shorter. Prorate batches across the window edge by time since the previous endpoint. Check the burst guard against cumulative estimated output over the observed delivery span, not the trailing window. Silence counts, down to zero after 5 s without content; waiting alone never supplies evidence. During qualifying leading thinking use cumulative calibrated thought tokens over thinking time. An open hidden block shows no rate. A short reply can finish between ticks and still update the reference.
- **Cumulative TPS** (events only) uses the same positive increments, factors and eligibility before clipping. Count from the first visible batch's end, or from the first thought boundary for inclusive timing, to the snapshot including silence. For example, 200 timed tokens in 2 s followed by 6 s of silence give 0 rolling and 25 cumulative TPS. Settlement stops at the last delta (100 TPS with matching usage). Neither live figure enters history. Model references and relative colours compare across both scopes, not just like-for-like answers.
- **Summaries** (`⠿Σ`): Responses summary text deltas or summary part additions/closures, or nonempty first-choice `reasoning.summary` details on Chat Completions, switch timing to visible-only. For Claude 4/5 on Anthropic Messages, enabled/adaptive thinking with `display: summarized` plus actual thinking text triggers the same rule. That is a client inference, not a server guarantee. Relays may omit or change flags. Unlabelled chunks still use the timing test. Pi cannot perfectly distinguish overlapping calls to the same route.

  Summary time and TTFT remain observable, not reasoning speed. Positive reasoning usage counts toward billing; without it thinking tokens stay unknown, reported output remains in the residual total (not necessarily all visible) and visible speed, including `outputTps`, uses raw visible estimates. Without reported output only visible tokens are estimated. Late evidence changes future snapshots, not those already emitted.
- **Burst guards:** with at least 50 visible tokens and no timed thought, no separated gap or fewer than 5 batches spanning under 50 ms means `few-batches`. Otherwise a timed rate above 10,000 TPS with at least 50 visible tokens or timed thinking means `rate`, even below 50 ms. One dense peak in a longer stream is not by itself a burst. Bursts supply no generation or phase rates and do not train calibration.
- **Fallback:** `throughputTps` is total output divided by total request seconds for settled bursts and unrated settlements with at least 50 visible tokens, not for tiny unrated tools or aborts. This includes TTFT and trailing protocol time. It never enters normal averages, percentiles or relative colours.

### Diagnostics and aggregation

- `endToEndTps` reports request throughput for any positive output and duration, including partial requests. `stallRatio` divides actual stall time by positive sustained time. `outputTps` and `thinkingTps` remain phase diagnostics requiring a second of their respective spans.
- `activeTps` is a separate estimate, available only alongside a normal rate with at least 1 s of retained time. For visible delivery, remove stalls and each phase-opening or recovery batch plus its backlog window. For timed thinking, keep the initial answer and remove only stalls and their recovery batches and windows. Deduct the corresponding visible token share; without a breakdown on inclusive delivery, cap the deduction by the recovery estimate. Only the historical `≈` reference uses this active estimate. Live and cumulative speed, settled `tps`, its average and percentiles still include stalls. For example, 400 timed tokens in 1 s then 300 in 5 s give 116.7 sustained TPS but about 60 active TPS.
- Each window starts at the opening batch's end and lasts 300 ms, extendable in 100 ms steps to 1.5 s. With a second of prior retained delivery, extend to the last 300 ms slice exceeding 2.5 times that pace. Otherwise look for the largest drop exceeding 2.5× with at least 600 ms of subsequent output. Only the first 3 s can affect this decision. A real initial acceleration can look like backlog.

- **Averages:** computed per `<provider>/<model>` over settled requests on the branch, replayed oldest first:
  - **TPS average:** positive sustained rates only.
  - **Throughput average** (`↯`): throughput of requests without a generation rate, bursts included. Requests that recorded none (non-burst with fewer than 50 output-stream tokens) do not contribute.
  - **TTFT average:** all settled requests, bursts included.
  - Only positive samples count: TTFT is rounded to whole milliseconds, so a first token within 0.5 ms gives 0 and is skipped, because an average of 0 could never move again.
  - The first 10 samples form a plain mean (diluting cold starts). From the 11th sample on, each value is clamped to `[average / 3, average × 3]` and blended with weight 0.1, so the average reflects roughly the last 20 requests and a single outlier shifts it by at most +20% or −6.7%.
  - Averages update as soon as a request ends, before the `working` state is shown. Aborted requests are excluded.
- **Session totals:** pi-tps sums its measured runs on the current branch, including aborted and burst requests. It reports runs and their wall-clock time, requests, input tokens (including cache reads and writes), cache reads, visible output tokens, thinking tokens, and cost (`usage.cost.total` when greater than zero). Pi's own footer and `/session` also count external usage that extensions record with `pi.appendUsage()`, such as a subagent's model calls in a separate session.

- **Aborted, errored, and deferred requests:** aborted requests (Escape) save a partial record (`outcome: "aborted"`) that counts toward session totals but not calibration or averages. Errored and deferred requests produce no record; the run stays in the `working` state until the next request (such as an automatic retry).

### Thinking by backend

The table shows when each Pi 1.12 adapter signals a thinking phase and which reasoning token counts it reports. One provider can use several adapters (Fireworks, OpenCode, and Cloudflare AI Gateway do).

| Backend | Start of a thinking block | Hidden reasoning | `usage.reasoning` |
|---|---|---|---|
| Anthropic Messages (Anthropic, MiniMax, Vercel AI Gateway, and Claude on GitHub Copilot and OpenRouter, except OpenRouter's `:batch` variants) | real (`content_block_start` of a `thinking` or `redacted_thinking` block) | timed | only when the response carries `thinking_tokens`, else absent |
| OpenAI Responses (OpenAI, Azure, Codex, Meta, xAI, and GPT, Grok, and MAI on GitHub Copilot) | real (reasoning item added), also when no summary is requested | timed | `0` when usage is reported without a reasoning count |
| OpenAI Completions (Ollama, llama.cpp, vLLM, most other providers and proxies, and the remaining GitHub Copilot models) | first reasoning text or metadata chunk | timed from Copilot's `reasoning_opaque` or OpenRouter's `reasoning_details`, including a `reasoning.text` entry with only a signature | `0` when usage is reported without a reasoning count |
| Google (Gemini, Vertex) | first thought part with a `text` field | timed if the adapter receives an empty thought text field before the answer | `0` when usage is reported without a reasoning count |
| Google Interactions (Google AI Ultra) | real (`step.start` of a `thought` step) | timed | `0` when usage is reported without a reasoning count |
| Mistral | first non-empty thinking text | not visible | absent |
| Amazon Bedrock | first `reasoningContent` chunk | a signature-only block is timed as hidden. Redacted content emits a placeholder that pi-tps counts as streamed. | absent |
| Pi Messages (Radius) | as the server's stream sends it | as the server's stream sends it | as the server reports it |

When an adapter synthesises the start at the first thinking chunk, preceding thought stays in TTFT. The rate can then overstate how quickly the backend generated its reasoning.

### Estimation and calibration

**GPT routes.** At assistant start pi-tps uses the serving ID, adapter and matching registered base URL, not a selector, display name or late billing alias. Explicit non-GPT families such as Claude, DeepSeek, Qwen and Gemini take precedence over defaults. Across relays, GPT-3.5 and legacy GPT-4 (including Turbo) use `cl100k_base`; 4o, 4.1, 4.5, GPT-5/6 (including Astra), o1/o3/o4, GPT-OSS, GPT chat/audio and catalog aliases such as `~openai/gpt-astra-latest` use `o200k_base`. GPT-OSS shares Harmony's ordinary ranks. Counts are local estimates, not guarantees about future models or billed overhead.

Opaque aliases use o200k on `openai-codex-responses` (including zero-aicoding-codex) or official HTTPS endpoints (api.openai.com, chatgpt.com/backend-api, *.openai.azure.com). Generic OpenAI-compatible APIs and Bedrock hosts alone do not qualify; `us.openai.gpt-oss-120b-1:0` does. Shared *.ai.azure.com and *.cognitiveservices.azure.com need a recognized GPT identity/deployment or Pi's Azure OpenAI adapter. On Azure or that adapter the observed Azure base URL setting overrides the resource name, then the registered URL; the deployment map can identify GPT on Azure. Per-call and authentication-time endpoint overrides may be invisible to extensions.

The matching vocabulary loads once on demand, starting at dispatch for direct physical models. A cold load can queue arrivals and add tens of milliseconds to TTFT. Failure warns once per session and uses unscaled tokenx without training for that request. To avoid retaining stream text, pi-tps disables the shared merge cache for each loaded encoding; other extensions sharing the same module may count more slowly. Each open text, thinking or tool block counts its own prefix, even across interleaved tools. Special markers count literally. Independent 512 UTF-16 unit pieces (never splitting a surrogate pair) bound rescans but may miss merges at cuts. GPT neither learns nor applies ratios.

**Other routes.** Each stream (thinking, text, tool-call arguments) is estimated incrementally with tokenx. Only the last segment (a run of word characters, or of whitespace and ASCII punctuation) stays open; earlier segments are fixed and counted once. After every delta, the running total matches tokenx's estimate of the full text received so far, unless a single unbroken segment exceeds 512 characters (digits, whitespace, or CJK text without ASCII punctuation), which is split into 256-character pieces to keep per-delta work fast. If a delta reduces the total (for example appending `n` to digits turns a number into a word), the downward correction updates totals only and never enters the live TPS window or burst detection.

Visible output and ordinary thinking each learn separate **prose**, **CJK** and **code** factors per model. Tool-first output, a triple-backtick fence or at least three occurrences of characters from `{}[];=` select code; otherwise at least 25% Han, Kana or Hangul selects CJK. Classification updates until the first 64 non-whitespace Unicode scalars and applies to the entire estimate and window. For example, a prose factor of 1.5 scales 100 estimated prose tokens to 150, but the first Chinese answer starts at 100 for the same raw count. Mixed answers can change class early or be misclassified by their opening. Prefixes are not saved.

Each slot learns via an exponential moving average (α = 0.3; first sample taken as is) from settled, non-burst requests with reported usage and a raw estimate above 50 tokens:

- **Output ratio** (clamped to 0.25–4): compares `usage.output − usage.reasoning` against the text and tool-call estimate when `usage.reasoning` is positive (since streamed thinking is often a summary), or `usage.output` against the total streamed estimate otherwise. Skip output learning without visible content, or after hidden thinking or a summary without a positive breakdown.
- **Thinking ratio** (clamped to 0.25–100): `usage.reasoning` divided by the raw thinking estimate, updated only when thinking was streamed and `usage.reasoning` is positive. Confirmed summaries never train thinking.

Ratios are stored per `<provider>/<model>` under both the provider-reported `responseModel` and the serving `model` id (ratios are selected at `message_start`), and never under a selected virtual model (`requested`).

With `"calibration": false` in the [configuration](#configuration), nothing is learned: live counts and live TPS use the raw estimate (a factor of 1), a request without reported usage records its raw estimate, and the calibration directory is neither read nor written, so none of its warnings appear.

### Limitations

- Tokenx estimates are heuristic: uncalibrated live figures can be off by tens of percent (especially on code and CJK text) until the first calibrating request settles, and summary lengths do not scale linearly with underlying reasoning tokens.
- When a provider reports reasoning tokens without exposing a thinking phase (for example an OpenAI reasoning model behind a Chat Completions proxy that strips `reasoning_content`), thinking time cannot be separated from TTFT: TPS is computed on visible output, no live thinking field appears, and the reasoning tokens are added to the session's `⠿` total.
- A provider may omit early thinking, stream only a summary or send a placeholder for redacted reasoning. A streamed placeholder without a breakdown can be indistinguishable from real thought. Waiting inside thinking cannot be separated from a network outage.
- With untimed thinking, live visible speed uses raw estimates even if a model ratio exists. This can bias relative colours until usage permits a better settled rate. Live token totals still use calibration.
- Network buffering, client load and scheduler yields can mimic streaming. A startup flush spanning multiple batches can inflate both live and settled TPS; the client cannot reconstruct missing server timestamps. Frequent gaps of 500 ms or more count as stalls but do not prevent measurement by themselves. A sustained sample can exist without an active one.
- Relative colours compare a request against the model's own reference rather than an absolute speed target; set `mode` to `"absolute"` globally or per model to colour by raw speed.
- References are computed from the current branch only; a new session starts without history even if the model was used in other sessions.
- `x̄` uses a combining macron (`U+0304`), which `pi-tui` counts as one column; some terminal fonts render the macron slightly off-centre.
- `≈`, `↑`, `↓`, and `◎` are East Asian ambiguous-width characters; terminals configured to render them double-wide will misalign the footer because `pi-tui` counts them as one column.
- Cross-session calibration requires filesystem hard links (supported on all standard local filesystems); without them, calibration stays in memory per session after one warning.

- A model call made by another extension between a turn's `before_provider_request` and the start of its stream is treated as a retry.
- Run records are written when a run settles: quitting Pi mid-run loses that run, and navigating `/tree` to an entry inside a run shows totals up to the previous run.
- Resumed sessions retain version 2 history but ignore version 1 runs. Calibration starts fresh when upgrading from version 1 or 2 snapshots.

### Files

| Location | Written | Purpose |
|---|---|---|
| `~/.pi/agent/pi-tps.json` | never (user-edited) | Configuration (see [Configuration](#configuration)). |
| `~/.pi/agent/pi-tps-calibration/` | after each calibrating request | Shared per-model calibration snapshots (`0000000001.json`, …). |
| session file | when a run settles | `custom` entry with `customType: "pi-tps"` holding the `RunRecord` (about 0.5 KB per request). |

**How `~/.pi/agent/pi-tps-calibration/` works:**

- Each snapshot file (`0000000001.json`, …) contains `{ "version": 3, "models": { "<provider>/<model>": { "prose": { "ratio": 1.5, "samples": 1, "updatedAt": 1760000000000 } } }, "writers": {} }`. All six slots (`prose`, `cjk`, `code`, `thinkingProse`, `thinkingCjk`, `thinkingCode`) are optional. The newest valid snapshot is active; only the newest three are kept. Earlier pooled calibration is ignored, so estimates start cold once. Restart all Pi sessions together to avoid mixed writers. Session history stays at version 2.
- Updates are lock-free using atomic hard links. Each session numbers its calibration samples sequentially, and `writers` maps each session id to the highest sample number folded into that snapshot.
- To publish an update, a session writes a temporary file derived from the newest snapshot and hard-links it to the next sequence number. Because old snapshot numbers are deleted and can be reused, link creation alone does not confirm a write: a sample counts as stored only when the newest snapshot's `writers` map records its number. Otherwise, the session reapplies its unconfirmed samples on top of the newest snapshot and retries, ensuring concurrent sessions never overwrite, revert, or double-count samples.
- A session removes its `writers` entry on shutdown; entries from crashed sessions expire after 7 days. A session suspended for more than 6 days between publishing and verifying drops its unconfirmed samples rather than risk applying them twice.
- A corrupt newest snapshot is skipped with one warning. If writing fails, pi-tps warns once per session, keeps the samples in memory, and retries on the next update and at session exit.

## Event bus

Other extensions can subscribe with `pi.events.on(channel, handler)`. TypeScript interfaces are exported from `src/telemetry.ts`; all payloads are read-only. In `rpc`, `json`, and `print` modes, pi-tps measures, persists, and broadcasts events as usual, but never calls `setStatus`.

| Channel | Direction | Payload |
|---|---|---|
| `pi-tps:status` | emitted | `StatusSnapshot` on every state change and animation tick while a run is active, and `null` on session shutdown. Unaffected by `/tps` visibility. |
| `pi-tps:telemetry` | emitted | `RequestRecord` when a request settles or aborts, whether or not `persist` is enabled. |
| `pi-tps:run` | emitted | `RunRecord` when a run settles (identical to the persisted session entry), whether or not `persist` is enabled. |
| `pi-tps:request` | listened | Any payload triggers an immediate re-emit of the current `StatusSnapshot` on `pi-tps:status`. |

`StatusSnapshot` is one of:

- `{ phase: "waiting" | "streaming", provider, model, request, elapsedMs, ttftMs?, liveTps?, cumulativeTps?, rateScope, reasoningSummary?, outputTokens, thinkingTokens?, thinkingMs?, thinking, stableTps?, average, stats? }` for the request in flight: `provider` and `model` name the serving model, `ttftMs` is absent until content arrives, `thinking` is `none`, `hidden`, or `streamed`, and `average` holds the serving model's averages excluding this request.
- `{ phase: "working", elapsedMs, requests, outputTokens, stableTps?, average, stats? }` between requests of a run, with the current model's averages.
- `{ phase: "idle", stableTps?, average, stats?, session? }` when no run is active, with the current model's averages and (when the branch has recorded runs) `session`: `{ runs, elapsedMs, requests, inputTokens, cacheReadTokens, cacheWriteTokens, visibleOutputTokens, thinkingTokens, cost?, lastAborted }` (`inputTokens` excludes cache reads and writes, matching the records; `lastAborted` is the outcome of the last run).

In all variants, optional `stableTps` is the [typical speed](#typical-speed-and-averages) for the same model as `average`, excluding the in-flight request. It is absent until the first positive-weight sample and rebuilt from version-2 records, not written to them. It changes neither `average` nor `stats`.

`average` is `{ tps?, burstTps?, ttftMs? }`, with each field present once the model has a sample of it. `burstTps` averages `throughputTps`, so it also appears for models without any burst.

`stats` appears once this model has a settlement. It contains `{ settled, rated, coverage?, tps?, ttftMs? }`. On the current branch, `settled` counts new-basis settlements (including bursts and tiny replies), `rated` those with a positive sustained rate, and `coverage` is their ratio when the denominator is positive. Each nonempty distribution is `{ p10, p50, p95 }` of raw positive samples, nearest rank (`ceil(p × count)`, one-based), before smoothing. Errors and aborts are excluded. Samples are not written as arrays to the session.

`RunRecord` (`version: 2`) holds `startedAt`, `elapsedMs`, `aborted`, and `requests`. Each `RequestRecord` in `requests` holds:

- Identity and outcome: `timestamp`, `provider`, `model` (serving model), `responseModel?`, `requested?` (`{ provider, model }` when the selected model differs from the serving model, as behind a virtual model; absent in records from earlier versions, which read as sent under `model`), `outcome` (`settled` | `aborted`), `burst` (the marker of a burst; `throughputTps` is not one), `burstReason?` (`few-batches` | `rate`).
- Timing: `rateBasis: "sustained"`, `rateScope` (`visible` or `inclusive`), `reasoningSummary?: true` (both scope fields also apply to live snapshots and can be absent from older entries), `ttftMs?`, `ttftTextMs?`, `headersMs?`, `elapsedMs`, `outputMs` (non-stalled visible span), `generationMs`, `generatedTokens` (possibly fractional), `thinkingMs?`, `clockSkewMs?`.
- Rates and diagnostics: `tps?`, `activeTps?`, `endToEndTps?`, `stallRatio?`, `outputTps?`, `thinkingTps?`, `throughputTps?`. See [Sustained TPS](#sustained-tps).
- Tokens, stalls, and cost: `thinkingTokens?`, `thinking` (`none` | `hidden` | `streamed`), `estimated` (no reported `usage.output`; streamed thinking without a positive `reasoningTokens` also has estimated `thinkingTokens`), `inputTokens`, `outputTokens` (including thinking), `cacheReadTokens`, `cacheWriteTokens`, `reasoningTokens?`, `deltaCount`, `stallCount`, `stallMs`, `cost?`.

Version-2 entries without the sustained marker still contribute totals and settled TTFT, including its distribution. They contribute no speed samples or coverage. No history rewrite is needed. Session entries with another `version` or another `customType` (such as `"tps"` from other extensions) are ignored.

## License

[AGPL-3.0-only](https://github.com/ZeroClover/pi-extensions/blob/master/LICENSE)
