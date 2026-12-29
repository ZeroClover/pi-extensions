import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { errorMessage, finite, hasErrorCode, isRecord } from "./telemetry.ts";

export const CALIBRATION_DIR_NAME = "pi-tps-calibration";
export const EMPTY_RATIOS: CalibrationRatios = {};

const kinds = ["prose", "cjk", "code", "thinkingProse", "thinkingCjk", "thinkingCode"] as const;
type CalibrationKind = (typeof kinds)[number];

const CALIBRATION_ALPHA = 0.3;
const CALIBRATION_MIN_RATIO = 0.25;
const CALIBRATION_MAX_OUTPUT_RATIO = 4;
const CALIBRATION_MAX_THINKING_RATIO = 100;
const CALIBRATION_MIN_ESTIMATE = 50;

const FILE_VERSION = 3;
const VERSION_NAME = /^(\d{10})\.json$/;
const KEPT_VERSIONS = 3;
const PUBLISH_ATTEMPTS = 5;
const DAY_MS = 86_400_000;
const WRITER_RETENTION_MS = 7 * DAY_MS;
const UNPROVABLE_AFTER_MS = WRITER_RETENTION_MS - DAY_MS;
const UNSUPPORTED_FORMAT = `unsupported format, expected { version: ${FILE_VERSION}, models: {...} }`;

interface RatioEntry {
	ratio: number;
	samples: number;
	updatedAt: number;
}
type Slots<T> = Partial<Record<CalibrationKind, T>>;
type CalibrationEntry = Slots<RatioEntry>;
export type CalibrationRatios = Slots<number>;
export interface CalibrationSample {
	reported: number;
	estimated: number;
}
export type CalibrationSamples = Slots<CalibrationSample>;
interface WriterRecord {
	seq: number;
	at: number;
}
interface PendingSample {
	seq: number;
	key: string;
	kind: CalibrationKind;
	sample: CalibrationSample;
	at: number;
}
interface Snapshot {
	version: number;
	models: Map<string, CalibrationEntry>;
	writers: Map<string, WriterRecord>;
	warning?: string;
}

const clampRatio = (kind: CalibrationKind, ratio: number): number =>
	Math.min(
		kind.startsWith("thinking") ? CALIBRATION_MAX_THINKING_RATIO : CALIBRATION_MAX_OUTPUT_RATIO,
		Math.max(CALIBRATION_MIN_RATIO, ratio),
	);

const isCalibratable = (sample: CalibrationSample): boolean =>
	Number.isFinite(sample.reported) &&
	sample.reported > 0 &&
	Number.isFinite(sample.estimated) &&
	sample.estimated > CALIBRATION_MIN_ESTIMATE;

function nextEntry(
	previous: CalibrationEntry | undefined,
	kind: CalibrationKind,
	sample: CalibrationSample,
	now: number,
): CalibrationEntry {
	const observed = clampRatio(kind, sample.reported / sample.estimated);
	const prev = previous?.[kind];
	const next: RatioEntry = prev
		? {
				ratio: clampRatio(kind, prev.ratio + CALIBRATION_ALPHA * (observed - prev.ratio)),
				samples: prev.samples + 1,
				updatedAt: now,
			}
		: { ratio: observed, samples: 1, updatedAt: now };
	return { ...previous, [kind]: next };
}

function parseEntry(value: unknown): CalibrationEntry | undefined {
	if (!isRecord(value)) return undefined;
	const entry: CalibrationEntry = {};
	for (const kind of kinds) {
		const raw = value[kind];
		if (raw === undefined) continue;
		if (!isRecord(raw)) return undefined;
		const { ratio, samples, updatedAt } = raw;
		if (
			!finite(ratio) ||
			typeof samples !== "number" ||
			!Number.isInteger(samples) ||
			samples < 1 ||
			!finite(updatedAt)
		) {
			return undefined;
		}
		entry[kind] = { ratio: clampRatio(kind, ratio), samples, updatedAt };
	}
	return Object.keys(entry).length ? entry : undefined;
}

