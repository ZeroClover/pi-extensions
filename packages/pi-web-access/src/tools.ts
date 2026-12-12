import { defineTool, type ModelRegistry } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import type { WebAccessState } from "./config.ts";
import { planChain, type RouteTarget, runChain } from "./routing.ts";
import {
	canonicalHost,
	compileSite,
	normalizeParsedUrl,
	normalizeSite,
	parseUrl,
	patternMatchesParsed,
} from "./sites.ts";
import {
	ATTEMPT_OUTCOMES,
	type ProviderEntry,
	ProviderError,
	RECENCIES,
	type RunContext,
	type SearchHit,
	type WebProvider,
} from "./types.ts";
import { isRecord, type JsonRecord, parseJson } from "./utils.ts";

/** pi-ai's `StringEnum` infers `unknown` in `Type.Object` since Pi 1.5; this emits the same schema, correctly typed. */
function stringEnum<const T extends readonly string[]>(values: T, options: { description?: string } = {}) {
	return Type.Unsafe<T[number]>({ type: "string", enum: values, ...options });
}

const providerParam = Type.Optional(
	Type.String({ description: "Configured provider name; only when the user asks for one" }),
);

const traceOutput = {
	attempts: Type.Array(
		Type.Object({
			provider: Type.String(),
			outcome: stringEnum(ATTEMPT_OUTCOMES),
			reason: Type.Optional(Type.String()),
			latencyMs: Type.Optional(Type.Number()),
		}),
	),
	warnings: Type.Array(Type.String()),
	costUsd: Type.Optional(Type.Number()),
	latencyMs: Type.Number(),
};

const searchParameters = Type.Object({
	query: Type.String({ description: "Search query" }),
	domains: Type.Optional(
		Type.Array(Type.String(), { description: "Only these sites: host or host/path, e.g. go.dev/doc, x.com/<handle>" }),
	),
	excludeDomains: Type.Optional(Type.Array(Type.String(), { description: "Sites to leave out" })),
	recency: Type.Optional(stringEnum(RECENCIES, { description: "Only pages from the last day, week, month or year" })),
	maxResults: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "Number of results, default 5" })),
	includeContent: Type.Optional(Type.Boolean({ description: "Also return page text excerpts" })),
	provider: providerParam,
});

const searchOutputSchema = Type.Object({
	provider: Type.String(),
	query: Type.String(),
	answer: Type.Optional(Type.String()),
	results: Type.Array(
		Type.Object({
			title: Type.String(),
			url: Type.String(),
			snippet: Type.String(),
			content: Type.Optional(Type.String()),
			publishedAt: Type.Optional(Type.String()),
			score: Type.Optional(Type.Number()),
		}),
	),
	...traceOutput,
});

const fetchParameters = Type.Object({
	url: Type.String({ description: "http or https URL" }),
	offset: Type.Optional(Type.Integer({ minimum: 0, description: "Character position to start from, default 0" })),
	maxChars: Type.Optional(
		Type.Integer({ minimum: 1000, maximum: 100_000, description: "Characters to return, default 20000" }),
	),
	provider: providerParam,
});

const fetchOutputSchema = Type.Object({
	provider: Type.String(),
	url: Type.String(),
	finalUrl: Type.Optional(Type.String()),
	title: Type.Optional(Type.String()),
	content: Type.String(),
	extraction: stringEnum(["verbatim", "model"]),
	totalChars: Type.Optional(Type.Number()),
	truncated: Type.Boolean(),
	nextOffset: Type.Optional(Type.Number()),
	crawledAt: Type.Optional(Type.String()),
	...traceOutput,
});

type SearchParams = Static<typeof searchParameters>;
type SearchOutput = Static<typeof searchOutputSchema>;
type CleanSearchHit = SearchOutput["results"][number];
type FetchOutput = Static<typeof fetchOutputSchema>;
type UpdateFn = ((update: { content: { type: "text"; text: string }[]; details: undefined }) => void) | undefined;

