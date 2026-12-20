import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	formatCount,
	formatInt,
	formatMs,
	formatPercent,
	formatTimestamp,
	stateTone,
	workspacePhaseToUiState,
} from "../dist/shared-test/shared/status.js";
import {
	ancestors,
	baseName,
	identityFromUri,
	parentPrefix,
	segmentName,
} from "../dist/shared-test/shared/identity.js";
import {
	applyPresetSelection,
	buildLineDiff,
	parsePresetSelection,
} from "../dist/shared-test/shared/tomlConfig.js";
import {
	parseRuleBlocks,
	parseScenarioFrontMatter,
	parseScenarioMarkdown,
	serializeScenarioMarkdown,
} from "../dist/shared-test/shared/scenario.js";
import {
	integrationUiState,
	parseAgentStatus,
} from "../dist/shared-test/shared/agentStatus.js";
import {
	isTechnicalUsage,
	isTestFile,
	usageActionFr,
	usageBuckets,
} from "../dist/shared-test/shared/usageModel.js";
import {
	buildRuleOverlay,
	mergeRuleCorpus,
	rulePlanLabel,
	ruleVerdict,
} from "../dist/shared-test/shared/ruleReport.js";
import { parseCallableName } from "../dist/shared-test/shared/parseCallable.js";
import {
	findMatchesInLines,
	formatByteSize,
	groupMatchesByLine,
	isSafeRelativePath,
	normalizeRelativePath,
	parseUsageLine,
	pathBreadcrumbs,
	sliceTokenRanges,
} from "../dist/shared-test/shared/codeSearch.js";
import {
	ancestorDirKeys,
	buildSourceTree,
	collectAllDirKeys,
	highlightPathMatches,
	languageCountsFromFiles,
} from "../dist/shared-test/shared/sourceTree.js";
import {
	COLLAPSED_RAIL_WIDTH,
	DEFAULT_RAIL_WIDTH,
	MAX_RAIL_WIDTH,
	MIN_RAIL_WIDTH,
	clampSize,
	loadLayoutState,
	saveLayoutState,
} from "../dist/shared-test/shared/layoutState.js";
import { protocolFaultMessage } from "../dist/shared-test/main/sessionSupport.js";
import { validateWorkspaceRoot } from "../dist/shared-test/main/workspaceGuard.js";
import { ProtocolMismatchError } from "@code-moniker/client";

test("closed French state lexicon and formatters", () => {
	assert.equal(workspacePhaseToUiState("connected", "ready", false), "Prêt");
	assert.equal(workspacePhaseToUiState("connected", "refreshing", false), "Actualisation");
	assert.equal(workspacePhaseToUiState("connecting", undefined, false), "Chargement");
	assert.equal(workspacePhaseToUiState("error", undefined, false), "Échec");
	assert.equal(workspacePhaseToUiState("error", undefined, true), "Protocole incompatible");
	assert.equal(stateTone("Conforme"), "ok");
	assert.equal(stateTone("Non conforme"), "error");
	assert.equal(stateTone("Inconcluant"), "warn");
	assert.equal(formatInt(100056), "100\u202F056");
	assert.equal(formatCount(100056, "symbole"), "100\u202F056\u00A0symboles");
	assert.equal(formatCount(270246, "réf.", "réf."), "270\u202F246\u00A0réf.");
	assert.equal(formatCount(137, "avert.", "avert."), "137\u00A0avert.");
	assert.equal(formatMs(142), "142\u00A0ms");
	assert.equal(formatPercent(0.954), "95,4\u00A0%");
	assert.match(formatTimestamp(new Date(2026, 11, 20, 9, 40, 12)), /^2026-12-20 09:40:12$/);
});

test("identity helpers", () => {
	assert.equal(segmentName("pkg:core/mod:math/fn:add"), "add");
	assert.equal(parentPrefix("pkg:core/mod:math/fn:add"), "pkg:core/mod:math");
	assert.deepEqual(ancestors("a/b/c"), ["a", "a/b", "a/b/c"]);
	assert.equal(identityFromUri("cm://repo/pkg:core/fn:run"), "pkg:core/fn:run");
	assert.equal(baseName("/tmp/foo/bar.ts"), "bar.ts");
});

