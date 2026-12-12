import { join } from "node:path";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { CONFIG_FILE_NAME, loadConfig } from "./config.ts";
import { LAYERING_NOTICE, RetryController } from "./controller.ts";

export default function (pi: ExtensionAPI): void {
	const controller = new RetryController(pi);
	const cancelSwitch = (): void => {
		controller.cancel("switch");
	};

	pi.on("session_start", async (_event, ctx) => {
		const { config, warnings } = await loadConfig(join(getAgentDir(), CONFIG_FILE_NAME));
		controller.reset(config);
		for (const warning of warnings) ctx.ui.notify(warning, "warning");
		// Unset settings read as undefined, and Pi's retry is enabled by default.
		if (pi.getSettings().retry?.enabled !== false) ctx.ui.notify(LAYERING_NOTICE, "info");
	});

	pi.on("session_shutdown", (_event, ctx) => controller.shutdown(ctx));
	// Pi awaits the run before replacing the session; ending the wait here keeps the switch from waiting it out.
	pi.on("session_before_switch", cancelSwitch);
	pi.on("session_before_fork", cancelSwitch);

	pi.on("context", () => controller.requestStart());
	pi.on("cache_warming_decision", () => controller.warmingDecision());
	pi.on("after_provider_response", (event) => controller.response(event.status, event.headers));
	pi.on("before_agent_start", () => controller.promptStart());

	pi.on("message_end", (event, ctx) => {
		if (event.message.role !== "assistant") return;
		const success = controller.messageEnd(event.message);
		if (success) ctx.ui.notify(success, "info");
	});

	pi.on("agent_before_settle", (event, ctx) => controller.beforeSettle(event, ctx));
	pi.on("agent_settled", (event) => controller.settled(event.aborted));

	pi.registerCommand("retry", {
		description: "Show pi-retry's configuration and state; cancel a wait; turn retries on or off for the session",
		handler: async (args, ctx) => {
			controller.handleCommand(args, ctx);
		},
	});
}
