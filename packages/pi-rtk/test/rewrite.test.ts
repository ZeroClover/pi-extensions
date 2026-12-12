import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { access, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import { type Pi, reply, type StartOptions, startPi, text, toolCall } from "../../../tools/e2e/src/index.ts";
import { type FakeRtk, fakeRtk, MARKER, type RewriteMode, type StubCall, stubTools } from "./fixtures.ts";

let pi: Pi | undefined;
let rtk: FakeRtk | undefined;

afterEach(async () => {
	await pi?.dispose();
	await rtk?.bin.remove();
	pi = undefined;
	rtk = undefined;
});

async function start(calls: StubCall[] = [], options: Partial<StartOptions> = {}): Promise<Pi> {
	rtk ??= await fakeRtk();
	pi = await startPi({
		extensions: ["pi-rtk"],
		env: { PATH: rtk.bin.path() },
		tools: ["bash", "exec_command", "bg_run"],
		customTools: stubTools(calls),
		...options,
	});
	return pi;
}

async function startExec(name = "pi-unified-exec", config?: object): Promise<Pi> {
	if (name === "sdk") return start();
	const fixture = JSON.stringify(join(import.meta.dirname, "fixtures.ts"));
	const entry = `export { registerStubTools as default } from ${fixture};`;
	if (name.endsWith(".ts")) {
		return start([], { customTools: [], settings: { extensions: [name] }, agentFiles: { [name]: entry } });
	}
	const redirected = name.startsWith("pi-unified-exec@");
	const installedAs = redirected ? "pi-unified-exec" : name;
	const target = redirected ? "pi-exec-command" : name;
	const dir = `npm/node_modules/${installedAs}`;
	return start([], {
		customTools: [],
		settings: { packages: [redirected ? `npm:${name}` : `npm:${name}@0.13.1`] },
		agentFiles: {
			[`${dir}/package.json`]: { name: target, version: "0.13.1", pi: { extensions: ["index.ts"] } },
			[`${dir}/index.ts`]: entry,
			...(config ? { "pi-rtk.json": config } : {}),
		},
	});
}

async function rewrites() {
	return ((await rtk?.calls()) ?? []).filter((call) => call.args.startsWith("rewrite"));
}

describe("rewrite before execution", () => {
	// command-rewriting: Rewrite before execution. tool-adapters: Built-in adapters, Working directory.
	it.each(["pi-unified-exec", "./node_modules/pi-unified-exec/index.ts"])("matches cwd for %s", async (source) => {
		const session = await startExec(source);
		expect(await realpath(session.cwd)).not.toBe(await realpath(process.cwd()));
		session.provider.respond(
			reply(toolCall("bash", { command: "git status" })),
			reply(toolCall("exec_command", { cmd: "pwd -P", workdir: "." })),
			reply(text("done")),
		);
		await session.prompt("go");

		const [bashResult, childCwd] = session.toolResults();
		expect(bashResult).toContain(`${MARKER} git status`);
		expect(session.events.collect("stub:call")).toEqual([
			{ tool: "exec_command", input: { cmd: "rtk pwd -P", workdir: "." } },
		]);
		const log = await rewrites();
		expect(log.map((call) => call.args)).toEqual(["rewrite -- git status", "rewrite -- pwd -P"]);
		expect(await realpath(log[1]?.cwd ?? "")).toBe(childCwd);
	});

	// tool-adapters: Working directory.
	it("uses the session for omitted or empty workdir and preserves an absolute exec directory", async () => {
		const session = await startExec();
		const absolute = join(session.cwd, "sub");
		await mkdir(absolute);
		const dirs = [{}, { workdir: "" }, { workdir: absolute }];
		session.provider.respond(
			...dirs.map((dir) => reply(toolCall("exec_command", { cmd: "pwd -P", ...dir }))),
			reply(text("done")),
		);
		await session.prompt("check directories");
		expect(session.events.collect("stub:call")).toEqual(
			dirs.map((dir) => ({ tool: "exec_command", input: { cmd: "rtk pwd -P", ...dir } })),
		);
		const cwd = await realpath(session.cwd);
		expect(session.toolResults()).toEqual([cwd, cwd, await realpath(absolute)]);
		expect(await Promise.all((await rewrites()).map((call) => realpath(call.cwd)))).toEqual(session.toolResults());
	});

	// tool-adapters: Working directory.
	it("skips missing literal paths without falling back to a session directory or counting failures", async () => {
		const session = await startExec();
		const sessionOnly = randomUUID();
		await mkdir(join(session.cwd, sessionOnly));
		let blank = " ";
		while (existsSync(blank)) blank += " ";
		const inputs = [blank, sessionOnly, randomUUID()].map((workdir) => ({ cmd: "git status", workdir }));
		session.provider.respond(...inputs.map((input) => reply(toolCall("exec_command", input))), reply(text("done")));
		await session.prompt("go");
		expect(session.events.collect("stub:call")).toEqual(inputs.map((input) => ({ tool: "exec_command", input })));
		expect(await rewrites()).toEqual([]);
		await session.prompt("/rtk");
		expect(session.ui.notices.at(-1)?.message).toContain("0 rewritten, 0 unchanged, 3 skipped, 0 blocked, 0 failed");
	});

	// tool-adapters: Working directory.
	it.each([
		"@chensl/pi-unified-exec",
		"pi-unified-exec@npm:pi-exec-command",
		"pi-unified-exec@other.tgz",
		"pi-exec-command",
		"@howaboua/pi-codex-conversion",
		"pi-unified-exec-extra",
		"sdk",
		"./local/pi-unified-exec.ts",
		"./node_modules/@chensl/pi-unified-exec/index.ts",
		"./node_modules/pi-unified-exec-extra/index.ts",
	])("keeps the default exec adapter session-relative for %s", async (source) => {
		const session = await startExec(source);
		const directory = join(session.cwd, "packages");
		await mkdir(directory);
		session.provider.respond(
			reply(toolCall("exec_command", { cmd: "git status", workdir: "packages" })),
			reply(text("done")),
		);
		await session.prompt("go");
		expect(session.toolResults()).toEqual(["exec_command ran: rtk git status"]);
		expect(await Promise.all((await rewrites()).map((call) => realpath(call.cwd)))).toEqual([
			await realpath(directory),
		]);
	});

	// tool-adapters: Working directory.
	it("keeps custom tools and an explicit same-field exec adapter relative to the session", async () => {
		const tools = {
			bg_run: { commandField: "command", cwdField: "cwd" },
			exec_command: { commandField: "cmd", shellField: "shell", ttyField: "tty", cwdField: "workdir" },
		};
		const session = await startExec("pi-unified-exec", { tools });
		const dir = join(session.cwd, "packages");
		await mkdir(dir);
		session.provider.respond(
			reply(toolCall("bg_run", { command: "git status", cwd: "packages" })),
			reply(toolCall("exec_command", { cmd: "git log", workdir: "packages" })),
			reply(text("done")),
		);
		await session.prompt("go");
		expect(session.events.collect("stub:call")).toEqual([
			{ tool: "bg_run", input: { command: "rtk git status", cwd: "packages" } },
			{ tool: "exec_command", input: { cmd: "rtk git log", workdir: "packages" } },
		]);
		const expected = await realpath(dir);
		expect(await Promise.all((await rewrites()).map((call) => realpath(call.cwd)))).toEqual([expected, expected]);
	});
});

describe("exit-code contract", () => {
	// command-rewriting: Exit-code contract.
	it("blocks a deny with a message instead of running it, and runs the command for a silent deny or no equivalent", async () => {
		const session = await start();
		const ran = async (file: string): Promise<boolean> =>
			await access(join(session.cwd, file)).then(
				() => true,
				() => false,
			);
		const runOnce = async (mode: RewriteMode, file: string): Promise<string | undefined> => {
			await rtk?.mode(mode);
			session.provider.respond(
				reply(toolCall("bash", { command: `touch ${file} && echo made ${file}` })),
				reply(text("ok")),
			);
			await session.prompt(`run ${file}`);
			return session.toolResults().at(-1);
		};

		expect(await runOnce("deny-message", "denied")).toContain("rtk: blocked by the test policy");
		expect(await ran("denied")).toBe(false);
		expect(await runOnce("deny-silent", "deferred")).toContain("made deferred");
		expect(await ran("deferred")).toBe(true);
		expect(await runOnce("no-equivalent", "plain")).toContain("made plain");
		expect(await ran("plain")).toBe(true);
	});
});

describe("built-in bash shell selection", () => {
	// tool-adapters: Built-in bash shell selection.
	it.each(["default", "explicit"])("hands fish the original command with the %s bash adapter", async (adapter) => {
		rtk = await fakeRtk();
		const shellPath = await rtk.bin.write(
			"fish",
			`#!/bin/sh
printf '%s\\n' "$2"
`,
		);
		const config = { tools: { bash: { commandField: "command" } } };
		const session = await start([], {
			settings: { shellPath },
			agentFiles: adapter === "explicit" ? { "pi-rtk.json": config } : {},
		});
		session.provider.respond(reply(toolCall("bash", { command: "git status" })), reply(text("done")));
		await session.prompt("go");
		expect(session.toolResults()[0]?.trim()).toBe("git status");
		expect(await rewrites()).toEqual([]);
		await session.prompt("/rtk");
		expect(session.ui.notices.at(-1)?.message).toContain("0 rewritten, 0 unchanged, 1 skipped, 0 blocked, 0 failed");
	});

	// tool-adapters: Built-in bash shell selection.
	it.each([undefined, "", "sh", "BASH.EXE", "zsh", "dash", "ksh"])(
		"keeps built-in bash eligible for shellPath %j",
		async (name) => {
			rtk = await fakeRtk();
			const shellPath = name ? await rtk.bin.write(name, '#!/bin/sh\nexec /bin/sh "$@"\n') : name;
			const session = await start([], { settings: shellPath === undefined ? {} : { shellPath } });
			session.provider.respond(reply(toolCall("bash", { command: "git status" })), reply(text("done")));
			await session.prompt("go");
			expect(session.toolResults()[0]).toContain(`${MARKER} git status`);
			expect((await rewrites()).map((call) => call.args)).toEqual(["rewrite -- git status"]);
		},
	);

	// tool-adapters: Built-in bash shell selection.
	it("does not impose Pi's fish setting on a replacement bash or an independent exec tool", async () => {
		rtk = await fakeRtk();
		const shellPath = await rtk.bin.write("fish", "#!/bin/sh\nexit 1\n");
		const { name, label, description, parameters, execute } = createBashToolDefinition(rtk.bin.dir, {
			shellPath: "/bin/sh",
		});
		const session = await start([], {
			settings: { shellPath },
			customTools: [...stubTools([]), { name, label, description, parameters, execute }],
		});
		session.provider.respond(
			reply(toolCall("bash", { command: "git status" })),
			reply(toolCall("exec_command", { cmd: "git log", shell: "/bin/zsh" })),
			reply(text("done")),
		);
		await session.prompt("go");
		const [bash, exec] = session.toolResults();
		expect(bash).toContain(`${MARKER} git status`);
		expect(exec).toBe("exec_command ran: rtk git log");
		expect((await rewrites()).map((call) => call.args)).toEqual(["rewrite -- git status", "rewrite -- git log"]);
		await session.prompt("/rtk");
		expect(session.ui.notices.at(-1)?.message).toContain("2 rewritten, 0 unchanged, 0 skipped, 0 blocked, 0 failed");
	});
});

describe("skip rules", () => {
	// tool-adapters: Skip rules.
	it("hands interactive, non-POSIX, already-RTK, and missing-directory commands to the tool byte-identical", async () => {
		const calls: StubCall[] = [];
		const session = await start(calls);
		const inputs = [
			{ cmd: "git status", tty: true },
			{ cmd: "git status", shell: "pwsh" },
			{ cmd: "git status", shell: false },
			{ cmd: "rtk git status" },
			{ cmd: "git status", workdir: "missing" },
		];
		session.provider.respond(reply(inputs.map((input) => toolCall("exec_command", input))), reply(text("done")));
		await session.prompt("go");

		expect(calls.map((call) => call.input)).toEqual(expect.arrayContaining(inputs));
		expect(calls).toHaveLength(inputs.length);
		expect((await rtk?.calls())?.filter((call) => call.args.startsWith("rewrite"))).toEqual([]);
	});
});
