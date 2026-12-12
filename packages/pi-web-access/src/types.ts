/** Core request, result, provider, and configuration types for pi-web-access. */

export const RECENCIES = ["day", "week", "month", "year"] as const;
export type Recency = (typeof RECENCIES)[number];

export const PROVIDER_TYPES = [
	"sub2api-search",
	"sub2api-codex",
	"sub2api-claude",
	"sub2api-grok",
	"deepseek",
	"exa",
] as const;
export type ProviderType = (typeof PROVIDER_TYPES)[number];

export const ATTEMPT_OUTCOMES = ["ok", "empty", "error", "skipped"] as const;
export type Capability = "search" | "fetch";
export type Extraction = "verbatim" | "model";

export interface SitePattern {
	readonly rawHost: string;
	readonly canonical: string;
	readonly dotCanonical: string;
	readonly suffix: boolean;
	readonly path: string;
	readonly pathPrefix: string;
	readonly xPostId: string | undefined;
}

export interface SearchRequest {
	query: string;
	domains: string[];
	excludeDomains: string[];
	recency?: Recency | undefined;
	count: number;
	includeContent: boolean;
}

export interface SearchHit {
	title: string;
	url: string;
	snippet: string;
	content?: string | undefined;
	publishedAt?: string | undefined;
	score?: number | undefined;
}

export interface ProviderSearchResult {
	results: SearchHit[];
	answer?: string | undefined;
	costUsd?: number | undefined;
	warnings?: string[] | undefined;
}

export interface FetchRequest {
	url: string;
	offset: number;
	maxChars: number;
}

export interface ProviderFetchResult {
	content: string;
	complete: boolean;
	extraction: Extraction;
	title?: string | undefined;
	finalUrl?: string | undefined;
	crawledAt?: string | undefined;
	costUsd?: number | undefined;
	warnings?: string[] | undefined;
}

export interface Credentials {
	apiKey?: string | undefined;
	headers: Record<string, string>;
	baseUrl: string;
	secrets: string[];
}

export interface RunContext {
	credentials: Credentials;
	signal: AbortSignal;
}

export interface WebProvider {
	readonly search: { domains: "hard" | "soft"; maxCount: number; recency: boolean; content: boolean };
	readonly fetchExtraction: Extraction;
	runSearch(request: SearchRequest, run: RunContext): Promise<ProviderSearchResult>;
	runFetch(request: FetchRequest, run: RunContext): Promise<ProviderFetchResult>;
}

export type Attempt = {
	provider: string;
	outcome: (typeof ATTEMPT_OUTCOMES)[number];
	reason?: string;
	latencyMs?: number;
};

/** A failed attempt: the request was sent or attempted and failed. */
export class ProviderError extends Error {}

/** A provider that cannot serve this call and was passed over without a request. */
export class ProviderSkip extends Error {}

export interface ProviderEntry {
	name: string;
	type: ProviderType;
	provider?: string;
	model?: string;
	apiKey?: string;
	baseUrl?: string;
	timeoutMs: number;
	options: Record<string, unknown>;
}

export interface OptionSpec {
	expected: string;
	valid(value: unknown): boolean;
}

export interface ProviderDefinition {
	requires: readonly ("provider" | "model")[];
	defaults: { provider?: string; apiKey?: string; baseUrl?: string; timeoutMs: number };
	options: Record<string, OptionSpec>;
	create(entry: ProviderEntry): WebProvider;
}

export interface SiteRule {
	name: string;
	sites: string[];
	patterns: SitePattern[];
	search?: string[];
	fetch?: string[];
}

export interface WebAccessConfig {
	/** Providers in declaration order, indexed by name. */
	providers: ReadonlyMap<string, ProviderEntry>;
	search: string[];
	fetch: string[];
	rules: SiteRule[];
}
