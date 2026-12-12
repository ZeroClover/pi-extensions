import { mergeHeaders, postJson } from "../http.ts";
import { hostsOf, normalizeUrl, parseUrl } from "../sites.ts";
import { type ProviderDefinition, ProviderError, ProviderSkip, type RunContext, type SearchHit } from "../types.ts";
import { integerOption, isRecord, locationOption, nonEmpty, num, rec, recs, str, userLocation } from "../utils.ts";

async function postMessages(run: RunContext, body: Record<string, unknown>) {
	const { apiKey, baseUrl, headers } = run.credentials;
	const json = await postJson(run, `${baseUrl.replace(/\/v1$/, "")}/v1/messages`, body, {
		headers: mergeHeaders(
			{ "anthropic-version": "2023-06-01" },
			apiKey ? { "x-api-key": apiKey, authorization: `Bearer ${apiKey}` } : {},
			headers,
		),
	});
	if (!isRecord(json)) throw new ProviderError("invalid JSON response");
	return { content: recs(json, "content"), usage: rec(json, "usage") };
}

function toolError(content: unknown): string | undefined {
	return isRecord(content) && str(content, "type")?.endsWith("_error")
		? (str(content, "error_code") ?? "tool error")
		: undefined;
}

export const sub2apiClaude: ProviderDefinition = {
	requires: ["provider", "model"],
	defaults: { timeoutMs: 60_000 },
	options: { maxUses: integerOption(1, 10), userLocation: locationOption },
	create: (entry) => ({
		search: { domains: "hard", maxCount: 0, recency: false, content: false },
		fetchExtraction: "verbatim",
		async runSearch(request, run) {
			const warnings: string[] = [];
			const restricted = request.domains.length > 0;
			if (restricted && request.excludeDomains.length > 0) {
				warnings.push(
					`${entry.name}: excludeDomains were applied to the results, since the search tool cannot take both domain lists`,
				);
			}
			const response = await postMessages(run, {
				model: entry.model,
				max_tokens: 2048,
				messages: [
					{ role: "user", content: `Search the web for: ${request.query}\nAnswer concisely from the results.` },
				],
				tools: [
					{
						type: "web_search_20250305",
						name: "web_search",
						max_uses: num(entry.options, "maxUses") ?? 3,
						allowed_domains: nonEmpty(hostsOf(request.domains)),
						blocked_domains: restricted ? undefined : nonEmpty(hostsOf(request.excludeDomains, true)),
						user_location: userLocation(entry),
					},
				],
			});
			const cited = new Map<string, string>();
			const answer: string[] = [];
			const results: SearchHit[] = [];
			let emulated = false;
			for (const block of response.content) {
				const type = str(block, "type");
				if ((str(block, "id") ?? str(block, "tool_use_id") ?? "").startsWith("srvtoolu_ws_")) emulated = true;
				if (type === "text") {
					answer.push(str(block, "text") ?? "");
					for (const citation of recs(block, "citations")) {
						const url = str(citation, "url");
						const text = str(citation, "cited_text");
						if (!url || !text) continue;
						const norm = normalizeUrl(url);
						if (!cited.has(norm)) cited.set(norm, text);
					}
				} else if (type === "web_search_tool_result") {
					const { content } = block;
					const error = toolError(content);
					if (error) throw new ProviderError(`search tool error: ${error}`);
					for (const item of recs(block, "content")) {
						const url = str(item, "url");
						if (url) results.push({ title: str(item, "title") || url, url, snippet: "" });
					}
				}
			}
			if (num(rec(response.usage, "server_tool_use"), "web_search_requests") === 0) {
				throw new ProviderError("no web search performed");
			}
			if (cited.size > 0) for (const result of results) result.snippet = cited.get(normalizeUrl(result.url)) ?? "";
			if (emulated) {
				warnings.push(`${entry.name}: the gateway emulated the search; provider-side filters were not applied`);
			}
			return { results, answer: answer.join("").trim(), warnings };
		},
		async runFetch(request, run) {
			const parsed = parseUrl(request.url);
			// The fetch tool returns a PDF as the whole file in base64, which costs tens of thousands of tokens.
			if (parsed?.pathname.toLowerCase().endsWith(".pdf")) throw new ProviderSkip("unsupported: pdf");
			const wanted = request.offset + request.maxChars;
			const response = await postMessages(run, {
				model: entry.model,
				max_tokens: 256,
				messages: [{ role: "user", content: `Fetch ${request.url} with the web_fetch tool, then reply only "done".` }],
				tools: [
					{
						type: "web_fetch_20260309",
						name: "web_fetch",
						max_uses: 1,
						allowed_callers: ["direct"],
						use_cache: false,
						allowed_domains: parsed?.hostname ? [parsed.hostname] : undefined,
						max_content_tokens: 3 * wanted,
					},
				],
			});
			const block = response.content.find((i) => str(i, "type") === "web_fetch_tool_result");
			const { content: blockContent } = block ?? {};
			const error = toolError(blockContent);
			if (error) throw new ProviderError(`fetch tool error: ${error}`);
			if (num(rec(response.usage, "server_tool_use"), "web_fetch_requests") === 0 || !block) {
				throw new ProviderError("no web fetch performed");
			}
			const result = rec(block, "content");
			const doc = rec(result, "content");
			const source = rec(doc, "source");
			if (str(source, "media_type") === "application/pdf" || str(source, "type") === "base64") {
				throw new ProviderError("unsupported: pdf");
			}
			const content = str(source, "data") ?? "";
			return {
				content,
				// The tool cuts at max_content_tokens silently; text shorter than 1/3 of the token budget cannot be cut.
				complete: content.length < wanted,
				extraction: "verbatim",
				title: str(doc, "title"),
				finalUrl: str(result, "url"),
				crawledAt: str(result, "retrieved_at"),
			};
		},
	}),
};
