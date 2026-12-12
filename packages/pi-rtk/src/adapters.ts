import { readFile } from "node:fs/promises";
import { basename, isAbsolute, normalize, resolve, sep } from "node:path";
import type { SourceInfo } from "@earendil-works/pi-coding-agent";

/** Where a shell-running tool keeps its command and the inputs that decide whether RTK may rewrite it. */
export interface ToolAdapter {
	commandField: string;
	shellField?: string;
	ttyField?: string;
	cwdField?: string;
}

export interface ToolSource {
	name: string;
	sourceInfo: SourceInfo;
}

export interface Target {
	command: string;
	trimmed: string;
	cwd: string;
}

/**
 * Pi's built-in `bash` tool and pi-unified-exec's `exec_command`. Tools whose input does not match
 * an adapter (for example another extension's `exec_command` with different fields) are left alone.
 */
const BUILTIN_ADAPTERS: Readonly<Record<"bash" | "exec_command", ToolAdapter>> = {
	bash: { commandField: "command" },
	exec_command: { commandField: "cmd", shellField: "shell", ttyField: "tty", cwdField: "workdir" },
};

const RTK_PREFIX_RE = /^rtk(?:\s|$)/;
/** Shells whose `-c` syntax RTK's rewrites are written for. */
const POSIX_SHELL_RE = /^(?:bash|sh|zsh|dash|ksh)(?:\.exe)?$/i;
const NPM_ARCHIVE_RE = /\.(?:tgz|tar|tar\.gz)$/i;
const NPM_UNIFIED_EXEC_RE = /^npm:pi-unified-exec(?:@[\w~^*<>=-][\w.*+~^<>=| -]*)?$/;

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function isPosixShell(shell: string): boolean {
	return POSIX_SHELL_RE.test(basename(shell));
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAdapterKey(key: string): key is keyof ToolAdapter {
	return key === "commandField" || key === "shellField" || key === "ttyField" || key === "cwdField";
}

function sourceInfoFor(tools: readonly ToolSource[], name: string): SourceInfo | undefined {
	for (const tool of tools) if (tool.name === name) return tool.sourceInfo;
	return undefined;
}

function isUnifiedExec(info: SourceInfo | undefined): boolean {
	if (!info || info.source === "sdk") return false;
	if (info.source.startsWith("npm:")) {
		// Registry versions, ranges and tags only. An alias or local archive can install a different package.
		const source = info.source.trimEnd();
		return !NPM_ARCHIVE_RE.test(source) && NPM_UNIFIED_EXEC_RE.test(source);
	}
	if (!info.path.includes("node_modules")) return false;
	// Pi labels a package loaded by file path (-e) as "cli". Only the innermost package owns the file.
	const parts = normalize(info.path).split(sep);
	const modules = parts.lastIndexOf("node_modules");
	return modules !== -1 && parts[modules + 1] === "pi-unified-exec";
}

/** Decides from a tool call's input whether its command may go through `rtk rewrite`, and in which directory. */
export function resolveTarget(
	toolName: string,
	adapter: ToolAdapter,
	input: Record<string, unknown>,
	sessionCwd: string,
	builtinShellUnsupported: boolean,
	getAllTools: () => readonly ToolSource[],
): Target | undefined {
	const command = input[adapter.commandField];
	if (typeof command !== "string") return undefined;
	const trimmed = command.trim();
	if (trimmed === "" || RTK_PREFIX_RE.test(trimmed)) return undefined;
	if (adapter.ttyField && input[adapter.ttyField] === true) return undefined;
	// Tools may be replaced during a session; Pi reports SDK base tool overrides as builtin too.
	if (builtinShellUnsupported && toolName === "bash" && sourceInfoFor(getAllTools(), toolName)?.source === "builtin") {
		return undefined;
	}
	if (adapter.shellField) {
		const shell = input[adapter.shellField];
		const name = typeof shell === "string" ? shell.trim() : "";
		if (name !== "") {
			if (!isPosixShell(name)) return undefined;
		} else if ((typeof shell !== "string" && shell !== undefined && shell !== true) || process.platform === "win32") {
			// `shell: false` disables the shell; `true` asks for the tool's default shell; Windows default can be PowerShell.
			return undefined;
		}
	}
	let cwd = sessionCwd;
	const dir = adapter.cwdField ? input[adapter.cwdField] : undefined;
	if (typeof dir === "string" && dir !== "") {
		if (isAbsolute(dir)) cwd = dir;
		// pi-unified-exec passes nonempty paths straight to spawn. Even a same-field override is user-configured.
		else if (adapter === BUILTIN_ADAPTERS.exec_command && isUnifiedExec(sourceInfoFor(getAllTools(), toolName))) {
			cwd = dir;
		} else if (dir.trim() !== "") cwd = resolve(sessionCwd, dir);
	}
	return { command, trimmed, cwd };
}

function parseAdapter(
	value: Record<string, unknown>,
	path: string,
	warn: (message: string) => void,
): ToolAdapter | undefined {
	// All or nothing: a partly valid adapter could lose its shell or PTY guard and rewrite what it must not.
	let valid = true;
	const fields: Partial<ToolAdapter> = {};
	for (const [key, field] of Object.entries(value)) {
		if (!isAdapterKey(key)) {
			warn(`${path}.${key}: unknown setting; entry ignored`);
			valid = false;
		} else if (typeof field === "string" && field !== "") {
			fields[key] = field;
		} else if (field !== undefined) {
			warn(`${path}.${key}: expected a non-empty input field name; entry ignored`);
			valid = false;
		}
	}
	if (!("commandField" in value)) warn(`${path}: commandField is required; entry ignored`);
	return valid && fields.commandField !== undefined ? { ...fields, commandField: fields.commandField } : undefined;
}

/** Reads and parses `pi-rtk.json`; a missing file yields the built-in tools without a warning. */
export async function loadConfig(path: string): Promise<{ adapters: Map<string, ToolAdapter>; warnings: string[] }> {
	const adapters = new Map<string, ToolAdapter>(Object.entries(BUILTIN_ADAPTERS));
	const warnings: string[] = [];
	const warn = (message: string): void => {
		warnings.push(`pi-rtk: ${path}: ${message}`);
	};
	let json: unknown;
	try {
		json = JSON.parse(await readFile(path, "utf8"));
	} catch (error) {
		if (error instanceof SyntaxError) warn(`invalid JSON (${error.message}); using the built-in tools`);
		else if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
			warnings.push(`pi-rtk: cannot read ${path}: ${errorMessage(error)}; using the built-in tools`);
		}
		return { adapters, warnings };
	}
	if (!isRecord(json)) {
		warn("expected a JSON object; using the built-in tools");
		return { adapters, warnings };
	}
	for (const key of Object.keys(json)) if (key !== "tools") warn(`${key}: unknown setting ignored`);

	const { tools } = json;
	if (tools === undefined) return { adapters, warnings };
	if (!isRecord(tools)) {
		warn("tools: expected an object mapping tool names to adapters or false; using the built-in tools");
		return { adapters, warnings };
	}
	for (const [name, value] of Object.entries(tools)) {
		if (value === false) adapters.delete(name);
		else if (isRecord(value)) {
			const adapter = parseAdapter(value, `tools.${name}`, warn);
			if (adapter) adapters.set(name, adapter);
		} else warn(`tools.${name}: expected an adapter object or false; ignored`);
	}
	return { adapters, warnings };
}
