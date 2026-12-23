import { readFile } from "node:fs/promises";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import { CredentialStore } from "./credentials.ts";
import { deepseek, exa } from "./providers/direct.ts";
import { sub2apiClaude } from "./providers/sub2api-claude.ts";
import { sub2apiCodex, sub2apiGrok } from "./providers/sub2api-responses.ts";
import { sub2apiSearch } from "./providers/sub2api-search.ts";
import { compileSite, normalizeSite } from "./sites.ts";
import {
	type Capability,
	type Credentials,
	PROVIDER_TYPES,
	type ProviderDefinition,
	type ProviderEntry,
	type ProviderType,
	type SiteRule,
	type WebAccessConfig,
	type WebProvider,
} from "./types.ts";
import { errorMessage, integerOption, isRecord, str } from "./utils.ts";

export const CONFIG_FILE_NAME = "pi-web-access.json";

const PROVIDER_DEFINITIONS: Record<ProviderType, ProviderDefinition> = {
	"sub2api-search": sub2apiSearch,
	"sub2api-codex": sub2apiCodex,
	"sub2api-claude": sub2apiClaude,
	"sub2api-grok": sub2apiGrok,
	deepseek,
	exa,
};

const TOP_KEYS = new Set(["providers", "search", "fetch", "rules"]);
const COMMON_KEYS = new Set(["type", "provider", "model", "apiKey", "baseUrl", "timeoutMs"]);
const RULE_KEYS = new Set(["name", "sites", "search", "fetch"]);
const TIMEOUT_SPEC = integerOption(1000, 600_000);

export const emptyConfig = (): WebAccessConfig => ({ providers: new Map(), search: [], fetch: [], rules: [] });

function isProviderType(value: unknown): value is ProviderType {
	return typeof value === "string" && (PROVIDER_TYPES as readonly string[]).includes(value);
}