/** Omits null arguments and parses JSON-encoded `domains` / `excludeDomains` strings in a single pass. */
function prepareSearchArguments(args: unknown): SearchParams {
	let prepared: unknown = args;
	if (isRecord(args)) {
		const copy: JsonRecord = {};
		for (const [key, value] of Object.entries(args)) {
			if (value === null) continue;
			if ((key === "domains" || key === "excludeDomains") && typeof value === "string") {
				const parsed = parseJson(value);
				if (parsed === null) continue;
				copy[key] = Array.isArray(parsed) ? parsed : [value];
			} else {
				copy[key] = value;
			}
		}
		prepared = copy;
	}
	const converted = Value.Convert(searchParameters, prepared);
	if (Value.Check(searchParameters, converted)) return converted;
	const problems = [...Value.Errors(searchParameters, converted)].map(
		(error) => `${error.instancePath || "/"} ${error.message}`,
	);
	throw new Error(`Invalid web_search arguments: ${problems.join("; ")}`);
}

function extractSites(params: SearchParams) {
	const domains: string[] = [];
	const excludeDomains: string[] = [];
	const add = (list: string[], entry: string): void => {
		const site = normalizeSite(entry);
		if (site !== undefined && !list.includes(site)) list.push(site);
	};
	for (const entry of params.domains ?? []) add(domains, entry);
	for (const entry of params.excludeDomains ?? []) add(excludeDomains, entry);
	const query = params.query
		.replace(/(^|\s)(-?)site:(\S+)/g, (_match, lead: string, minus: string, site: string) => {
			add(minus === "-" ? excludeDomains : domains, site);
			return lead;
		})
		.replace(/\s+/g, " ")
		.trim();
	return { query, domains, excludeDomains };
}

/** Single-pass domain filtering, URL normalisation, deduplication, result capping, and text truncation. */
function postProcess(
	hits: readonly SearchHit[],
	domains: readonly string[],
	excludeDomains: readonly string[],
	maxResults: number,
	provider: string,
	warnings: string[],
): CleanSearchHit[] {
	const include = domains.map(compileSite);
	const exclude = excludeDomains.map(compileSite);
	const seen = new Set<string>();
	const results: CleanSearchHit[] = [];
	let dropped = 0;
	let truncated = false;
	const clip = (text: string, limit: number): string => {
		if (text.length <= limit) return text;
		truncated = true;
		return `${text.slice(0, limit)} […]`;
	};
	const matches = (url: URL): boolean => {
		if (include.length === 0 && exclude.length === 0) return true;
		const host = canonicalHost(url.hostname.toLowerCase());
		const path = url.pathname;
		return (
			(include.length === 0 || include.some((p) => patternMatchesParsed(p, host, path))) &&
			!exclude.some((p) => patternMatchesParsed(p, host, path))
		);
	};
	for (const hit of hits) {
		const parsed = parseUrl(hit.url);
		if (!parsed || !matches(parsed)) {
			dropped++;
			continue;
		}
		if (results.length >= maxResults) continue;
		const url = normalizeParsedUrl(parsed);
		if (seen.has(url)) continue;
		seen.add(url);
		const out: CleanSearchHit = { title: hit.title, url, snippet: clip(hit.snippet, 500) };
		if (hit.content) out.content = clip(hit.content, 4000);
		if (hit.publishedAt) out.publishedAt = hit.publishedAt;
		if (hit.score !== undefined) out.score = hit.score;
		results.push(out);
	}
	if (dropped > 0) {
		warnings.push(`${provider}: ${dropped} result${dropped === 1 ? "" : "s"} outside the domain filters dropped`);
	}
	if (truncated) warnings.push("some snippets or page text were truncated; web_fetch returns the full page");
	return results;
}

function renderSearch(output: SearchOutput): string {
	const lines = [`Search results for "${output.query}" from ${output.provider}:`];
	if (output.answer) lines.push("", `Answer: ${output.answer}`);
	lines.push("");
	if (output.results.length === 0) lines.push("No results.");
	output.results.forEach((result, index) => {
		lines.push(
			`${index + 1}. ${result.title}`,
			`   ${result.url}${result.publishedAt ? ` (${result.publishedAt})` : ""}`,
		);
		if (result.snippet) lines.push(`   ${result.snippet.replace(/\n+/g, " ")}`);
		if (result.content) lines.push(`   Content: ${result.content}`);
	});
	for (const warning of output.warnings) lines.push(`Note: ${warning}`);
	if (output.attempts.length > 1) {
		const tried = output.attempts
			.map((a) => `${a.provider} ${a.outcome}${a.reason ? ` (${a.reason})` : ""}`)
			.join("; ");
		lines.push(`Tried: ${tried}`);
	}
	return lines.join("\n");
}

