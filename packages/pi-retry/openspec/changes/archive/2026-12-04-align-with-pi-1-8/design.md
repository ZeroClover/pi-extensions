# Design

## Context

The classifier resolves deterministic evidence and specific HTTP statuses before checking transient wording. Its matched substring becomes the reason shown in notices and persisted in retry records.

## Goals / Non-Goals

Keep the two new categories at the existing transient-wording priority. The terminal-loss deadline belongs to Pi's interactive shutdown path.

## Decisions

- Extend the existing transport vocabulary with Pi 1.8's case-insensitive upstream SSE stream failure pattern. Matching the stream wording keeps the generic gateway code `upstream_error` available for other causes.
- Match the provider stop wording `Provider stopped with: MALFORMED_RESPONSE` in the transient server-error group. A bare `MALFORMED_RESPONSE` can also occur in unrelated diagnostics. Preserve the existing handling for Google's policy stops and OpenRouter's `returned an empty response` wording.
- Document the five-second deadline from Pi's lost-terminal handler. In an ordinary shutdown the host awaits settlement. If terminal loss cuts settlement short, pi-retry can exit before it writes the attempt.

## Risks / Trade-offs

A gateway can supply both a specific HTTP status and transient wording. Exercise the two new cases without a competing status so the tests observe each new word match. Keep existing scenarios for priority and stop reasons in the same verification run.
