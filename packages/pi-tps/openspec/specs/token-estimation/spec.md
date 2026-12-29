# token-estimation Specification

## Purpose

Estimates token counts for streamed text while the provider has not yet reported usage, and calibrates the estimate per provider and model from the usage the provider reports at the end of each request.

## Requirements

### Requirement: Incremental estimation per delta
Each content delta SHALL be estimated once when it arrives; estimates SHALL be accumulated incrementally so that computing a window total does not re-estimate earlier deltas.

#### Scenario: Long stream
- **WHEN** 5 000 deltas have arrived
- **THEN** computing the live window total touches only the deltas inside the window, not the full text

### Requirement: Estimates do not depend on delta size
For general estimates after every delta, the running total of a stream SHALL equal the estimate of the text received so far whenever no single segment (a run of word characters, or of whitespace and punctuation) exceeds 512 characters; longer segments SHALL be estimated in 256-character pieces. For all encodings increments MAY be negative; a negative increment corrects the total and SHALL NOT count as arriving tokens.

#### Scenario: Suffix changes a segment's class
- **WHEN** `12345678901234567890n` streams one character per delta
- **THEN** the total equals the whole-text estimate of 3, the last delta contributing a negative correction

#### Scenario: Any delta size
- **WHEN** English prose, JSON tool arguments, identifiers and Chinese prose with ASCII punctuation stream in deltas of 1 to 1000 characters
- **THEN** every total equals the whole-text estimate

#### Scenario: Over-long segment
- **WHEN** a run of 1800 newlines streams
- **THEN** it is estimated as pieces of at most 256 characters, not as one segment

### Requirement: Estimates are multilingual
The estimator SHALL produce a token count for text containing CJK characters that is closer to provider counts than a fixed characters-per-token ratio. Accuracy is verified against the fixture texts in the package tests and their `o200k_base` and `cl100k_base` counts, not guaranteed for every tokenizer.

#### Scenario: Chinese output
- **WHEN** the Chinese prose fixture is estimated, whole or streamed in deltas
- **THEN** the raw estimate is within 30 % of both reference counts

### Requirement: Calibration ratio per provider and model
For general estimates with calibration enabled, settled non-bursts with positive finite output and raw estimate >50 SHALL train output ratios by visible class for serving and distinct response model under the provider. With positive reasoning, use visible usage / raw visible estimate. Without it, skip requests with confirmed summaries, any hidden block or no visible content, else use output / raw total streamed. Clamp to [0.25,4]; use the first sample directly then EMA weight 0.3.

#### Scenario: Reasoning breakdown
- **WHEN** usage reports output 900 and reasoning 600 and the raw estimate of the streamed text output is 250
- **THEN** the sample is (900 − 600) / 250 = 1.2

#### Scenario: Reasoning reported as zero with streamed thinking
- **WHEN** usage reports output 900 and reasoning 0, 500 thinking tokens and 250 output tokens were estimated from the stream
- **THEN** the sample is 900 / 750 = 1.2, not 900 / 250

#### Scenario: First request for a model
- **WHEN** a model with no calibration reports 1000 output tokens for an estimate of 800
- **THEN** the ratio for that model becomes 1.25

#### Scenario: Subsequent requests
- **WHEN** a model with ratio 1.25 reports 1000 for an estimate of 1000
- **THEN** the ratio moves toward 1.0 without jumping to it

#### Scenario: Outlier as first sample
- **WHEN** a model with no calibration produces a sample of 9
- **THEN** the stored ratio is 4

#### Scenario: Outlier after calibration
- **WHEN** a model with ratio 1 produces a sample of 9
- **THEN** the sample is clamped to 4 and the ratio becomes 1.9

#### Scenario: Tiny response
- **WHEN** a request's raw estimate is 40 tokens
- **THEN** the ratio is not updated

#### Scenario: Repeated hidden reasoning without a breakdown
- **WHEN** a model twice reports 1200 output tokens with no positive reasoning breakdown after a hidden block and 300 visible raw tokens in 30 equal batches over 3 s, then repeats after reopening
- **THEN** no output ratio update is made, even a preexisting ratio of 4 cannot inflate visible speed, each sustained rate is 290 / 3 and all 1200 tokens per request remain in billing totals

