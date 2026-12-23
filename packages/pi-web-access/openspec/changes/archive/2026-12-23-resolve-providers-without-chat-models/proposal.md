# Proposal

## Why

pi-web-access finds a Pi provider only through its chat models. Since Pi 1.11, `models.json` entries of type `classifier` or `image` are no longer chat models, so a provider that has only such entries, and worked on Pi 1.10, is now skipped as not found, although Pi holds its key, headers and base URL. A provider whose model list is empty has always been skipped for the same reason, for example while the extension that registers a gateway cannot load its catalog.

Observed with pi-web-access 0.1.3 through real Pi sessions against a local gateway:

| Pi provider the entry names | Pi 1.10 | Pi 1.11 | Pi 1.11 with this change |
|---|---|---|---|
| Only `classifier` or `image` models | search works | skipped, `Pi provider "x" not found` | search works |
| No models: an empty or failed catalog, or a `models.json` provider without `models` | skipped, `Pi provider "x" not found` | the same | search works |
| No models and no base URL | skipped, `Pi provider "x" not found` | the same | skipped, `no base URL` |
| Unknown to Pi, and the entry has its own `apiKey` but no `baseUrl` | skipped, but `/web-access` shows `ready`, or `not resolved yet` for a key command, which the call runs in vain | the same | skipped, and `/web-access` shows why |

## What Changes

- An entry reuses the key, extra headers and base URL of the Pi provider it names, whether or not Pi lists a chat model for that provider. With a chat model, requests are exactly what they are today. Without one, they go to the base URL of its first decision model, otherwise of its first image model, or to the provider's own when it has no models.
- `Pi provider "x" not found` now means that Pi does not know the provider. A known provider with neither a model nor a base URL is skipped as `no base URL`.
- In both cases `/web-access` shows the reason that the calls give, and the entry's key command is not run.

Two narrow setups that worked on Pi 1.10 are not restored, because Pi's extension API gives out what they need for chat models only:

- Headers set on a `classifier` or `image` entry itself are not sent. Headers set on the provider are.
- A provider without a chat model that is configured with `headers` but no key, in `models.json` or by an extension through `registerProvider(name, config)`, is skipped as `no credentials`. One that an extension registers as a provider object, with credentials that consist of headers alone, works.

The first is solved by moving the headers to the provider, the second by giving the provider a placeholder `apiKey`. Requests then carry the placeholder as their key, except in a header that `headers` sets itself.

Not changed: the configuration format, routing and fallback, and key expressions.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `sub2api-providers`: "Sub2API credentials and endpoints come from Pi's provider" no longer depends on a chat model, and says what an entry's own `apiKey` and `baseUrl` replace.
- `web-access-configuration`: "Credential sources" follows, and "Inspection command" covers an entry whose provider is unknown or has no base URL.

## Impact

- `src/credentials.ts`: provider lookup, endpoint check, credential resolution and status. `src/config.ts`: passes the type's default endpoint to the status.
- `test/credentials.test.ts`: two new end-to-end scenarios, one of them with an extension fixture that registers a gateway without models.
- `README.md`: the "Endpoints" paragraph and the `provider` row.
- Release: patch for `@zeroclover/pi-web-access`.
