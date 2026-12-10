import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Pi, reply, type TempBin, toolCall, waitFor } from "../../../../tools/e2e/src/index.ts";

export async function command(session: Pi): Promise<string> {
	const before = session.ui.notices.length;
	await session.prompt("/web-access");
	return session.ui.notices
		.slice(before)
		.map((notice) => notice.message)
		.join("\n");
}

/** A key command that counts its runs in a file, takes `seconds`, then prints a key. Returns the file's path. */
export async function slowVault(bin: TempBin, name: string, seconds: number): Promise<string> {
	const counter = join(bin.dir, `${name}-runs`);
	await bin.write(name, `#!/bin/sh\necho run >> '${counter}'\nsleep ${seconds}\nprintf 'cmd-key-0123456789\\n'\n`);
	return counter;
}

export async function runCount(counter: string): Promise<number> {
	return (await readFile(counter, "utf8")).trim().split("\n").length;
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Waits until `ms` after `since`. A scenario's timing only means something if that moment comes before a deadline, so
 * a machine already past `latest` fails here, saying so, rather than later with a misleading wrong result.
 */
export async function reachMoment(since: number, ms: number, latest: number): Promise<void> {
	await delay(ms - (performance.now() - since));
	const reached = Math.round(performance.now() - since);
	if (reached > latest) throw new Error(`too slow for this scenario: the ${ms} ms mark came at ${reached} ms`);
}

/** The pid a command wrote to `path`, once written: the shell creates the file before the write. */
export function writtenPid(path: string): number | undefined {
	if (!existsSync(path)) return undefined;
	const pid = readFileSync(path, "utf8").match(/^(\d+)\n/)?.[1];
	return pid === undefined ? undefined : Number(pid);
}

/** Has the model call `web_search`, and cancels the call once the tool runs and `ready` holds, returning that time. */
export async function cancelledSearch(session: Pi, ready: () => boolean = () => true): Promise<number> {
	let running = false;
	const unsubscribe = session.session.subscribe((event) => {
		if (event.type === "tool_execution_start") running = true;
	});
	session.provider.respond(reply(toolCall("web_search", { query: "q" })));
	const cancelled = session.prompt("search");
	await waitFor("the tool call to wait for its key", () => running && ready());
	const readyAt = performance.now();
	unsubscribe();
	await session.session.abort();
	await cancelled;
	return readyAt;
}

export function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}
