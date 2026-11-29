# Design

## Context

Pi renders a Google prompt block before the stream can produce a candidate. A candidate with a finish reason follows a second path that reports `Provider stopped with: <reason>`. Other adapters can emit that same prefix. Pi 1.6.1 also narrowed its overflow matcher and began delivering failed HTTP responses from additional adapters.

## Goals / Non-Goals

Retry transient failures and report their causes. Stop plain retries on explicitly blocked Google requests and responses. Retain the package's existing categories and retry controls.

## Decisions

1. Match Google-specific failures on the assistant message's adapter (`google-generative-ai` or `google-vertex`) and the adapter's error text. A `Google prompt blocked:` or `Google Vertex prompt blocked:` prefix is sufficient because Pi only emits it for explicit prompt feedback. For candidate stops use the entire rendered reason and the policy and request meanings in the Google SDK shipped with Pi. `PUP_LIMITED_DISABLED` indicates account restrictions and `MISSING_THOUGHT_SIGNATURE` indicates an invalid request. `OTHER`, `IMAGE_OTHER` and `MALFORMED_RESPONSE` on a candidate still permit retrying.
2. Match an isolated `request_too_large` in the combined error and diagnostic text using the same identifier boundaries as Pi. Pi's own overflow detector sees the assistant error text, so the extension must still handle the code when only a diagnostic carries it.
3. Add the phrases from Pi's retry list to the existing ordered vocabulary. Throttling and admission limits suppress a spurious context overflow. Incomplete or reset responses are transport failures. Empty responses, explicit server finish errors and requests to repeat later are server failures. Specific HTTP statuses and deterministic wording retain their precedence.
4. Document the response callback at the adapter boundary. When the capture gate is open, Anthropic, OpenAI Completions, OpenAI Responses and Azure Responses now expose HTTP error headers directly. The Google adapters report status with an empty header map. Provider retries and cache warming continue to affect attribution. Pi 1.7 registers SIGHUP on Windows and the interactive host also handles Ctrl+Break.

## Risks / Trade-offs

Provider error descriptions may contain arbitrary words. Requiring the Google API and an adapter-generated block or complete stop message prevents an unrelated adapter's text or a loose occurrence of a finish reason from disabling retries. Status precedence and the allowed override patterns stay observable in end-to-end sessions.
