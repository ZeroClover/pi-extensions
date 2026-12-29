import { setImmediate } from "node:timers/promises";
import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	createProvider,
	type JsonObject,
	type Model,
	type SimpleStreamOptions,
	type TranscriptContext,
	type Usage,
} from "@earendil-works/pi-ai";
import { expect, onTestFinished, vi } from "vitest";
import { type Pi, startPi } from "../../../tools/e2e/src/index.ts";
import { requestRecords, requestSnapshot } from "./fixtures.ts";

/** All times are request-relative ms. Repeated timestamps deliver an ordered queue without yielding. */
export type Chunk = [at: number, delta: string];
export function words(count: number): string {
	return " word".repeat(count);
}
export function series(n: number, first: number, step: number, size = 1): Chunk[] {
	return Array.from({ length: n }, (_, i) => [first + i * step, words(size)]);
}
export type Block =
	| { kind: "text" | "thinking"; chunks: Chunk[]; start?: number; end?: number }
	| { kind: "tool"; name: string; args: JsonObject; chunks: Chunk[] };
export interface Trace {
	serving?: { provider?: string; model: string; api?: string };
	responseModel?: string;
	display?: { type: string; display: string };
	raw?: { at?: number; data: unknown; model?: string }[];
	aborted?: boolean;
	tickAt?: number[];
	parallel?: [number, number, string][];
	blocks: Block[];
	output: number;
	reasoning?: number;
	input?: number;
	cacheRead?: number;
	cacheWrite?: number;
	cost?: number;
	end?: number;
	error?: string;
	checkpoints?: number[];
}
export function answer(chunks: Chunk[], output = chunks.reduce((n, [, s]) => n + s.length / 5, 0)): Trace {
	return { blocks: [{ kind: "text", chunks }], output };
}

const id = "replay";
/** Only performance.now is virtual. Real timers and subprocesses still run normally.
 * Pi's bash duration uses this clock too: no shell timeout here; measure real waits separately. */
