import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const NON_RUNTIME_ROOT_FILES = new Set([
	"README.md",
	"AGENTS.md",
	"CLAUDE.md",
	"LICENSE",
	".editorconfig",
	".gitignore",
]);

const NON_RUNTIME_PREFIXES = ["docs/", "openspec/", ".agents/", ".claude/", ".changeset/"];

interface ManifestShape {
	name?: unknown;
	dependencies?: unknown;
	optionalDependencies?: unknown;
	peerDependencies?: unknown;
}

function git(args: readonly string[]): string | undefined {
	try {
		return execFileSync("git", [...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
	} catch {
		return undefined;
	}
}

function existingPackages(root: string): Set<string> {
	const dir = join(root, "packages");
	if (!existsSync(dir)) return new Set();
	return new Set(
		readdirSync(dir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name),
	);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Maps each workspace package directory to the workspace package directories that depend on it via `workspace:`. */
function workspaceDependents(root: string, packages: ReadonlySet<string>): Map<string, Set<string>> {
	const nameToDir = new Map<string, string>();
	const manifests = new Map<string, ManifestShape>();
	for (const dir of packages) {
		const path = join(root, "packages", dir, "package.json");
		if (!existsSync(path)) continue;
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (!isObject(parsed)) continue;
		const manifest: ManifestShape = parsed;
		if (typeof manifest.name === "string") {
			nameToDir.set(manifest.name, dir);
		}
		manifests.set(dir, manifest);
	}
	const dependents = new Map<string, Set<string>>();
	for (const [dir, manifest] of manifests) {
		for (const deps of [manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies]) {
			if (!isObject(deps)) continue;
			for (const [depName, spec] of Object.entries(deps)) {
				if (typeof spec !== "string" || !spec.startsWith("workspace:")) continue;
				const targetDir = nameToDir.get(depName);
				if (targetDir === undefined) continue;
				let set = dependents.get(targetDir);
				if (!set) {
					set = new Set();
					dependents.set(targetDir, set);
				}
				set.add(dir);
			}
		}
	}
	return dependents;
}

function expandDependents(affected: Set<string>, dependents: ReadonlyMap<string, ReadonlySet<string>>): void {
	const queue = [...affected];
	while (queue.length > 0) {
		const current = queue.shift();
		if (current === undefined) continue;
		for (const dep of dependents.get(current) ?? []) {
			if (!affected.has(dep)) {
				affected.add(dep);
				queue.push(dep);
			}
		}
	}
}

function selectTargets(root: string, base: string, head: string): string[] | undefined {
	const mergeBase = git(["merge-base", base, head]);
	if (!mergeBase) return undefined;
	const diff = git(["diff", "--name-only", mergeBase, head]);
	if (diff === undefined || diff === "") return undefined;

	const packages = existingPackages(root);
	const affectedPackages = new Set<string>();
	let releaseAffected = false;

	for (const rawPath of diff.split("\n")) {
		const file = rawPath.trim();
		if (file === "") continue;

		if (file.startsWith("packages/")) {
			const parts = file.split("/");
			const pkg = parts[1];
			if (!pkg || parts.length < 3) return undefined;
			if (!packages.has(pkg)) return undefined;
			if (parts[2] === "openspec") continue;
			affectedPackages.add(pkg);
			continue;
		}

		if (file.startsWith("tools/release/")) {
			releaseAffected = true;
			continue;
		}

		if (
			NON_RUNTIME_ROOT_FILES.has(file) ||
			NON_RUNTIME_PREFIXES.some((prefix) => file.startsWith(prefix)) ||
			file === ".github/workflows/release.yml"
		) {
			continue;
		}

		// Any shared config, lockfile, e2e harness, or ci.yml change triggers the full suite.
		return undefined;
	}

	expandDependents(affectedPackages, workspaceDependents(root, packages));

	const targets: string[] = [];
	for (const pkg of [...affectedPackages].sort()) {
		targets.push(`packages/${pkg}`);
	}
	targets.push(releaseAffected ? "tools/release" : "tools/release/test/load.test.ts");
	return targets;
}

const { values } = parseArgs({
	args: process.argv.slice(2),
	options: {
		base: { type: "string" },
		head: { type: "string" },
	},
	strict: true,
});

if (values.base && values.head) {
	const targets = selectTargets(process.cwd(), values.base, values.head);
	if (targets !== undefined && targets.length > 0) {
		process.stdout.write(`${targets.join(" ")}\n`);
	}
}
