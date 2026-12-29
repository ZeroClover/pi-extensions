import type { Theme } from "@earendil-works/pi-coding-agent";
import { type ColorSpec, type MetricConfig, type MetricSettings, selectColor, type TpsConfig } from "./config.ts";
import type { Averages, StatusSnapshot } from "./telemetry.ts";

const MEAN = "x̄";
const BURST = "↯";
const TOKEN_UNITS: readonly [string, number][] = [
	["K", 1e3],
	["M", 1e6],
	["B", 1e9],
];
const DURATION_UNITS: readonly [string, number][] = [
	["d", 86_400],
	["h", 3600],
	["m", 60],
	["s", 1],
];

function formatTokens(value: number): string {
	const rounded = Math.round(value);
	if (rounded < 1000) return String(rounded);
	for (let i = 0; i < TOKEN_UNITS.length; i++) {
		const [suffix, size] = TOKEN_UNITS[i] ?? ["", 1];
		const text = (rounded / size).toFixed(1);
		if (Number(text) < 1000 || i === TOKEN_UNITS.length - 1) {
			return `${text.endsWith(".0") ? text.slice(0, -2) : text}${suffix}`;
		}
	}
	return String(rounded);
}

function formatDuration(ms: number): string {
	if (ms < 59_950) return `${(ms / 1000).toFixed(1)}s`;
	const total = Math.round(ms / 1000);
	for (let i = 0; i < DURATION_UNITS.length - 1; i++) {
		const [label, size] = DURATION_UNITS[i] ?? ["s", 1];
		if (total < size) continue;
		const [nextLabel, nextSize] = DURATION_UNITS[i + 1] ?? ["s", 1];
		return `${Math.floor(total / size)}${label} ${Math.floor((total % size) / nextSize)}${nextLabel}`;
	}
	return `${total}s`;
}

const formatCost = (usd: number): string =>
	usd >= 1 ? `$${usd.toFixed(2)}` : usd >= 0.01 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(4)}`;

const paint = (theme: Theme, color: ColorSpec, text: string): string =>
	color.kind === "token" ? theme.fg(color.token, text) : theme.style(text, color.style);

const metricColor = (
	settings: MetricSettings,
	percent: number | undefined,
	absolute: number,
	base: ColorSpec,
): ColorSpec =>
	(settings.mode === "relative" && percent !== undefined
		? selectColor(settings.relative, percent)
		: selectColor(settings.absolute, absolute)) ?? base;

/** Formats and paints a status snapshot directly into the single-line `setStatus` string. */
export function renderSnapshot(
	snapshot: StatusSnapshot,
	indicator: string,
	metrics: MetricConfig,
	theme: Theme,
	style: Pick<TpsConfig, "separator" | "baseColor" | "separatorColor" | "burstColor">,
): string {
	const base = (text: string): string => paint(theme, style.baseColor, text);
	const sep = paint(theme, style.separatorColor, style.separator);

	const avgTps = (average: Averages, prefix: string, suffix: string): string | undefined => {
		if (average.tps !== undefined) return base(`${prefix}${MEAN}${average.tps.toFixed(1)}${suffix}`);
		if (average.burstTps !== undefined) {
			return `${base(`${prefix}${MEAN}`)}${paint(theme, style.burstColor, BURST)}${base(`${average.burstTps.toFixed(1)}${suffix}`)}`;
		}
		return undefined;
	};
	const avgTtft = (average: Averages): string =>
		base(`TTFT ${average.ttftMs === undefined ? "-" : `${MEAN}${formatDuration(average.ttftMs)}`}`);

	if (snapshot.phase === "working") {
		const { average } = snapshot;
		return `${base(indicator)} ${[
			avgTps(average, "", " TPS") ?? base("- TPS"),
			avgTtft(average),
			base(`run ${formatDuration(snapshot.elapsedMs)}`),
			base(`${snapshot.requests}➤`),
			base(`↓${formatTokens(snapshot.outputTokens)}`),
		].join(sep)}`;
	}

	if (snapshot.phase !== "idle") {
		const { liveTps, average } = snapshot;
		const tpsCol =
			liveTps === undefined
				? style.baseColor
				: metricColor(
						metrics.tps,
						average.tps === undefined ? undefined : (liveTps / average.tps) * 100,
						liveTps,
						style.baseColor,
					);
		const tpsVal = liveTps === undefined ? "-" : liveTps.toFixed(1);
		const tpsRef = avgTps(average, " (", ")");
		const tpsField = tpsRef
			? `${paint(theme, tpsCol, tpsVal)}${tpsRef}${paint(theme, tpsCol, " TPS")}`
			: paint(theme, tpsCol, `${tpsVal} TPS`);

		const ttftMs = snapshot.ttftMs ?? snapshot.elapsedMs;
		const ttftCol =
			snapshot.ttftMs === undefined && snapshot.thinking === "hidden"
				? style.baseColor
				: metricColor(
						metrics.ttft,
						average.ttftMs === undefined ? undefined : ttftMs > 0 ? (average.ttftMs / ttftMs) * 100 : Infinity,
						ttftMs / 1000,
						style.baseColor,
					);
		const ttftLive = paint(theme, ttftCol, `TTFT ${formatDuration(ttftMs)}`);
		const ttftField =
			average.ttftMs === undefined ? ttftLive : `${ttftLive}${base(` (${MEAN}${formatDuration(average.ttftMs)})`)}`;

		const fields = [tpsField, ttftField];
		if (snapshot.ttftMs !== undefined) fields.push(base(`↓${formatTokens(snapshot.outputTokens)}`));
		if (snapshot.reasoningSummary)
			fields.push(base("⠿Σ" + (snapshot.thinkingMs === undefined ? "" : formatDuration(snapshot.thinkingMs))));
		else if (snapshot.thinking !== "none") {
			const dur = formatDuration(snapshot.thinkingMs ?? 0);
			fields.push(
				base(
					snapshot.thinkingTokens === undefined
						? `⠿${dur}`
						: `⠿${formatTokens(snapshot.thinkingTokens)}${snapshot.thinkingMs !== undefined && snapshot.thinkingMs >= 50 ? ` ${dur}` : ""}`,
				),
			);
		}
		if (snapshot.request > 1) fields.push(base(`${snapshot.request}➤`));
		return `${base(indicator)} ${fields.join(sep)}`;
	}

	const { session } = snapshot;
	if (!session) return `${base("- TPS")}${sep}${base("TTFT -")}`;
	const marker = session.lastAborted ? theme.fg("error", "✗") : theme.fg("success", "✓");
	const fields: string[] = [
		avgTps(snapshot.average, "", " TPS") ?? base("- TPS"),
		avgTtft(snapshot.average),
		base(`${session.runs} ${session.runs === 1 ? "run" : "runs"} in ${formatDuration(session.elapsedMs)}`),
		base(`${session.requests}➤`),
	];
	const totalInput = session.inputTokens + session.cacheReadTokens + session.cacheWriteTokens;
	if (totalInput > 0) {
		const share = session.cacheReadTokens > 0 ? ` ◎${Math.round((session.cacheReadTokens / totalInput) * 100)}%` : "";
		fields.push(base(`↑${formatTokens(totalInput)}${share}`));
	}
	fields.push(base(`↓${formatTokens(session.visibleOutputTokens)}`));
	if (session.thinkingTokens > 0) fields.push(base(`⠿${formatTokens(session.thinkingTokens)}`));
	if (session.cost !== undefined) fields.push(base(formatCost(session.cost)));
	return `${marker} ${fields.join(sep)}`;
}
