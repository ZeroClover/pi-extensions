import { readFileSync } from "node:fs";
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { type Color, parseColor } from "@earendil-works/pi-tui";
import { errorMessage, finite, hasErrorCode, isRecord } from "./telemetry.ts";

export const CONFIG_FILE_NAME = "pi-tps.json";

const DEFAULT_TICK_INTERVAL_MS = 100;
const MIN_TICK_INTERVAL_MS = 50;
const MAX_TICK_INTERVAL_MS = 1000;
const DEFAULT_SEPARATOR = " | ";
const DEFAULT_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** A Pi theme colour token, or a pre-parsed fixed hex colour ready for `theme.style()`. */
export type ColorSpec = { kind: "token"; token: ThemeColor } | { kind: "hex"; style: { fg: Color } };
export interface Threshold {
	min: number;
	color: ColorSpec;
}
export interface MetricSettings {
	mode: "relative" | "absolute";
	relative: Threshold[];
	absolute: Threshold[];
}
export type MetricConfig = Record<"tps" | "ttft", MetricSettings>;

interface Override {
	level: number;
	specificity: number;
	provider?: string;
	model: RegExp;
	metrics: MetricConfig;
}

export interface TpsConfig extends MetricConfig {
	enabled: boolean;
	persist: boolean;
	calibration: boolean;
	separator: string;
	baseColor: ColorSpec;
	separatorColor: ColorSpec;
	burstColor: ColorSpec;
	animation: { enabled: boolean; intervalMs: number; frames: string[] };
	overrides: Override[];
}

/** Rejects compilation if Pi adds or removes a `ThemeColor` token. */
function themeColorSet<const T extends readonly ThemeColor[]>(
	colors: Exclude<ThemeColor, T[number]> extends never ? T : never,
): ReadonlySet<string> {
	return new Set(colors);
}

const THEME_COLORS = themeColorSet([
	"accent",
	"border",
	"borderAccent",
	"borderMuted",
	"success",
	"error",
	"warning",
	"muted",
	"dim",
	"text",
	"thinkingText",
	"scrollbarTrack",
	"scrollbarThumb",
	"searchMatchText",
	"userMessageText",
	"customMessageText",
	"customMessageLabel",
	"toolTitle",
	"toolOutput",
	"mdHeading",
	"mdLink",
	"mdLinkUrl",
	"mdCode",
	"mdCodeBlock",
	"mdCodeBlockBorder",
	"mdQuote",
	"mdQuoteBorder",
	"mdHr",
	"mdListBullet",
	"toolDiffAdded",
	"toolDiffRemoved",
	"toolDiffContext",
	"syntaxComment",
	"syntaxKeyword",
	"syntaxFunction",
	"syntaxVariable",
	"syntaxString",
	"syntaxNumber",
	"syntaxType",
	"syntaxOperator",
	"syntaxPunctuation",
	"thinkingOff",
	"thinkingMinimal",
	"thinkingLow",
	"thinkingMedium",
	"thinkingHigh",
	"thinkingXhigh",
	"thinkingMax",
	"bashMode",
]);

const HEX_COLOR = /^#(?:[\da-f]{3}|[\da-f]{6})$/i;
const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;
const COLOR_HINT = "expected a theme colour token (e.g. success, warning, error, accent, dim) or #rgb/#rrggbb";
const KNOWN_KEYS = new Set([
	"enabled",
	"persist",
	"calibration",
	"separator",
	"baseColor",
	"separatorColor",
	"burstColor",
	"animation",
	"tps",
	"ttft",
	"overrides",
]);
const METRIC_KEYS = new Set(["mode", "relative", "absolute"]);
const METRICS = ["tps", "ttft"] as const;

const isThemeColor = (value: string): value is ThemeColor => THEME_COLORS.has(value);
const token = (name: ThemeColor): ColorSpec => ({ kind: "token", token: name });
const thresholdList = (...entries: [number, ThemeColor][]): Threshold[] =>
	entries.map(([min, color]) => ({ min, color: token(color) }));

function parseColorSpec(value: unknown): ColorSpec | undefined {
	if (typeof value !== "string") return undefined;
	if (isThemeColor(value)) return token(value);
	return HEX_COLOR.test(value) ? { kind: "hex", style: { fg: parseColor(value) } } : undefined;
}

function defaultConfig(): TpsConfig {
	return {
		enabled: true,
		persist: true,
		calibration: true,
		separator: DEFAULT_SEPARATOR,
		baseColor: token("dim"),
		separatorColor: token("borderMuted"),
		burstColor: token("mdLink"),
		animation: { enabled: true, intervalMs: DEFAULT_TICK_INTERVAL_MS, frames: [...DEFAULT_FRAMES] },
		tps: {
			mode: "relative",
			relative: thresholdList([0, "error"], [40, "warning"], [75, "success"]),
			absolute: thresholdList([0, "error"], [30, "warning"], [80, "success"]),
		},
		ttft: {
			mode: "relative",
			relative: thresholdList([0, "error"], [40, "warning"], [75, "success"]),
			absolute: thresholdList([0, "success"], [3, "warning"], [6, "error"]),
		},
		overrides: [],
	};
}

