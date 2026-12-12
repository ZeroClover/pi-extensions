import { randomUUID } from "node:crypto";
import { postJson, redact } from "../http.ts";
import { hostsOf } from "../sites.ts";
import {
	type ProviderDefinition,
	type ProviderEntry,
	ProviderError,
	type RunContext,
	type SearchHit,
} from "../types.ts";
import { locationOption, nonEmpty, RECENCY_DAYS, recs, str, userLocation } from "../utils.ts";

/** The most `open` windows one fetch requests, as a guard against a page that never reports its end. */
const MAX_WINDOWS = 40;
const MARKERS = /[^]*/g;
const LINK = /【\d+†([^†】]*)(?:†[^】]*)?】/g;
const LINE = /^L(\d+)(?:@P(\d+))?: ?(.*)$/;

interface LineEntry {
	page?: number | undefined;
	text: string;
}

function cleanText(text: string): string {
	let out = text;
	if (out.includes("\uE200")) out = out.replace(MARKERS, "");
	if (out.includes("【")) out = out.replace(LINK, "$1");
	return out;
}

function postAlpha(
	entry: ProviderEntry,
	run: RunContext,
	commands: Record<string, unknown>,
	settings?: Record<string, unknown>,
) {
	return postJson(
		run,
		`${run.credentials.baseUrl}/alpha/search`,
		{ id: randomUUID(), model: entry.model, commands, settings },
		{ extraHeaders: { originator: "codex_cli_rs" }, errorCodeHint: true },
	);
}

function checkAlphaError(output: string, secrets: readonly string[]): void {
	if (!output.startsWith("Internal Error ()")) return;
	const line = output.match(/^L0: (.*)$/m)?.[1] ?? output.split("\n", 1)[0] ?? "";
	const fetchFailure = line.match(/^Failed to fetch .*: \((\d+)\) (.*)$/);
	const reason = fetchFailure
		? `${fetchFailure[1]} ${fetchFailure[2]?.trim()}`
		: line.includes("is not accessible via this tool")
			? "not indexed"
			: line.includes("invalid ref_id")
				? "invalid ref"
				: line.trim() || "open failed";
	throw new ProviderError(redact(reason, secrets));
}

function rebuild(lines: Map<number, LineEntry>, sorted: boolean): string {
	const ordered = sorted ? lines.values() : [...lines.entries()].sort(([a], [b]) => a - b).map(([, line]) => line);
	const out: string[] = [];
	let page: number | undefined;
	for (const line of ordered) {
		if (line.page !== undefined && line.page !== page) {
			page = line.page;
			out.push(`## Page ${page + 1}`);
		}
		out.push(line.text);
	}
	return out.join("\n");
}

export const sub2apiSearch: ProviderDefinition = {
	requires: ["provider", "model"],
	defaults: { timeoutMs: 60_000 },
	options: { userLocation: locationOption },
	create: (entry) => ({
		search: { domains: "hard", maxCount: 0, recency: true, content: false },
		fetchExtraction: "verbatim",
		async runSearch(request, run) {
			const blocked = nonEmpty(hostsOf(request.excludeDomains, true));
			const location = userLocation(entry);
			const json = await postAlpha(
				entry,
				run,
				{
					search_query: [
						{
							q: request.query,
							recency: request.recency ? RECENCY_DAYS[request.recency] : undefined,
							domains: nonEmpty(hostsOf(request.domains)),
						},
					],
					response_length: "short",
				},
				blocked || location
					? { filters: blocked ? { blocked_domains: blocked } : undefined, user_location: location }
					: undefined,
			);
			const output = str(json, "output") ?? "";
			if (output.startsWith("Empty search results")) return { results: [] };
			checkAlphaError(output, run.credentials.secrets);
			const results: SearchHit[] = [];
			for (const item of recs(json, "results")) {
				const url = str(item, "url");
				if (str(item, "type") !== "text_result" || !url) continue;
				results.push({ title: str(item, "title") || url, url, snippet: cleanText(str(item, "snippet") ?? "") });
			}
			return { results };
		},
		async runFetch(request, run) {
			const wanted = request.offset + request.maxChars;
			const lines = new Map<number, LineEntry>();
			let meta:
				| {
						title: string | undefined;
						finalUrl: string | undefined;
						crawledAt: string | undefined;
						total: number | undefined;
				  }
				| undefined;
			let highest = -1;
			let sorted = true;
			let textChars = 0;
			let pageBreaks = 0;
			let lastPage: number | undefined;
			let lineno: number | undefined;
			let complete = false;
			let content: string | undefined;

			for (let windows = 0; windows < MAX_WINDOWS; windows++) {
				const json = await postAlpha(entry, run, { open: [{ ref_id: request.url, lineno }], response_length: "long" });
				const output = str(json, "output") ?? "";
				checkAlphaError(output, run.credentials.secrets);
				const before = lines.size;
				const header: string[] = [];
				let seenLine = false;
				let current: LineEntry | undefined;
				for (const raw of (output.endsWith("\n") ? output.slice(0, -1) : output).split("\n")) {
					const match = raw.match(LINE);
					if (match) {
						seenLine = true;
						const n = Number(match[1]);
						if (lines.has(n)) {
							current = undefined;
							continue;
						}
						const page = match[2] === undefined ? undefined : Number(match[2]);
						const text = cleanText(match[3] ?? "");
						current = { page, text };
						lines.set(n, current);
						textChars += text.length;
						if (page !== undefined && page !== lastPage) {
							pageBreaks++;
							lastPage = page;
						}
						if (n > highest) highest = n;
						else sorted = false;
					} else if (seenLine && current) {
						const cleaned = cleanText(raw);
						current.text += `\n${cleaned}`;
						textChars += 1 + cleaned.length;
					} else if (!seenLine) {
						header.push(raw);
					}
				}
				const headerMeta = header.slice(1).join(" ");
				const totalMatch = headerMeta.match(/Total lines: (\d+)/)?.[1];
				const windowTotal = totalMatch === undefined ? undefined : Number(totalMatch);
				if (!meta) {
					const titleLine = header[0]?.match(/^(.*) \((https?:\/\/[^\s)]+)\)\s*$/);
					meta = {
						title: titleLine?.[1]?.trim() || undefined,
						finalUrl: titleLine?.[2],
						crawledAt: headerMeta.match(/Crawled: ([^;]+);/)?.[1]?.trim(),
						total: windowTotal,
					};
				}
				const total = windowTotal ?? meta.total;
				if (total === undefined || highest >= total - 1 || lines.size === before) {
					complete = true;
					break;
				}
				const baseChars = lines.size === 0 ? 0 : textChars + lines.size - 1;
				if (baseChars >= wanted) break;
				if (pageBreaks > 0 && baseChars + pageBreaks * 16 >= wanted) {
					const built = rebuild(lines, sorted);
					if (built.length >= wanted) {
						content = built;
						break;
					}
				}
				lineno = highest + 1;
			}
			return {
				content: content ?? rebuild(lines, sorted),
				complete,
				extraction: "verbatim",
				title: meta?.title,
				finalUrl: meta?.finalUrl,
				crawledAt: meta?.crawledAt,
			};
		},
	}),
};
