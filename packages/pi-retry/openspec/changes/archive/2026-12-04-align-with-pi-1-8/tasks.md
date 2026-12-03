# Tasks

## 1. Failure categories

- [x] 1.1 Extend the real-session classification cases for the upstream SSE stream failure and the native Gemini and Vertex malformed-response stops. Observe their expected categories fail against 0.1.4 with `pnpm vitest run packages/pi-retry/test/classification.test.ts`.
- [x] 1.2 Update the transient vocabulary and the README category examples. Run the same tests and replay both errors through Pi 1.8's CLI with built-in retry disabled and one plugin retry. Verify two provider requests per failure, the matched wording and the category in the retry record.

## 2. Host behavior

- [x] 2.1 Document terminal loss during a wait in the README. Check the five-second deadline and exit code against Pi 1.8's interactive terminal-loss handler and verify the ordinary shutdown description against the session disposal order.
- [x] 2.2 Verify the current-version claims in the delta specs against Pi 1.8's retry, overflow, response-header and shutdown implementations. Keep historical introductions labelled with their original versions. Confirm the adapter header behavior with the existing header scenarios and error-response replay.

## 3. Integration

- [x] 3.1 Record a patch intent for `@zeroclover/pi-retry` with `pnpm change` and check the package and summary in `pnpm change status`.
- [x] 3.2 Run `pnpm check` from the repository root and confirm that Pi loads the plugin and the suite passes.

## Workflow follow-up

- Archive the change and verify the resulting package specs after implementation and review.
