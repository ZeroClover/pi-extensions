export type Encoding = "o200k_base" | "cl100k_base";

// Model identifiers, not display names. Separators include Bedrock profiles and vendor/model prefixes.
const OTHER =
	/(?:^|[~/:._-])(?:claude|gemini|gemma|deepseek|llama|mistral|mixtral|ministral|codestral|devstral|magistral|voxtral|pixtral|qwen|grok|minimax|kimi|glm|nova|command-r|phi|flux|jamba|titan|nemotron|muse-(?:ember|spark|wonder)|mai-(?:ds|code)|marco-o1|skywork-o1|step-o1|mimo|longcat|palmyra|subq-savant|ling-\d|step-\d|hy4|k3)(?=\d|$|[/:._-])/i;
const VENDOR =
	/(?:^|[~/:._-])(?:anthropic|google|mistralai|meta-llama|meta|cohere|x-?ai|moonshotai|alibaba|amazon(?!-bedrock)|nvidia|z-?ai|xiaomi|minimaxai|spacexai|thinkingmachines|tencent|inclusionai|stepfun|upstage)(?=$|[/:._-])/i;
const MODERN =
	/(?:^|[~/:._-])(?:gpt-(?:4o|4\.[15]|[56](?:\.\d+)?|oss|audio|(?:chat|astra|luna|mini|sol|terra|daybreak-(?:blue|red))-latest)|chatgpt-4o|codex-mini-latest)(?=$|[/:._-])/i;
// A final '-o1' in another model's name (e.g. Skywork-o1) is not OpenAI's o1.
const REASONING = /(?:^|[/:]|(?:^|[~/:._-])openai[._-])o[134](?=$|[/:._-])/i;
const LEGACY = /(?:^|[~/:._-])gpt-(?:3\.5|35|4)(?=$|[/:_-])/i;
function family(id: string): Encoding | "other" | undefined {
	if (OTHER.test(id) || VENDOR.test(id)) return "other";
	if (MODERN.test(id) || REASONING.test(id)) return "o200k_base";
	if (LEGACY.test(id)) return "cl100k_base";
	return undefined;
}

function azureUrl(registered: string): string {
	const base = process.env["AZURE_OPENAI_BASE_URL"]?.trim();
	if (base) return base;
	const resource = process.env["AZURE_OPENAI_RESOURCE_NAME"]?.trim();
	if (!resource) return registered;
	return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(resource) ? "https://" + resource + ".openai.azure.com" : "";
}
function deployment(id: string) {
	let value: string | undefined;
	for (const pair of process.env["AZURE_OPENAI_DEPLOYMENT_NAME_MAP"]?.split(",") ?? []) {
		const [key, name] = pair.trim().split("=", 2);
		if (key?.trim() === id && name) value = name.trim();
	}
	return value;
}

export function encodingFor(provider: string, id: string, api: string, baseUrl = ""): Encoding | undefined {
	const model = family(id);
	if (model) return model === "other" ? undefined : model;
	if (api === "openai-codex-responses") return "o200k_base";
	const adapter = api === "azure-openai-responses";
	const azure = provider === "azure" || adapter;
	const base = azure ? azureUrl(baseUrl) : baseUrl;
	if (!/^https:\/\/[^/?#@\s\\]+(?:[/?#]|$)/i.test(base)) return undefined;
	const url = URL.parse(base);
	if (!url || url.port || url.username || url.password) return undefined;
	const { hostname } = url;
	if (hostname === "api.openai.com" || (hostname === "chatgpt.com" && /^\/backend-api(?:\/|$)/.test(url.pathname)))
		return "o200k_base";
	if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:openai|cognitiveservices|ai)\.azure\.com$/.test(hostname))
		return undefined;
	const route = /^\/openai\/deployments\/([^/]+)/i.exec(url.pathname)?.[1];
	const mapped = azure ? family(deployment(id) ?? "") : undefined;
	const path = family(route ?? "");
	if (mapped === "other" || path === "other") return undefined;
	if (mapped || path) return mapped ?? path;
	return adapter || hostname.endsWith(".openai.azure.com") ? "o200k_base" : undefined;
}
