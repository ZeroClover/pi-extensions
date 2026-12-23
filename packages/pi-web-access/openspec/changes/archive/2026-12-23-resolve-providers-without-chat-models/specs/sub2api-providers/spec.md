# Spec Delta

## MODIFIED Requirements

### Requirement: Sub2API credentials and endpoints come from Pi's provider
A Sub2API provider entry SHALL name a Pi provider (`provider`) and a model id (`model`). Requests SHALL use the API key, extra headers and base URL that Pi resolves for that provider, whether or not Pi lists a chat model for it. The entry's own `apiKey` SHALL replace the key and the headers, and its `baseUrl` the base URL. The endpoint SHALL be `<base>/alpha/search` or `<base>/responses` for the Codex and Grok groups, and `<root>/v1/messages` for the Claude group.

#### Scenario: Codex group registered by the Sub2API provider extension
- **WHEN** `provider` is a Pi provider whose models have base URL `https://gateway.example/v1`
- **THEN** `sub2api-search` posts to `https://gateway.example/v1/alpha/search` and `sub2api-codex` to `https://gateway.example/v1/responses`, both with that provider's key and extra headers

#### Scenario: Pi provider without a chat model
- **WHEN** Pi knows the provider but lists no chat model for it, because all of its models are decision or image models or because it has no models
- **THEN** requests carry the provider's key and extra headers, and go to the base URL of its first decision model, otherwise of its first image model, or to the provider's own when it has no models

#### Scenario: Pi provider missing
- **WHEN** `provider` names a provider that Pi does not know, and the entry lacks its own `apiKey` or `baseUrl`
- **THEN** the provider is skipped with the reason that the Pi provider was not found
- **AND** an entry that has both needs nothing from Pi, and its requests are sent