function parseCalibration(
	text: string,
):
	| { status: "current"; models: Map<string, CalibrationEntry>; writers: Map<string, WriterRecord>; warning?: string }
	| { status: "other-format" }
	| { status: "invalid"; warning: string } {
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch (error) {
		return { status: "invalid", warning: `invalid JSON (${errorMessage(error)})` };
	}
	if (!isRecord(json)) return { status: "invalid", warning: UNSUPPORTED_FORMAT };
	const { version, models: entries, writers: records } = json;
	if (typeof version === "number" && version !== FILE_VERSION) return { status: "other-format" };
	if (version !== FILE_VERSION || !isRecord(entries)) return { status: "invalid", warning: UNSUPPORTED_FORMAT };
	const writers = new Map<string, WriterRecord>();
	if (isRecord(records)) {
		for (const [id, value] of Object.entries(records)) {
			if (!isRecord(value)) continue;
			const { seq, at } = value;
			if (typeof seq === "number" && Number.isInteger(seq) && seq >= 0 && finite(at)) writers.set(id, { seq, at });
		}
	}
	const models = new Map<string, CalibrationEntry>();
	let skipped = 0;
	for (const [key, value] of Object.entries(entries)) {
		const entry = parseEntry(value);
		if (entry) models.set(key, entry);
		else skipped++;
	}
	if (skipped === 0) return { status: "current", models, writers };
	return {
		status: "current",
		models,
		writers,
		warning: `skipped ${skipped} invalid entr${skipped === 1 ? "y" : "ies"}`,
	};
}

/** Atomically creates `path` via hard-link iff it does not exist. Returns false on `EEXIST`. */
function publishFile(path: string, content: string): boolean {
	const dir = dirname(path);
	mkdirSync(dir, { recursive: true });
	const temporary = join(dir, `.${basename(path)}.${randomUUID()}.tmp`);
	writeFileSync(temporary, content, "utf8");
	try {
		linkSync(temporary, path);
		return true;
	} catch (error) {
		if (hasErrorCode(error, "EEXIST")) return false;
		throw error;
	} finally {
		unlinkSync(temporary);
	}
}

/** Lock-free multi-session calibration store backed by numbered version files in one directory. */
export class CalibrationStore {
	private readonly dir: string;
	private readonly writer = randomUUID();
	private nextSeq = 1;
	private createdUpTo = 0;
	private createdAt = 0;
	private pending: PendingSample[] = [];
	private models = new Map<string, CalibrationEntry>();
	private writeWarned = false;

	constructor(dir: string) {
		this.dir = dir;
	}

	load(): string | undefined {
		this.pending = [];
		try {
			const snapshot = this.readNewest();
			this.models = snapshot.models;
			return snapshot.warning === undefined ? undefined : `pi-tps: ${snapshot.warning}`;
		} catch (error) {
			this.models = new Map();
			return `pi-tps: cannot read ${this.dir}: ${errorMessage(error)}; calibration starts empty`;
		}
	}

	ratios(provider: string, model: string): CalibrationRatios {
		const entry = this.models.get(`${provider}/${model}`);
		if (!entry) return EMPTY_RATIOS;
		const ratios: CalibrationRatios = {};
		for (const kind of kinds) {
			const slot = entry[kind];
			if (slot) ratios[kind] = slot.ratio;
		}
		return ratios;
	}

	record(
		provider: string,
		model: string,
		responseModel: string | undefined,
		samples: CalibrationSamples,
		now: number,
	): string | undefined {
		const primaryKey = `${provider}/${responseModel ?? model}`;
		const secondaryKey = responseModel !== undefined && responseModel !== model ? `${provider}/${model}` : undefined;
		const queued = this.pending.length;
		const enqueue = (kind: CalibrationKind, sample: CalibrationSample | undefined): void => {
			if (!sample || !isCalibratable(sample)) return;
			const add = (key: string): void => {
				this.pending.push({ seq: this.nextSeq++, key, kind, sample, at: now });
				this.models.set(key, nextEntry(this.models.get(key), kind, sample, now));
			};
			add(primaryKey);
			if (secondaryKey !== undefined) add(secondaryKey);
		};
		for (const kind of kinds) enqueue(kind, samples[kind]);
		return this.pending.length === queued ? undefined : this.flush();
	}

	private flush(): string | undefined {
		if (this.pending.length === 0) return undefined;
		return this.retryPublish((snapshot, now) => {
			const record = snapshot.writers.get(this.writer);
			if (record) {
				this.pending = this.pending.filter((sample) => sample.seq > record.seq);
			} else if (this.createdUpTo > 0 && now - this.createdAt > UNPROVABLE_AFTER_MS) {
				const createdUpTo = this.createdUpTo;
				this.pending = this.pending.filter((sample) => sample.seq > createdUpTo);
			}
			const last = this.pending.at(-1);
			if (!last) {
				this.models = snapshot.models;
				return undefined;
			}
			const models = new Map(snapshot.models);
			for (const { key, kind, sample, at } of this.pending) {
				models.set(key, nextEntry(models.get(key), kind, sample, at));
			}
			this.models = models;
			return {
				models,
				writerSeq: last.seq,
				note: () => {
					this.createdUpTo = last.seq;
					this.createdAt = now;
				},
			};
		});
	}

