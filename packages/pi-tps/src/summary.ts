import { isRecord } from "./telemetry.ts";

export function summarized(payload: unknown) {
	const thinking = isRecord(payload) ? payload["thinking"] : undefined;
	return (
		isRecord(thinking) &&
		thinking["display"] === "summarized" &&
		(thinking["type"] === "adaptive" || thinking["type"] === "enabled")
	);
}
export function supportsSummary(model: string, api: string) {
	return (
		api === "anthropic-messages" &&
		/(?:^|[/:._-])claude-(?:(?:opus|sonnet|haiku|fable|mythos)-)?[45](?:$|[.:_-])/i.test(model)
	);
}
export function summaryEvent(data: unknown) {
	if (!isRecord(data)) return false;
	switch (data["type"]) {
		case "response.reasoning_summary_text.delta":
		case "response.reasoning_summary_part.added":
		case "response.reasoning_summary_part.done":
			return true;
	}
	const choices = data["choices"];
	if (!Array.isArray(choices) || !isRecord(choices[0])) return false;
	const delta = choices[0]["delta"];
	const details = isRecord(delta) ? delta["reasoning_details"] : undefined;
	return Array.isArray(details) && details.some(isSummaryDetail);
}

// Match the common detail fields validated by Pi before normalization.
function isSummaryDetail(value: unknown) {
	if (!isRecord(value)) return false;
	const { type, summary, id, format, index } = value;
	return (
		type === "reasoning.summary" &&
		typeof summary === "string" &&
		summary.length > 0 &&
		(id === undefined || id === null || typeof id === "string") &&
		(format === undefined || typeof format === "string") &&
		(index === undefined || typeof index === "number")
	);
}
