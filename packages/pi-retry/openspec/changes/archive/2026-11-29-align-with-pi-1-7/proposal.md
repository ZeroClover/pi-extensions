# Proposal

## Why

Pi 1.6.1 changed how providers report blocked Google prompts, oversized requests, stream failures and HTTP errors. Under Pi 1.7.0 a Google safety block sends the same prompt again, while an HTTP 503 carrying `plugin_request_too_large` stops retries. Several transient failures reach users as `unknown`.

## What Changes

- Stop retrying explicit Google prompt blocks, policy stops, account restrictions and requests missing a required thought signature. Distinguish these failures by the adapter and Pi's rendered message.
- Recognise `request_too_large` as a complete error code in provider text and diagnostics.
- Classify Pi's new throttle, overload, incomplete-stream and server-error wording. Preserve the package's existing status, hint and user-pattern precedence.
- Document which native adapters deliver error headers and how termination signals affect an active wait on Pi 1.7.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `error-classification` covers Google blocks, complete error codes and Pi 1.7's retry vocabulary.
- `retry-hints` describes the HTTP error responses available to the capture gate.
- `retry-scheduling` and `retry-controls` describe shutdown on the target Pi release.

## Impact

The runtime changes are in the classifier and its vocabulary. User-visible decisions, notices and retry records change. The settings and command interfaces are preserved. Verification uses Pi sessions and native adapters backed by a local HTTP endpoint.