### Requirement: Thinking calibration ratio per provider and model
With calibration enabled, settled general non-bursts with streamed thinking, no confirmed summary, positive usage.reasoning and raw thought estimate >50 SHALL train the thinking ratio for serving and distinct response model under the provider. Use the thought prefix class independently of visible output. Clamp usage.reasoning / raw thought estimate to [0.25,100] and use the same EMA. Hidden thinking or no positive breakdown SHALL NOT train it.

#### Scenario: Independent thought classes
- **WHEN** reasoning is Chinese and output is English and reported positive reasoning permits training
- **THEN** train the CJK thought slot independently of the prose output slot for the serving model and distinct response model, using the same prefix rule on thinking alone

#### Scenario: Full chain of thought
- **WHEN** usage reports reasoning 1000 and the raw thinking estimate is 950
- **THEN** the thinking ratio sample is 1000 / 950 ≈ 1.05

#### Scenario: Summary
- **WHEN** usage reports reasoning 6000 and the raw thinking estimate of the unlabelled summary is 120
- **THEN** the thinking ratio sample is 50

#### Scenario: Summary far shorter than the clamp allows
- **WHEN** usage reports reasoning 20 000 and the raw thinking estimate is 100
- **THEN** the sample is clamped to 100

#### Scenario: No reasoning count
- **WHEN** usage reports reasoning 0 after 500 estimated ordinary thinking tokens, with visible output, no hidden block or confirmed summary and an eligible general sample
- **THEN** the thinking ratio is not updated and the output ratio sample uses the total

#### Scenario: Independent of the output ratio
- **WHEN** a model has output ratio 1.1 and no thinking ratio yet, and a request yields thinking sample 8
- **THEN** the thinking ratio becomes 8 and the output ratio is unchanged by that sample

### Requirement: Calibrated live counts
For general estimates live counts and TPS SHALL apply model ratios to visible and thinking counts, default 1 if missing or disabled. For visible-only live speed following observed thinking without qualifying reasoning evidence, use factor 1 (including for prior visible intervals in the window) because any breakdown is unknown until settlement. Totals stay calibrated. Confirmed summaries SHALL have no live thinking count. No marker SHALL indicate calibration state.

#### Scenario: Uncalibrated model
- **WHEN** the active model has no calibration entry
- **THEN** live figures use the raw estimate and carry no marker

#### Scenario: Calibrated model
- **WHEN** the active model has output ratio 1.2 and the raw window estimate is 100 output tokens
- **THEN** the live figure uses 120 tokens

#### Scenario: Output calibrated, thinking not
- **WHEN** the active model has an output ratio but no thinking ratio and a thinking phase is streaming
- **THEN** the thinking count and the thinking share of the live TPS use a factor of 1 and the output count uses the output ratio

#### Scenario: Untimed summary
- **WHEN** a single unlabelled summary chunk at its start boundary precedes text, with a stored output ratio of 4
- **THEN** provisional visible speed uses raw increments, not the ratio; positive reasoning breakdown at settlement permits visible usage instead

### Requirement: Calibration persists across sessions
While calibration is enabled, calibration ratios SHALL be stored in the directory `<agent-dir>/pi-tps-calibration/` as numbered versions of file format version 3 and loaded at session start. A missing directory, or a newest version in another file format, SHALL be treated as empty; a corrupt newest version SHALL produce one warning and the newest valid version SHALL be used; a failing write SHALL produce one warning per session and SHALL not interrupt measurement.

#### Scenario: Restart
- **WHEN** Pi restarts after calibrating a model
- **THEN** the first live readout for that model uses the stored ratios

#### Scenario: Corrupt file
- **WHEN** the newest calibration version contains invalid JSON
- **THEN** the newest valid version is used and the user sees one warning

#### Scenario: Older file format
- **WHEN** the newest calibration version has file format version 1 or 2
- **THEN** it is ignored without a warning and the next publish writes format version 3

### Requirement: Calibration is shared by concurrent sessions
Each session SHALL number its samples in order, and each version SHALL record per session the highest number applied to it. An update SHALL publish the next version, derived from the newest one, with an exclusive and atomic creation; a sample SHALL count as stored exactly when the newest version records its number for its session. Samples not yet stored SHALL be applied once on top of the newest version for the session's own ratios and retried with the next update and at session shutdown.

#### Scenario: Concurrent sessions
- **WHEN** two Pi sessions update different models at the same moment
- **THEN** the newest version afterwards holds both updates

