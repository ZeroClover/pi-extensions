# Tasks

## 1. Match pi-unified-exec's working directory

- [x] 1.1 Through `startPi` and a package-local stand-in for unscoped `pi-unified-exec` in `test/rewrite.test.ts`, compare a child process's actual cwd with the fake RTK log for `workdir: "."` when session and process directories differ. Verify the old implementation fails and the tool still receives the literal field. Cite `tool-adapters: Working directory`.
- [x] 1.2 Extend the scenarios for absent, empty, absolute, whitespace-only and session-only paths. Verify missing targets leave input intact with no rewrite or failure, including via `/rtk`. Exercise both a custom tool and an explicit same-field `exec_command` override with a session-relative directory; show those assertions catch a deliberately global base change.
- [x] 1.3 In `src/adapters.ts`, distinguish the default exec adapter from explicit mappings by object identity. Keep existing configured adapter semantics and directory checks. Run `pnpm vitest run packages/pi-rtk` from the root and confirm both cwd and unchanged input assertions pass.
- [x] 1.4 Update the package README's directory rules and adapter table. Check the documented defaults against pi-unified-exec 0.13.1 and explain the session-relative behavior of explicit mappings.
- [x] 1.5 Restrict literal process-relative paths to the default adapter for unscoped `pi-unified-exec` identified by exact npm source or unambiguous `node_modules` path. Add real Pi regressions for scoped, similarly named, other, unknown and SDK registrations and an explicit override of the identified package. Verify the overbroad implementation fails, run package tests and document the source rule.

## 2. Respect Pi's built-in shell setting

- [x] 2.1 Add `startPi` scenarios citing `tool-adapters: Built-in bash shell selection` with `settings.shellPath` pointing to a temporary recording executable named `fish`. Verify the current code incorrectly passes a rewrite. Expect the original command, no rewrite invocation and a skip rather than failure, including with an explicit adapter for Pi's tool.
- [x] 2.2 Cover default and allowed shell names, including case and `.exe`, plus a replacement `bash` and an independent `exec_command` under an unsupported Pi shell setting. Confirm an overbroad guard breaks the positive cases; retain existing PTY and explicit shell checks.
- [x] 2.3 Read the effective setting at session start in `src/index.ts`, distinguish Pi's core tool by registered provenance, and route the guard through `src/controller.ts` and `src/adapters.ts`. Run `pnpm vitest run packages/pi-rtk` and confirm the rewrite log, tool results and counts pass for both groups.
- [x] 2.4 Correct the README overview, skip rules and replacement-tool guidance. Check that they describe observable shell names and PTY fields, explain when to disable an adapter and do not promise detection of hidden interpreters or attribute boolean shell inputs to pi-unified-exec.

## 3. Integration and release decision

- [x] 3.1 Repeat the live check in a fresh Pi session with pi-unified-exec, distinct process and session roots, and a recording RTK. Compare `pwd -P` with the rewrite log for a shared relative subdirectory and omitted workdir. Confirm that an unsupported built-in shell receives the original command while eligible exec calls still reach RTK.
- [x] 3.2 Record the two fixes in a patch intent via `pnpm change --bump patch --summary "Match pi-unified-exec's working directory and skip rewrites for unsupported Pi bash shell paths." @zeroclover/pi-rtk`. Verify the package and summary with `pnpm change status`.
- [x] 3.3 Run the coordinated root `pnpm check` and verify lint, types, scenarios and extension loading pass. Record the observed live and automated results for review.