// Control characters (newlines, escapes) would break the footer line or inject terminal sequences.
function hasControlCharacter(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
	}
	return false;
}

const isValidText = (value: unknown): value is string =>
	typeof value === "string" && value.length > 0 && !hasControlCharacter(value);

function parseThresholds(
	value: unknown,
	path: string,
	fallbackColor: ColorSpec,
	warn: (message: string) => void,
): Threshold[] | undefined {
	if (!Array.isArray(value)) {
		warn(`${path}: expected an array of { "min": number, "color": colour }`);
		return undefined;
	}
	const thresholds: Threshold[] = [];
	for (let i = 0; i < value.length; i++) {
		const item: unknown = value[i];
		const itemPath = `${path}[${i}]`;
		if (!isRecord(item)) {
			warn(`${itemPath}: expected { "min": number, "color": colour }; entry ignored`);
			continue;
		}
		const { min, color: rawColor } = item;
		if (!finite(min)) {
			warn(`${itemPath}.min: expected a number; entry ignored`);
			continue;
		}
		let color = parseColorSpec(rawColor);
		if (!color) {
			warn(`${itemPath}.color: ${JSON.stringify(rawColor)} is not a colour, ${COLOR_HINT}; using baseColor`);
			color = fallbackColor;
		}
		thresholds.push({ min, color });
	}
	return thresholds.sort((a, b) => a.min - b.min);
}

function parseMetric(
	value: unknown,
	path: string,
	fallbackColor: ColorSpec,
	warn: (message: string) => void,
): Partial<MetricSettings> | undefined {
	if (!isRecord(value)) {
		warn(`${path}: expected an object with "mode", "relative" and "absolute"; ignored`);
		return undefined;
	}
	for (const key of Object.keys(value)) if (!METRIC_KEYS.has(key)) warn(`${path}.${key}: unknown setting ignored`);
	const settings: Partial<MetricSettings> = {};
	const { mode, relative, absolute } = value;
	if (mode === "relative" || mode === "absolute") settings.mode = mode;
	else if (mode !== undefined) warn(`${path}.mode: expected "relative" or "absolute"; ignored`);
	for (const [key, list] of [
		["relative", relative],
		["absolute", absolute],
	] as const) {
		if (list === undefined) continue;
		const parsed = parseThresholds(list, `${path}.${key}`, fallbackColor, warn);
		if (parsed) settings[key] = parsed;
	}
	return settings;
}

function parseOverride(
	key: string,
	value: unknown,
	base: TpsConfig,
	warn: (message: string) => void,
): Override | undefined {
	const path = `overrides["${key}"]`;
	const slash = key.indexOf("/");
	let provider: string | undefined;
	let model = key;
	if (slash !== -1) {
		const providerPart = key.slice(0, slash);
		model = key.slice(slash + 1);
		if (providerPart === "") {
			warn(`${path}: provider part is empty; override ignored`);
			return undefined;
		}
		if (providerPart !== "*") {
			if (providerPart.includes("*")) {
				warn(`${path}: provider part must be exact or *; override ignored`);
				return undefined;
			}
			provider = providerPart.toLowerCase();
		}
	}
	if (model === "") {
		warn(`${path}: model part is empty; override ignored`);
		return undefined;
	}
	if (!isRecord(value)) {
		const hint = Array.isArray(value)
			? ' (a threshold list is the old format; use { "tps": { "absolute": [...] } })'
			: "";
		warn(`${path}: expected { "tps"?, "ttft"? }${hint}; override ignored`);
		return undefined;
	}
	for (const name of Object.keys(value)) {
		if (name !== "tps" && name !== "ttft") warn(`${path}.${name}: unknown setting ignored`);
	}
	const metrics: MetricConfig = { tps: base.tps, ttft: base.ttft };
	for (const metric of METRICS) {
		if (value[metric] === undefined) continue;
		const parsed = parseMetric(value[metric], `${path}.${metric}`, base.baseColor, warn);
		if (parsed) metrics[metric] = { ...base[metric], ...parsed };
	}
	const glob = model.includes("*");
	// Precedence: 0 exact, 1 providerGlob, 2 modelExact, 3 modelGlob, 4 providerAny, 5 any.
	const level =
		model === "*" ? (provider === undefined ? 5 : 4) : provider !== undefined ? (glob ? 1 : 0) : glob ? 3 : 2;
	const regex = new RegExp(
		`^${model
			.split("*")
			.map((part) => part.replace(REGEX_SPECIAL, "\\$&"))
			.join(".*")}$`,
		"i",
	);
	const override: Override = { level, specificity: model.replaceAll("*", "").length, model: regex, metrics };
	if (provider !== undefined) override.provider = provider;
	return override;
}