function parseProvider(name: string, value: unknown, warn: (message: string) => void): ProviderEntry | undefined {
	const where = `providers.${name}`;
	const drop = (reason: string): undefined => {
		warn(`${where}: ${reason}; provider ignored`);
		return undefined;
	};
	if (/\s/.test(name) || name === "") return drop("provider names cannot be empty or contain whitespace");
	if (!isRecord(value)) return drop("expected an object");
	const { type, timeoutMs } = value;
	if (!isProviderType(type)) {
		return drop(`unknown type ${JSON.stringify(type)}; expected one of ${PROVIDER_TYPES.join(", ")}`);
	}
	const def = PROVIDER_DEFINITIONS[type];
	const entry: ProviderEntry = { name, type, timeoutMs: def.defaults.timeoutMs, options: {} };
	for (const key of Object.keys(value)) {
		if (!COMMON_KEYS.has(key) && !(key in def.options)) warn(`${where}: ${key} is unknown for type ${type}; ignored`);
	}
	for (const key of ["provider", "model", "apiKey", "baseUrl"] as const) {
		const raw = value[key];
		if (raw === undefined) continue;
		if (typeof raw !== "string" || raw.trim() === "") return drop(`${key} must be a non-empty string`);
		entry[key] = raw.trim();
	}
	if (entry.baseUrl !== undefined) {
		if (!/^https?:\/\//.test(entry.baseUrl)) return drop("baseUrl must be an http or https URL");
		entry.baseUrl = entry.baseUrl.replace(/\/+$/, "");
	}
	if (timeoutMs !== undefined) {
		if (TIMEOUT_SPEC.valid(timeoutMs) && typeof timeoutMs === "number") entry.timeoutMs = timeoutMs;
		else warn(`${where}: timeoutMs must be ${TIMEOUT_SPEC.expected}; using ${entry.timeoutMs}`);
	}
	for (const [key, spec] of Object.entries(def.options)) {
		const option = value[key];
		if (option === undefined) continue;
		if (!spec.valid(option)) return drop(`${key} must be ${spec.expected}`);
		entry.options[key] = option;
	}
	if (entry.provider === undefined && entry.apiKey === undefined) {
		if (def.defaults.provider !== undefined) entry.provider = def.defaults.provider;
		else if (def.defaults.apiKey !== undefined) entry.apiKey = def.defaults.apiKey;
	}
	for (const required of def.requires) {
		if (entry[required] === undefined) return drop(`a ${type} provider needs ${required}`);
	}
	return entry;
}

function knownNames(
	value: unknown,
	where: string,
	declared: ReadonlyMap<string, ProviderEntry>,
	warn: (message: string) => void,
): string[] | undefined {
	if (!Array.isArray(value)) {
		warn(`${where}: expected an array of provider names; ignored`);
		return undefined;
	}
	const names: string[] = [];
	for (const name of value) {
		if (typeof name !== "string" || !declared.has(name)) {
			warn(`${where}: ${JSON.stringify(name)} is not a configured provider; removed`);
		} else if (!names.includes(name)) names.push(name);
	}
	return names;
}

function parseRule(
	value: unknown,
	index: number,
	declared: ReadonlyMap<string, ProviderEntry>,
	warn: (message: string) => void,
): SiteRule | undefined {
	const drop = (prefix: string, reason: string): undefined => {
		warn(`${prefix}: ${reason}; rule ignored`);
		return undefined;
	};
	if (!isRecord(value)) return drop(`rules[${index}]`, "expected an object");
	const name = str(value, "name")?.trim();
	if (!name) return drop(`rules[${index}]`, "name must be a non-empty string");
	const where = `rules.${name}`;
	for (const key of Object.keys(value)) if (!RULE_KEYS.has(key)) warn(`${where}: ${key} is unknown; ignored`);
	const { sites: rawSites } = value;
	const sites: string[] = [];
	for (const site of Array.isArray(rawSites) ? rawSites : []) {
		const normalized = typeof site === "string" ? normalizeSite(site) : undefined;
		if (normalized === undefined) warn(`${where}.sites: ${JSON.stringify(site)} is not a site pattern; ignored`);
		else sites.push(normalized);
	}
	if (sites.length === 0) return drop(where, "sites must be a non-empty array of site patterns");
	const rule: SiteRule = { name, sites, patterns: sites.map(compileSite) };
	for (const cap of ["search", "fetch"] as const) {
		if (value[cap] === undefined) continue;
		const names = knownNames(value[cap], `${where}.${cap}`, declared, warn);
		if (names && names.length > 0) rule[cap] = names;
	}
	return rule.search || rule.fetch ? rule : drop(where, "no configured provider left for search or fetch");
}

/** Reads and parses the configuration file; every problem yields one warning and drops or defaults only its target. */
export async function loadConfig(path: string) {
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch (error) {
		const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
		return {
			config: emptyConfig(),
			warnings: missing ? [] : [`pi-web-access: cannot read ${path}: ${errorMessage(error)}`],
			found: !missing,
		};
	}
	const warnings: string[] = [];
	const warn = (message: string) => warnings.push(`pi-web-access: ${path}: ${message}`);
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch (error) {
		warn(`invalid JSON (${errorMessage(error)}); no provider is configured`);
		return { config: emptyConfig(), warnings, found: true };
	}
	if (!isRecord(json)) {
		warn("expected a JSON object; no provider is configured");
		return { config: emptyConfig(), warnings, found: true };
	}
	for (const key of Object.keys(json)) if (!TOP_KEYS.has(key)) warn(`${key}: unknown setting; ignored`);

	const { providers: rawProviders, rules: rawRules } = json;
	const providers = new Map<string, ProviderEntry>();
	if (isRecord(rawProviders)) {
		for (const [name, value] of Object.entries(rawProviders)) {
			const entry = parseProvider(name, value, warn);
			if (entry) providers.set(entry.name, entry);
		}
	} else if (rawProviders !== undefined) {
		warn("providers: expected an object of provider name to provider entry; ignored");
	}
	const defaultOrder = [...providers.keys()];
	const chainFor = (cap: Capability) =>
		json[cap] === undefined ? [...defaultOrder] : (knownNames(json[cap], cap, providers, warn) ?? [...defaultOrder]);
	const search = chainFor("search");
	const fetch = chainFor("fetch");
	const rules: SiteRule[] = [];
	if (Array.isArray(rawRules)) {
		rawRules.forEach((value, index) => {
			const rule = parseRule(value, index, providers, warn);
			if (rule) rules.push(rule);
		});
	} else if (rawRules !== undefined) {
		warn("rules: expected an array; ignored");
	}
	return { config: { providers, search, fetch, rules }, warnings, found: true };
}

/** What one session knows: configuration, instantiated adapters, and cached credentials. */
export class WebAccessState {
	path: string | undefined;
	found = false;
	config: WebAccessConfig = emptyConfig();
	private credentials = new CredentialStore();
	private adapters = new Map<string, WebProvider>();

	reset(path: string, config: WebAccessConfig, found: boolean): void {
		this.path = path;
		this.config = config;
		this.found = found;
		this.credentials = new CredentialStore();
		this.adapters = new Map(
			[...config.providers.values()].map((entry) => [entry.name, PROVIDER_DEFINITIONS[entry.type].create(entry)]),
		);
	}

	clear(): void {
		this.reset(this.path ?? "", emptyConfig(), false);
	}

	adapter(entry: ProviderEntry): WebProvider {
		const adapter = this.adapters.get(entry.name);
		if (!adapter) throw new Error(`no adapter for provider ${entry.name}`);
		return adapter;
	}

	resolveCredentials(entry: ProviderEntry, registry: ModelRegistry, signal: AbortSignal): Promise<Credentials> {
		return this.credentials.resolve(entry, registry, signal, PROVIDER_DEFINITIONS[entry.type].defaults.baseUrl);
	}

	displayPath(): string {
		return this.path ?? CONFIG_FILE_NAME;
	}

	/** The `/web-access` status report: providers, capabilities, credential status, chains, and rules; no secrets. */
	renderStatus(registry: ModelRegistry): string {
		const path = this.displayPath();
		const { providers, search, fetch, rules } = this.config;
		if (providers.size === 0) {
			const reason = this.found ? "it declares no usable provider" : "the file does not exist";
			return `pi-web-access: no provider is configured; expected configuration file: ${path} (${reason})`;
		}
		const lines = [`pi-web-access: ${path}`, "providers:"];
		for (const entry of providers.values()) {
			const source = entry.apiKey !== undefined ? "key from apiKey" : `Pi provider ${entry.provider}`;
			const { search: caps, fetchExtraction } = this.adapter(entry);
			const searchCaps = [`domains ${caps.domains}`, caps.recency ? "recency" : "", caps.content ? "content" : ""]
				.filter(Boolean)
				.join(", ");
			lines.push(
				`  ${entry.name} (${entry.type}${entry.model ? `, ${entry.model}` : ""}; ${source}): ${this.credentials.status(entry, registry, PROVIDER_DEFINITIONS[entry.type].defaults.baseUrl)}`,
				`    search (${searchCaps}), fetch (${fetchExtraction}); timeout ${entry.timeoutMs} ms`,
			);
		}
		lines.push(
			`search chain: ${search.join(", ") || "(none)"}`,
			`fetch chain: ${fetch.join(", ") || "(none)"}`,
			rules.length === 0 ? "rules: (none)" : "rules:",
		);
		for (const rule of rules) {
			const chains = [
				rule.search ? `search: ${rule.search.join(", ")}` : "",
				rule.fetch ? `fetch: ${rule.fetch.join(", ")}` : "",
			]
				.filter(Boolean)
				.join("; ");
			lines.push(`  ${rule.name}: ${rule.sites.join(", ")} -> ${chains}`);
		}
		lines.push("Edits to the file take effect after /reload or in a new session.");
		return lines.join("\n");
	}
}
