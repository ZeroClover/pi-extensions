/** Site patterns (`.cn`, `github.com`, `github.com/golang`), URL normalisation, and host extraction. */

import type { SitePattern } from "./types.ts";

/** A post URL path: `/<user>/status/<id>`, `/i/status/<id>` or `/i/web/status/<id>`, nothing after the id. */
const X_POST = /^\/(?:[^/]+|i\/web)\/status\/(\d+)\/?$/;
const TRACKING = /^(utm_.*|fbclid|gclid)$/i;
const TRACKING_IN_QUERY = /[?&](?:utm_|fbclid|gclid)/i;

/** Normalises a pattern or domain entry: lower-case host, without scheme, query, fragment or trailing slash. */
export function normalizeSite(entry: string): string | undefined {
	const text = entry
		.trim()
		.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
		.replace(/[?#].*$/, "")
		.replace(/\/+$/, "");
	if (text === "" || text === ".") return undefined;
	const slash = text.indexOf("/");
	return slash < 0 ? text.toLowerCase() : `${text.slice(0, slash).toLowerCase()}${text.slice(slash)}`;
}

/** twitter.com serves X under its old name and redirects to x.com, so both names denote the same site. */
export function canonicalHost(host: string): string {
	return host === "twitter.com" || host.endsWith(".twitter.com") ? `${host.slice(0, -11)}x.com` : host;
}

export function isXHost(host: string): boolean {
	const canonical = canonicalHost(host);
	return canonical === "x.com" || canonical.endsWith(".x.com");
}

function xPostIdOf(canonical: string, path: string): string | undefined {
	return canonical === "x.com" || canonical.endsWith(".x.com") ? path.match(X_POST)?.[1] : undefined;
}

export function siteHost(site: string): string {
	const slash = site.indexOf("/");
	return (slash < 0 ? site : site.slice(0, slash)).replace(/:\d+$/, "");
}

export function sitePath(site: string): string {
	const slash = site.indexOf("/");
	return slash < 0 ? "" : site.slice(slash);
}

/** Pre-parses a normalised site pattern so repeated matching allocates nothing. */
export function compileSite(site: string): SitePattern {
	const slash = site.indexOf("/");
	const rawHost = (slash < 0 ? site : site.slice(0, slash)).replace(/:\d+$/, "");
	const path = slash < 0 ? "" : site.slice(slash);
	const suffix = rawHost.startsWith(".");
	const canonical = canonicalHost(rawHost);
	return {
		rawHost,
		canonical,
		dotCanonical: `.${canonical}`,
		suffix,
		path,
		pathPrefix: path ? `${path}/` : "",
		xPostId: suffix ? undefined : xPostIdOf(canonical, path),
	};
}

/** The distinct hostnames of site patterns (`go.dev/doc` → `go.dev`), without suffix patterns. */
export function hostsOf(sites: readonly string[], pathlessOnly = false): string[] {
	const hosts: string[] = [];
	for (const site of sites) {
		if (pathlessOnly && site.includes("/")) continue;
		const host = siteHost(site);
		if (host !== "" && !host.startsWith(".") && !hosts.includes(host)) hosts.push(host);
	}
	return hosts;
}

export function patternMatchesParsed(pattern: SitePattern, host: string, path: string): boolean {
	const hostOk = pattern.suffix
		? host.endsWith(pattern.canonical)
		: host === pattern.canonical || host.endsWith(pattern.dotCanonical);
	if (hostOk && (pattern.path === "" || path === pattern.path || path.startsWith(pattern.pathPrefix))) return true;
	// X cites one post as `x.com/i/status/<id>` as well as `x.com/<user>/status/<id>`; the id alone identifies it.
	return pattern.xPostId !== undefined && pattern.xPostId === xPostIdOf(host, path);
}

export function parseUrl(text: string): URL | undefined {
	try {
		return new URL(text);
	} catch {
		return undefined;
	}
}

/** Normalises a freshly parsed URL in place: removes fragment and tracking parameters. */
export function normalizeParsedUrl(url: URL): string {
	url.hash = "";
	if (url.search && (url.search.includes("%") || TRACKING_IN_QUERY.test(url.search))) {
		for (const key of [...url.searchParams.keys()]) {
			if (TRACKING.test(key)) url.searchParams.delete(key);
		}
	}
	return url.toString();
}

export function normalizeUrl(text: string): string {
	const url = parseUrl(text);
	return url ? normalizeParsedUrl(url) : text;
}