test("TOML preset selection parser, updater and diff", () => {
	const raw = [
		"# Header comment",
		"default_rules = true",
		'presets = ["modern-web"]',
		"",
		"[[ts.module.where]]",
		'id = "custom-rule"',
		'severity = "error"',
		'expr = "true"',
		"",
	].join("\n");
	const parsed = parsePresetSelection(raw, true);
	assert.equal(parsed.defaultRules, true);
	assert.deepEqual(parsed.presets, ["modern-web"]);
	const updated = applyPresetSelection(raw, {
		defaultRules: true,
		presets: ["modern-web", "functional"],
		enable: ["functional:ultra-strict"],
		disable: [],
	});
	assert.match(updated, /presets = \["modern-web", "functional"\]/);
	assert.match(updated, /enable = \["functional:ultra-strict"\]/);
	assert.match(updated, /\[\[ts\.module\.where\]\]/);
	const diff = buildLineDiff(raw, updated);
	assert.ok(diff.some((d) => d.kind === "remove"));
	assert.ok(diff.some((d) => d.kind === "add"));
});

test("scenario markdown round-trip and rule extraction", () => {
	const docText = [
		"---",
		"name: demo-rule",
		"title: Démo règle",
		"lang: ts",
		"---",
		"",
		"Introduction courte.",
		"",
		"```toml cm:rules",
		"[[ts.module.where]]",
		'id = "no-let"',
		'severity = "warn"',
		'expr = "true"',
		"```",
		"",
		"```ts cm:file=src/a.ts",
		"export const x = 1;",
		"```",
		"",
	].join("\n");
	const parsed = parseScenarioMarkdown(docText);
	assert.equal(parsed.cells.length, 3);
	const serialized = serializeScenarioMarkdown(parsed);
	assert.match(serialized, /cm:rules/);
	assert.match(serialized, /cm:file=src\/a\.ts/);
	const meta = parseScenarioFrontMatter(docText);
	assert.equal(meta.name, "demo-rule");
	const rules = parseRuleBlocks(parsed.cells[1].value);
	assert.equal(rules.length, 1);
	assert.equal(rules[0].id, "no-let");
});

test("agent status table parser and health", () => {
	const out = [
		"client   component   scope   state       version   location",
		"claude   mcp         local   installed   0.15.0    .mcp.json",
		"claude   hooks       local   missing     0.15.0    .claude/settings.json",
	].join("\n");
	const rows = parseAgentStatus(out);
	assert.equal(rows.length, 2);
	assert.equal(integrationUiState({ client: "claude", label: "claude", components: rows }), "Non conforme");
	assert.equal(integrationUiState({ client: "codex", label: "codex", components: [] }), "Inconcluant");
	assert.equal(integrationUiState({ client: "gemini", label: "gemini", components: [], error: "err" }), "Échec");
});

test("usage bucketing and French labels", () => {
	assert.equal(isTestFile("src/foo.test.ts"), true);
	assert.equal(isTechnicalUsage({ direction: "incoming", kind: "imports_symbol", file: "a.ts" }), true);
	assert.equal(usageActionFr("method_call"), "appelle");
	const buckets = usageBuckets([
		{ direction: "incoming", kind: "calls", file: "src/app.ts" },
		{ direction: "incoming", kind: "calls", file: "src/app.test.ts" },
		{ direction: "incoming", kind: "imports_symbol", file: "src/idx.ts" },
	]);
	assert.equal(buckets[0].rows.length, 1);
	assert.equal(buckets[1].rows.length, 1);
	assert.equal(buckets[2].rows.length, 1);
});

