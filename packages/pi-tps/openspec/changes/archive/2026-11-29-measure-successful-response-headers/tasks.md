# Tasks

## 1. Response-header telemetry

- [x] 1.1 Exercise successful, retried, upgraded and unreported response headers in a Pi session. Confirm the error-only case exposes the bug, then verify the fix passes the scenarios.
- [x] 1.2 Document the `headersMs` timing and Pi 1.7 OpenAI Completions thinking behavior. Verify both with the Pi CLI against an endpoint that rate-limits once and then streams opaque reasoning and text.

## 2. Integration

- [x] 2.1 Run `pnpm check` on the Pi 1.7 host and confirm the workspace passes.
