import { basename, isAbsolute, normalize, resolve, sep } from "node:path";
import type { SourceInfo } from "@earendil-works/pi-coding-agent";

/** Where a shell-running tool keeps its command and the inputs that decide whether RTK may rewrite it. */
export interface ToolAdapter {
	/** Input field holding the shell command string. */
	commandField: string;
	/** Input field naming the shell binary, or `false` for no shell; other than a POSIX shell is never rewritten. */
	shellField?: string;
	/** Boolean input field requesting a PTY; interactive sessions are never rewritten. */
	ttyField?: string;
	/** Input field holding the working directory. Configured adapters resolve it against the session cwd. */
	cwdField?: string;
}

/**
 * Pi's built-in `bash` tool and pi-unified-exec's `exec_command`. Tools whose input does not match
 * an adapter (for example another extension's `exec_command` with different fields) are left alone.
 */
export const BUILTIN_ADAPTERS: Readonly<Record<"bash" | "exec_command", ToolAdapter>> = {
	bash: { commandField: "command" },
	exec_command: { commandField: "cmd", shellField: "shell", ttyField: "tty", cwdField: "workdir" },
};

/** Shells whose `-c` syntax RTK's rewrites are written for. */
const POSIX_SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);

type SkipReason = "no-command" | "already-rtk" | "non-posix-shell" | "tty";

type Target = { kind: "target"; command: string; cwd: string } | { kind: "skip"; reason: SkipReason };

export interface ExecutionContext {
	sessionCwd: string;
	builtinShellPath: string | undefined;
	sourceInfo: SourceInfo | undefined;
}

function isUnifiedExec(info: SourceInfo | undefined): boolean {
	if (!info || info.source === "sdk") return false;
	if (info.source.startsWith("npm:")) {
		// Registry versions, ranges and tags only. An alias or local archive can install a different package.
		const source = info.source.trimEnd();
		if (/\.(?:tgz|tar|tar\.gz)$/i.test(source)) return false;
		return /^npm:pi-unified-exec(?:@[\w~^*<>=-][\w.*+~^<>=| -]*)?$/.test(source);
	}
	// Pi labels a package loaded by file path (-e) as "cli". Only the innermost package owns the file.
	const parts = normalize(info.path).split(sep);
	const modules = parts.lastIndexOf("node_modules");
	return modules !== -1 && parts[modules + 1] === "pi-unified-exec";
}

function shellName(shell: string): string {
	return basename(shell)
		.replace(/\.exe$/i, "")
		.toLowerCase();
}

/** Decides from a tool call's input whether its command may go through `rtk rewrite`, and in which directory. */
export function resolveTarget(
	adapter: ToolAdapter,
	input: Record<string, unknown>,
	{ sessionCwd, builtinShellPath, sourceInfo }: ExecutionContext,
): Target {
	const command = input[adapter.commandField];
	if (typeof command !== "string" || command.trim() === "") return { kind: "skip", reason: "no-command" };
	if (/^\s*rtk(\s|$)/.test(command)) return { kind: "skip", reason: "already-rtk" };
	if (adapter.ttyField !== undefined && input[adapter.ttyField] === true) return { kind: "skip", reason: "tty" };
	if (builtinShellPath && !POSIX_SHELLS.has(shellName(builtinShellPath))) {
		return { kind: "skip", reason: "non-posix-shell" };
	}
	if (adapter.shellField !== undefined) {
		const shell = input[adapter.shellField];
		// `shell: false` means the tool runs the command without a shell, where RTK's rewrites do not parse.
		if (shell === false) return { kind: "skip", reason: "non-posix-shell" };
		// `true` asks for the tool's default shell, like an omitted field; any other non-string value is unknown.
		if (shell !== undefined && shell !== true && typeof shell !== "string")
			return { kind: "skip", reason: "non-posix-shell" };
		if (typeof shell === "string" && shell.trim() !== "") {
			if (!POSIX_SHELLS.has(shellName(shell.trim()))) return { kind: "skip", reason: "non-posix-shell" };
		} else if (process.platform === "win32") {
			// Exec tools choose their own default shell on Windows, which can be PowerShell (pi-unified-exec without Git Bash).
			return { kind: "skip", reason: "non-posix-shell" };
		}
	}
	let cwd = sessionCwd;
	if (adapter.cwdField !== undefined) {
		const dir = input[adapter.cwdField];
		if (typeof dir === "string" && dir !== "") {
			// pi-unified-exec passes nonempty paths straight to spawn. Even a same-field override is user-configured.
			if (adapter === BUILTIN_ADAPTERS.exec_command && isUnifiedExec(sourceInfo)) cwd = dir;
			else if (dir.trim() !== "") cwd = isAbsolute(dir) ? dir : resolve(sessionCwd, dir);
		}
	}
	return { kind: "target", command, cwd };
}
