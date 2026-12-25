# Spec Delta

## MODIFIED Requirements

### Requirement: Calibration ratio per provider and model
With calibration enabled, settled non-bursts with positive finite output and raw estimate >50 SHALL train output ratios for serving and distinct response model under the provider. With positive reasoning, use visible usage / raw visible estimate. Without it, skip requests with any hidden block, else use output / raw total streamed. Clamp to [0.25,4]; use the first sample directly then EMA weight 0.3.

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

### Requirement: Calibrated live counts
Live counts and live TPS SHALL multiply raw visible and thinking estimates by the corresponding model ratios, defaulting to 1 when missing or disabled. For visible-only live speed following observed thinking without qualifying reasoning evidence, use factor 1 (including for prior visible intervals in the window) because any breakdown is unknown until settlement. This exception SHALL NOT change token totals. No marker SHALL distinguish estimates.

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
- **WHEN** a single summary chunk at its start boundary precedes text, with a stored output ratio of 4
- **THEN** provisional visible speed uses raw increments, not the ratio; positive reasoning breakdown at settlement permits visible usage instead
