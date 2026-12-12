# Proposal

## Why

When Pi's session directory differs from the process directory, pi-rtk can consult RTK in a different project from the one where pi-unified-exec runs a command. Pi's built-in `bash` can also pass a rewritten command to an unsupported executable selected through `shellPath`. Both issues predate the Pi 1.10.0 upgrade.

## What Changes

- Match the unscoped `pi-unified-exec` package's working directory only when Pi identifies it as the provider of `exec_command` and the default adapter is in use. Use the session directory for an absent or empty `workdir` and the process directory as the base for relative paths. Never change the tool's directory input.
- Preserve session-relative paths for all other registrations, including scoped packages and unknown sources, and for every configured adapter, including explicit replacements of `exec_command`.
- Skip rewriting Pi's built-in `bash` when its configured shell name is outside the existing allowlist. Do not infer other tools' shells from Pi settings.
- Add end-to-end regressions and document the limits of shell detection and the directory assumptions for compatible plugins.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `tool-adapters`: Correct the working-directory rule for the default exec adapter and extend the skip rules to Pi's configured built-in shell.

## Impact

Changes are local to pi-rtk's adapter selection, tool-call handling, package tests and README. The existing `command-rewriting` guarantee to use the call's working directory stands. No new settings, dependencies, changes to Pi or pi-unified-exec, or changes to RTK's exit-code contract.
