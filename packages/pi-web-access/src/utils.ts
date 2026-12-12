/** JSON narrowing, error formatting, and provider option/value helpers. */

import type { OptionSpec, ProviderEntry, Recency } from "./types.ts";

export type JsonRecord = Record<string, unknown>;

export const RECENCY_DAYS: Record<Recency, number> = { day: 1, week: 7, month: 30, year: 365 };
const LOCATION_KEYS = ["country", "region", "city", "timezone"];

export const isRecord = (v: unknown): v is JsonRecord => typeof v === "object" && v !== null && !Array.isArray(v);
export const str = (v: unknown, k: string): string | undefined =>
	isRecord(v) && typeof v[k] === "string" ? v[k] : undefined;
export const num = (v: unknown, k: string): number | undefined =>
	isRecord(v) && typeof v[k] === "number" && Number.isFinite(v[k]) ? v[k] : undefined;
export const rec = (v: unknown, k: string): JsonRecord | undefined =>
	isRecord(v) && isRecord(v[k]) ? v[k] : undefined;
export const recs = (v: unknown, k: string): JsonRecord[] =>
	isRecord(v) && Array.isArray(v[k]) ? v[k].filter(isRecord) : [];
export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

export const recencyDate = (recency: Recency, now: Date = new Date()): string =>
	new Date(now.getTime() - RECENCY_DAYS[recency] * 86_400_000).toISOString().slice(0, 10);

export const isoDate = (text: string | undefined): string | undefined => text?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];

export const nonEmpty = <T>(list: readonly T[]): T[] | undefined => (list.length > 0 ? [...list] : undefined);

export const enumOption = (values: readonly string[]): OptionSpec => ({
	expected: `one of ${values.join(", ")}`,
	valid: (v) => typeof v === "string" && values.includes(v),
});

export const integerOption = (min: number, max: number): OptionSpec => ({
	expected: `an integer from ${min} to ${max}`,
	valid: (v) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max,
});

export const booleanOption: OptionSpec = { expected: "true or false", valid: (v) => typeof v === "boolean" };

export const locationOption: OptionSpec = {
	expected: "an object with country, region, city and timezone strings",
	valid: (v) =>
		isRecord(v) && Object.entries(v).every(([k, val]) => LOCATION_KEYS.includes(k) && typeof val === "string"),
};

/** Formats `userLocation` as the approximate-location object OpenAI and Anthropic tools accept. */
export function userLocation(entry: ProviderEntry): Record<string, string> | undefined {
	const { userLocation: value } = entry.options;
	if (!isRecord(value)) return undefined;
	const location: Record<string, string> = { type: "approximate" };
	for (const key of LOCATION_KEYS) {
		const fieldVal = str(value, key);
		if (fieldVal !== undefined) location[key] = fieldVal;
	}
	return location;
}
