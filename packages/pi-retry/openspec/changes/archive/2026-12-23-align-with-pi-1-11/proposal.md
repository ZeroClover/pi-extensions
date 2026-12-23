# Proposal

## Why

Pi 1.11 can fail a request in two new ways, and pi-retry files both under `unknown`. A Radius sign-in issued by another gateway can only be fixed by signing in again, yet pi-retry spends its whole budget on it; on Pi 1.10 the gateway's 401 stopped it at once. `schema_enforcement_failed` is retried, which is right, but as `no known pattern`, although the spec promises that pi-retry recognises every pattern of Pi's lists.

Observed on Pi 1.11.0 with pi-retry 0.1.8 and its default settings:

| Failure | Today | With this change |
|---|---|---|
| Radius sign-in from another gateway | 11 attempts in about 310 s, `unknown: no known pattern` | 1 attempt, `not retrying: auth: Sign in to Radius again` |
| Google AI Ultra sign-in expired, which Google does every seven days | retried the same way, also on Pi 1.10 | 1 attempt, `not retrying: auth: sign in again` |
| Radius sign-in revoked or expired, or Google Vertex with expired gcloud credentials | retried the same way, also on Pi 1.10 | 1 attempt, `not retrying: auth: invalid_grant` |
| Claude output that never matched a strict schema | retried as `unknown: no known pattern` | retried as `server_error: schema_enforcement_failed` |

Only the first and the last row are new in Pi 1.11. The other two fail the same way on Pi 1.10 and need the same rule; on the Google AI Ultra plan the failure returns every week.

## What Changes

- A failure that asks the user to sign in again, or that carries the complete OAuth error code `invalid_grant`, is `auth` and stops at once. A sign-in refresh that fails for another reason, such as the network or a 5xx, keeps its category and is still retried.
- `schema_enforcement_failed` is `server_error`. It is still retried, and the notice and the session record name it, whether Anthropic, Bedrock or an OpenAI-compatible gateway reports it.
- The spec statements about Pi's retryable and non-retryable lists name Pi 1.11.

Not changed: the retry budget, backoff, header hints, settings and session entries. `patterns.retryable` can still force a retry of any of these.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `error-classification`: a new requirement for sign-ins that the user has to renew; "Provider vocabulary" covers Pi 1.11's lists.

## Impact

- `src/vocabulary.ts`: one entry in the `auth` group, a `server_error` rule for `schema_enforcement_failed`, and their source notes.
- `test/classification.test.ts`, and the `auth` and `server_error` rows of the README's category table.
- Reasons change where the decision does not: a Google Interactions or Meta 401 or 403 that says `sign in again` gives that wording instead of `HTTP 401`, and an `invalid_grant` from Anthropic, OpenAI, Codex, GitHub Copilot or xAI is `auth` instead of `invalid_request`.
- Release: patch for `@zeroclover/pi-retry`.
