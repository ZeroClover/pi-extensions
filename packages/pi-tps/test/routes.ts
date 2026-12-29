import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Catalog only. The replay provider dispatches the physical message without using the network.
export default function (pi: ExtensionAPI) {
	const urls: Record<string, string> = {
		official: "https://api.openai.com/v1",
		backend: "https://chatgpt.com/backend-api/codex",
		dedicated: "https://lab.openai.azure.com/openai/v1",
		shared: "https://lab.ai.azure.com/openai/v1",
		cognitive: "https://lab.cognitiveservices.azure.com",
		deployed: "https://lab.ai.azure.com/openai/deployments/gpt-4-turbo/chat/completions",
		bedrock: "https://bedrock-runtime.us-east-1.amazonaws.com",
		fake: "https://api.openai.com.example.org",
		query: "https://example.org/api.openai.com?url=api.openai.com",
		bad: "not a URL",
		path: "https://chatgpt.com/backend-apis",
		user: "https://user@api.openai.com",
		port: "https://api.openai.com:8443",
		insecure: "http://api.openai.com",
		empty: "https://.openai.azure.com",
		"deepseek-v3": "https://lab.openai.azure.com",
		"us.openai.gpt-oss-120b-1:0": "https://bedrock-runtime-fips.us-east-1.amazonaws.com",
	};
	pi.registerProvider("routes", {
		api: "openai-responses",
		baseUrl: "https://example.org",
		apiKey: "offline",
		models: Object.entries(urls).map(([id, baseUrl]) => ({
			id,
			name: "GPT-5",
			baseUrl,
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128000,
			maxTokens: 4096,
		})),
	});
}
