import { canonicalHost, compileSite, parseUrl, patternMatchesParsed } from "./sites.ts";
import {
	type Attempt,
	type ProviderEntry,
	ProviderError,
	ProviderSkip,
	type SitePattern,
	type WebAccessConfig,
} from "./types.ts";
import { errorMessage } from "./utils.ts";

export type RouteTarget = { capability: "search"; domains: readonly string[] } | { capability: "fetch"; url: URL };

type PreparedDomain = { suffix: true; canonical: string } | { suffix: false; host: string; path: string };

interface Plan {
	chain: ProviderEntry[];
	fallback: boolean;
}

function matchesDomain(pattern: SitePattern, domain: PreparedDomain): boolean {
	return domain.suffix
		? pattern.suffix && pattern.path === "" && domain.canonical.endsWith(pattern.canonical)
		: patternMatchesParsed(pattern, domain.host, domain.path);
}

/** Selects the provider chain: per-call override, else the first matching rule's chain, else the default chain. */
export function planChain(config: WebAccessConfig, target: RouteTarget, override?: string): Plan {
	const resolve = (names: readonly string[]): ProviderEntry[] => {
		const out: ProviderEntry[] = [];
		for (const name of names) {
			const entry = config.providers.get(name);
			if (entry) out.push(entry);
		}
		return out;
	};
	if (override !== undefined) return { chain: resolve([override]), fallback: false };
	let matched: (typeof config.rules)[number] | undefined;
	if (config.rules.length > 0) {
		if (target.capability === "fetch") {
			const host = canonicalHost(target.url.hostname.toLowerCase());
			const path = target.url.pathname;
			matched = config.rules.find((rule) => rule.patterns.some((p) => patternMatchesParsed(p, host, path)));
		} else if (target.domains.length > 0) {
			const domains: PreparedDomain[] = [];
			for (const entry of target.domains) {
				const site = compileSite(entry);
				if (site.suffix) domains.push({ suffix: true, canonical: site.canonical });
				else {
					const url = parseUrl(`https://${site.rawHost}${site.path}`);
					if (url) domains.push({ suffix: false, host: canonicalHost(url.hostname.toLowerCase()), path: url.pathname });
				}
			}
			matched = config.rules.find((rule) => rule.patterns.some((p) => domains.some((d) => matchesDomain(p, d))));
		}
	}
	const chain = matched?.[target.capability];
	return { chain: resolve(chain ?? config[target.capability]), fallback: true };
}

function abortError(signal: AbortSignal): Error {
	return signal.reason instanceof Error ? signal.reason : new Error("This operation was aborted");
}

/** Tries each provider under the call's abort signal and the provider's `timeoutMs`. */
export async function runChain<T>(
	plan: Plan,
	attempt: (entry: ProviderEntry, signal: AbortSignal) => Promise<{ outcome: "ok" | "empty"; value: T }>,
	options: { signal: AbortSignal | undefined; onProgress?: (message: string) => void },
): Promise<{ value: T; provider: string; attempts: Attempt[] }> {
	const attempts: Attempt[] = [];
	let lastEmpty: { value: T; provider: string } | undefined;
	for (const [index, entry] of plan.chain.entries()) {
		if (options.signal?.aborted) throw abortError(options.signal);
		const timeout = AbortSignal.timeout(entry.timeoutMs);
		const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
		const started = performance.now();
		const elapsed = (): number => Math.round(performance.now() - started);
		let failure: Attempt;
		try {
			const result = await attempt(entry, signal);
			attempts.push({ provider: entry.name, outcome: result.outcome, latencyMs: elapsed() });
			if (result.outcome === "ok") return { value: result.value, provider: entry.name, attempts };
			lastEmpty = { value: result.value, provider: entry.name };
			continue;
		} catch (error) {
			if (options.signal?.aborted) throw abortError(options.signal);
			if (error instanceof ProviderSkip) {
				failure = { provider: entry.name, outcome: "skipped", reason: error.message };
			} else {
				const reason = timeout.aborted
					? `timeout after ${entry.timeoutMs} ms`
					: error instanceof ProviderError
						? error.message
						: `unexpected error: ${errorMessage(error)}`;
				failure = { provider: entry.name, outcome: "error", reason, latencyMs: elapsed() };
			}
		}
		attempts.push(failure);
		if (!plan.fallback) break;
		const next = plan.chain[index + 1];
		if (next) options.onProgress?.(`${entry.name} failed (${failure.reason}); trying ${next.name}`);
	}
	if (lastEmpty) return { ...lastEmpty, attempts };
	const message =
		plan.fallback && attempts.length > 1
			? `every provider failed:\n${attempts.map((a) => `${a.provider}: ${a.outcome} (${a.reason ?? "no reason"})`).join("\n")}`
			: `provider ${attempts[0]?.provider ?? "?"} failed: ${attempts[0]?.reason ?? "no reason"}`;
	throw new ProviderError(message);
}
