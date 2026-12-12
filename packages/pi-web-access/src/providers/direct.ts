/** Direct REST API providers: DeepSeek Search/Fetch and Exa Search/Contents. */

import { mergeHeaders, postJson } from "../http.ts";
import { hostsOf } from "../sites.ts";
import {
	type ProviderDefinition,
	ProviderError,
	type RunContext,
	type SearchHit,
	type SearchRequest,
} from "../types.ts";
import { enumOption, integerOption, isoDate, nonEmpty, num, rec, recencyDate, recs, str } from "../utils.ts";

const DS_QUERY_LIMIT = 128;
const DS_HINTS = { 401: "invalid or missing API key", 402: "account balance is insufficient", 429: "rate limited" };
const DS_ESCAPES = /\\([!-/:-@[-`{-~])/g;
const EXA_CATEGORIES = ["company", "publication", "news", "personal site", "financial report", "people"];
const EXA_HINTS = { 401: "key rejected or missing", 402: "key rejected or missing" };

/** Composes `site:`, `-site:`, and `after:` within DeepSeek's 128-character limit in one pass. */
function composeDeepSeekQuery(request: SearchRequest, now: Date) {
	const warnings: string[] = [];
	let text = request.query.trim();
	if (text.length > DS_QUERY_LIMIT) {
		const cut = text.slice(0, DS_QUERY_LIMIT + 1).lastIndexOf(" ");
		text = text.slice(0, cut > 0 ? cut : DS_QUERY_LIMIT).trim();
		warnings.push(`deepseek: the query was cut to ${text.length} characters (the API accepts ${DS_QUERY_LIMIT})`);
	}
	const sites = hostsOf(request.domains);
	const excluded = hostsOf(request.excludeDomains, true);
	const after = request.recency ? recencyDate(request.recency, now) : undefined;
	let budget = DS_QUERY_LIMIT - text.length;
	let keptAfter = false;
	let keptSites = 0;
	let keptExcluded = 0;
	const afterCost = after ? 7 + after.length : 0;
	if (afterCost <= budget) {
		budget -= afterCost;
		keptAfter = after !== undefined;
		for (const host of sites) {
			const cost = (keptSites === 0 ? 6 : 9) + host.length;
			if (cost > budget) break;
			budget -= cost;
			keptSites++;
		}
		if (keptSites === sites.length) {
			for (const host of excluded) {
				if (7 + host.length > budget) break;
				budget -= 7 + host.length;
				keptExcluded++;
			}
		}
	}
	const parts = [
		text,
		sites
			.slice(0, keptSites)
			.map((h) => `site:${h}`)
			.join(" OR "),
		...excluded.slice(0, keptExcluded).map((h) => `-site:${h}`),
		keptAfter && after ? `after:${after}` : "",
	].filter(Boolean);
	const moved = (what: string) =>
		warnings.push(`deepseek: ${what} applied to the results instead of the query (${DS_QUERY_LIMIT}-character limit)`);
	if (keptExcluded < excluded.length) moved(`-site: filters for ${excluded.slice(keptExcluded).join(", ")}`);
	if (keptSites < sites.length) moved(`site: filters for ${sites.slice(keptSites).join(", ")}`);
	const clientAfter = after && !keptAfter ? after : undefined;
	if (clientAfter) moved(`recency (after:${clientAfter})`);
	return { query: parts.join(" "), clientAfter, warnings };
}

export const deepseek: ProviderDefinition = {
	requires: [],
	defaults: { provider: "deepseek", baseUrl: "https://api.deepseek.com/v1", timeoutMs: 60_000 },
	options: {},
	create: () => ({
		search: { domains: "soft", maxCount: 50, recency: true, content: true },
		fetchExtraction: "verbatim",
		async runSearch(request, run) {
			const { query, clientAfter, warnings } = composeDeepSeekQuery(request, new Date());
			const json = await postJson(
				run,
				`${run.credentials.baseUrl}/tools/search`,
				{
					query,
					count: Math.min(50, Math.max(1, request.count)),
					need_content: request.includeContent || undefined,
				},
				{ hints: DS_HINTS },
			);
			const results: SearchHit[] = [];
			for (const item of recs(json, "results")) {
				const url = str(item, "url");
				if (!url) continue;
				const publishedAt = isoDate(str(item, "date"));
				if (clientAfter !== undefined && publishedAt !== undefined && publishedAt < clientAfter) continue;
				const summary = str(item, "summary") ?? "";
				results.push({
					title: str(item, "title") || url,
					url,
					snippet: str(item, "snippet") || summary,
					content: request.includeContent ? str(item, "content") || summary || undefined : undefined,
					publishedAt,
					score: num(item, "rerank_score"),
				});
			}
			return { results, warnings };
		},
		async runFetch(request, run) {
			const json = await postJson(
				run,
				`${run.credentials.baseUrl}/tools/fetch`,
				{ url: request.url },
				{ hints: DS_HINTS },
			);
			return {
				content: (str(json, "content") ?? "").replace(DS_ESCAPES, "$1"),
				complete: true,
				extraction: "verbatim",
				title: str(json, "title"),
			};
		},
	}),
};

function postExa(run: RunContext, path: string, body: unknown) {
	const { apiKey, baseUrl, headers } = run.credentials;
	return postJson(run, `${baseUrl}/${path}`, body, {
		headers: mergeHeaders(apiKey ? { "x-api-key": apiKey } : {}, headers),
		hints: EXA_HINTS,
		retryAfter: true,
	});
}

export const exa: ProviderDefinition = {
	requires: [],
	defaults: { apiKey: "$EXA_API_KEY", baseUrl: "https://api.exa.ai", timeoutMs: 60_000 },
	options: {
		searchType: enumOption(["lite", "auto"]),
		category: enumOption(EXA_CATEGORIES),
		maxAgeHours: integerOption(0, 8760),
	},
	create: (entry) => ({
		search: { domains: "hard", maxCount: 100, recency: true, content: true },
		fetchExtraction: "verbatim",
		async runSearch(request, run) {
			const json = await postExa(run, "search", {
				query: request.query,
				type: str(entry.options, "searchType") ?? "lite",
				numResults: request.count,
				contents: {
					highlights: { maxCharacters: 400 },
					text: request.includeContent ? { maxCharacters: 4000 } : undefined,
				},
				includeDomains: nonEmpty(request.domains),
				excludeDomains: nonEmpty(request.excludeDomains),
				startPublishedDate: request.recency ? recencyDate(request.recency) : undefined,
				category: str(entry.options, "category"),
			});
			const results: SearchHit[] = [];
			for (const item of recs(json, "results")) {
				const url = str(item, "url");
				if (!url) continue;
				const text = str(item, "text");
				const { highlights: raw } = item;
				const highlights = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
				results.push({
					title: str(item, "title") || url,
					url,
					snippet: highlights.join(" … ") || str(item, "summary") || (text ?? "").slice(0, 500),
					content: request.includeContent && text ? text : undefined,
					publishedAt: isoDate(str(item, "publishedDate")),
				});
			}
			return {
				results,
				warnings: request.recency
					? [`${entry.name}: Exa excludes pages without a publication date when a date filter is used`]
					: [],
				costUsd: num(rec(json, "costDollars"), "total"),
			};
		},
		async runFetch(request, run) {
			const maxAgeHours = num(entry.options, "maxAgeHours") ?? 24;
			const window = request.offset + request.maxChars;
			const requestedAt = new Date().toISOString();
			const json = await postExa(run, "contents", {
				urls: [request.url],
				// One character past the window tells whether the page continues.
				text: { maxCharacters: window + 1 },
				maxAgeHours,
				livecrawlTimeout: 15_000,
			});
			const status = recs(json, "statuses")[0];
			if (str(status, "status") === "error") {
				const error = rec(status, "error");
				const parts = [str(error, "tag"), num(error, "httpStatusCode")].filter((p) => p !== undefined);
				throw new ProviderError(parts.length > 0 ? parts.join(" ") : "fetch failed");
			}
			const page = recs(json, "results")[0];
			const content = str(page, "text") ?? "";
			const source = str(status, "source");
			return {
				content,
				complete: content.length <= window,
				extraction: "verbatim",
				title: str(page, "title"),
				crawledAt: source === "crawled" ? requestedAt : undefined,
				costUsd: num(rec(json, "costDollars"), "total"),
				warnings:
					source === "cached"
						? [`${entry.name}: the page came from Exa's cache and is at most ${maxAgeHours} hours old`]
						: [],
			};
		},
	}),
};