#### Scenario: Concurrent update of one model
- **WHEN** a session's sample for a model is not yet published while another session publishes a sample for the same model
- **THEN** the newest version afterwards reflects both samples and the other session's sample is not reverted

#### Scenario: Writer paused across several publishes
- **WHEN** a session reads version 1, pauses while another session publishes versions 2 to 5 and removes old ones, then creates version 2 again
- **THEN** the session sees that the newest version lacks its sample, publishes it on top of version 5, and a new session restores it

#### Scenario: Large backlog
- **WHEN** 513 samples queue up while writing fails and writing then succeeds
- **THEN** a new session restores exactly 513 samples and the ratio and time of the last one

#### Scenario: Pause after publishing
- **WHEN** a session publishes its sample and pauses while other sessions publish 512 samples, then checks the newest version
- **THEN** it finds its sample stored and does not apply it again

#### Scenario: No later update
- **WHEN** the last sample of a session could not be published when it arrived
- **THEN** it is published at session shutdown

#### Scenario: Unwritable file
- **WHEN** the directory is readable but every write fails and three samples of 2 arrive for a model with ratio 1
- **THEN** the in-memory ratio keeps converging toward 2

### Requirement: Session records are reclaimed safely
A session SHALL remove its own record from the newest version when it shuts down. Records of sessions not seen for 7 days SHALL be removed by the next publish. A session that finds its own record removed although it published before SHALL drop the samples whose storage it can no longer prove instead of applying them again. A version counts as possibly published as soon as its creation succeeds, and also when the creation fails with an error, whatever fails afterwards.

#### Scenario: Crashed session
- **WHEN** a session's record was last updated 8 days ago and another session publishes
- **THEN** the new version no longer holds that record

#### Scenario: Cleanup fails after publishing
- **WHEN** a session's version is created but removing old versions then fails, and the session retries only after its record was removed
- **THEN** it treats the samples of that version as possibly stored and drops them instead of applying them again

#### Scenario: Session paused beyond the retention
- **WHEN** a session published samples, paused for more than 7 days so that its record was removed, and resumes
- **THEN** it drops those samples and the stored ratio is not changed by them a second time

### Requirement: Model identity
For general estimates live figures SHALL use the calibration ratio of the model that serves the request: the selected model when the request starts, replaced by the model named in the assistant `message_start` (the physical model behind a virtual model) as soon as it is known. When the active model changes, subsequent live figures SHALL use the ratio of the new model.

#### Scenario: Virtual model
- **WHEN** the selected virtual model routes a request to `anthropic/claude-sonnet-4`, which has ratio 1.3
- **THEN** live figures use 1.3 from the stream's start and the calibration update is stored for `anthropic/claude-sonnet-4`

#### Scenario: Switch to a calibrated model
- **WHEN** the user switches from an uncalibrated model to a model with ratio 0.9
- **THEN** the next request's live figures use 0.9

### Requirement: Calibration can be disabled
When the configuration sets `calibration` to false, live figures SHALL use the raw estimates, no calibration sample SHALL be taken, and the calibration directory SHALL be neither read nor written. A request without reported usage SHALL then record its raw estimate.

#### Scenario: Calibration off
- **WHEN** `calibration` is false and ten requests settle with reported usage
- **THEN** the live figures of every request use a factor of 1 and the calibration directory is unchanged

#### Scenario: Corrupt calibration while disabled
- **WHEN** `calibration` is false and the newest calibration version is invalid JSON
- **THEN** no calibration warning is shown

### Requirement: Choose an encoding from the serving route
The system SHALL lazily select GPT counting for a recognized GPT model across providers, for a registered `openai-codex-responses` route, or for an unambiguous official OpenAI or Azure OpenAI base URL. Explicit non-GPT identity overrides route defaults. Generic OpenAI compatibility and provider display names alone SHALL NOT qualify. Use the serving identity, not a virtual selection or a late billing name.

#### Scenario: Recognized models on relays
- **WHEN** GPT-4o, GPT-4.1, GPT-5 Codex or gpt-6.3-astra serves a request through a third party, including a namespaced model ID
- **THEN** use o200k_base, while GPT-3.5 Turbo and original GPT-4 use cl100k_base even on a Codex route

#### Scenario: Unnumbered GPT aliases
- **WHEN** a relay selects openai/gpt-chat-latest, ~openai/gpt-astra-latest or openai/gpt-audio-mini
- **THEN** select o200k_base; notgpt-chat-latest on the same relay is not a match

