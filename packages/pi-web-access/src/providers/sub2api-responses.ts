/** Sub2API Responses API providers: `sub2api-codex` and `sub2api-grok`. */

import { postResponses } from "../http.ts";
import { hostsOf, isXHost, normalizeParsedUrl, normalizeUrl, parseUrl, siteHost, sitePath } from "../sites.ts";
import {
	type FetchRequest,
	type ProviderDefinition,
	ProviderError,
	type RunContext,
	type SearchHit,
	type SearchRequest,
} from "../types.ts";
import {
	booleanOption,
	enumOption,
	type JsonRecord,
	locationOption,
	nonEmpty,
	num,
	rec,
	recencyDate,
	recs,
	str,
	userLocation,
} from "../utils.ts";

/** Grok's private inline citation markers, in plain-text and XML form, and stray control tokens. */
const GROK_MARKERS =
	/\s*(?:show\s+)?render_inline_citation(?:\s+with\s+citation_id\s+is\s+\d+)?|<grok:render[\s\S]*?<\/grok:render>|<\|eos\|>/g;
const NON_HANDLES = new Set(["i", "search", "home", "hashtag"]);

interface ParsedOutput {
	text: string;
	citations: { title: string; url: string; passage: string }[];
	webSearchCalls: JsonRecord[];
	hasCustomToolCall: boolean;
}

/** Single-pass extraction of message text, url_citation passages, web_search_call items, and custom tool calls. */
function parseOutput(output: readonly JsonRecord[]): ParsedOutput {
	const textParts: string[] = [];
	const citations: { title: string; url: string; passage: string }[] = [];
	const webSearchCalls: JsonRecord[] = [];
	let hasCustomToolCall = false;
	for (const item of output) {
		const type = str(item, "type");
		if (type === "web_search_call") webSearchCalls.push(item);
		else if (type === "custom_tool_call") hasCustomToolCall = true;
		else if (type === "message") {
			for (const part of recs(item, "content")) {
				const text = str(part, "text") ?? "";
				textParts.push(text);
				let previousEnd = 0;
				for (const annotation of recs(part, "annotations")) {
					const url = str(annotation, "url");
					if (str(annotation, "type") !== "url_citation" || !url) continue;
					const start = num(annotation, "start_index") ?? 0;
					const end = num(annotation, "end_index") ?? start;
					const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
					const passage = text
						.slice(Math.max(previousEnd, lineStart), start)
						.replace(/^[\s\-*•]+/, "")
						.trim();
					previousEnd = Math.max(previousEnd, end);
					citations.push({ title: str(annotation, "title") ?? "", url, passage });
				}
			}
		}
	}
	return { text: textParts.join(""), citations, webSearchCalls, hasCustomToolCall };
}

/** Cited pages first, then uncited search sources with their host as title. */
function buildResults(
	parsed: ParsedOutput,
	formatHit: (title: string, url: string, snippet: string) => SearchHit,
): SearchHit[] {
	const seen = new Set<string>();
	const results: SearchHit[] = [];
	for (const c of parsed.citations) {
		seen.add(normalizeUrl(c.url));
		results.push(formatHit(c.title, c.url, c.passage));
	}
	for (const call of parsed.webSearchCalls) {
		for (const source of recs(rec(call, "action"), "sources")) {
			const url = str(source, "url");
			if (!url) continue;
			const parsedUrl = parseUrl(url);
			const norm = parsedUrl ? normalizeParsedUrl(parsedUrl) : url;
			if (seen.has(norm)) continue;
			seen.add(norm);
			results.push(formatHit(parsedUrl?.hostname ?? url, url, ""));
		}
	}
	return results;
}

const canonicalOpenUrl = (url: string) =>
	normalizeUrl(url)
		.replace(/^http:/, "https:")
		.replace(/\/$/, "");