export async function replay(config: Record<string, unknown> = {}, retry = false, routes = false) {
	let pi = await startPi({
		extensions: routes ? ["pi-tps", "pi-tps/test/routes.ts"] : ["pi-tps"],
		session: { file: true },
		settings: { compaction: { enabled: false }, retry: { enabled: retry, baseDelayMs: 1, maxRetries: 1 } },
		agentFiles: { "pi-tps.json": { calibration: false, ...config } },
	});
	let clock = 1000;
	const spy = vi.spyOn(performance, "now").mockImplementation(() => clock);
	onTestFinished(async () => {
		spy.mockRestore();
		await pi.dispose();
	});
	const model = { ...pi.provider.models[0], id: "coder", api: id, provider: id, contextWindow: 256000 };
	const queue: Trace[] = [];
	const requests: TranscriptContext[] = [];
	const checkpoints: ReturnType<typeof requestSnapshot>[] = [];
	const waits: number[] = [];
	const tools: { start: number; end?: number }[] = [];
	let seen: Chunk[] = [],
		origin = 0,
		failure: unknown;
	let started = false;
	const stream = (m: Model<string>, context: TranscriptContext, options?: SimpleStreamOptions) => {
		const out = createAssistantMessageEventStream();
		const trace = queue.shift();
		requests.push(context);
		const { input = 0, output = 0, cacheRead = 0, cacheWrite = 0, reasoning, cost = 0 } = trace ?? {};
		const usage: Usage = {
			input,
			output,
			cacheRead,
			cacheWrite,
			...(reasoning === undefined ? {} : { reasoning }),
			totalTokens: input + output + cacheRead + cacheWrite,
			cost: { ...m.cost, total: cost },
		};
		const msg: AssistantMessage = {
			role: "assistant",
			api: trace?.serving?.api ?? id,
			provider: trace?.serving?.provider ?? id,
			model: trace?.serving?.model ?? m.id,
			...(trace?.responseModel ? { responseModel: trace.responseModel } : {}),
			content: [],
			usage,
			timestamp: Date.now(),
			stopReason: "stop",
		};
		const partial = () => ({ ...msg, content: msg.content.map((b) => ({ ...b })) });
		void (async () => {
			try {
				if (!trace) throw Error("Unexpected model request");
				origin = clock;
				seen = [];
				const expected: Chunk[] = [];
				const checks = [...(trace.checkpoints ?? [])];
				const raw = async (time?: number) => {
					for (const event of trace.raw ?? [])
						if (event.at === time)
							await options?.onProviderStreamEvent?.(event.data, {
								...m,
								api: msg.api,
								provider: msg.provider,
								id: event.model ?? msg.model,
							});
				};
				const advance = async (at: number) => {
					if (origin + at === clock) return;
					expect(origin + at).toBeGreaterThan(clock);
					// Do not advance the clock while Pi is still dispatching a group.
					await setImmediate();
					if (seen.length !== expected.length) throw Error("Undelivered delta");
					while (checks[0] !== undefined && checks[0] < at) {
						clock = origin + checks[0];
						checks.shift();
						checkpoints.push(requestSnapshot(pi));
						if (trace.tickAt?.includes(clock - origin)) await new Promise((resolve) => setTimeout(resolve, 160));
					}
					clock = origin + at;
					await raw(at);
				};
				await options?.onPayload?.({ model: m.id, messages: context.messages, thinking: trace.display }, m);
				await options?.onResponse?.({ status: 200, headers: {} }, m);
				await raw();
				started = false;
				out.push({ type: "start", partial: partial() });
				if (trace.serving) while (!started && !options?.signal?.aborted) await setImmediate();
				for (const block of trace.blocks) {
					const index = msg.content.length;
					const start = block.kind === "tool" ? undefined : block.start;
					await advance(start ?? block.chunks[0]?.[0] ?? clock - origin);
					const content =
						block.kind === "tool"
							? { type: "toolCall" as const, id: `call-${requests.length}`, name: block.name, arguments: {} }
							: block.kind === "thinking"
								? { type: "thinking" as const, thinking: "" }
								: { type: "text" as const, text: "" };
					msg.content.push(content);
					const kind = block.kind === "tool" ? "toolcall" : block.kind;
					out.push({ type: `${kind}_start`, contentIndex: index, partial: partial() });
					let json = "";
					for (const [at, delta] of block.chunks) {
						await advance(at);
						expected.push([at, delta]);
						if (content.type === "text") content.text += delta;
						else if (content.type === "thinking") content.thinking += delta;
						else json += delta;
						out.push({ type: `${kind}_delta`, contentIndex: index, delta, partial: partial() });
					}
					if (block.kind !== "tool" && block.end !== undefined) await advance(block.end);
					if (content.type === "toolCall" && block.kind === "tool") {
						expect(JSON.parse(json)).toEqual(block.args);
						content.arguments = block.args;
						msg.stopReason = "toolUse";
						out.push({ type: "toolcall_end", contentIndex: index, toolCall: content, partial: partial() });
					} else if (content.type === "text")
						out.push({ type: "text_end", contentIndex: index, content: content.text, partial: partial() });
					else if (content.type === "thinking")
						out.push({ type: "thinking_end", contentIndex: index, content: content.thinking, partial: partial() });
				}
				if (trace.parallel) {
					const offset = msg.content.length;
					const calls = [0, 1].map((i) => ({
						type: "toolCall" as const,
						id: "parallel-" + i,
						name: "unavailable",
						arguments: {},
					}));
					for (const [at, i, delta] of trace.parallel) {
						await advance(at);
						const contentIndex = offset + i;
						const call = calls[i];
						if (!call) throw Error("Bad index");
						if (!msg.content[contentIndex]) {
							msg.content.push(call);
							out.push({ type: "toolcall_start", contentIndex, partial: partial() });
						}
						expected.push([at, delta]);
						out.push({ type: "toolcall_delta", contentIndex, delta, partial: partial() });
					}
					for (const [i, toolCall] of calls.entries())
						out.push({ type: "toolcall_end", contentIndex: offset + i, toolCall, partial: partial() });
					msg.stopReason = "toolUse";
				}
				if (trace.end !== undefined) await advance(trace.end);
				await setImmediate();
				expect(seen).toEqual(expected);
				if (trace.aborted) {
					msg.stopReason = "aborted";
					out.push({ type: "error", reason: "aborted", error: msg });
				} else if (trace.error) {
					msg.stopReason = "error";
					msg.errorMessage = trace.error;
					out.push({ type: "error", reason: "error", error: msg });
				} else out.push({ type: "done", reason: msg.stopReason === "toolUse" ? "toolUse" : "stop", message: msg });
			} catch (e) {
				failure = e;
				msg.stopReason = "error";
				msg.errorMessage = String(e);
				out.push({ type: "error", reason: "error", error: msg });
			} finally {
				out.end(msg);
			}
		})();
		return out;
	};
	async function register(session: Pi) {
		if (routes) await session.session.modelRuntime.refresh({ providers: ["routes"], allowNetwork: false });
		session.session.modelRuntime.registerNativeProvider(
			createProvider({
				id,
				name: id,
				auth: { apiKey: { name: id, resolve: async () => ({ auth: {} }) } },
				models: [model],
				api: { stream, streamSimple: stream },
			}),
		);
		await session.session.modelRuntime.refresh({ providers: [id], allowNetwork: false });
		await session.session.setModel(model);
		session.session.subscribe((e) => {
			if (e.type === "message_start" && e.message.role === "assistant") started = true;
			if (e.type === "message_update") {
				const event = e.assistantMessageEvent;
				if ("delta" in event) seen.push([clock - origin, event.delta]);
			}
			if (e.type === "tool_execution_start") {
				tools.push({ start: clock });
				clock += waits.shift() ?? 0;
			}
			const last = tools.at(-1);
			if (e.type === "tool_execution_end" && last) last.end = clock;
		});
	}
	await register(pi);
	async function prompt(input: string, ...traces: Trace[]) {
		const before = requestRecords(pi).length;
		queue.push(...traces);
		await pi.prompt(input);
		if (failure) throw failure;
		expect(queue).toHaveLength(0);
		return requestRecords(pi).slice(before);
	}
	return {
		get pi() {
			return pi;
		},
		requests,
		checkpoints,
		waits,
		tools,
		prompt,
		async reopen() {
			pi = await pi.reopen();
			await register(pi);
		},
		async one(trace: Trace) {
			const [record] = await prompt("Review the patch", trace);
			if (!record) throw Error("Missing telemetry");
			return record;
		},
	};
}
