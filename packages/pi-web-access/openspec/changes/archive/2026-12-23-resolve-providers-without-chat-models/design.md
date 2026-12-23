# Design

## Context

See `proposal.md` for the motivation. `src/credentials.ts` looks a provider up with `registry.find()` and `registry.getAll()`. In Pi 1.11 both return chat models only; decision and image models moved to `getModelsOfType()`. The model found there serves three purposes today:

- it proves that the provider exists;
- it is the argument of `getApiKeyAndHeaders(model)` and `hasConfiguredAuth(model)`;
- it supplies the base URL when nothing else does.

Pi 1.11 offers each of these by provider id: `getProvider(id)`, `getProviderAuth(id)`, which `docs/extensions.md` describes as working "without requiring a loaded model", and `getProviderAuthStatus(id)`.

## Goals / Non-Goals

**Goals:** Make a provider usable whenever Pi can give a key and an endpoint for it. Send exactly the same requests as today for a provider that has a chat model. Give one reason, in the status and in the calls, when Pi does not know the provider or nothing gives an endpoint, except where a chat model's credentials may still supply one.

**Non-Goals:**

- The two setups that `proposal.md` lists as not restored: headers of a decision or image entry, and a configured provider that authenticates through `headers` alone, for which `getProviderAuth(id)` returns nothing. `getApiKeyAndHeaders()` would resolve both, but it is typed for chat models, and Pi's types keep the kinds apart (`type: "classifier"` is not assignable to `type?: "chat"`). Passing a decision model off as a chat model would be a cast in disguise.
- A hint in `/web-access` that `models.json` has an error, although Pi 1.11 drops a whole provider, or the whole file, over one wrong entry. Pi shows the exact error at startup, after `/reload` and in `/model`.

## Decisions

### Look the provider up by id

`getProvider(id)` decides whether the provider exists. This also covers a provider whose catalog is empty, which no model-based lookup can.

Alternative: extend the lookup to decision and image models. It covers only what worked on Pi 1.10, and it still needs `getProviderAuth(id)`, for the reason given under Non-Goals.

### Keep a chat model as the first source

When the provider has a chat model, the configured one or else its first, credentials still come from `getApiKeyAndHeaders(model)`. Headers and base URLs can be set per model, and `modelOverrides` apply to models, so provider-level resolution alone would change requests that work today.

Without a chat model, `getProviderAuth(id)` supplies the key and headers. It rejects where `getApiKeyAndHeaders()` returns an error. The rejection is turned into the same error result before the attempt races it against its abort signal. That way a wrong key is a skip with `no credentials: <reason>`, while a timeout or a cancellation stays one ("Timeouts and cancellation" in `provider-routing`).

The base URL is the first of: the entry's `baseUrl`, the type's default, the one that Pi's credentials give, and the one that Pi's catalog gives. An empty one from the credentials counts as none, as in Pi's own requests. What the catalog gives depends on whether there is a chat model, not on whether its base URL is set:

- With a chat model it is that model's, as today, and nothing else. Azure's chat models have an empty one, so a call is skipped as `no base URL` when the credentials give none either. It never goes to another model's endpoint.
- Without a chat model it is that of the first decision model, otherwise of the first image model, otherwise the provider's own. Pi fills the provider's base URL into every such model that sets none, so a model's base URL is always the effective one, and an entry with its own keeps priority over the provider's, as on Pi 1.10.

Decision models come before image models whatever the order in `models.json`, which is simple to state and to configure for. Pi 1.10 chose differently; see Risks.

### Check provider and endpoint before the key, once for status and calls

One check answers why an entry cannot be used whatever its key is: Pi does not know the provider it needs, or nothing gives an endpoint. `resolve()` and `status()` both start with it. They therefore agree on these reasons, and the entry's key command does not run, and no password manager prompts, for a call that has nowhere to go.

The check passes an entry that uses Pi's credentials for a provider with a chat model, even when no base URL is known: Pi lets credentials supply it, and such a provider works today. Its status stays what it is today, and only the call finds out that there is no endpoint. Without a chat model the check does not wait for the credentials, so a provider for which they alone know the base URL is skipped as `no base URL`. Today it is not found.

### Take the credential status from the same lookup

With a chat model the status stays `hasConfiguredAuth(model)`. Without one it is `getProviderAuthStatus(id).configured`. The second is not used for both, because it also counts a `models.json` key that Pi dropped together with a rejected entry: `xai` with such a block and no other key would show `ready` although Pi has no key for it.

## Risks / Trade-offs

- [The same false `ready` remains for a provider without a chat model whose `models.json` block Pi dropped, when that block held its only key] → This needs a provider that exists without the block: Pi's own `typesafe`, the only built-in without a chat model, or one that an extension registers. A provider that only `models.json` declares disappears with its block and is reported as not found. The call says `no credentials`, and Pi reports the error at startup.
- [A key command in `models.json` can outlast the entry's `timeoutMs`] → Pi runs such a command synchronously and blocks its own process for up to ten seconds, so the attempt ends only after the command. That is already so for a provider with a chat model. A key command in `pi-web-access.json` does not block.
- [A provider that used to be skipped as not found is now contacted, and its credentials may be wrong] → The attempt fails with the gateway's own reason, and the next provider of the chain is tried, as for any other provider.
- [A provider without a chat model declares decision and image models with different base URLs] → The first decision model's is used, even where Pi 1.10 took another entry: the one whose id was the configured `model`, otherwise the first of any type. `baseUrl` on the entry settles it.
- [Verified against local servers only] → The requests to a provider with a chat model do not change, and the existing scenarios cover them.