/** Colour settings for a provider and model; overrides are pre-sorted by precedence and pre-merged with top-level settings. */
export function resolveMetrics(config: TpsConfig, provider: string, model: string): MetricConfig {
	if (config.overrides.length === 0) return config;
	const providerKey = provider.toLowerCase();
	for (const override of config.overrides) {
		if ((override.provider === undefined || override.provider === providerKey) && override.model.test(model)) {
			return override.metrics;
		}
	}
	return config;
}

/** Colour of the highest threshold whose minimum does not exceed `value` (later entry wins ties); undefined below lowest. */
export function selectColor(thresholds: readonly Threshold[], value: number): ColorSpec | undefined {
	for (let i = thresholds.length - 1; i >= 0; i--) {
		const threshold = thresholds[i];
		if (threshold && threshold.min <= value) return threshold.color;
	}
	return undefined;
}

/** Reads and parses the configuration file; missing files use defaults silently. */
export function loadConfig(path: string): { config: TpsConfig; warnings: string[] } {
	let text: string | undefined;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if (!hasErrorCode(error, "ENOENT")) {
			return {
				config: defaultConfig(),
				warnings: [`pi-tps: cannot read ${path}: ${errorMessage(error)}; using defaults`],
			};
		}
	}
	const config = defaultConfig();
	const warnings: string[] = [];
	const warn = (message: string): void => {
		warnings.push(`pi-tps: ${path}: ${message}`);
	};
	if (text === undefined) return { config, warnings };
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch (error) {
		warn(`invalid JSON (${errorMessage(error)}); using defaults`);
		return { config, warnings };
	}
	if (!isRecord(json)) {
		warn("expected a JSON object; using defaults");
		return { config, warnings };
	}
	for (const key of Object.keys(json)) if (!KNOWN_KEYS.has(key)) warn(`${key}: unknown setting ignored`);

	for (const key of ["enabled", "persist", "calibration"] as const) {
		const value = json[key];
		if (typeof value === "boolean") config[key] = value;
		else if (value !== undefined) warn(`${key}: expected true or false; using ${config[key]}`);
	}
	// baseColor comes first: it is the fallback of every invalid threshold colour.
	for (const key of ["baseColor", "separatorColor", "burstColor"] as const) {
		const value = json[key];
		if (value === undefined) continue;
		const parsed = parseColorSpec(value);
		if (parsed) config[key] = parsed;
		else warn(`${key}: ${JSON.stringify(value)} is not a colour, ${COLOR_HINT}; using the default`);
	}
	const { separator, animation, overrides } = json;
	if (isValidText(separator)) config.separator = separator;
	else if (separator !== undefined) {
		warn(`separator: expected a non-empty string without control characters; using "${DEFAULT_SEPARATOR}"`);
	}
	if (animation !== undefined) {
		if (!isRecord(animation)) {
			warn("animation: expected an object; using defaults");
		} else {
			const { enabled, intervalMs, frames } = animation;
			if (typeof enabled === "boolean") config.animation.enabled = enabled;
			else if (enabled !== undefined) warn("animation.enabled: expected true or false; using true");
			if (typeof intervalMs === "number" && intervalMs >= MIN_TICK_INTERVAL_MS && intervalMs <= MAX_TICK_INTERVAL_MS) {
				config.animation.intervalMs = intervalMs;
			} else if (intervalMs !== undefined) {
				warn(
					`animation.intervalMs: expected a number from ${MIN_TICK_INTERVAL_MS} to ${MAX_TICK_INTERVAL_MS}; using ${DEFAULT_TICK_INTERVAL_MS}`,
				);
			}
			if (Array.isArray(frames) && frames.length > 0 && frames.every(isValidText))
				config.animation.frames = [...frames];
			else if (frames !== undefined) {
				warn(
					"animation.frames: expected a non-empty array of non-empty strings without control characters; using the default spinner",
				);
			}
		}
	}
	for (const metric of METRICS) {
		if (json[metric] === undefined) continue;
		const parsed = parseMetric(json[metric], metric, config.baseColor, warn);
		if (parsed) config[metric] = { ...config[metric], ...parsed };
	}
	if (overrides !== undefined) {
		if (!isRecord(overrides)) {
			warn('overrides: expected an object mapping match keys to { "tps"?, "ttft"? }');
		} else {
			for (const [key, value] of Object.entries(overrides)) {
				const override = parseOverride(key, value, config, warn);
				if (override) config.overrides.push(override);
			}
			// Stable sort by precedence then specificity so first match wins and ties preserve file order.
			config.overrides.sort((a, b) => a.level - b.level || b.specificity - a.specificity);
		}
	}
	return { config, warnings };
}
