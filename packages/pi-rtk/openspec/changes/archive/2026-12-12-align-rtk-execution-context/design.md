# Design

## Context

The current `tool-adapters` spec resolves all relative directories against `ctx.cwd`. That conflicts with `command-rewriting`'s execution-directory guarantee for pi-unified-exec 0.13.1. Its `runExecCommand` passes a nonempty `workdir` unchanged to Node's spawn, otherwise using the session cwd. With two different roots and a matching subdirectory in each, a Pi 1.10.0 session loaded with the real plugin returned the process-side directory from `pwd -P` while the RTK fixture logged the session-side one. A single space also reached spawn as a literal path while pi-rtk treated it as missing input.

Pi builds its core `bash` with the effective shell path. It does not expose that path as a tool argument. With `shellPath` pointing to a recording executable named `fish`, the same session handed it `rtk git status` for `git status`. No fish installation or assumption about fish syntax is needed to observe the unwanted substitution.

## Goals / Non-Goals

**Goals:** Match the execution directory without changing tool input. Route unsupported built-in shells through the existing skip path, preserving counts, fail-open handling and the separate availability probe.

**Non-Goals:** No new configuration, plugin discovery, shell probes, or changes to codemode, cancellation, retries, PTY behavior, or RTK output handling. No attempt to infer the interpreter behind a wrapper, shell prefix or third-party tool.

## Decisions

### Require both the default adapter and the unscoped package

In `src/adapters.ts`, distinguish the actual built-in `exec_command` adapter from configured mappings. `src/config.ts` already retains the built-in object for absent or rejected entries and creates a fresh object for every valid override. Compare with the built-in adapter by identity; matching the name or field values would silently change explicit replacements. Keep the public adapter keys unchanged.

Look up the current registration via `pi.getAllTools()` at call time. Match the exact `npm:pi-unified-exec` source, optionally versioned. For a file registration such as `-e`, check the package segment immediately after the last `node_modules` in `sourceInfo.path`. A scope, similar name, or enclosing dependency is not a match. SDK registrations and unidentified tools keep the session base. Do not scan the filesystem or infer a package from the tool's schema.

Only for that package with the default adapter, use a nonempty `workdir` verbatim for both the directory check and `execFile`'s cwd. Node resolves relative paths against the process just as it does for the plugin. This preserves whitespace and avoids collapsing path components before the OS sees them. Omitted and empty strings still select `ctx.cwd`. Never rewrite `workdir`, change the process directory, or retry under a different base. All other registrations use the existing session-relative `cwdField` branch.

### Check the shell used by Pi's core tool

Pi 1.10.0 exposes the merged settings including overrides through `pi.getSettings()`. Read `shellPath` at `session_start` for the current runtime, matching Pi's tool creation and refreshing on session replacement or reload. Keep only the value, not the context. Do not parse settings files, use the login shell or launch a shell to identify it.

For `bash` calls when a path is configured, check the registered tool's `sourceInfo.source` via `pi.getAllTools()` in the handler. Only Pi's `builtin` tool uses this guard, even if the user remapped its adapter. A host using `baseToolsOverride` also receives `builtin` provenance and cannot be distinguished. A non-builtin replacement tool can choose its own shell and must still follow its adapter. Check provenance at call time because tools can be re-registered. Pass the applicable path into target selection inside the existing error boundary. Apply the existing basename allowlist to the nonempty path, without trimming it into a supported name. Keep existing input guards additive. An unset or empty path selects Pi's platform default; do not invent an omitted `shellField` for core `bash` on Windows.

## Risks / Trade-offs

- A checkout without package metadata or an identifiable installation path retains session-relative resolution. Recommend absolute paths when a tool uses different rules.
- A basename is evidence of a shell name, not proof of compatibility. Unknown names lose compaction, and a replacement tool or wrapper can hide an incompatible shell. Describe the check precisely and recommend disabling the adapter when its execution context is unsuitable.
- Load stand-ins through Pi's package loader so the tests exercise real provenance. Compare the unscoped stand-in's child cwd with RTK logs and repeat with the installed plugin without making it a dependency.
