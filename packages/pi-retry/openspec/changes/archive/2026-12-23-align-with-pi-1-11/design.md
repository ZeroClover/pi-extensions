# Design

## Context

See `proposal.md` for the motivation. What shapes the approach:

- Pi resolves a provider's sign-in before it sends the request. When that fails there is no HTTP response, no `after_provider_response` event and no diagnostic, so the error text is the only evidence.
- `src/vocabulary.ts` holds the patterns in precedence order, and the first match gives the category and the reason. Deterministic wording is tested before statuses and transient wording, and anything unmatched is `unknown`, which is retried.
- In Pi 1.11.0, four sources put a request to sign in again into a failed message: a Radius credential bound to another gateway (`providers/radius-config.ts`), an expired Google AI Ultra grant (`auth/oauth/google-ai-ultra.ts`), a Google Interactions 401 or a 403 for missing scopes (`api/google-interactions-errors.ts`), and an expired Meta session (`auth/oauth/meta.ts`). All of them need the user.
- Pi 1.11.0 added one entry to its retryable list, `schema_enforcement_failed`. Its non-retryable list and its overflow patterns did not change.

## Goals / Non-Goals

**Goals:** Stop on a sign-in that only the user can renew. Name every entry of Pi 1.11's lists. Keep the change inside the vocabulary tables.

**Non-Goals:**

- Other local credential failures, such as a `!command` key that exits with an error, `Provider is not configured`, or a GitHub Copilot refresh answered with 403, stay `unknown` and retried. A key command can fail for a moment, for example while a password manager is locked, and a retry then succeeds.
- Header hints of a provider that calls Pi's Anthropic adapter under an API name of its own. One in-request resend turns them off for the session, on Pi 1.10 as well, and it takes such a provider, strict tools and `cacheWarming: "off"` together. That is a separate change.

## Decisions

### Match the request to sign in, not the failed operation

The `auth` group gets `sign in (?:to \S+ )?again`. It covers all four sources and both of Pi's prefixes, `OAuth auth derivation failed for <id>: ` and `OAuth refresh failed for <id>: `.

- Matching the prefixes instead would also stop `OAuth refresh failed for radius: fetch failed`, where a retry is right.
- Matching Radius's full sentence would leave the Google AI Ultra case, the most frequent one, as it is.

### Treat `invalid_grant` as a sign-in to renew

OAuth uses this code for a refresh token that is invalid, expired or revoked (RFC 6749, section 5.2), and a retry sends the same token. It is not a race between two Pi processes: Pi refreshes under a lock on the credential file and checks the stored credential again once it holds the lock.

Two decisions change. Radius and Google Vertex are retried today and will stop. Vertex takes its credentials from gcloud, and its adapter passes on the bare code or, when a Workspace policy asks for a new sign-in, the token endpoint's JSON body, whose `error` is the same code. Anthropic, OpenAI, Codex, GitHub Copilot and xAI already stop, as `invalid_request`, and Pi rewrites the code for Google AI Ultra and Kimi.

The code is matched as a complete identifier, `(?<![a-z0-9_])invalid_grant(?![a-z0-9_])`, as `request_too_large` is, so that a longer code of a gateway keeps its own evidence.

### File `schema_enforcement_failed` under `server_error`

The request is valid and the reply is unusable, as with Gemini's `MALFORMED_RESPONSE`, which is `server_error` already. As transient wording it keeps its place in the precedence: a specific status or deterministic wording in the same text still decides first. The bare identifier is enough, because each adapter wraps it in its own sentence.

It is a rule of its own, ahead of the category's other wording. A reason names the first wording found, and OpenRouter reports the identifier inside wording of that category: `Provider finish_reason: error (native_finish_reason: schema_enforcement_failed)`.

A retry helps on Anthropic when the request carried tools that prefer strict schemas, as Pi's built-in tools do for models that support them: Pi marks the session, and since pi-retry continues in the same session, the next request sends those tools without `strict`. In every other case, a required strict tool, Bedrock or an OpenAI-compatible gateway, nothing changes between attempts and the same failure can come back; `maxRetries` bounds it.

## Risks / Trade-offs

- [A gateway uses "sign in again" for a passing problem] → The failure stops after one attempt. `patterns.retryable` restores the retry.
- [The texts come from Pi's sources and local servers, not from the real services] → The live check in `tasks.md` runs Pi's real adapters against a local endpoint, which shows the text Pi builds. Whether Anthropic sends the stop reason as documented stays unverified.
- [Pi rewords one of the four texts] → The failure falls back to `unknown` and is retried, as today. The next host upgrade checks Pi's texts again.
