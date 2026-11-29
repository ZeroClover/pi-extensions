# Spec Delta

## ADDED Requirements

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
