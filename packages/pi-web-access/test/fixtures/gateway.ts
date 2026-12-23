// An extension that registers a gateway without models, as when its catalog cannot be loaded. Its credentials carry an
// empty base URL, which Pi treats as none.
import { createProvider } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const unused = (): never => {
	throw new Error("the gateway lists no model");
};

export default function registerGateway(pi: ExtensionAPI): void {
	const { FIXTURE_GATEWAY_URL: baseUrl = "" } = process.env;
	pi.registerProvider(
		createProvider({
			id: "gateway",
			baseUrl,
			auth: {
				apiKey: {
					name: "Gateway key",
					resolve: async () => ({ auth: { apiKey: "gw-key-0123456789", headers: { "X-Extra": "1" }, baseUrl: "" } }),
				},
			},
			models: [],
			api: { stream: unused, streamSimple: unused },
		}),
	);
}
