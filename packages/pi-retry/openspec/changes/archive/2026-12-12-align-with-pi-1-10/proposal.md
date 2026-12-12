# Proposal

## Why

Pi 1.10.0 can report plan eligibility errors and ambiguous short waits that pi-retry 0.1.6 treats as reset times. Anthropic can also resend a rejected request without provider retries enabled, leaving pi-retry to mistake an earlier HTTP error for the final failure or turn off header hints for the session.

## What Changes

- Distinguish Google AI Ultra allowance exhaustion from model access restrictions and per-minute throttling. Ignore misleading short allowance hints, but honour genuine resets within the configured limit, including compound durations.
- Discard HTTP evidence from Anthropic thread and strict-tool fallback requests without affecting subsequent requests or ordinary Anthropic responses.
- Preserve custom patterns and existing wait limits. Add real-session regression coverage and update the package README when implementing.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `error-classification`: classify plan denials and resend failures using evidence attributable to the failure.
- `retry-hints`: qualify Ultra allowance resets and isolate Anthropic fallback windows.

## Impact

Only `@zeroclover/pi-retry`: its classifier and vocabulary, hint extraction, response capture and controller, package tests and documentation. No new dependencies, commands, settings, retry budgets or session entry fields.