test("rule corpus verdicts and city overlay builder", () => {
	assert.equal(rulePlanLabel("workspace.cycle"), "t2");
	assert.equal(rulePlanLabel("ast_check"), "ast");
	assert.equal(ruleVerdict({ violations: 0, coverage: 0.5, minCoverage: 0.8 }), "Inconcluant");
	assert.equal(ruleVerdict({ violations: 2, coverage: 1 }), "Non conforme");
	const merged = mergeRuleCorpus(
		[{ id: "r1", severity: "error", scope: "ts.module" }],
		[{ rule: "r1", severity: "error", file: "src/a.ts", message: "boom" }],
		[{ id: "r1", evaluated: 10, violations: 1, coverage: 1, status: "fail" }],
	);
	assert.equal(merged[0].verdict, "Non conforme");
	const aggregated = mergeRuleCorpus(
		[],
		[],
		[
			{ id: "refs.dup", severity: "error", evaluated: 10, violations: 2, coverage: 1, status: "pass", domain: "refs" },
			{ id: "refs.dup", severity: "error", evaluated: 20, violations: 1, coverage: 0.75, status: "fail", domain: "refs" },
		],
	);
	assert.equal(aggregated.length, 1);
	assert.equal(aggregated[0].evaluated, 30);
	assert.equal(aggregated[0].violations, 3);
	assert.equal(aggregated[0].coverage, 0.75);
	assert.equal(aggregated[0].verdict, "Non conforme");
	const overlay = buildRuleOverlay([
		{
			rule: "fcis-no-module-cycles",
			severity: "error",
			file: "src/a.ts",
			uri: "cm://repo/a",
			message: "cycle",
			witness: { nodes: ["src/a.ts", "src/b.ts", "src/a.ts"] },
		},
	]);
	assert.equal(overlay.violationsByFile["src/a.ts"].errors, 1);
	assert.equal(overlay.violationsByUri["cm://repo/a"].errors, 1);
	assert.equal(overlay.cycleEdges.length, 2);
});

test("callable parser and direction-aware protocol fault message", () => {
	const parsed = parseCallableName("compute(a:Vec<i32>, b:string)");
	assert.equal(parsed.base, "compute");
	assert.equal(parsed.args.length, 2);
	const older = new ProtocolMismatchError(24, 20);
	assert.match(protocolFaultMessage(older), /20/);
	const newer = new ProtocolMismatchError(24, 30);
	assert.match(protocolFaultMessage(newer), /laissé actif/);
});

test("codeSearch helpers: path normalization, formatting, search and token slicing", () => {
	assert.equal(normalizeRelativePath("/repo/root/crates/core/src/lib.rs", "/repo/root"), "crates/core/src/lib.rs");
	assert.equal(normalizeRelativePath("./src\\app.ts"), "src/app.ts");
	assert.equal(isSafeRelativePath("crates/core/src/lib.rs"), true);
	assert.equal(isSafeRelativePath("../secret.txt"), false);
	assert.equal(isSafeRelativePath("/etc/passwd"), false);
	assert.deepEqual(pathBreadcrumbs("a/b/c.rs"), [
		{ label: "a", path: "a" },
		{ label: "b", path: "a/b" },
		{ label: "c.rs", path: "a/b/c.rs" },
	]);
	assert.equal(formatByteSize(0), "0\u00A0o");
	assert.equal(formatByteSize(842), "842\u00A0o");
	assert.equal(formatByteSize(2048), "2,0\u00A0ko");
	assert.equal(formatByteSize(1_572_864), "1,5\u00A0Mo");
	assert.equal(parseUsageLine({ line_range: [42, 45] }), 42);
	assert.equal(parseUsageLine({ location: "src/a.ts:19:4" }), 19);
	assert.equal(parseUsageLine({ location: "ligne 7" }), 7);

	const matches = findMatchesInLines(
		[
			{ number: 1, text: "fn Foo() { foo(); }" },
			{ number: 2, text: "let x = FOO;" },
		],
		"foo",
	);
	assert.equal(matches.length, 3);
	const byLine = groupMatchesByLine(matches);
	assert.equal(byLine.get(1)?.length, 2);
	const segs = sliceTokenRanges(
		[
			{ text: "fn ", color: "#1D4ED8" },
			{ text: "Foo", color: "#0F172A" },
			{ text: "() { foo(); }", color: "#475569" },
		],
		byLine.get(1),
		1,
	);
	assert.equal(segs.map((s) => s.text).join(""), "fn Foo() { foo(); }");
	assert.equal(segs.filter((s) => s.matchState === "match").length, 1);
	assert.equal(segs.filter((s) => s.matchState === "active").length, 1);
	assert.equal(segs.find((s) => s.matchState === "active")?.text, "foo");
});

