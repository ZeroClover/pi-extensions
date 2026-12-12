import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import {
	errorMessage,
	isPosixShell,
	resolveTarget,
	type Target,
	type ToolAdapter,
	type ToolSource,
} from "./adapters.ts";

export interface StatusUI {
	notify(message: string, level: "info" | "warning"): void;
	setStatus(key: string, text: string | undefined): void;
}

export interface CallContext {
	cwd: string;
	signal: AbortSignal | undefined;
	ui: StatusUI;
}

type Availability = { ok: true; version: string } | { ok: false; reason: string };
type RtkRun = { code: number; stdout: string; stderr: string } | { failure: string };
type BlockResult = { block: true; reason: string };

const STATUS_KEY = "rtk";
const VERSION_ARGS = ["--version"];
const TIMEOUT_MS = 2000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
/** Consecutive rtk failures (timeouts, crashes, a vanished binary) that suspend rewriting for the session. */
const MAX_CONSECUTIVE_FAILURES = 3;
/** How long an unavailable rtk is trusted before the next tool call checks again. */
const RECHECK_MS = 30_000;
/** `rtk rewrite` first shipped in 0.25.0 (rtk CHANGELOG, #241). */
const VERSION_RE = /(\d+)\.(\d+)\.(\d+)/;

const emptyCounts = () => ({ rewritten: 0, unchanged: 0, skipped: 0, blocked: 0, failed: 0 });

const isDirectory = (path: string): Promise<boolean> =>
	stat(path).then(
		(info) => info.isDirectory(),
		() => false,
	);

function isDisabledByEnv(): boolean {
	const { RTK_DISABLED } = process.env;
	return RTK_DISABLED === "1";
}

function exitCodeFailure(name: string, code: number, stderr: string): string {
	const trimmed = stderr.trim();
	const nl = trimmed.indexOf("\n");
	const detail = nl === -1 ? trimmed : trimmed.slice(0, nl);
	return `${name} exited with code ${code}${detail === "" ? "" : `: ${detail}`}`;
}

/**
 * `execFile` rather than Pi's `pi.exec`: `pi.exec` reports a missing binary as exit code 1, which is also
 * "no rewrite", and folds timeouts and cancellation into one `killed` flag. Never rejects.
 */
function runRtk(args: string[], cwd?: string, signal?: AbortSignal): Promise<RtkRun> {
	return new Promise((resolve) => {
		try {
			execFile(
				"rtk",
				args,
				{
					cwd,
					signal,
					timeout: TIMEOUT_MS,
					killSignal: "SIGKILL",
					maxBuffer: MAX_OUTPUT_BYTES,
					windowsHide: true,
					encoding: "utf8",
				},
				(error, stdout, stderr) => {
					if (error === null) resolve({ code: 0, stdout, stderr });
					else if (error.killed && signal?.aborted !== true) resolve({ failure: "timed out" });
					else if (typeof error.code === "number") resolve({ code: error.code, stdout, stderr });
					else if (error.signal) resolve({ failure: `was killed by ${error.signal}` });
					else {
						const code = typeof error.code === "string" ? `${error.code}: ` : "";
						resolve({ failure: `could not run: ${code}${error.message}` });
					}
				},
			);
		} catch (error) {
			// Invalid arguments, such as a NUL byte in the command, throw before the process starts.
			resolve({ failure: `could not run: ${errorMessage(error)}` });
		}
	});
}

async function probeRtk(): Promise<Availability> {
	const run = await runRtk(VERSION_ARGS);
	if ("failure" in run) return { ok: false, reason: `rtk --version ${run.failure} (is rtk installed and on PATH?)` };
	if (run.code !== 0) return { ok: false, reason: exitCodeFailure("rtk --version", run.code, run.stderr) };
	const match = VERSION_RE.exec(run.stdout);
	if (!match) return { ok: true, version: run.stdout.trim() || "unknown" };
	const major = Number(match[1]);
	const minor = Number(match[2]);
	const version = `${major}.${minor}.${Number(match[3])}`;
	return major === 0 && minor < 25
		? { ok: false, reason: `rtk ${version} is too old (need 0.25.0 or newer)` }
		: { ok: true, version };
}