	close(): string | undefined {
		const warning = this.flush();
		// If this session never attempted a publish, its writer UUID cannot appear in any version file.
		if (this.createdUpTo === 0) return warning;
		const cleanupWarning = this.retryPublish((snapshot) =>
			snapshot.writers.has(this.writer) ? { models: snapshot.models } : undefined,
		);
		return warning ?? cleanupWarning;
	}

	private retryPublish(
		prepare: (
			snapshot: Snapshot,
			now: number,
		) => { models: ReadonlyMap<string, CalibrationEntry>; writerSeq?: number; note?: () => void } | undefined,
	): string | undefined {
		for (let round = 0; round <= PUBLISH_ATTEMPTS; round++) {
			let snapshot: Snapshot;
			try {
				snapshot = this.readNewest();
			} catch (error) {
				return this.writeFailure(error);
			}
			const now = Date.now();
			const plan = prepare(snapshot, now);
			if (!plan || round === PUBLISH_ATTEMPTS) break;
			const writers = new Map<string, WriterRecord>();
			for (const [id, record] of snapshot.writers) {
				if (now - record.at <= WRITER_RETENTION_MS) writers.set(id, record);
			}
			if (plan.writerSeq !== undefined) writers.set(this.writer, { seq: plan.writerSeq, at: now });
			else writers.delete(this.writer);
			try {
				this.publish(snapshot.version + 1, plan.models, writers, plan.note);
			} catch (error) {
				return this.writeFailure(error);
			}
		}
		return undefined;
	}

	private publish(
		version: number,
		models: ReadonlyMap<string, CalibrationEntry>,
		writers: ReadonlyMap<string, WriterRecord>,
		notePossibleCreation?: () => void,
	): void {
		const content = `${JSON.stringify({ version: FILE_VERSION, models: Object.fromEntries(models), writers: Object.fromEntries(writers) }, null, "\t")}\n`;
		let created: boolean;
		try {
			created = publishFile(this.versionPath(version), content);
		} catch (error) {
			notePossibleCreation?.();
			throw error;
		}
		if (!created) return;
		notePossibleCreation?.();
		for (const old of this.versions()) {
			if (old <= version - KEPT_VERSIONS) {
				try {
					unlinkSync(this.versionPath(old));
				} catch (error) {
					if (!hasErrorCode(error, "ENOENT")) throw error;
				}
			}
		}
	}

	private versionPath(version: number): string {
		return join(this.dir, `${String(version).padStart(10, "0")}.json`);
	}

	private versions(): number[] {
		let names: string[];
		try {
			names = readdirSync(this.dir);
		} catch (error) {
			if (hasErrorCode(error, "ENOENT")) return [];
			throw error;
		}
		const result: number[] = [];
		for (const name of names) {
			const match = VERSION_NAME.exec(name);
			if (match?.[1] !== undefined) result.push(Number(match[1]));
		}
		return result.sort((a, b) => b - a);
	}

	private readNewest(): Snapshot {
		const versions = this.versions();
		const highest = versions[0] ?? 0;
		let warning: string | undefined;
		let snapshot: Snapshot = { version: highest, models: new Map(), writers: new Map() };
		for (const version of versions) {
			const path = this.versionPath(version);
			let text: string;
			try {
				text = readFileSync(path, "utf8");
			} catch (error) {
				if (hasErrorCode(error, "ENOENT")) continue;
				throw error;
			}
			const parsed = parseCalibration(text);
			if (parsed.status === "other-format") break;
			if (parsed.warning !== undefined) warning ??= `${path}: ${parsed.warning}`;
			if (parsed.status === "invalid") continue;
			snapshot = { version: highest, models: parsed.models, writers: parsed.writers };
			break;
		}
		if (warning !== undefined) snapshot.warning = warning;
		return snapshot;
	}

	private writeFailure(error: unknown): string | undefined {
		if (this.writeWarned) return undefined;
		this.writeWarned = true;
		return `pi-tps: cannot write ${this.dir}: ${errorMessage(error)}; calibration is kept for this session and retried`;
	}
}

/** Opens calibration for a session, touching the directory only when enabled. */
export function openCalibration(enabled: boolean, dir: string): { calibration?: CalibrationStore; warning?: string } {
	if (!enabled) return {};
	const calibration = new CalibrationStore(dir);
	const warning = calibration.load();
	return warning === undefined ? { calibration } : { calibration, warning };
}
