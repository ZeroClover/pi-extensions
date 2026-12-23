# Spec Delta

## MODIFIED Requirements

### Requirement: Credential sources
A provider's key SHALL come from `apiKey` when present, otherwise from the Pi provider named by `provider` through Pi's model registry. The extension SHALL never read another extension's configuration files to obtain credentials.

#### Scenario: Pi provider credentials
- **WHEN** a Sub2API provider entry names `provider: "zero-aicoding-codex"`
- **THEN** requests use the API key, extra headers and base URL that Pi resolves for that provider, through its chat model when it has one

#### Scenario: Explicit key wins
- **WHEN** an entry has both `apiKey` and `provider`
- **THEN** requests use the key from `apiKey`

### Requirement: Inspection command
The extension SHALL register `/web-access`, which prints every configured provider with its type, capabilities and credential status (`ready`, `not resolved yet`, or `failed: <reason>`), the effective `search` and `fetch` chains, and the rules with their patterns and chains, without printing any key or token.

#### Scenario: Status while idle
- **WHEN** the user runs `/web-access` before any tool call
- **THEN** the output lists the providers, shows `not resolved yet` for an entry whose own `apiKey` is a command and that has an endpoint, and contains no key material

#### Scenario: No configuration
- **WHEN** the user runs `/web-access` and no file exists
- **THEN** the output names the expected file path and says no provider is configured

#### Scenario: Provider that Pi does not know
- **WHEN** a `sub2api-*` entry names a provider that Pi does not know, and lacks its own `apiKey` or `baseUrl`
- **THEN** its status is `failed: Pi provider "<name>" not found`, its calls are skipped with the same reason, and neither runs the entry's key command

#### Scenario: Provider without a base URL
- **WHEN** Pi knows the provider of a `sub2api-*` entry but has neither a chat model nor a base URL for it, and the entry has no `baseUrl`
- **THEN** its status is `failed: no base URL`, its calls are skipped with the same reason, and neither runs the entry's key command
