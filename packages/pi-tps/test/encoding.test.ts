import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { countTokens as harmony } from "gpt-tokenizer/encoding/o200k_harmony";
import { expect, it, onTestFinished, vi } from "vitest";
import { persistedRuns } from "./fixtures.ts";
import { answer, replay, type Trace } from "./replay.ts";

const sample = "流式统计准确度👩‍💻"; // tokenx 9, o200k 10, cl100k 15
const codex = "openai-codex-responses";
const azure = "azure-openai-responses";
async function meter() {
	const r = await replay({}, false, true);
	return async (model: string, expected: number, api = "openai-responses", provider = "relay") => {
		const record = await r.one({
			...answer([[10, sample]], 123),
			serving: { model, provider, api },
			responseModel: "gpt-5",
			checkpoints: [20],
			end: 30,
		});
		expect(r.checkpoints.at(-1), model).toMatchObject({ outputTokens: expected, provider, model });
		expect(record).toMatchObject({ outputTokens: 123, requested: { model: "coder" } });
		expect(JSON.stringify(persistedRuns(r.pi))).not.toContain("https:");
	};
}
// token-estimation: Choose an encoding from the serving route.
it("switches vocabularies on physical messages rather than compatibility or billing names", async () => {
	const check = await meter();
	for (const name of [
		"gpt-6.3-astra",
		"openai/gpt-chat-latest",
		"openai/o4-mini",
		"openai-o1-preview",
		"~openai/gpt-astra-latest",
		"gpt-audio-mini",
		"relay/GPT-4o-mini",
		"gpt-4.1-nano",
		"amazon-bedrock/us.openai.gpt-oss-20b-1:0",
		"o3-mini",
		"gpt-5-codex",
		"codex-mini-latest",
		"arn:aws:bedrock:us-west-2:123:inference-profile/us.openai.gpt-oss-120b-1:0",
	])
		await check(name, 10);
	for (const name of ["gpt-3.5-turbo", "openai/gpt-4-turbo"]) await check(name, 15, codex);
	await check("team", 10, codex);
	for (const name of [
		"notgpt-chat-latest",
		"chat-latest",
		"team",
		"gpt-40",
		"fake-o30",
		"skywork-o1",
		"other-o3",
		"stepfun/step-o1",
	])
		await check(name, 9);
	for (const name of [
		"anthropic/alias",
		"nvidia/nemotron-3-ultra-550b-a55b",
		"codestral-latest",
		"ministral-14b-latest",
		"magistral-medium-latest",
		"devstral-small",
		"MAI-DS-R1",
		"muse-ember-1.1",
		"AIDC-AI/Marco-o1",
		"claude-4",
		"deepseek-flash",
		"qwen3",
		"llama3.2",
		"grok-4",
		"mistral-large",
		"google/gemini-3",
	])
		await check(name, 9, codex);
});
// token-estimation: Choose an encoding from the serving route.
it("requires real host boundaries and extra evidence on shared clouds", async () => {
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	for (const key of ["BASE_URL", "RESOURCE_NAME", "DEPLOYMENT_NAME_MAP"]) vi.stubEnv("AZURE_OPENAI_" + key, undefined);
	const check = await meter();
	for (const name of ["official", "backend", "dedicated", "us.openai.gpt-oss-120b-1:0"])
		await check(name, 10, undefined, "routes");
	for (const name of [
		"fake",
		"query",
		"bad",
		"path",
		"user",
		"port",
		"empty",
		"insecure",
		"shared",
		"cognitive",
		"bedrock",
		"deepseek-v3",
	])
		await check(name, 9, undefined, "routes");
	await check("deployed", 15, undefined, "routes");
	vi.stubEnv("AZURE_OPENAI_DEPLOYMENT_NAME_MAP", "deployed=opaque");
	await check("deployed", 15, azure, "routes");
	await check("shared", 10, azure, "routes");
	await check("bad", 9, azure, "routes");
	vi.stubEnv("AZURE_OPENAI_RESOURCE_NAME", "lab");
	await check("team", 10, azure);
	vi.stubEnv("AZURE_OPENAI_BASE_URL", "bad");
	await check("dedicated", 9, azure, "routes");
	vi.stubEnv("AZURE_OPENAI_BASE_URL", "https://resource.ai.azure.com");
	await check("dedicated", 10, azure, "routes");
	await check("team", 9, "openai-completions", "azure");
	vi.stubEnv("AZURE_OPENAI_DEPLOYMENT_NAME_MAP", "team=opaque, team=gpt-4o, deepseek-r1=gpt-5");
	await check("team", 10, "openai-completions", "azure");
	await check("deepseek-r1", 9, azure, "azure");
});
// token-estimation: Incremental GPT streams.
it("counts ordinary prefixes across joins and fixed cuts and releases state on abort", async () => {
	const r = await replay();
	const serving = { model: "gpt-oss-120b" };
	const parts = ["hel", "lo", "<|endoftext|>", "<|start|>", sample];
	parts.push("a".repeat(511 - parts.join("").length), "\ud83d", "\ude00", "汉".repeat(2048));
	const opts = { disallowedSpecial: new Set<string>() };
	const expected = parts.map((_, i) => {
		let s = parts.slice(0, i + 1).join("");
		let n = 0;
		while (s) {
			const cut = s.length > 512 && s[512] === "\ude00" ? 511 : 512;
			const piece = s.slice(0, cut);
			n += countTokens(piece, opts);
			expect(harmony(piece, opts)).toBe(countTokens(piece, opts));
			s = s.slice(cut);
		}
		return n;
	});
	for (const step of [1, 3, parts.length]) {
		const chunks: Trace["blocks"][number]["chunks"] = [];
		const counts = [];
		for (let i = 0; i < parts.length; i += step) {
			chunks.push([10 + i * 10, parts.slice(i, i + step).join("")]);
			counts.push(expected[Math.min(i + step, parts.length) - 1]);
		}
		const result = await r.one({
			...answer(chunks, 0),
			serving,
			checkpoints: chunks.map(([t]) => t + 1),
			end: 150,
			aborted: step === 1,
		});
		expect(r.checkpoints.splice(0).map((s) => (s?.phase === "streaming" ? s.outputTokens : undefined))).toEqual(counts);
		expect(result.outputTokens).toBe(expected.at(-1));
	}
});
// token-estimation: Incremental GPT streams.
it("keeps tool joins across other open calls but separates blocks and retries", async () => {
	const r = await replay({}, true);
	const serving = { model: "gpt-5" };
	const a = '{"key":"hel',
		b = '{"foo":true}',
		c = 'lo"}';
	const [record] = await r.prompt(
		"parallel",
		{ ...answer([[1, "discard"]]), serving, error: "429 Too Many Requests" },
		{
			serving,
			output: 0,
			blocks: [
				{ kind: "thinking", chunks: [[10, sample]] },
				{ kind: "text", chunks: [[20, "hel"]] },
				{ kind: "text", chunks: [[30, "lo"]] },
			],
			parallel: [
				[40, 0, a],
				[50, 1, b],
				[60, 0, c],
			],
			checkpoints: [45, 55, 65],
			end: 70,
		},
		answer([[10, "ok"]], 1),
	);
	const counts = [countTokens(a), countTokens(a) + countTokens(b), countTokens(a + c) + countTokens(b)];
	for (const [i, n] of counts.entries())
		expect(r.checkpoints[i]).toMatchObject({ thinkingTokens: 10, outputTokens: 2 + n });
	expect(record?.outputTokens).toBe(12 + countTokens(a + c) + countTokens(b));
});
