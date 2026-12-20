import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(here, "..");
const electronBin = join(pkgRoot, "node_modules", ".bin", "electron");
const tempDir = mkdtempSync(join(tmpdir(), "cm-smoke-"));
const scriptPath = join(tempDir, "runner.cjs");

const runner = `
const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");
const pkgRoot = ${JSON.stringify(pkgRoot)};
const errors = [];

const timer = setTimeout(() => {
	console.error("SMOKE_TIMEOUT");
	app.exit(2);
}, 30000);

app.on("ready", async () => {
	try {
		const win = new BrowserWindow({
			width: 1280,
			height: 800,
			show: false,
			webPreferences: {
				preload: path.join(pkgRoot, "dist/preload/index.cjs"),
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: true,
			},
		});
		const state = {
			fleet: [
				{
					id: "1234:tok",
					workspaceRoot: "/example/repo",
					workspaceRoots: ["/example/repo"],
					endpoint: "127.0.0.1:49000",
					pid: 1234,
					alive: true,
					fresh: true,
					version: "0.15.0",
					heartbeatMs: Date.now(),
					state: "Prêt",
					phase: "ready",
					generation: 4,
					symbolsCount: 100056,
					filesCount: 1018,
					referencesCount: 245000,
					capabilities: ["graph.snapshot", "rules.presets"],
					isActive: true,
				},
			],
			active: {
				root: "/example/repo",
				roots: ["/example/repo"],
				endpoint: "127.0.0.1:49000",
				pid: 1234,
				connectionStatus: "connected",
				phase: "ready",
				state: "Prêt",
				generation: 4,
				filesCount: 1018,
				symbolsCount: 100056,
				referencesCount: 245000,
				languages: [{ language: "ts", files: 500, symbols: 50000 }],
				capabilities: { queries: ["graph.snapshot", "rules.presets"], commands: [], events: [] },
				updatedAt: "2026-12-20 09:40:12",
			},
			overlay: { violationsByFile: {}, violationsByUri: {}, cycleEdges: [] },
		};
		for (const ch of [
			"cm:getInitialState", "cm:listFleet", "cm:selectWorkspace", "cm:openWorkspaceDialog",
			"cm:refreshWorkspace", "cm:reconnectWorkspace", "cm:stopDaemon", "cm:setBinaryPath",
			"cm:captureCity", "cm:getRulesPresets", "cm:runRulesCheck", "cm:savePresetConfig",
			"cm:initRulesFile", "cm:evalSandbox", "cm:queryWitnessPath", "cm:queryWitnessCycle",
			"cm:highlightSnippet", "cm:listWorkspaceFiles", "cm:readSourceFile", "cm:identityChildren", "cm:searchSymbols", "cm:symbolInsights",
			"cm:symbolGraph", "cm:symbolDetail", "cm:syntaxTree", "cm:syntaxParse",
			"cm:runGitImpact", "cm:loadSetupStatus", "cm:runAgentAction", "cm:listScenarios", "cm:runScenario",
		]) {
			ipcMain.handle(ch, () => {
				if (ch === "cm:getInitialState") return state;
				if (ch === "cm:listFleet") return state.fleet;
				if (ch === "cm:identityChildren" || ch === "cm:listScenarios" || ch === "cm:listWorkspaceFiles") return [];
				if (ch === "cm:readSourceFile") return { file: "", language: "text", totalLines: 0, byteSize: 0, truncated: false, lines: [], symbols: [], violations: [] };
				if (ch === "cm:captureCity") return { ok: false, error: "smoke mode" };
				if (ch === "cm:getRulesPresets") return {
					presets: [{
						name: "functional",
						summary: "Strict FP TypeScript preset",
						languages: ["ts", "tsx"],
						features: [{ name: "immutability", summary: "No mutation", defaultEnabled: true, languages: ["ts", "tsx"] }],
					}],
					config: { defaultRules: true, presets: ["functional"], enable: [], disable: [], hasFile: true, raw: 'presets = ["functional"]\\n' },
					configPath: ".code-moniker.toml",
					source: "daemon",
				};
				if (ch === "cm:searchSymbols") return { total: 0, rows: [] };
				if (ch === "cm:symbolInsights") return { total: 0, byKind: [], byLang: [], byShape: [] };
				if (ch === "cm:loadSetupStatus") return { rulesPresent: true, rulesPath: ".code-moniker.toml", integrations: [], checkedAt: "2026-12-20 09:40:12" };
				return state.active;
			});
		}
		win.webContents.on("console-message", (_e, level, message) => {
			if (level >= 3) errors.push("console:" + message);
		});
		win.webContents.on("pageerror", (err) => errors.push("pageerror:" + err.message));
		await win.loadFile(path.join(pkgRoot, "dist/renderer/index.html"));
		await new Promise((r) => setTimeout(r, 300));
		const title = await win.webContents.executeJavaScript("document.title");
		const navLabels = await win.webContents.executeJavaScript("[...document.querySelectorAll('.rail-btn')].map(b => b.textContent.trim())");
		const rawSelects = await win.webContents.executeJavaScript("document.querySelectorAll('select').length");
		const bodyText = await win.webContents.executeJavaScript("document.body.innerText");
		for (const label of navLabels) {
			await win.webContents.executeJavaScript(
				\`[...document.querySelectorAll('.rail-btn')].find(b => b.textContent.trim() === \${JSON.stringify(label)}).click()\`
			);
			await new Promise((r) => setTimeout(r, 120));
		}
		const finalSelects = await win.webContents.executeJavaScript("document.querySelectorAll('select').length");
		console.log("SMOKE_RESULT:" + JSON.stringify({ title, navLabels, rawSelects, finalSelects, hasSymbolCount: bodyText.includes("100"), errors }));
		clearTimeout(timer);
		app.exit(0);
	} catch (err) {
		clearTimeout(timer);
		console.error("SMOKE_ERROR:", err);
		app.exit(1);
	}
});
`;

writeFileSync(scriptPath, runner, "utf8");
try {
	const child = spawn(electronBin, [`--user-data-dir=${join(tempDir, "profile")}`, scriptPath], {
		env: { ...process.env, ELECTRON_DISABLE_SANDBOX: "1" },
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (d) => (stdout += d.toString()));
	child.stderr.on("data", (d) => (stderr += d.toString()));
	const code = await new Promise((resolve) => child.on("close", resolve));
	const line = stdout.split("\n").find((l) => l.startsWith("SMOKE_RESULT:"));
	if (!line) {
		console.error("STDOUT:", stdout);
		console.error("STDERR:", stderr);
		assert.fail(`Electron smoke test exited with code ${code} without SMOKE_RESULT`);
	}
	const result = JSON.parse(line.slice("SMOKE_RESULT:".length));
	assert.equal(result.title, "Code Moniker");
	assert.equal(result.navLabels.length, 6, "expected 6 main navigation views");
	assert.equal(result.rawSelects, 0, "expected 0 raw <select> elements");
	assert.equal(result.finalSelects, 0, "expected 0 raw <select> elements after tab tour");
	assert.equal(result.hasSymbolCount, true, "expected formatted telemetry count");
	assert.deepEqual(result.errors, [], `unexpected runtime errors: ${result.errors.join("; ")}`);
	console.log("Electron smoke PASS:", JSON.stringify(result));
} finally {
	rmSync(tempDir, { recursive: true, force: true });
}
