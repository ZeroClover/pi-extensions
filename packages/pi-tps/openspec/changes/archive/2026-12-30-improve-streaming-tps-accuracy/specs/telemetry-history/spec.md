# Spec Delta

## ADDED Requirements

### Requirement: Streaming rate context
Live request snapshots and newly settled or aborted records SHALL carry `rateScope` (`visible` or `inclusive`, matching current timing) and `reasoningSummary: true` only when confirmed for the request. Live snapshots SHALL include finite `cumulativeTps` exactly when `liveTps` is present. Scope and summary evidence survive session replay; cumulative estimates SHALL NOT appear on settled records or working or idle snapshots.

#### Scenario: Hidden readout
- **WHEN** a subscriber requests status during qualifying visible delivery after an explicit summary with the footer hidden
- **THEN** it receives both rates, visible scope and summary evidence; settlement and the run retain scope and summary, not the provisional rates

#### Scenario: Initial and qualifying states
- **WHEN** a request starts with no evidence and then ordinary streamed thinking meets timing requirements
- **THEN** the waiting snapshot has visible scope and no rates; the qualifying snapshot has inclusive scope and both rates, with no summary marker

#### Scenario: Existing history
- **WHEN** a version-2 record lacks these optional fields
- **THEN** it contributes to branch totals and averages by the existing rules without guessing its scope or writing back metadata