test("sourceTree compaction, filtering, diagnostic aggregation and reveal keys", () => {
	const files = [
		{ path: "crates/core/src/lib.rs", language: "rust", sizeBytes: 1200, errors: 2, warnings: 1 },
		{ path: "crates/core/src/util.rs", language: "rust", sizeBytes: 400, errors: 0, warnings: 3 },
		{ path: "packages/desktop/src/App.tsx", language: "tsx", sizeBytes: 3000, errors: 0, warnings: 0 },
	];
	const tree = buildSourceTree(files);
	assert.equal(tree.length, 2);
	assert.equal(tree[0].kind, "dir");
	assert.equal(tree[0].name, "crates/core/src");
	assert.equal(tree[0].errors, 2);
	assert.equal(tree[0].warnings, 4);
	assert.equal(tree[0].fileCount, 2);
	assert.deepEqual(ancestorDirKeys(tree, "crates/core/src/lib.rs"), ["dir:crates/core/src"]);
	assert.deepEqual(collectAllDirKeys(tree), ["dir:crates/core/src", "dir:packages/desktop/src"]);

	const onlyViol = buildSourceTree(files, { violationsOnly: true });
	assert.equal(onlyViol.length, 1);
	assert.equal(onlyViol[0].name, "crates/core/src");

	const onlyTsx = buildSourceTree(files, { language: "tsx" });
	assert.equal(onlyTsx.length, 1);
	assert.equal(onlyTsx[0].name, "packages/desktop/src");

	const parts = highlightPathMatches("crates/core/src", "core");
	assert.deepEqual(parts, [
		{ text: "crates/", hit: false },
		{ text: "core", hit: true },
		{ text: "/src", hit: false },
	]);
	const counts = languageCountsFromFiles(files);
	assert.deepEqual(counts, [
		{ language: "rust", count: 2 },
		{ language: "tsx", count: 1 },
	]);
});

test("layoutState clamping, persistence and corruption resilience", () => {
	assert.equal(DEFAULT_RAIL_WIDTH, 220);
	assert.equal(MIN_RAIL_WIDTH, 168);
	assert.equal(MAX_RAIL_WIDTH, 360);
	assert.equal(COLLAPSED_RAIL_WIDTH, 52);
	assert.equal(clampSize(100, 168, 360), 168);
	assert.equal(clampSize(420, 168, 360), 360);
	assert.equal(clampSize(Number.NaN, 168, 360), 168);

	const map = new Map();
	const storage = {
		getItem: (k) => (map.has(k) ? map.get(k) : null),
		setItem: (k, v) => { map.set(k, v); },
	};
	const defaults = { leftWidth: 220, leftCollapsed: false, rightWidth: 320, rightCollapsed: false };
	const bounds = { leftWidth: { min: 168, max: 360 }, rightWidth: { min: 230, max: 560 } };
	assert.deepEqual(loadLayoutState(storage, "test", defaults, bounds), defaults);

	saveLayoutState(storage, "test", { leftWidth: 999, leftCollapsed: true, rightWidth: 100, rightCollapsed: false });
	assert.deepEqual(loadLayoutState(storage, "test", defaults, bounds), {
		leftWidth: 360,
		leftCollapsed: true,
		rightWidth: 230,
		rightCollapsed: false,
	});

	map.set("test", "{broken-json");
	assert.deepEqual(loadLayoutState(storage, "test", defaults, bounds), defaults);

	const throwingStorage = {
		getItem: () => { throw new Error("denied"); },
		setItem: () => { throw new Error("quota"); },
	};
	assert.deepEqual(loadLayoutState(throwingStorage, "test", defaults, bounds), defaults);
	saveLayoutState(throwingStorage, "test", defaults);
});

