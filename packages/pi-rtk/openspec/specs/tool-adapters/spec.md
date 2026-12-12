# tool-adapters Specification

## Purpose
Defines which tools have their commands rewritten and how the command, shell, PTY, and working-directory inputs of each tool are found, so that Pi's bash, exec plugins, and user-configured tools are all covered without unsafe rewrites.

## Requirements

### Requirement: Built-in adapters
The extension SHALL rewrite the `command` field of `bash`, and the `cmd` field of `exec_command` using `shell`, `tty`, and `workdir` as that tool's shell, PTY, and working-directory fields. Tools without an adapter SHALL never be touched.

#### Scenario: Unknown tool
- **WHEN** a tool named `bg_run` is called with `command: "git status"` and no adapter exists for it
- **THEN** its input is unchanged and RTK is not run

#### Scenario: Input that does not match the adapter
- **WHEN** a tool named `exec_command` is called without a string `cmd` field
- **THEN** its input is unchanged and RTK is not run

### Requirement: Skip rules
A call SHALL NOT be sent to RTK when its command is missing, blank, or already starts with `rtk`; when its PTY field is `true`; when its shell field is `false`, another non-string value other than `true` (which, like an omitted field, means the tool's default shell), or names a shell other than bash, sh, zsh, dash, or ksh (compared by basename, case-insensitively, ignoring `.exe`); or, on Windows, when the adapter has a shell field and the call names no shell.

#### Scenario: PTY session
- **WHEN** `exec_command` is called with `cmd: "ssh host"` and `tty: true`
- **THEN** the command is not rewritten

#### Scenario: Non-POSIX shell
- **WHEN** `exec_command` is called with `shell: "pwsh"` or `shell: "C:\\Windows\\System32\\cmd.exe"`
- **THEN** the command is not rewritten

#### Scenario: Default shell on Windows
- **WHEN** on Windows `exec_command` is called without `shell`, where pi-unified-exec may fall back to PowerShell
- **THEN** the command is not rewritten

#### Scenario: POSIX shell path
- **WHEN** `exec_command` is called with `shell: "/bin/zsh"`
- **THEN** the command is sent to RTK

#### Scenario: Already an RTK command
- **WHEN** the command is `rtk git status`
- **THEN** RTK is not run

### Requirement: Working directory
RTK SHALL resolve nonblank relative paths against the session directory by default. Only the default `exec_command` adapter for unscoped `pi-unified-exec`, identified by exact npm source or unambiguous `node_modules` path in `sourceInfo`, SHALL use nonempty `workdir` literally relative to Pi's process directory. Absolute paths SHALL retain their target. The extension SHALL preserve directory inputs and skip missing directories without counting a failure.

#### Scenario: Relative workdir
- **WHEN** the process directory is `/launch`, the session directory is `/repo`, both contain `packages`, and unscoped `pi-unified-exec` receives `workdir: "packages"` with the default adapter
- **THEN** RTK runs in `/launch/packages` and the tool still receives `workdir: "packages"`

#### Scenario: Other registrations retain session-relative paths
- **WHEN** `@chensl/pi-unified-exec`, `pi-exec-command`, `@howaboua/pi-codex-conversion`, a similarly named package, an SDK tool or an unidentified source provides `exec_command` with the default adapter and `workdir: "packages"` in session `/repo`
- **THEN** RTK runs in `/repo/packages` even if Pi was launched elsewhere

#### Scenario: Default and absolute workdir
- **WHEN** the built-in `exec_command` adapter receives no `workdir`, an empty string or an absolute path to an existing directory
- **THEN** RTK runs in the session directory for the first two cases and in the absolute directory for the third

#### Scenario: Whitespace is part of the path
- **WHEN** unscoped `pi-unified-exec` receives a single space as `workdir` with the default adapter and no directory with that name exists under the process directory
- **THEN** the rewrite is skipped instead of using the session directory

#### Scenario: Configured adapters retain session-relative paths
- **WHEN** a configured tool or an explicit same-field adapter for unscoped `pi-unified-exec` receives `"packages"` in its directory field and the session directory is `/repo`
- **THEN** RTK runs in `/repo/packages` even if Pi was launched elsewhere

#### Scenario: No fallback to the session directory
- **WHEN** unscoped `pi-unified-exec` receives a relative directory that exists only under the session directory with the default adapter
- **THEN** RTK does not rewrite or deny the command, the tool receives the original input and the call counts as skipped, not failed

#### Scenario: Missing workdir
- **WHEN** the resolved working directory does not exist
- **THEN** the command is not rewritten and the failure count is unchanged

### Requirement: Configured adapters
At session start the extension SHALL read `<agent-dir>/pi-rtk.json`. Its `tools` object maps a tool name to an adapter (`commandField` required; `shellField`, `ttyField`, `cwdField` optional) that adds or replaces that tool's adapter, or to `false`, which removes it. Each problem SHALL produce one warning; an entry with an invalid field or an unknown key SHALL be ignored as a whole, leaving that tool at its built-in state. A missing file means the built-in adapters.

#### Scenario: Add a background-task tool
- **WHEN** the file contains `{"tools": {"bg_run": {"commandField": "command"}}}`
- **THEN** `bg_run` calls are rewritten in addition to the built-in tools

#### Scenario: Disable bash rewriting
- **WHEN** the file contains `{"tools": {"bash": false}}`
- **THEN** `bash` calls are never rewritten

#### Scenario: Invalid entry
- **WHEN** an entry lacks `commandField`
- **THEN** a warning names the entry and the other entries still apply

#### Scenario: Invalid optional field
- **WHEN** the entry `exec_command` sets `ttyField` to a number
- **THEN** the whole entry is ignored and the built-in `exec_command` adapter, PTY guard included, still applies

### Requirement: Built-in bash shell selection
For `bash` labelled `builtin` (including SDK base tool overrides), pi-rtk SHALL skip rewriting a nonempty `shellPath` unless its basename is bash, sh, zsh, dash or ksh, ignoring case and an optional `.exe`. This check supplements adapter rules, even for custom mappings. It SHALL NOT affect an absent or empty path, non-builtin registrations or other tools.

#### Scenario: Unsupported or unknown configured shell
- **WHEN** Pi's built-in `bash` receives `git status` with `shellPath` set to `/bin/fish` or an unknown wrapper name
- **THEN** the original command reaches the tool without an `rtk rewrite` invocation and counts as skipped, not failed

#### Scenario: Remapping the adapter does not change Pi's shell
- **WHEN** a user explicitly maps `bash` to `commandField: "command"` and Pi's built-in tool uses `/bin/fish`
- **THEN** the extension skips rewriting that call

#### Scenario: Supported or default built-in shell
- **WHEN** an otherwise eligible call uses Pi's built-in `bash` with no configured path, an empty path, `/bin/sh` or a path ending in `BASH.EXE`
- **THEN** the extension sends the command to RTK

#### Scenario: Independent shell choice
- **WHEN** Pi's `shellPath` is `/bin/fish` and an otherwise eligible `exec_command` or non-builtin replacement `bash` tool uses its own supported shell
- **THEN** the extension sends the command to RTK according to that tool's adapter
