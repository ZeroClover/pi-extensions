/** Shared HTTP, header, redaction, and SSE Responses client helpers. */

import { ProviderError, type RunContext } from "./types.ts";
import { errorMessage, isRecord, type JsonRecord, parseJson, rec, recs, str } from "./utils.ts";

interface PostOptions {
	/** Replaces bearer auth headers when provided (e.g. Exa `x-api-key`, Anthropic Messages). */
	headers?: Record<string, string>;
	/** Additional headers merged on top of bearer + credential headers. */
	extraHeaders?: Record<string, string>;
	hints?: Record<number, string>;
	/** Surface HTTP 429 `Retry-After` header in the failure message (Exa). */
	retryAfter?: boolean;
	/** Use JSON `error.code` as the status hint when present (Sub2API alpha). */
	errorCodeHint?: boolean;
}

const DEFAULT_STATUS_HINTS: Record<number, string> = {
	401: "credentials rejected",
	402: "payment required",
	403: "forbidden",
	429: "rate limited",
};

/** Pre-filter so streaming delta events skip JSON.parse unless they can carry a terminal or item event. */
const RESPONSES_EVENT_HINT = /"(?:error|response\.(?:output_item\.done|failed|incomplete|completed))"/;

export function mergeHeaders(...maps: Record<string, string>[]): Record<string, string> {
	const merged: Record<string, string> = {};
	for (const map of maps) for (const [name, value] of Object.entries(map)) merged[name.toLowerCase()] = value;
	return merged;
}

export function redact(text: string, secrets: readonly string[]): string {
	let result = text;
	for (const secret of secrets) if (secret.length >= 4) result = result.replaceAll(secret, "<redacted>");
	return result;
}

function bearerHeaders(run: RunContext, extra?: Record<string, string>): Record<string, string> {
	const { apiKey, headers } = run.credentials;
	return mergeHeaders(apiKey ? { authorization: `Bearer ${apiKey}` } : {}, headers, extra ?? {});
}

async function send(run: RunContext, url: string, body: unknown, headers: Record<string, string>): Promise<Response> {
	try {
		return await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: JSON.stringify(body),
			signal: run.signal,
		});
	} catch (error) {
		if (run.signal.aborted) throw error;
		const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : "";
		throw new ProviderError(redact(`network error: ${errorMessage(error)}${cause}`, run.credentials.secrets));
	}
}

function statusError(
	status: number,
	text: string,
	json: unknown,
	secrets: readonly string[],
	hints: Record<number, string> = {},
): ProviderError {
	const hint = hints[status] ?? DEFAULT_STATUS_HINTS[status] ?? (status >= 500 ? "server error" : undefined);
	const { error } = isRecord(json) ? json : {};
	const raw =
		str(error, "message") ?? (typeof error === "string" ? error : undefined) ?? str(json, "message") ?? text.trim();
	const msg = raw.length > 300 ? `${raw.slice(0, 300)}…` : raw;
	const reason = hint ? `${status} ${hint}${msg ? `: ${msg}` : ""}` : `${status}${msg ? ` ${msg}` : ""}`;
	return new ProviderError(redact(reason, secrets));
}

/** Posts JSON with credential/abort wiring and throws a redacted ProviderError on non-2xx responses. */
export async function postJson(
	run: RunContext,
	url: string,
	body: unknown,
	options: PostOptions = {},
): Promise<unknown> {
	const response = await send(run, url, body, options.headers ?? bearerHeaders(run, options.extraHeaders));
	const text = await response.text();
	const json = parseJson(text);
	if (response.status < 200 || response.status >= 300) {
		if (options.retryAfter && response.status === 429) {
			const retryAfter = response.headers.get("retry-after");
			throw new ProviderError(`429 rate limited${retryAfter ? `, retry after ${retryAfter} s` : ""}`);
		}
		const code = options.errorCodeHint ? str(rec(json, "error"), "code") : undefined;
		const hints = code ? { ...options.hints, [response.status]: code } : options.hints;
		throw statusError(response.status, text, json, run.credentials.secrets, hints);
	}
	return json;
}