test("workspaceGuard rejects umbrella and home directories, allows repos and normal dirs", () => {
	const base = mkdtempSync(path.join(tmpdir(), "cm-ws-guard-"));
	try {
		const umbrella = path.join(base, "umbrella");
		mkdirSync(path.join(umbrella, "alpha", ".git"), { recursive: true });
		mkdirSync(path.join(umbrella, "beta", ".git"), { recursive: true });
		const umbrellaCheck = validateWorkspaceRoot(umbrella, { homeDir: path.join(base, "fake-home") });
		assert.equal(umbrellaCheck.ok, false);
		assert.match(umbrellaCheck.reason, /alpha/);
		assert.match(umbrellaCheck.reason, /beta/);

		const homeDir = path.join(base, "fake-home");
		mkdirSync(homeDir, { recursive: true });
		const homeCheck = validateWorkspaceRoot(homeDir, { homeDir });
		assert.equal(homeCheck.ok, false);
		assert.match(homeCheck.reason, /personnel/);

		const monorepo = path.join(base, "monorepo");
		mkdirSync(path.join(monorepo, "alpha", ".git"), { recursive: true });
		mkdirSync(path.join(monorepo, "beta", ".git"), { recursive: true });
		writeFileSync(path.join(monorepo, ".code-moniker.toml"), "");
		assert.equal(validateWorkspaceRoot(monorepo, { homeDir }).ok, true);

		const normal = path.join(base, "normal");
		mkdirSync(path.join(normal, "src"), { recursive: true });
		writeFileSync(path.join(normal, "src", "main.rs"), "fn main() {}\n");
		assert.equal(validateWorkspaceRoot(normal, { homeDir }).ok, true);

		const gitRepo = path.join(base, "git-repo");
		mkdirSync(path.join(gitRepo, ".git"), { recursive: true });
		assert.equal(validateWorkspaceRoot(gitRepo, { homeDir }).ok, true);
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});

test("bench server CLI handles --help, rejects missing workspace, unknown flags, and umbrella dirs", () => {
	const testDir = path.dirname(fileURLToPath(import.meta.url));
	const serverPath = path.resolve(testDir, "..", "bench", "server.mjs");
	const cleanEnv = { ...process.env };
	delete cleanEnv.CODE_MONIKER_DESKTOP_WORKSPACE;

	const helpRes = spawnSync(process.execPath, [serverPath, "--help"], { encoding: "utf8", env: cleanEnv });
	assert.equal(helpRes.status, 0);
	assert.match(helpRes.stdout, /Usage:/);

	const missingRes = spawnSync(process.execPath, [serverPath], { encoding: "utf8", env: cleanEnv });
	assert.equal(missingRes.status, 2);
	assert.match(missingRes.stderr, /--workspace/);

	const unknownRes = spawnSync(process.execPath, [serverPath, "--unknown-flag"], { encoding: "utf8", env: cleanEnv });
	assert.equal(unknownRes.status, 2);
	assert.match(unknownRes.stderr, /Argument inconnu/);

	const base = mkdtempSync(path.join(tmpdir(), "cm-bench-cli-"));
	try {
		const umbrella = path.join(base, "umbrella");
		mkdirSync(path.join(umbrella, "repo-a", ".git"), { recursive: true });
		mkdirSync(path.join(umbrella, "repo-b", ".git"), { recursive: true });
		const umbrellaRes = spawnSync(process.execPath, [serverPath, "--workspace", umbrella], {
			encoding: "utf8",
			env: cleanEnv,
		});
		assert.equal(umbrellaRes.status, 2);
		assert.match(umbrellaRes.stderr, /plusieurs dépôts Git/);
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});
