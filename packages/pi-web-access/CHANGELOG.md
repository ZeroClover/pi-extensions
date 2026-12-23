# @zeroclover/pi-web-access

## 0.1.4

### Patch Changes

- Reuses a Pi provider's key, headers and base URL even when Pi lists no chat model for it, such as a models.json provider with only decision or image models on Pi 1.11, or one whose catalog could not be loaded. /web-access now says why an entry is skipped when its provider is unknown, instead of showing it as ready.

## 0.1.3

### Patch Changes

- Reduce streaming, search, and routing overhead with linear-time SSE and page-pagination parsing, precompiled site rules, single-pass result processing, and consolidated internal modules.

## 0.1.2

### Patch Changes

- A call that arrives while a key command is still running now waits for that command with a full timeout, instead of ending it and prompting the password manager again.

## 0.1.1

### Patch Changes

- `web_search` treats null arguments as omitted. Before, `domains: null` searched for `site:null` and dropped every result, and `maxResults: null` failed.
- `web_search` rejects a null `query` instead of searching for the word "null".
- `web_search` and `web_fetch` no longer repeat their name in the system prompt.

## 0.1.0

### Minor Changes

- First release: `web_search` and `web_fetch` tools over Sub2API (alpha search, Codex, Claude and Grok groups), DeepSeek and Exa providers, with a priority chain and fallback, site rules (for example X to Grok, `.cn` to DeepSeek), a per-call provider override, and `/web-access` to inspect providers and credential status. Remove the third-party `pi-web-access` package before installing: it registers a `web_search` tool too, and Pi refuses duplicate tool names.
