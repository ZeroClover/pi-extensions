import { join } from "node:path";
import { type ExtensionAPI, type ExtensionUIContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { CALIBRATION_DIR_NAME, type CalibrationStore, EMPTY_RATIOS, openCalibration } from "./calibration.ts";
import { CONFIG_FILE_NAME, loadConfig, type MetricConfig, resolveMetrics, type TpsConfig } from "./config.ts";
import { BranchHistory, RunTracker } from "./history.ts";
import { Measurement } from "./measurement.ts";
import { renderSnapshot } from "./render.ts";
import { encodingFor } from "./route.ts";
import { summarized } from "./summary.ts";
import {
	type ModelRef,
	REQUEST_CHANNEL,
	RUN_CHANNEL,
	STATUS_CHANNEL,
	type StatusSnapshot,
	TELEMETRY_CHANNEL,
	TELEMETRY_CUSTOM_TYPE,
} from "./telemetry.ts";

const STATUS_KEY = "pi-tps";
const TPS_USAGE = "Usage: /tps (show or hide the readout)";

interface Runtime {
	config: TpsConfig;
	calibration: CalibrationStore | undefined;
	meter: Measurement;
	run: RunTracker;
	history: BranchHistory;
	tui: boolean;
	visible: boolean;
	activeModel: ModelRef | undefined;
	liveMetrics: MetricConfig;
	timer: ReturnType<typeof setInterval> | undefined;
	frame: number;
	tickUi: ExtensionUIContext | undefined;
	warned?: boolean;
	statusWritten: boolean;
	lastStatus: string | undefined;
	unsubscribeRequest: () => void;
}

const modelRef = (model: { provider: string; id: string }): ModelRef => ({ provider: model.provider, model: model.id });

export default function (pi: ExtensionAPI): void {
	let runtime: Runtime | undefined;

	function snapshotOf(rt: Runtime): StatusSnapshot {
		const live = rt.meter.snapshot(rt.run.requestCount + 1);
		if (live) return { ...live, ...rt.history.summaryOf(live.provider, live.model) };
		const working = rt.run.snapshot();
		if (working) return { ...working, ...rt.history.currentSummary(rt.activeModel) };
		const session = rt.history.sessionSnapshot();
		return { phase: "idle", ...rt.history.currentSummary(rt.activeModel), ...(session ? { session } : {}) };
	}

	function publish(rt: Runtime, ui: ExtensionUIContext | undefined): void {
		const snapshot = snapshotOf(rt);
		pi.events.emit(STATUS_CHANNEL, snapshot);
		if (!rt.tui || !ui) return;
		const { frames, enabled } = rt.config.animation;
		const text = rt.visible
			? renderSnapshot(
					snapshot,
					(enabled ? frames[rt.frame % frames.length] : frames[0]) ?? "",
					rt.liveMetrics,
					ui.theme,
					rt.config,
				)
			: undefined;
		if (rt.statusWritten && text === rt.lastStatus) return;
		rt.statusWritten = true;
		rt.lastStatus = text;
		ui.setStatus(STATUS_KEY, text);
	}

	function stopTicker(rt: Runtime): void {
		if (rt.timer !== undefined) {
			clearInterval(rt.timer);
			rt.timer = undefined;
		}
		rt.tickUi = undefined;
	}

	pi.on("session_start", (_event, ctx) => {
		if (runtime) {
			stopTicker(runtime);
			runtime.unsubscribeRequest();
		}
		const agentDir = getAgentDir();
		const { config, warnings } = loadConfig(join(agentDir, CONFIG_FILE_NAME));
		const { calibration, warning: calWarning } = openCalibration(
			config.calibration,
			join(agentDir, CALIBRATION_DIR_NAME),
		);
		if (calWarning) warnings.push(calWarning);
		for (const warning of warnings) ctx.ui.notify(warning, "warning");

		const rt: Runtime = {
			config,
			calibration,
			meter: new Measurement(),
			run: new RunTracker(),
			history: new BranchHistory(),
			tui: ctx.mode === "tui",
			visible: config.enabled,
			activeModel: ctx.model ? modelRef(ctx.model) : undefined,
			liveMetrics: config,
			timer: undefined,
			frame: 0,
			tickUi: undefined,
			statusWritten: false,
			lastStatus: undefined,
			unsubscribeRequest: pi.events.on(REQUEST_CHANNEL, () => {
				if (runtime === rt) pi.events.emit(STATUS_CHANNEL, snapshotOf(rt));
			}),
		};
		runtime = rt;
		if (config.persist) rt.history.rebuild(ctx.sessionManager.getBranch());
		publish(rt, ctx.ui);
	});

	pi.on("session_shutdown", (_event, ctx) => {
		const rt = runtime;
		if (!rt) return;
		runtime = undefined;
		stopTicker(rt);
		rt.meter.reset();
		rt.run.discard();
		rt.unsubscribeRequest();
		const warning = rt.calibration?.close();
		if (warning) ctx.ui.notify(warning, "warning");
		if (rt.tui) ctx.ui.setStatus(STATUS_KEY, undefined);
		pi.events.emit(STATUS_CHANNEL, null);
	});

	pi.on("session_tree", (_event, ctx) => {
		if (!runtime) return;
		if (runtime.config.persist) runtime.history.rebuild(ctx.sessionManager.getBranch());
		publish(runtime, ctx.ui);
	});

	pi.on("model_select", (event, ctx) => {
		if (!runtime) return;
		runtime.activeModel = modelRef(event.model);
		publish(runtime, ctx.ui);
	});

	pi.on("agent_start", (_event, ctx) => {
		const rt = runtime;
		if (!rt?.run.start(Date.now())) return;
		rt.tickUi = ctx.ui;
		if (rt.timer === undefined) {
			rt.frame = 0;
			const handle = setInterval(() => {
				rt.frame++;
				publish(rt, rt.tickUi);
			}, rt.config.animation.intervalMs);
			handle.unref();
			rt.timer = handle;
		}
		publish(rt, ctx.ui);
	});

	pi.on("agent_settled", (event, ctx) => {
		const rt = runtime;
		if (!rt) return;
		rt.meter.reset();
		stopTicker(rt);
		const run = rt.run.settle(event.aborted);
		if (run) {
			rt.history.foldRun(run);
			if (rt.config.persist) pi.appendEntry(TELEMETRY_CUSTOM_TYPE, run);
			pi.events.emit(RUN_CHANNEL, run);
		}
		publish(rt, ctx.ui);
	});

	pi.on("turn_start", (_event, ctx) => {
		if (runtime?.meter.turnStart()) publish(runtime, ctx.ui);
	});
	pi.on("turn_end", (_event, ctx) => {
		if (runtime?.meter.turnEnd()) publish(runtime, ctx.ui);
	});
	pi.on("agent_end", (_event, ctx) => {
		if (runtime?.meter.reset()) publish(runtime, ctx.ui);
	});

	pi.on("before_provider_request", (event, ctx) => {
		const rt = runtime;
		if (!rt) return;
		const model = rt.activeModel ?? (ctx.model ? modelRef(ctx.model) : undefined);
		const provider = model?.provider ?? "unknown";
		const id = model?.model ?? "unknown";
		if (!rt.meter.requestStart(provider, id, summarized(event.payload), Date.now())) return;
		const selected = ctx.model;
		if (selected && selected.api !== "pi-virtual" && selected.provider === provider && selected.id === id) {
			const encoding = encodingFor(provider, id, selected.api, selected.baseUrl);
			if (encoding) rt.meter.preload(encoding);
		}
		rt.liveMetrics = resolveMetrics(rt.config, provider, id);
		publish(rt, ctx.ui);
	});

	pi.on("provider_stream_event", (event) => {
		runtime?.meter.providerEvent(event);
	});
	pi.on("after_provider_response", (event) => {
		if (event.status === 101 || (event.status >= 200 && event.status < 300)) runtime?.meter.responseHeaders();
	});

	pi.on("message_start", async (event, ctx) => {
		const rt = runtime;
		const { message } = event;
		if (!rt || message.role !== "assistant" || !rt.meter.active) return;
		const { provider, model, api } = message;
		const registered = ctx.modelRegistry.find(provider, model);
		const physical = registered ?? (ctx.model?.id === model && ctx.model.provider === provider ? ctx.model : undefined);
		const encoding = encodingFor(provider, model, api, physical?.baseUrl);
		rt.liveMetrics = resolveMetrics(rt.config, provider, model);
		const failure = await rt.meter.messageStart(
			message,
			encoding,
			encoding ? EMPTY_RATIOS : (rt.calibration?.ratios(provider, model) ?? EMPTY_RATIOS),
		);
		if (failure && runtime === rt && !rt.warned) {
			rt.warned = true;
			ctx.ui.notify("pi-tps: GPT tokenizer unavailable; using uncalibrated estimates.", "warning");
		}
	});

	pi.on("message_update", (event) => {
		runtime?.meter.onUpdate(event.assistantMessageEvent);
	});

	pi.on("message_end", (event, ctx) => {
		const rt = runtime;
		const { message } = event;
		if (!rt || message.role !== "assistant") return;
		const outcome = rt.meter.end(message);
		if (!outcome) return;
		if (outcome !== "errored") {
			const { record, calibration } = outcome;
			rt.run.add(record);
			rt.history.foldRequest(record);
			pi.events.emit(TELEMETRY_CHANNEL, record);
			if (calibration) {
				const warning = rt.calibration?.record(
					record.provider,
					record.model,
					record.responseModel,
					calibration,
					Date.now(),
				);
				if (warning) ctx.ui.notify(warning, "warning");
			}
		}
		publish(rt, ctx.ui);
	});

	pi.registerCommand("tps", {
		description: "Show or hide the TPS readout",
		handler: async (args, ctx) => {
			if (!runtime) return;
			if (args.trim() !== "") {
				ctx.ui.notify(TPS_USAGE, "warning");
				return;
			}
			runtime.visible = !runtime.visible;
			publish(runtime, ctx.ui);
		},
	});
}
