# Proposal

## Why

Since Pi 1.6.1, more providers report the headers of failed HTTP attempts during an internal retry. A successful request can consequently report the time to an early rate-limit response in its `headersMs` field.

## What Changes

- Measure the time to the first successful HTTP response or reported protocol switch. Omit `headersMs` if the provider never reports either.
- Describe how Pi 1.7 exposes opaque reasoning metadata on OpenAI Completions, including GitHub Copilot.

## Capabilities

### Modified Capabilities

- `request-measurement` gains a requirement for the optional response-header timing in a request record.

## Impact

This affects request telemetry broadcast by pi-tps and saved in its run records. Consumers can continue reading the optional numeric `headersMs` field.
