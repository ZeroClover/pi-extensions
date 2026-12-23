import { spawn } from "node:child_process";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import { type Credentials, type ProviderEntry, ProviderSkip } from "./types.ts";
import { errorMessage } from "./utils.ts";

type KeyResult = { ok: true; key: string } | { ok: false; reason: string; retry?: true };
type ResolvedAuth = Awaited<ReturnType<ModelRegistry["getApiKeyAndHeaders"]>>;
interface PendingKey {
	result: Promise<KeyResult>;
	extendDeadline(): void;
}

const ENV_TOKEN = /\$(?:\$|!|\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g;

/** Resolves literals, `$$` / `$!` escapes, and `$NAME` / `${NAME}` environment variables. */
function resolveTemplate(text: string): KeyResult {
	if (!text.includes("$")) return text === "" ? { ok: false, reason: "no credentials" } : { ok: true, key: text };
	let missing: string | undefined;
	const key = text.replace(ENV_TOKEN, (match, braced: string | undefined, bare: string | undefined) => {
		if (missing !== undefined) return "";
		const name = braced ?? bare;
		if (name === undefined) return match[1] ?? "";
		const value = process.env[name];
		if (!value) {
			missing = name;
			return "";
		}
		return value;
	});
	if (missing !== undefined) return { ok: false, reason: `no credentials: environment variable ${missing} is not set` };
	return key === "" ? { ok: false, reason: "no credentials" } : { ok: true, key };
}

/**
 * Runs a key command in its own process group until `timeoutMs` after the last attempt began waiting for it,
 * so a password manager prompt is not started twice and a timeout ends the whole process group immediately.
 */
function runCommand(command: string, timeoutMs: number): PendingKey {
	const { SHELL: shell = "/bin/sh" } = process.env;
	const { promise, resolve } = Promise.withResolvers<KeyResult>();
	const child = spawn(shell, ["-c", command], { detached: true, stdio: ["ignore", "pipe", "pipe"] });
	let running = true;
	const finish = (result: KeyResult): void => {
		running = false;
		clearTimeout(timer);
		resolve(result);
	};
	let stdout = "";
	let stderr = "";
	child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
		stdout += chunk;
	});
	child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
		stderr += chunk;
	});
	const timer = setTimeout(() => {
		finish({ ok: false, reason: `key command \`${command}\` timed out after ${timeoutMs} ms`, retry: true });
		try {
			if (child.pid !== undefined) process.kill(-child.pid, "SIGTERM");
		} catch {
			// The group has already exited.
		}
	}, timeoutMs);
	const fail = (detail: string): void => finish({ ok: false, reason: `key command \`${command}\` failed: ${detail}` });
	child.on("error", (error) => fail(errorMessage(error)));
	child.on("close", (code, signal) => {
		const key = stdout.trim();
		if (code !== 0) fail(stderr.trim() || `exit ${code ?? signal}`);
		else if (key === "") finish({ ok: false, reason: `key command \`${command}\` printed nothing` });
		else finish({ ok: true, key });
	});
	return {
		result: promise,
		extendDeadline: () => {
			// refresh() reactivates a timer that has fired, which would signal a process group whose id may be reused.
			if (running) timer.refresh();
		},
	};
}

/** Settles with `promise`, or rejects with `signal.reason` once aborted while letting the underlying work finish. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) return Promise.reject(signal.reason);
	return new Promise((resolve, reject) => {
		const onAbort = (): void => reject(signal.reason);
		signal.addEventListener("abort", onAbort, { once: true });
		promise.finally(() => signal.removeEventListener("abort", onAbort)).then(resolve, reject);
	});
}

/** What Pi knows about an entry's provider; `model` is a chat model, through which Pi also resolves model-level headers. */
interface PiProvider {
	id: string;
	model: Model<Api> | undefined;
	baseUrl: string | undefined;
}

function findPiProvider(registry: ModelRegistry, entry: ProviderEntry): PiProvider | undefined {
	const { provider: id } = entry;
	const provider = id === undefined ? undefined : registry.getProvider(id);
	if (id === undefined || provider === undefined) return undefined;
	const exact = entry.model === undefined ? undefined : registry.find(id, entry.model);
	const model = exact ?? registry.getAll().find((candidate) => candidate.provider === id);
	// Pi lists decision and image models apart from chat models; each carries its effective base URL.
	const source = model ?? registry.getModelsOfType("classifier", id)[0] ?? registry.getModelsOfType("image", id)[0];
	return { id, model, baseUrl: source?.baseUrl ?? provider.baseUrl };
}

/** The credentials Pi holds for a provider; without a chat model Pi resolves them by provider id. */
async function piAuth(registry: ModelRegistry, { id, model }: PiProvider): Promise<ResolvedAuth> {
	if (model !== undefined) return registry.getApiKeyAndHeaders(model);
	try {
		return { ok: true, ...(await registry.getProviderAuth(id))?.auth };
	} catch (error) {
		return { ok: false, error: errorMessage(error instanceof Error && error.cause ? error.cause : error) };
	}
}

