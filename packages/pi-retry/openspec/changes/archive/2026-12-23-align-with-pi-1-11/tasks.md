# Tasks

## 1. Sign-ins that the user has to renew

- [x] 1.1 Add rows to `ROWS` in `test/classification.test.ts` (error-classification: Sign-ins that the user has to renew).
  - Stopped as `auth: Sign in to Radius again`: the Radius sentence after `OAuth auth derivation failed for radius: ` and after `OAuth refresh failed for radius: `.
  - Stopped as `auth: sign in again`: the expired Google AI Ultra sign-in, Meta's `OAuth refresh failed for meta: Meta session expired (status 401). Run \`/login meta\` to sign in again.`, and a Google Interactions 401 that ends with `Run /login to sign in again.`
  - Stopped as `auth: invalid_grant`: Radius, the bare `invalid_grant` of Google Vertex, and `OAuth refresh failed for xai: xAI OAuth token refresh failed (HTTP 400): invalid_grant: refresh token expired`.
  - Retried, as guards against a wider pattern: `OAuth refresh failed for radius: fetch failed` (`transport`), `OAuth refresh failed for radius: Radius OAuth token request failed: Service Unavailable` (`server_error`), and `503: {"error":"invalid_grant_service_unavailable"}` (`server_error`).

  Run `pnpm vitest run packages/pi-retry/test/classification.test.ts` on the unmodified `src/`. Verify that exactly the eight stopped rows fail: five are `giving up after 0 retries: unknown`, xAI is `invalid_request: HTTP 400`, and Meta and Google Interactions are `auth: HTTP 401`.
- [x] 1.2 Add `sign in (?:to \S+ )?again` and the isolated `invalid_grant` (`design.md`) to the `auth` group in `src/vocabulary.ts`, and name the sources in the group's comment. Verify that all rows of 1.1 pass and that `pnpm vitest run packages/pi-retry` passes.
- [x] 1.3 Add a sign-in that has to be renewed, with `Sign in to Radius again`, `Run /login to sign in again` and `invalid_grant` as examples, to the `auth` row of the README's category table. Verify the row against the spec delta.

## 2. Pi 1.11's retryable list

- [x] 2.1 Add rows for `schema_enforcement_failed` as Anthropic, Bedrock, OpenAI Completions and OpenRouter report it (error-classification: Provider vocabulary, "Output that never matched a strict schema, added in Pi 1.11"), expecting a retry as `server_error: schema_enforcement_failed`. Verify that they fail on the code of group 1: OpenRouter's as `server_error: Provider finish_reason: error`, the others as `unknown`.
- [x] 2.2 Add `schema_enforcement_failed` to `src/vocabulary.ts` as a `server_error` rule ahead of that category's other wording (`design.md`), with its source note, and let the comment above `ALLOWANCE` name Pi 1.11. Verify that 2.1 passes, and that `rg -n "Pi 1\.10" packages/pi-retry/src packages/pi-retry/README.md` finds nothing.
- [x] 2.3 Add `schema_enforcement_failed` to the `server_error` row of the README's category table. Verify the row against the spec delta.
- [x] 2.4 Check the coverage claim with a throwaway script in `_tmpwork/`: read the pattern arrays of the retryable, non-retryable and overflow lists from the installed `pi-ai` (`dist/utils/retry.js`, `dist/utils/overflow.js`; they are not exported), write one matching text for each entry, and send them through one session with `maxRetries: 0` and Pi's own retry and compaction off, as the scenario table does. Verify that no entry ends as `unknown`, and that every decision that differs from Pi's is among the differences the spec lists. Report the counts.

## 3. Integration

- [x] 3.1 Live check with `pnpm exec pi`, an empty `HOME` and `PI_CODING_AGENT_DIR`, `PI_OFFLINE=1` and a local HTTP server, without any real provider. Set `"retry": { "enabled": false }` in `settings.json`; otherwise Pi retries (b), (c) and (d) itself.
  - (a) A `models.json` provider with `oauth: "radius"` and one model entry, whose stored sign-in names another gateway: verify one attempt, no HTTP request, and the notice of the spec.
  - (b) The same provider with an expired sign-in and a token endpoint that answers `invalid_grant`, then one that drops the connection: verify one token request and a stop for the first, and a retry for the second.
  - (c) An `anthropic-messages` model with `compat.supportsStrictTools: true` and Pi's built-in tools, whose first reply ends with the stop reason `schema_enforcement_failed`: verify that the first request carries `strict: true` on a built-in tool and the second does not, and verify the notice and the session record.
  - (d) The built-in `openrouter` provider with its `baseUrl` on the local server, whose first reply ends with `finish_reason: "error"` and `native_finish_reason: "schema_enforcement_failed"`: verify the notice and the session record.

  Report what was observed.
- [x] 3.2 Record the release decision: `pnpm change --bump patch --summary "Stops at once when a provider needs you to sign in again, for example after a Google AI Ultra or gcloud sign-in expires or when a Radius sign-in belongs to another gateway, instead of retrying for about five minutes. Names Claude's schema_enforcement_failed in retry notices." @zeroclover/pi-retry`. Verify with `pnpm change status` that it plans a patch.
- [x] 3.3 Run `pnpm lint:fix`, then `pnpm check` from the repository root. Verify that it passes, and report the test count.

## Workflow follow-up

- Review the implementation, then archive the change from `packages/pi-retry/`.
- Commit as `fix(pi-retry): ...` and open a pull request. Merging and releasing need their own request.