async function openThroughWebSearch(
	run: RunContext,
	model: string | undefined,
	request: FetchRequest,
	toolChoice?: string,
) {
	const result = await postResponses(run, {
		model,
		input: `Open the page ${request.url} with the web search tool and reply with its complete text verbatim, as markdown. Do not summarize, shorten, translate, or add commentary.`,
		tools: [{ type: "web_search" }],
		tool_choice: toolChoice,
	});
	const parsed = parseOutput(result.output);
	const target = canonicalOpenUrl(request.url);
	const opened = parsed.webSearchCalls.some((call) => {
		const action = rec(call, "action");
		const url = str(action, "url");
		return str(action, "type") === "open_page" && url !== undefined && canonicalOpenUrl(url) === target;
	});
	if (!opened) throw new ProviderError("the model did not open the page");
	return { text: parsed.text, usage: result.usage };
}

function domainFilters(request: SearchRequest, excludeKey: string, exclusive = false) {
	const allowed = nonEmpty(hostsOf(request.domains));
	const blocked = nonEmpty(hostsOf(request.excludeDomains, true));
	const keepBlocked = blocked !== undefined && !(exclusive && request.domains.length > 0);
	if (!allowed && !keepBlocked) return undefined;
	return { ...(allowed ? { allowed_domains: allowed } : {}), ...(keepBlocked ? { [excludeKey]: blocked } : {}) };
}

export const sub2apiCodex: ProviderDefinition = {
	requires: ["provider", "model"],
	defaults: { timeoutMs: 60_000 },
	options: { userLocation: locationOption, searchContextSize: enumOption(["low", "medium", "high"]) },
	create: (entry) => ({
		search: { domains: "hard", maxCount: 0, recency: false, content: false },
		fetchExtraction: "model",
		async runSearch(request, run) {
			const result = await postResponses(run, {
				model: entry.model,
				instructions:
					"Search the web for the user's query and answer concisely from the results, citing every source you use.",
				input: request.query,
				tools: [
					{
						type: "web_search",
						filters: domainFilters(request, "blocked_domains"),
						user_location: userLocation(entry),
						search_context_size: str(entry.options, "searchContextSize"),
					},
				],
				tool_choice: "required",
				include: ["web_search_call.action.sources"],
			});
			const parsed = parseOutput(result.output);
			if (parsed.webSearchCalls.length === 0) throw new ProviderError("no web search performed");
			return {
				results: buildResults(parsed, (title, url, snippet) => ({
					title: title || (parseUrl(url)?.hostname ?? url),
					url,
					snippet,
				})),
				answer: parsed.text,
			};
		},
		async runFetch(request, run) {
			const { text } = await openThroughWebSearch(run, entry.model, request, "required");
			return { content: text, complete: true, extraction: "model" };
		},
	}),
};

function xPathname(url: string): string | undefined {
	const parsed = parseUrl(url);
	return parsed && isXHost(parsed.hostname.toLowerCase()) ? parsed.pathname : undefined;
}

function handleOf(site: string): string | undefined {
	const handle = sitePath(site).split("/")[1];
	return handle && !NON_HANDLES.has(handle) ? handle : undefined;
}

function postId(url: string): string | undefined {
	return xPathname(url)?.match(/^\/(?:[^/]+|i\/web)\/status\/(\d+)/)?.[1];
}