/** Why an entry cannot be used whatever its key is: Pi does not know its provider, or nothing gives it an endpoint. */
function unusable(entry: ProviderEntry, piProvider: PiProvider | undefined, defaultBaseUrl: string | undefined) {
	const endpoint = entry.baseUrl ?? defaultBaseUrl ?? piProvider?.baseUrl;
	if (piProvider === undefined && (entry.apiKey === undefined || !endpoint))
		return `Pi provider "${entry.provider}" not found`;
	// The credentials of a provider with a chat model can supply its endpoint, so only a call finds out.
	const undecided = entry.apiKey === undefined && piProvider?.model !== undefined;
	return endpoint || undecided ? undefined : "no base URL";
}

/** Credentials and their status for one session; key expressions are resolved once and cached. */
export class CredentialStore {
	private readonly keys = new Map<string, PendingKey>();
	private readonly settled = new Map<string, KeyResult>();

	private resolveCommand(entry: ProviderEntry, command: string): Promise<KeyResult> {
		const pending = this.keys.get(entry.name);
		if (pending) {
			pending.extendDeadline();
			return pending.result;
		}
		const started = runCommand(command, entry.timeoutMs);
		const result = started.result.then((settled) => {
			this.settled.set(entry.name, settled);
			if (this.keys.get(entry.name)?.result === result) this.keys.delete(entry.name);
			return settled;
		});
		this.keys.set(entry.name, { result, extendDeadline: started.extendDeadline });
		return result;
	}

	async resolve(
		entry: ProviderEntry,
		registry: ModelRegistry,
		signal: AbortSignal,
		defaultBaseUrl?: string,
	): Promise<Credentials> {
		const piProvider = findPiProvider(registry, entry);
		// Checked before the key, so that no key command runs for a call that has nowhere to go.
		const problem = unusable(entry, piProvider, defaultBaseUrl);
		if (problem) throw new ProviderSkip(problem);

		let apiKey: string | undefined;
		const headers: Record<string, string> = {};
		let resolvedBase: string | undefined;
		if (entry.apiKey !== undefined) {
			if (signal.aborted) throw signal.reason;
			let key = this.settled.get(entry.name);
			if (key === undefined || (!key.ok && key.retry)) {
				if (entry.apiKey.startsWith("!")) {
					const command = entry.apiKey.slice(1).trim();
					key = await untilAborted(this.resolveCommand(entry, command), signal);
					// A timeout reported while this attempt still runs means it joined as the deadline expired; run anew.
					if (!key.ok && key.retry) key = await untilAborted(this.resolveCommand(entry, command), signal);
				} else {
					key = resolveTemplate(entry.apiKey);
					this.settled.set(entry.name, key);
				}
			}
			if (!key.ok) throw new ProviderSkip(key.reason);
			apiKey = key.key;
		} else {
			if (piProvider === undefined) throw new ProviderSkip("no credentials");
			const auth = await untilAborted(piAuth(registry, piProvider), signal);
			if (!auth.ok) throw new ProviderSkip(`no credentials: ${auth.error}`);
			for (const [name, value] of Object.entries(auth.headers ?? {})) if (value !== null) headers[name] = value;
			if (!auth.apiKey && Object.keys(headers).length === 0) throw new ProviderSkip("no credentials");
			apiKey = auth.apiKey || undefined;
			resolvedBase = auth.baseUrl || undefined;
		}
		const baseUrl = entry.baseUrl ?? defaultBaseUrl ?? resolvedBase ?? piProvider?.baseUrl;
		if (!baseUrl) throw new ProviderSkip("no base URL");
		const secrets: string[] = [];
		if (apiKey && apiKey.length >= 8) secrets.push(apiKey);
		for (const value of Object.values(headers)) {
			const token = value.replace(/^Bearer\s+/i, "");
			if (token.length >= 8) secrets.push(token);
		}
		return { apiKey, headers, baseUrl: baseUrl.replace(/\/+$/, ""), secrets };
	}

	status(entry: ProviderEntry, registry: ModelRegistry, defaultBaseUrl?: string): string {
		const piProvider = findPiProvider(registry, entry);
		const problem = unusable(entry, piProvider, defaultBaseUrl);
		if (problem) return `failed: ${problem}`;
		if (entry.apiKey !== undefined) {
			const result = entry.apiKey.startsWith("!") ? this.settled.get(entry.name) : resolveTemplate(entry.apiKey);
			return result === undefined ? "not resolved yet" : result.ok ? "ready" : `failed: ${result.reason}`;
		}
		// A chat model goes first: getProviderAuthStatus() also counts a models.json key that Pi dropped with a rejected entry.
		const configured = piProvider?.model
			? registry.hasConfiguredAuth(piProvider.model)
			: piProvider !== undefined && registry.getProviderAuthStatus(piProvider.id).configured;
		return configured ? "ready" : `failed: no credentials for Pi provider "${entry.provider}"`;
	}
}