#### Scenario: Azure configuration takes precedence
- **WHEN** an opaque Azure OpenAI model has an empty registered URL but a standard Azure OpenAI resource name supplies its endpoint
- **THEN** use o200k_base, unless an explicit effective URL overrides it with a shared or unrecognized host and no GPT route evidence

#### Scenario: Shared Azure route evidence
- **WHEN** the same opaque ID uses an official .ai.azure.com or .cognitiveservices.azure.com host with Pi's azure-openai-responses API versus Foundry openai-completions
- **THEN** the former qualifies by route and the latter needs an identifiable GPT model or deployment; a recognized GPT deployment mapped to that opaque ID on built-in Azure suffices even for Foundry, but a known non-GPT model is excluded on both

#### Scenario: Opaque deployment
- **WHEN** an unknown alias uses a registered Codex API, https://api.openai.com/v1, the official ChatGPT Codex backend, or https://team.openai.azure.com/openai/v1
- **THEN** use o200k_base even without GPT in the ID or provider name

#### Scenario: Shared clouds and excluded models
- **WHEN** a shared Azure AI or Bedrock endpoint without an OpenAI-specific route serves an opaque alias, Claude, Llama or DeepSeek, or an explicitly non-GPT model uses a Codex or Azure OpenAI route
- **THEN** do not load a GPT vocabulary for that request; on shared clouds an identifiable GPT route such as us.openai.gpt-oss-120b-1:0 does qualify for o200k_harmony ordinary-text counts (equivalent to o200k_base)

#### Scenario: Host boundaries and physical routes
- **WHEN** a virtual Codex selection routes to an unknown physical model using generic Responses at api.openai.com.example.org, an invalid URL, or a proxy merely mentioning api.openai.com in a path or query
- **THEN** it uses the general estimator without inheriting the selected endpoint; no endpoint or credential is persisted

### Requirement: Incremental GPT streams
Each GPT stream SHALL count ordinary text, including special-token spellings, independently for text, tool arguments and reasoning. Use the selected encoding directly without learned factors, even when calibration is disabled. No GPT sample SHALL train general ratios. Bound pathological input by independent consecutive 512 UTF-16 unit pieces, moving a cut before a split surrogate pair. Release stream state when the request ends or is replaced.

#### Scenario: Encoding load failure
- **WHEN** the matching encoding cannot be loaded
- **THEN** warn once per session without endpoint details, use general estimates at factor one for that request and skip its training without interrupting Pi

#### Scenario: Arbitrary cuts
- **WHEN** English, CJK, JSON, a literal <|endoftext|> and emoji arrive under different delta boundaries
- **THEN** each completed prefix has the same ordinary-text count for its encoding and piece boundaries, without adding per-delta counts or throwing

#### Scenario: Interleaved tools
- **WHEN** two open tool arguments receive deltas A, B, A in different content slots
- **THEN** count the two fragments of A as one stream without joining them to B, even across a correction

#### Scenario: Switching models
- **WHEN** a model with general calibration is served through a recognized GPT route and then a separate non-GPT model is used
- **THEN** the first uses the selected vocabulary with factor one and leaves ratios untouched; the second uses its own general estimates

### Requirement: Separate general calibration by content
For general estimates the system SHALL choose one visible class per request using the first 64 non-whitespace Unicode scalars of visible content, or all available at settlement. A tool opener or code-like prefix takes precedence over CJK, otherwise use prose. Before 64 scalars use the provisional class of the available prefix; freeze at 64. Apply the selected factor consistently to all visible estimates in a snapshot. Never keep the prefix on disk.

#### Scenario: Classification boundaries
- **WHEN** the first visible delta is a tool argument or the prefix contains triple backticks or at least three occurrences (including repeats) of characters from {}[];=
- **THEN** the class is code; otherwise at least one quarter Han, Kana or Hangul selects CJK and the remainder select prose

#### Scenario: Independent samples
- **WHEN** English prose trains a factor of 1.5 and an untrained Chinese paragraph and TypeScript function follow
- **THEN** each starts with its own factor of 1 once classified; neither changes the prose factor and a tool-first request uses the code class

#### Scenario: Prefix split across deltas
- **WHEN** the same 64 non-space characters are received singly or in one chunk followed by a different language
- **THEN** the frozen class and training target agree and later language changes do not reclassify the request