function renderFetch(output: FetchOutput, offset: number): string {
	const size = output.totalChars === undefined ? "" : ` of ${output.totalChars}`;
	const range =
		output.content.length === 0 ? "no content" : `characters ${offset}-${offset + output.content.length}${size}`;
	const crawled = output.crawledAt ? `, crawled ${output.crawledAt}` : "";
	const title = output.title ? `${output.title} - ` : "";
	const lines = [
		`${title}${output.finalUrl ?? output.url} via ${output.provider} (${output.extraction}${crawled}), ${range}`,
	];
	if (output.content) lines.push("", output.content);
	if (output.warnings.length > 0) lines.push("", ...output.warnings.map((warning) => `Note: ${warning}`));
	return lines.join("\n");
}

export function createTools(state: WebAccessState) {
	const assertProvider = (name: string | undefined): void => {
		if (name !== undefined && !state.config.providers.has(name)) {
			const names = [...state.config.providers.keys()];
			throw new Error(`unknown provider "${name}"; configured providers: ${names.join(", ") || "(none)"}`);
		}
	};

	const executeChain = async <T>(
		tool: "web_search" | "web_fetch",
		target: RouteTarget,
		override: string | undefined,
		signal: AbortSignal | undefined,
		onUpdate: UpdateFn,
		registry: ModelRegistry,
		run: (
			entry: ProviderEntry,
			adapter: WebProvider,
			ctx: RunContext,
		) => Promise<{ outcome: "ok" | "empty"; value: T }>,
	) => {
		const plan = planChain(state.config, target, override);
		if (plan.chain.length === 0) {
			throw new Error(`no ${target.capability} provider is configured; add providers to ${state.displayPath()}`);
		}
		try {
			return await runChain(
				plan,
				async (entry, attemptSignal) => {
					const credentials = await state.resolveCredentials(entry, registry, attemptSignal);
					return run(entry, state.adapter(entry), { credentials, signal: attemptSignal });
				},
				{
					signal,
					onProgress: (message) => onUpdate?.({ content: [{ type: "text", text: message }], details: undefined }),
				},
			);
		} catch (error) {
			if (error instanceof ProviderError) throw new Error(`${tool}: ${error.message}`);
			throw error;
		}
	};

	const searchTool = defineTool({
		name: "web_search",
		label: "Web Search",
		description: "Search the web through the configured providers and return results with titles, URLs and snippets.",
		promptSnippet: "Search the web; filter by site with domains",
		promptGuidelines: [
			"web_search: use domains to target a site (x.com/<handle> for an account's posts) and provider only when the user names one.",
		],
		parameters: searchParameters,
		outputSchema: searchOutputSchema,
		prepareArguments: prepareSearchArguments,
		annotations: { readOnlyHint: true, openWorldHint: true },
		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			const started = performance.now();
			assertProvider(params.provider);
			const { query, domains, excludeDomains } = extractSites(params);
			if (query === "") throw new Error("the query is empty once site: operators are removed");
			const maxResults = params.maxResults ?? 5;
			const includeContent = params.includeContent ?? false;
			const { recency } = params;
			const outcome = await executeChain(
				"web_search",
				{ capability: "search", domains },
				params.provider,
				signal,
				onUpdate,
				ctx.modelRegistry,
				async (entry, adapter, run) => {
					const { search } = adapter;
					const warnings: string[] = [];
					if (recency && !search.recency) {
						warnings.push(`${entry.name}: recency was ignored, the provider has no date filter`);
					}
					if (includeContent && !search.content) {
						warnings.push(`${entry.name}: includeContent was ignored, the provider returns no page text`);
					}
					const wanted = search.domains === "soft" && domains.length > 0 ? maxResults * 3 : maxResults;
					const result = await adapter.runSearch(
						{
							query,
							domains,
							excludeDomains,
							recency,
							count: search.maxCount > 0 ? Math.min(wanted, search.maxCount) : wanted,
							includeContent: includeContent && search.content,
						},
						run,
					);
					if (result.warnings) warnings.push(...result.warnings);
					const results = postProcess(result.results, domains, excludeDomains, maxResults, entry.name, warnings);
					return {
						outcome: domains.length > 0 && results.length === 0 ? "empty" : "ok",
						value: { results, warnings, answer: result.answer, costUsd: result.costUsd },
					};
				},
			);
			const { value } = outcome;
			const output: SearchOutput = {
				provider: outcome.provider,
				query,
				results: value.results,
				attempts: outcome.attempts,
				warnings: value.warnings,
				latencyMs: Math.round(performance.now() - started),
			};
			if (value.answer) output.answer = value.answer;
			if (value.costUsd !== undefined) output.costUsd = value.costUsd;
			return { content: [{ type: "text", text: renderSearch(output) }], structuredContent: output, details: undefined };
		},
	});

	const fetchTool = defineTool({
		name: "web_fetch",
		label: "Web Fetch",
		description: "Read a web page as markdown or text through the configured providers; long pages continue by offset.",
		promptSnippet: "Read a URL as text; continue long pages with nextOffset",
		parameters: fetchParameters,
		outputSchema: fetchOutputSchema,
		annotations: { readOnlyHint: true, openWorldHint: true },
		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			const started = performance.now();
			const url = parseUrl(params.url.trim());
			if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
				throw new Error("only http and https URLs are supported");
			}
			assertProvider(params.provider);
			const targetUrl = url.toString();
			const offset = params.offset ?? 0;
			const maxChars = params.maxChars ?? 20_000;
			const outcome = await executeChain(
				"web_fetch",
				{ capability: "fetch", url },
				params.provider,
				signal,
				onUpdate,
				ctx.modelRegistry,
				async (_entry, adapter, run) => {
					const page = await adapter.runFetch({ url: targetUrl, offset, maxChars }, run);
					if (page.content.trim() === "") throw new ProviderError("no text returned");
					if (offset >= page.content.length && !page.complete) {
						throw new ProviderError(
							`could not reach offset ${offset} (the provider returned ${page.content.length} characters of a longer page)`,
						);
					}
					return { outcome: "ok", value: page };
				},
			);
			const page = outcome.value;
			const warnings = [...(page.warnings ?? [])];
			if (page.extraction === "model") {
				warnings.push(
					`${outcome.provider}: the content is a model's rendition of the page and may be incomplete or inexact`,
				);
			}
			const text = page.content;
			const pastEnd = offset >= text.length;
			const content = pastEnd ? "" : text.slice(offset, offset + maxChars);
			const nextOffset = offset + content.length;
			const truncated = !pastEnd && (nextOffset < text.length || !page.complete);
			if (pastEnd) warnings.push(`offset ${offset} is past the end of the page (${text.length} characters)`);
			else if (truncated) {
				warnings.push(`the page continues; call web_fetch again with offset ${nextOffset} for the next part`);
			}
			const output: FetchOutput = {
				provider: outcome.provider,
				url: targetUrl,
				content,
				extraction: page.extraction,
				truncated,
				attempts: outcome.attempts,
				warnings,
				latencyMs: Math.round(performance.now() - started),
			};
			if (page.finalUrl) output.finalUrl = page.finalUrl;
			if (page.title) output.title = page.title;
			if (page.complete && page.extraction === "verbatim") output.totalChars = text.length;
			if (truncated) output.nextOffset = nextOffset;
			if (page.crawledAt) output.crawledAt = page.crawledAt;
			if (page.costUsd !== undefined) output.costUsd = page.costUsd;
			return {
				content: [{ type: "text", text: renderFetch(output, offset) }],
				structuredContent: output,
				details: undefined,
			};
		},
	});

	return [searchTool, fetchTool] as const;
}