export function createRtk(getAllTools: () => readonly ToolSource[]) {
	let adapters = new Map<string, ToolAdapter>();
	let availability: Availability = { ok: false, reason: "not checked yet" };
	let builtinShellUnsupported = false;
	let enabled = true;
	let suspended: string | undefined;
	let lastFailure: string | undefined;
	let consecutiveFailures = 0;
	let checkedAt = 0;
	let counts = emptyCounts();

	const statusText = (): string | undefined => {
		if (!enabled || isDisabledByEnv()) return "RTK off";
		if (!availability.ok) return "RTK unavailable";
		if (suspended !== undefined) return "RTK suspended";
		return undefined;
	};

	const check = async (ui: StatusUI, announce: boolean): Promise<void> => {
		const wasOk = availability.ok;
		// Set before the probe so that parallel tool calls do not each start a recheck.
		checkedAt = Date.now();
		availability = await probeRtk();
		if (!availability.ok && (announce || wasOk)) {
			ui.notify(`pi-rtk: commands run unchanged: ${availability.reason}`, "warning");
		}
		ui.setStatus(STATUS_KEY, statusText());
	};

	const restart = async (ui: StatusUI): Promise<void> => {
		suspended = undefined;
		lastFailure = undefined;
		consecutiveFailures = 0;
		// RTK's own switch is fixed for the process: nothing will run rtk, so there is nothing to check or warn about.
		if (isDisabledByEnv()) {
			ui.setStatus(STATUS_KEY, "RTK off");
			return;
		}
		await check(ui, true);
	};

	const recordFailure = (reason: string, ui: StatusUI): void => {
		counts.failed++;
		lastFailure = reason;
		consecutiveFailures++;
		if (consecutiveFailures < MAX_CONSECUTIVE_FAILURES || suspended !== undefined) return;
		suspended = `${MAX_CONSECUTIVE_FAILURES} consecutive rtk failures, last: ${reason}`;
		ui.notify(
			`pi-rtk: suspended for this session after ${suspended}; commands run unchanged. /rtk on retries.`,
			"warning",
		);
		ui.setStatus(STATUS_KEY, statusText());
	};

	const rewriteTarget = async (
		adapter: ToolAdapter,
		input: Record<string, unknown>,
		target: Target,
		ctx: CallContext,
	): Promise<BlockResult | undefined> => {
		// A missing working directory is the tool's error to report, not rtk's.
		if (!(await isDirectory(target.cwd))) {
			counts.skipped++;
			return undefined;
		}
		const { signal, ui } = ctx;
		if (signal?.aborted) return undefined;

		// `--` keeps a command such as `-h` from being parsed as an rtk option, whose help text would become the rewrite.
		const run = await runRtk(["rewrite", "--", target.command], target.cwd, signal);
		// The tool call is being cancelled; that is not a fault of rtk.
		if (signal?.aborted) return undefined;
		if ("failure" in run) {
			recordFailure(`rtk rewrite ${run.failure}`, ui);
			return undefined;
		}
		if (run.code !== 0 && run.code !== 1 && run.code !== 2 && run.code !== 3) {
			recordFailure(exitCodeFailure("rtk rewrite", run.code, run.stderr), ui);
			return undefined;
		}
		consecutiveFailures = 0;
		const output = run.code === 1 ? "" : run.stdout.trim();
		if (run.code === 2) {
			if (output !== "") {
				counts.blocked++;
				return { block: true, reason: `rtk: ${output}` };
			}
		} else if (output !== "" && output !== target.trimmed) {
			input[adapter.commandField] = output;
			counts.rewritten++;
			return undefined;
		}
		counts.unchanged++;
		return undefined;
	};

	const dispatch = (
		toolName: string,
		adapter: ToolAdapter,
		input: Record<string, unknown>,
		ctx: CallContext,
	): Promise<BlockResult | undefined> | undefined => {
		const target = resolveTarget(toolName, adapter, input, ctx.cwd, builtinShellUnsupported, getAllTools);
		if (!target) {
			counts.skipped++;
			return undefined;
		}
		return rewriteTarget(adapter, input, target, ctx);
	};

	const formatStatus = (): string => {
		const disabled = isDisabledByEnv();
		let state = "on";
		if (disabled) state = "off (RTK_DISABLED=1)";
		else if (!enabled) state = "off (/rtk off)";
		else if (!availability.ok) state = "unavailable";
		else if (suspended !== undefined) state = `suspended: ${suspended}`;

		const toolList: string[] = [];
		if (adapters.size > 0) {
			const registered = new Set<string>();
			for (const tool of getAllTools()) registered.add(tool.name);
			for (const [name, a] of adapters) {
				const fields = [`command: ${a.commandField}`];
				if (a.shellField) fields.push(`shell: ${a.shellField}`);
				if (a.ttyField) fields.push(`tty: ${a.ttyField}`);
				if (a.cwdField) fields.push(`cwd: ${a.cwdField}`);
				toolList.push(`${name} (${fields.join(", ")})${registered.has(name) ? "" : " [not registered]"}`);
			}
		}

		const rtk = availability.ok
			? availability.version
			: disabled
				? "not checked (RTK_DISABLED=1)"
				: availability.reason;
		const lines = [
			"pi-rtk",
			`  state: ${state}`,
			`  rtk: ${rtk}`,
			`  tools: ${toolList.length === 0 ? "none" : toolList.join("; ")}`,
			`  this session: ${counts.rewritten} rewritten, ${counts.unchanged} unchanged, ${counts.skipped} skipped, ${counts.blocked} blocked, ${counts.failed} failed`,
		];
		if (lastFailure !== undefined) lines.push(`  last failure: ${lastFailure}`);
		return lines.join("\n");
	};

	return {
		async start(nextAdapters: Map<string, ToolAdapter>, shellPath: string | undefined, ui: StatusUI): Promise<void> {
			adapters = nextAdapters;
			builtinShellUnsupported = Boolean(shellPath && !isPosixShell(shellPath));
			enabled = true;
			counts = emptyCounts();
			await restart(ui);
		},

		handleToolCall(
			toolName: string,
			input: Record<string, unknown>,
			ctx: CallContext,
		): Promise<BlockResult | undefined> | undefined {
			if (!enabled || suspended !== undefined) return undefined;
			const adapter = adapters.get(toolName);
			if (!adapter || isDisabledByEnv()) return undefined;
			if (!availability.ok) {
				if (Date.now() - checkedAt < RECHECK_MS) return undefined;
				return check(ctx.ui, false).then(() => (availability.ok ? dispatch(toolName, adapter, input, ctx) : undefined));
			}
			return dispatch(toolName, adapter, input, ctx);
		},

		async handleCommand(args: string, ui: StatusUI): Promise<void> {
			switch (args.trim().toLowerCase()) {
				case "":
					ui.notify(formatStatus(), "info");
					return;
				case "on":
					enabled = true;
					await restart(ui);
					if (isDisabledByEnv()) {
						ui.notify(
							"pi-rtk: on for this session, but RTK_DISABLED=1 in Pi's environment keeps rewriting off",
							"warning",
						);
					} else if (availability.ok) {
						ui.notify("pi-rtk: on for this session", "info");
					}
					return;
				case "off":
					enabled = false;
					ui.setStatus(STATUS_KEY, "RTK off");
					ui.notify("pi-rtk: off for this session", "info");
					return;
				default:
					ui.notify("Usage: /rtk [on|off] (no argument shows the state)", "warning");
			}
		},
	};
}