function repairTitle(title: string, url: string): string {
	if (title !== "" && !/^\d+$/.test(title) && !/^https?:\/\//.test(title)) return title;
	const id = postId(url);
	return id ? `x.com post ${id}` : (parseUrl(url)?.hostname ?? url);
}

function grokCost(usage: JsonRecord | undefined): number | undefined {
	const ticks = num(usage, "cost_in_usd_ticks");
	// One tick is 1e-10 USD, inferred from the magnitude of observed costs.
	return ticks === undefined ? undefined : ticks / 1e10;
}

function attributePost(url: string, singleHandle: string | undefined): string {
	const id = singleHandle ? xPathname(url)?.match(/^\/i\/(?:web\/)?status\/(\d+)/)?.[1] : undefined;
	return id ? `https://x.com/${singleHandle}/status/${id}` : url;
}

export const sub2apiGrok: ProviderDefinition = {
	requires: ["provider", "model"],
	defaults: { timeoutMs: 180_000 },
	options: { enableImageUnderstanding: booleanOption },
	create: (entry) => {
		const { enableImageUnderstanding } = entry.options;
		const imageUnderstanding = enableImageUnderstanding === true ? true : undefined;
		return {
			search: { domains: "hard", maxCount: 0, recency: true, content: false },
			fetchExtraction: "model",
			async runSearch(request, run) {
				const warnings: string[] = [];
				let xCount = 0;
				for (const site of request.domains) if (isXHost(siteHost(site))) xCount++;
				const xOnly = request.domains.length > 0 && xCount === request.domains.length;
				let tool: Record<string, unknown>;
				let singleHandle: string | undefined;
				if (xOnly) {
					const handles = [...new Set(request.domains.flatMap((site) => handleOf(site) ?? []))];
					if (handles.length === 1) singleHandle = handles[0];
					const allowed = nonEmpty(handles);
					const excluded = nonEmpty(
						request.excludeDomains.flatMap((site) =>
							isXHost(siteHost(site)) && sitePath(site).split("/").length === 2 ? (handleOf(site) ?? []) : [],
						),
					);
					tool = {
						type: "x_search",
						allowed_x_handles: allowed,
						excluded_x_handles: allowed ? undefined : excluded,
						from_date: request.recency ? recencyDate(request.recency) : undefined,
						enable_image_understanding: imageUnderstanding,
					};
				} else {
					tool = { type: "web_search", filters: domainFilters(request, "excluded_domains", true) };
					if (request.domains.length > 0 && request.excludeDomains.length > 0) {
						warnings.push(
							`${entry.name}: excludeDomains were applied to the results, since web search cannot take both domain lists`,
						);
					}
					if (xCount > 0) warnings.push(`${entry.name}: X hosts were searched through web search rather than x_search`);
					if (request.recency) {
						warnings.push(`${entry.name}: recency was ignored by web search, which has no date filter`);
					}
				}
				const result = await postResponses(run, {
					model: entry.model,
					instructions: "Answer concisely from the search results and cite every source you use.",
					input: request.query,
					tools: [tool],
					// x_search rejects any include.
					include: xOnly ? undefined : ["web_search_call.action.sources"],
				});
				const parsed = parseOutput(result.output);
				const used = num(result.usage, "num_server_side_tools_used") ?? 0;
				if (parsed.webSearchCalls.length === 0 && !parsed.hasCustomToolCall && used === 0) {
					throw new ProviderError("no web search performed");
				}
				return {
					results: buildResults(parsed, (title, url, snippet) => ({
						title: repairTitle(title, url),
						url: attributePost(url, singleHandle),
						snippet: snippet.replace(GROK_MARKERS, ""),
					})),
					answer: parsed.text.replace(GROK_MARKERS, "").trim(),
					costUsd: grokCost(result.usage),
					warnings,
				};
			},
			async runFetch(request, run) {
				const id = postId(request.url);
				let text: string;
				let usage: JsonRecord | undefined;
				if (id === undefined) {
					({ text, usage } = await openThroughWebSearch(run, entry.model, request));
				} else {
					const result = await postResponses(run, {
						model: entry.model,
						input: `Fetch the X post ${request.url} (post id ${id}) and reply with its exact full text verbatim, followed by the author's @handle and the post date. Do not paraphrase.`,
						tools: [{ type: "x_search", enable_image_understanding: imageUnderstanding }],
					});
					const parsed = parseOutput(result.output);
					if ((num(result.usage, "num_server_side_tools_used") ?? 0) === 0 && parsed.citations.length === 0) {
						throw new ProviderError("post not found");
					}
					text = parsed.text;
					usage = result.usage;
				}
				const content = text.replace(GROK_MARKERS, "").trim();
				if (id !== undefined && content === "") throw new ProviderError("no post text returned");
				return { content, complete: true, extraction: "model", costUsd: grokCost(usage) };
			},
		};
	},
};
