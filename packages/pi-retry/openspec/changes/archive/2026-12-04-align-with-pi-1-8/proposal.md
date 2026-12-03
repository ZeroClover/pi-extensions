# Proposal

## Why

Pi 1.8 recognises two transient failures that pi-retry 0.1.4 reports as `unknown`. In a Pi CLI replay, each triggered a retry, but neither the notification nor the session record explained which failure occurred.

## What Changes

- Classify an upstream SSE stream failure as `transport` and Google's `Provider stopped with: MALFORMED_RESPONSE` as `server_error`. Name the matched evidence in retry notices and records.
- Document the five-second cleanup deadline when the interactive terminal disappears during a wait. Refresh the Pi version references for verified host behavior.

## Capabilities

### New Capabilities

### Modified Capabilities

- `error-classification` covers the two transient errors recognised by Pi 1.8.
- `retry-scheduling` describes the effect of terminal loss on a pending retry.
- `retry-controls` describes when cancellation notifications can be delivered during shutdown.
- `retry-hints` records the target version for verified error-response header behavior.

## Impact

The change affects pi-retry's vocabulary, classification scenarios, README and package specs. Its release impact is a patch because users and session readers receive more specific reasons for existing retry decisions.