function completedResponse(response: JsonRecord, items: JsonRecord[]) {
	const status = str(response, "status");
	if (status !== undefined && status !== "completed") {
		const reason = str(rec(response, "incomplete_details"), "reason");
		throw new ProviderError(`response ${status}${reason ? `: ${reason}` : ""}`);
	}
	const output = recs(response, "output");
	return { output: output.length > 0 ? output : items, usage: rec(response, "usage") };
}

function extractSseData(block: string): string {
	let data: string | undefined;
	for (let i = 0; i <= block.length; ) {
		const nl = block.indexOf("\n", i);
		const end = nl < 0 ? block.length : nl;
		if (block.startsWith("data:", i)) {
			const part = block.slice(i + 5, end).trimStart();
			data = data === undefined ? part : `${data}\n${part}`;
		}
		if (nl < 0) break;
		i = nl + 1;
	}
	return data ?? "";
}

/**
 * Posts a streaming Responses request to `<base>/responses` and reads it until completion.
 * Handles split CRLF boundaries in O(n) without rescanning processed text, and skips JSON.parse for delta events.
 */
export async function postResponses(run: RunContext, body: Record<string, unknown>) {
	const { credentials } = run;
	const response = await send(
		run,
		`${credentials.baseUrl}/responses`,
		{ ...body, store: false, stream: true },
		bearerHeaders(run),
	);
	const { secrets } = credentials;
	if (response.status >= 400 || !response.body) {
		const text = await response.text();
		throw statusError(response.status, text, parseJson(text), secrets);
	}
	if (response.headers.get("content-type")?.includes("application/json")) {
		const json = parseJson(await response.text());
		if (!isRecord(json)) throw new ProviderError("invalid JSON response");
		return completedResponse(json, []);
	}
	const items: JsonRecord[] = [];
	const decoder = new TextDecoder();
	let buffer = "";
	const handle = (block: string) => {
		if (!block.includes("data:")) return undefined;
		const data = extractSseData(block);
		if (data === "" || data === "[DONE]" || !RESPONSES_EVENT_HINT.test(data)) return undefined;
		const event = parseJson(data);
		if (!isRecord(event)) return undefined;
		const type = str(event, "type");
		if (type === "response.output_item.done") {
			const item = rec(event, "item");
			if (item) items.push(item);
		} else if (type === "error" || type === "response.failed") {
			const err = rec(rec(event, "response"), "error") ?? rec(event, "error");
			const msg = str(err, "message") ?? str(event, "message") ?? str(err, "code") ?? "unknown error";
			throw new ProviderError(redact(`${type}: ${msg}`, secrets));
		} else if (type === "response.incomplete" || type === "response.completed") {
			return completedResponse(rec(event, "response") ?? {}, items);
		}
		return undefined;
	};
	const append = (chunk: string): void => {
		const norm = chunk.includes("\r") ? chunk.replace(/\r\n/g, "\n") : chunk;
		buffer = buffer.endsWith("\r") && norm.startsWith("\n") ? `${buffer.slice(0, -1)}${norm}` : buffer + norm;
	};
	for await (const chunk of response.body) {
		append(decoder.decode(chunk, { stream: true }));
		let pos = 0;
		for (let end = buffer.indexOf("\n\n"); end >= 0; pos = end + 2, end = buffer.indexOf("\n\n", pos)) {
			const result = handle(buffer.slice(pos, end));
			if (result) return result;
		}
		if (pos > 0) buffer = buffer.slice(pos);
	}
	const tail = decoder.decode();
	if (tail) append(tail);
	const result = handle(buffer);
	if (result) return result;
	throw new ProviderError("the stream ended before response.completed");
}
