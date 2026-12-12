import { join } from "node:path";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";
import { errorMessage, loadConfig } from "./adapters.ts";
import { createRtk, type StatusUI } from "./rtk.ts";

function notifyInternalError(ui: StatusUI, error: unknown): undefined {
	// A throwing tool_call handler blocks the tool; a rewrite problem must never stop a command.
	ui.notify(`pi-rtk: command left unchanged after an internal error: ${errorMessage(error)}`, "warning");
	return undefined;
}

export default function (pi: ExtensionAPI): void {
	const rtk = createRtk(() => pi.getAllTools());

	pi.on("session_start", async (_event, ctx) => {
		const { shellPath } = pi.getSettings();
		const { adapters, warnings } = await loadConfig(join(getAgentDir(), "pi-rtk.json"));
		for (const warning of warnings) ctx.ui.notify(warning, "warning");
		await rtk.start(adapters, shellPath, ctx.ui);
	});

	pi.on("tool_call", (event, ctx) => {
		try {
			return rtk
				.handleToolCall(event.toolName, event.input, ctx)
				?.catch((error: unknown) => notifyInternalError(ctx.ui, error));
		} catch (error) {
			return notifyInternalError(ctx.ui, error);
		}
	});

	pi.registerCommand("rtk", {
		description: "Show pi-rtk's state, or turn RTK rewriting on or off for this session",
		handler: (args, ctx) => rtk.handleCommand(args, ctx.ui),
	});
}
