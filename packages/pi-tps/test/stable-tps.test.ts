import { expect, it } from "vitest";
import { plainStatus } from "../../../tools/e2e/src/index.ts";
import { lastIdle, requestSnapshot } from "./fixtures.ts";
import { answer, replay, series } from "./replay.ts";

// tps-readout: Readout phases, Relative colour mode, Absolute colour mode.
it.each(["relative", "absolute"])("colours a pausing stream in %s mode without changing live TPS", async (mode) => {
	const r = await replay({ tps: { mode } });
	const chunks = [...series(11, 100, 100, 160), ...series(11, 3300, 100, 160)];
	const footer = () => plainStatus(r.pi.ui, "pi-tps");
	expect(footer().at(-1)).toBe("- TPS | TTFT -");
	const first = await r.one(answer(chunks));
	expect(first).toMatchObject({ tps: 800, activeTps: 1600 });
	expect(footer().at(-1)).toContain("✓ ≈1600.0 TPS | TTFT x̄0.1s");
	await r.one({ ...answer(chunks), checkpoints: [4300], tickAt: [4300], end: 4400 });
	expect(r.checkpoints.at(-1)).toMatchObject({
		liveTps: 800,
		cumulativeTps: 800,
		stableTps: 1600,
		average: { tps: 800 },
	});
	expect(footer().some((line) => line.includes("≈1600.0 TPS | TTFT x̄0.1s | run "))).toBe(true);
	expect(footer().some((line) => line.includes("- (≈1600.0) TPS | TTFT 0.0s (x̄0.1s)"))).toBe(true);
	expect(footer().some((line) => line.includes("800.0 (≈1600.0) TPS | TTFT 0.1s (x̄0.1s)"))).toBe(true);
	const theme = r.pi.ui.context.theme;
	const color = mode === "relative" ? "warning" : "success";
	const field = theme.fg(color, "800.0") + theme.fg("dim", " (≈1600.0)") + theme.fg(color, " TPS");
	expect(r.pi.ui.status("pi-tps").some((line) => line?.includes(field))).toBe(true);
});

// tps-readout: Colours of the other elements.
it("keeps the reference and neutral TTFT during hidden thinking", async () => {
	const r = await replay();
	await r.one(answer(series(11, 100, 100, 8)));
	await r.one({
		blocks: [
			{ kind: "thinking", start: 200, end: 4300, chunks: [] },
			{ kind: "text", chunks: series(1, 4500, 0) },
		],
		output: 1,
		checkpoints: [4200],
		tickAt: [4200],
	});
	expect(
		plainStatus(r.pi.ui, "pi-tps").some((line) => line.includes("- (≈80.0) TPS | TTFT 4.2s (x̄0.1s) | ⠿4.0s")),
	).toBe(true);
	const neutral = r.pi.ui.context.theme.fg("dim", "TTFT 4.2s");
	expect(r.pi.ui.status("pi-tps").some((line) => line?.includes(neutral))).toBe(true);
});

// telemetry-history: Typical speed samples, Typical speed on status snapshots.
it("limits the influence of a concentrated release without deleting a genuine fast rate", async () => {
	const r = await replay();
	const fast = await r.one(answer(series(228, 100, 0.5)));
	expect(fast).toMatchObject({ tps: 2000, generationMs: 113 });
	const first = lastIdle(r.pi);
	expect(first?.stableTps).toBe(2000);
	const startup = await r.one(answer([...series(1, 100, 0), ...series(200, 105, 5, 2), ...series(100, 1150, 50, 3)]));
	expect(startup.tps).toBeCloseTo(700 / 6);
	expect(startup.activeTps).toBeCloseTo(60);
	await r.one(answer(series(10, 2000, 10, 16)));
	const snapshot = requestSnapshot(r.pi);
	expect(snapshot?.stableTps).toBeCloseTo(60);
	expect(snapshot?.average.tps).toBeCloseTo((2000 + 700 / 6 + 1600) / 3);
	expect(snapshot?.stats).toMatchObject({ rated: 3, coverage: 1, tps: { p50: 1600, p95: 2000 } });
	expect(first?.stableTps).toBe(2000);
});

// telemetry-history: Typical speed samples.
it("caps long answers and gives only the time outside stalls a vote", async () => {
	const r = await replay();
	await r.one(answer(series(201, 100, 100, 6)));
	await r.one(answer(series(41, 100, 100, 8)));
	expect(lastIdle(r.pi)?.stableTps).toBeCloseTo(60);
	// Only subtracting the 10 s stall before capping retains the 2 s at 100 TPS.
	const paused = await r.one(answer([...series(11, 100, 100, 10), ...series(11, 11100, 100, 10)]));
	expect(paused).toMatchObject({ generationMs: 12000, stallMs: 10000, activeTps: 100 });
	expect(lastIdle(r.pi)?.stableTps).toBeCloseTo(80);
	// Without subtracting the 7 s stall this last low rate would join the 60 TPS vote with 5 s.
	await r.one(answer([...series(5, 100, 100, 3), ...series(5, 7500, 100, 3)]));
	expect(lastIdle(r.pi)?.stableTps).toBeCloseTo(80);
});

// telemetry-history: Typical speed samples.
it("keeps fractional evidence but skips a span entirely consumed by recorded stalls", async () => {
	const r = await replay();
	await r.one(answer(series(5, 100, 600, 10)));
	expect(lastIdle(r.pi)).not.toHaveProperty("stableTps");
	expect(plainStatus(r.pi.ui, "pi-tps").at(-1)).toContain("✓ x̄16.7 TPS");
	const rounded = await r.one(answer(series(5, 100, 600.1875, 10)));
	expect(rounded).toMatchObject({ generationMs: 2400.75, stallMs: 2401 });
	expect(lastIdle(r.pi)).not.toHaveProperty("stableTps");
	const tiny = await r.one({
		...answer(series(5, 100, 600.0625, 10)),
		checkpoints: [2500.25],
		tickAt: [2500.25],
		end: 2600,
	});
	// 16.7 TPS would be red in absolute mode, but matches the only available sustained average.
	const theme = r.pi.ui.context.theme;
	const field = theme.fg("success", "16.7") + theme.fg("dim", " (x̄16.7)");
	expect(r.pi.ui.status("pi-tps").some((line) => line?.includes(field))).toBe(true);
	expect(tiny.stallMs).toBe(2400);
	expect(lastIdle(r.pi)?.stableTps).toBeCloseTo(40 / 2.40025);
});

// telemetry-history: Typical speed on status snapshots.
it.each([80, 2000])("evicts the oldest %i TPS vote, not the slowest or an unrated request", async (oldest) => {
	const r = await replay();
	const rate = (speed: number) => r.one(answer(series(11, 100, 100, speed / 10)));
	for (let i = 0; i < 5; i++) await rate(oldest);
	for (let i = 0; i < 5; i++) await rate(oldest === 80 ? 2000 : 80);
	expect(lastIdle(r.pi)?.stableTps).toBe(80);
	await r.one(answer(series(1, 100, 0, 100)));
	await r.one(answer(series(5, 100, 600, 10)));
	await r.one(answer(series(5, 100, 600.1875, 10)));
	await r.one(answer(series(2, 100, 10)));
	await r.one({ ...answer(series(11, 100, 100, 200)), aborted: true });
	expect(requestSnapshot(r.pi)?.stableTps).toBe(80);
	await rate(2000);
	expect(lastIdle(r.pi)?.stableTps).toBe(oldest === 80 ? 2000 : 80);
	for (let i = 0; i < 9; i++) await rate(2000);
	expect(lastIdle(r.pi)?.stableTps).toBe(2000);
});
