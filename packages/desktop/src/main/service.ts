import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { Query } from "@code-moniker/client";
import { NodeDaemonRuntime, diffImpactGit } from "@code-moniker/client/node";
import { annotateSources } from "@code-moniker/city-map/node";
import { AGENT_CLIENTS, CLIENT_LABELS, FULL_COMPONENTS, parseAgentStatus, type AgentClient, type SetupSnapshot } from "../shared/agentStatus";
import { normalizeRelativePath } from "../shared/codeSearch";
import { shikiLanguageFor } from "../shared/languages";
import type {
	ActiveWorkspaceSnapshot,
	DesktopCityCapture,
	DesktopStatePush,
	GitImpactResponse,
	HighlightedSnippet,
	IdentityChildRecord,
	PresetMeta,
	RulesCheckResponse,
	RulesPresetsResponse,
	SandboxEvalResponse,
	ScenarioRunResponse,
	SourceFilePayload,
	SymbolDetailPayload,
	SymbolGraphPayload,
	SymbolRecord,
	SymbolUsageRow,
	SyntaxTreePayload,
	WorkspaceFileEntry,
} from "../shared/protocol";
import {
	buildRuleOverlay,
	type MinimalRuleReportEntry,
	type MinimalRuleRow,
	type MinimalViolation,
	type RuleOverlayData,
} from "../shared/ruleReport";
import { formatTimestamp, workspacePhaseToUiState } from "../shared/status";
import { applyPresetSelection, parsePresetSelection, type PresetSelectionState } from "../shared/tomlConfig";
import { loadScenarioCatalog } from "./catalog";
import { runCli } from "./cli";
import { DaemonSession } from "./daemonSession";
import { FleetWatcher } from "./fleet";
import { highlightCodeLines, highlightFileRange, tokenizeSourceFile } from "./highlight";
import { firstExistingBinary, resolveSafeWorkspacePath, toFsPath, toRelativePosix } from "./paths";
import { validateWorkspaceRoot } from "./workspaceGuard";

const RULES_FILE_NAME = ".code-moniker.toml";
const EXCLUDED_DIRS = new Set([
	".git",
	"node_modules",
	"target",
	"dist",
	"preview-dist",
	"coverage",
	".next",
	".turbo",
]);
const EXCLUDED_FILE_EXTS = new Set([
	".lock", ".lockb", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico",
	".woff", ".woff2", ".ttf", ".otf", ".eot", ".pdf", ".zip", ".tar",
	".gz", ".bz2", ".xz", ".7z", ".wasm", ".node", ".so", ".dylib",
	".dll", ".exe", ".bin", ".sqlite", ".db", ".pyc", ".class", ".o",
	".a", ".rlib", ".rmeta", ".mp4", ".mp3", ".wav", ".mov",
]);
const MAX_WORKSPACE_FILES = 15_000;

export class DesktopBackend {
	private readonly runtime: NodeDaemonRuntime;
	private readonly fleet: FleetWatcher;
	private session?: DaemonSession;
	private activeRoot: string | null = null;
	private binaryOverride: string | null = null;
	private lastOverlay: RuleOverlayData = { violationsByFile: {}, violationsByUri: {}, cycleEdges: [] };
	private lastViolations: MinimalViolation[] = [];
	private lastLanguages: Array<{ language: string; files: number; symbols: number }> = [];
	private lastCounts: { files?: number; symbols?: number; references?: number } = {};
	private cityRefreshTimer?: NodeJS.Timeout;
	private readonly onPush: (payload: DesktopStatePush) => void;
	private readonly onCityCapture: (capture: DesktopCityCapture) => void;

	constructor(
		callbacks: {
			onPush: (payload: DesktopStatePush) => void;
			onCityCapture: (capture: DesktopCityCapture) => void;
		},
		options: { registryDirectory?: string; initialWorkspace?: string | null } = {},
	) {
		this.onPush = callbacks.onPush;
		this.onCityCapture = callbacks.onCityCapture;
		this.runtime = new NodeDaemonRuntime({
			registryDirectory: options.registryDirectory ?? process.env.CODE_MONIKER_REGISTRY_DIR ?? undefined,
		});
		this.fleet = new FleetWatcher(this.runtime, () => this.emitState());
		if (options.initialWorkspace) {
			const check = validateWorkspaceRoot(options.initialWorkspace);
			if (check.ok) {
				void this.selectWorkspace(check.resolved).catch((error) => {
					console.error(`workspace initial selection failed: ${error instanceof Error ? error.message : String(error)}`);
				});
			} else {
				console.error(`workspace initial rejected: ${check.reason}`);
			}
		} else {
			// Auto-attach to the first live daemon on the machine so the workspace opens populated.
			const first = this.runtime
				.listDaemons()
				.find((d) => this.runtime.daemonProcessAlive(d.pid) && validateWorkspaceRoot(d.workspace_root).ok);
			if (first) {
				void this.selectWorkspace(first.workspace_root).catch((error) => {
					console.error(`workspace auto-attach failed: ${error instanceof Error ? error.message : String(error)}`);
				});
			}
		}
	}

	start(): void {
		this.fleet.start();
	}

	async dispose(): Promise<void> {
		if (this.cityRefreshTimer) clearTimeout(this.cityRefreshTimer);
		this.fleet.dispose();
		await this.session?.shutdownOwned();
		this.session?.dispose();
	}

	getInitialState(): DesktopStatePush {
		return {
			fleet: this.fleet.snapshot(this.activeRoot),
			active: this.activeSnapshot(),
			overlay: this.lastOverlay,
		};
	}

	listFleet() {
		return this.fleet.snapshot(this.activeRoot);
	}

	async selectWorkspace(root: string): Promise<ActiveWorkspaceSnapshot> {
		const check = validateWorkspaceRoot(root);
		if (!check.ok) {
			throw new Error(check.reason);
		}
		const resolved = check.resolved;
		if (this.activeRoot === resolved && this.session) {
			await this.session.connectOrStart();
			return this.activeSnapshot();
		}
		if (this.session) {
			await this.session.shutdownOwned();
			this.session.dispose();
			this.session = undefined;
		}
		this.activeRoot = resolved;
		this.lastCounts = {};
		this.lastLanguages = [];
		this.lastOverlay = { violationsByFile: {}, violationsByUri: {}, cycleEdges: [] };
		this.lastViolations = [];

		const session = new DaemonSession(this.runtime, [resolved], {
			binaryOverride: this.binaryOverride,
		});
		session.on("status", () => {
			if (session.ready) {
				void this.refreshWorkspaceMetadata();
			}
			this.emitState();
		});
		session.on("workspaceEvent", (event: { kind?: string }) => {
			if (event.kind === "refreshed") {
				void this.refreshWorkspaceMetadata();
				this.scheduleCityRecapture();
			}
			this.emitState();
		});
		this.session = session;
		this.emitState();
		await session.connectOrStart();
		await this.refreshWorkspaceMetadata();
		return this.activeSnapshot();
	}

	async refreshWorkspace(): Promise<void> {
		await this.session?.refresh();
		await this.fleet.probeAll();
		await this.refreshWorkspaceMetadata();
	}

	async reconnectWorkspace(): Promise<ActiveWorkspaceSnapshot> {
		if (this.session) {
			await this.session.connectOrStart({ retryFault: true });
			await this.refreshWorkspaceMetadata();
		}
		return this.activeSnapshot();
	}

	async stopDaemon(root: string) {
		const resolved = path.resolve(root);
		if (this.activeRoot === resolved && this.session) {
			await this.session.stop();
		} else {
			const entry = this.runtime.findDaemon([resolved]);
			if (entry) {
				await this.runtime.stop(entry);
			}
		}
		await this.fleet.probeAll();
		this.emitState();
		return this.fleet.snapshot(this.activeRoot);
	}

	async setBinaryPath(binaryPath: string | null): Promise<ActiveWorkspaceSnapshot> {
		this.binaryOverride = binaryPath?.trim() || null;
		this.session?.setBinaryOverride(this.binaryOverride);
		if (this.session) {
			await this.session.connectOrStart({ retryFault: true });
		}
		this.emitState();
		return this.activeSnapshot();
	}

	async captureCity(options: { path?: string[]; maxSymbols?: number } = {}): Promise<{ ok: true; capture: DesktopCityCapture } | { ok: false; error: string }> {
		const session = this.session;
		const root = this.activeRoot;
		if (!session || !session.client || !root) {
			return { ok: false, error: "Aucun espace de travail connecté." };
		}
		const startedAt = Date.now();
		try {
			const client = session.client;
			const maxSymbols = options.maxSymbols ?? 150_000;
			const pathFilter = options.path ?? [];

			// Prefer bulk O(V+E) generation-bound graph.snapshot query when daemon exposes it.
			if (session.supportsQuery("graph.snapshot")) {
				const page = await client.graph.snapshot(
					{
						path: pathFilter,
						maxSymbols,
						maxEdges: 1_000_000,
						includeNonNavigable: true,
					},
					{ consistency: "stale_ok" },
				);
				const data = page.data;
				const nodes = data.nodes.map((n) => ({
					id: n.id,
					uri: n.uri,
					file: n.file,
					label: n.name,
					kind: n.kind,
					root: n.root ?? root,
					visibility: n.visibility,
				}));
				const edges = data.edges.map((e) => ({
					source: data.nodes[e.source]?.id ?? String(e.source),
					target: data.nodes[e.target]?.id ?? String(e.target),
					kind: e.kind,
					weight: e.count ?? 1,
				}));
				const annotated = await annotateSources({ nodes, edges }, root);
				const prov = data.provenance;
				return {
					ok: true,
					capture: {
						graph: annotated as DesktopCityCapture["graph"],
						provenance: {
							root,
							generation: page.generation,
							path: pathFilter,
							capturedAt: new Date().toISOString(),
							symbols: prov.symbols,
							resolvedReferences: prov.resolved_references,
							outsideScope: prov.outside_scope,
							indirectReferencesExcluded: prov.indirect_references_excluded,
							unmappedSources: prov.unmapped_sources,
							semantics: "Instantané bulk O(V+E) lié à la génération courante du démon.",
							mode: "snapshot",
							elapsedMs: Date.now() - startedAt,
						},
					},
				};
			}

			// Bounded fallback over symbol_search + batched symbol_usages for older daemons.
			const status = await client.workspace.status({ consistency: "stale_ok" });
			const cap = Math.min(maxSymbols, 4_000);
			const symbols: SymbolRecord[] = [];
			let cursor: unknown = null;
			do {
				const page = await session.query(
					{
						op: "symbol_search",
						workspace: null,
						text: null,
						path: pathFilter,
						lang: [],
						kind: [],
						shape: [],
						name: null,
						include_non_navigable: true,
						include_code: false,
						context_lines: 0,
						projection: [],
					},
					{ consistency: "stale_ok", limit: Math.min(1_000, cap - symbols.length), cursor: cursor as never },
				);
				if (page.result.kind !== "symbol_list") break;
				symbols.push(...(page.result.data.rows as SymbolRecord[]));
				cursor = page.next_cursor ?? null;
			} while (cursor && symbols.length < cap);

			const byIdentity = new Map<string, SymbolRecord[]>();
			for (const s of symbols) {
				const key = `${s.root}\0${s.file}\0${s.uri}`;
				const list = byIdentity.get(key) ?? [];
				list.push(s);
				byIdentity.set(key, list);
			}
			const stableId = (s: SymbolRecord) => {
				const key = `${s.root}\0${s.file}\0${s.uri}`;
				return (byIdentity.get(key)?.length ?? 0) > 1
					? `${key}\0${s.line_range?.[0] ?? 0}-${s.line_range?.[1] ?? 0}\0${s.id}`
					: key;
			};

			const nodes = symbols.map((s) => ({
				id: stableId(s),
				uri: s.uri,
				file: s.file,
				label: s.name,
				kind: s.kind,
				root: s.root,
				visibility: s.visibility ?? undefined,
			}));
			const edges: DesktopCityCapture["graph"]["edges"] = [];
			let outsideScope = 0;
			let unmappedSources = 0;
			let indirectExcluded = 0;

			// Concurrency 16 bounded batch over incoming references.
			const batchSize = 16;
			for (let i = 0; i < symbols.length; i += batchSize) {
				const slice = symbols.slice(i, i + batchSize);
				await Promise.all(slice.map(async (target) => {
					try {
						const resp = await session.query(
							{
								op: "symbol_usages",
								workspace: null,
								uri: target.id,
								direction: "incoming",
								include_descendants: false,
								path: [],
								lang: [],
								projection: [],
							},
							{ consistency: "stale_ok", limit: 200 },
						);
						if (resp.result.kind !== "symbol_usages") return;
						for (const row of resp.result.data.rows as SymbolUsageRow[]) {
							if (row.via) {
								indirectExcluded++;
								continue;
							}
							const srcKey = `${row.root}\0${row.file}\0${row.context ?? ""}`;
							const matches = byIdentity.get(srcKey);
							if (!matches) {
								outsideScope++;
								continue;
							}
							if (matches.length !== 1) {
								unmappedSources++;
								continue;
							}
							edges.push({
								source: stableId(matches[0]),
								target: stableId(target),
								kind: row.kind,
								weight: 1,
							});
						}
					} catch {
						// Individual symbol lookup error leaves graph intact.
					}
				}));
			}

			const annotated = await annotateSources({ nodes, edges }, root);
			return {
				ok: true,
				capture: {
					graph: annotated as DesktopCityCapture["graph"],
					provenance: {
						root,
						generation: status.generation,
						path: pathFilter,
						capturedAt: new Date().toISOString(),
						symbols: nodes.length,
						resolvedReferences: edges.length,
						outsideScope,
						indirectReferencesExcluded: indirectExcluded,
						unmappedSources,
						semantics: `Mode repli paginé (plafond ${cap} symboles) : démontage graph.snapshot non exposé par ce démon.`,
						mode: "fallback",
						elapsedMs: Date.now() - startedAt,
					},
				},
			};
		} catch (error) {
			return { ok: false, error: (error as Error).message };
		}
	}

	async getRulesPresets(): Promise<RulesPresetsResponse> {
		const root = this.activeRoot;
		const configPath = root ? path.join(root, RULES_FILE_NAME) : RULES_FILE_NAME;
		const hasFile = Boolean(root && existsSync(configPath));
		const raw = hasFile ? readFileSync(configPath, "utf8") : "";
		const config = parsePresetSelection(raw, hasFile);

		// Prefer native daemon RPC `rules.presets` when available.
		if (this.session?.client && this.session.supportsQuery("rules.presets")) {
			try {
				const data = await this.session.client.rules.presets();
				const presets: PresetMeta[] = data.presets.map((p) => ({
					name: p.name,
					summary: p.summary,
					languages: p.languages,
					features: p.features.map((f) => ({
						name: f.name,
						summary: f.summary,
						defaultEnabled: f.default_enabled,
						languages: f.languages,
					})),
				}));
				return { presets, config, configPath, source: "daemon" };
			} catch (error) {
				return { presets: [], config, configPath, source: "none", error: (error as Error).message };
			}
		}

		// CLI fallback for inspecting built-in presets before daemon restart.
		const cli = await runCli(["rules", "presets", "--format", "json"], {
			binaryOverride: this.binaryOverride,
			timeoutMs: 8_000,
		});
		if (cli.kind === "done" && cli.code === 0) {
			try {
				const parsed = JSON.parse(cli.stdout) as unknown;
				const rawList = Array.isArray(parsed)
					? parsed
					: ((parsed as { presets?: unknown[] }).presets ?? []);
				const presets: PresetMeta[] = rawList.map((item) => {
					const p = item as { name: string; summary?: string; languages?: string[]; features?: Array<{ name: string; summary?: string; default_enabled?: boolean; languages?: string[] }> };
					return {
						name: p.name,
						summary: p.summary ?? "",
						languages: p.languages ?? [],
						features: (p.features ?? []).map((f) => ({
							name: f.name,
							summary: f.summary ?? "",
							defaultEnabled: f.default_enabled ?? true,
							languages: f.languages ?? [],
						})),
					};
				});
				return { presets, config, configPath, source: "cli" };
			} catch (error) {
				return { presets: [], config, configPath, source: "none", error: (error as Error).message };
			}
		}
		return {
			presets: [],
			config,
			configPath,
			source: "none",
			error: cli.kind === "done" ? cli.stderr.trim() || "Presets indisponibles sur ce démon." : "Binaire code-moniker introuvable.",
		};
	}

	async runRulesCheck(options: { presets?: string[]; defaultRules?: boolean; file?: string[]; inlineRules?: string } = {}): Promise<RulesCheckResponse> {
		const startedAt = Date.now();
		const checkedAt = formatTimestamp(new Date());
		const root = this.activeRoot;

		// Use temporary file when inline rules override is requested.
		let tmpDir: string | undefined;
		try {
			if (options.inlineRules !== undefined && this.session?.client && this.session.ready && this.session.supportsQuery("rules.presets")) {
				const page = await this.session.client.rules.check({
					presets: options.presets,
					defaultRules: options.defaultRules,
					inlineRules: [options.inlineRules],
					file: options.file,
					report: true,
				});
				return this.buildCheckResponse(page.data, [], startedAt, checkedAt, false);
			}

			if (options.inlineRules !== undefined && root) {
				tmpDir = mkdtempSync(path.join(tmpdir(), "cm-inline-"));
				const rulesFile = path.join(tmpDir, "inline.toml");
				writeFileSync(rulesFile, options.inlineRules, "utf8");
				const args = ["check", root, "--rules", rulesFile, "--format", "json", "--report"];
				if (options.defaultRules === false) args.push("--default-rules", "off");
				for (const preset of options.presets ?? []) args.push("--preset", preset);
				for (const file of options.file ?? []) args.push("--file", file);
				const out = await runCli(args, { binaryOverride: this.binaryOverride, timeoutMs: 60_000 });
				return this.parseCliCheckOutput(out, startedAt, checkedAt);
			}

			if (this.session?.ready) {
				const supportsPresets = this.session.supportsQuery("rules.presets");
				const rulesQuery: Record<string, unknown> = {
					op: "rules_check",
					workspace: null,
					profile: null,
					rules: null,
					file: options.file ?? [],
					report: true,
				};
				if (supportsPresets && options.presets && options.presets.length > 0) rulesQuery.presets = options.presets;
				if (supportsPresets && options.defaultRules !== undefined) rulesQuery.default_rules = options.defaultRules;

				const [listResp, checkResp] = await Promise.all([
					this.session.query({
						op: "rules_list",
						workspace: null,
						profile: null,
						rules: null,
						lang: [],
						severity: [],
						...(supportsPresets && options.presets && options.presets.length > 0 ? { presets: options.presets } : {}),
						...(supportsPresets && options.defaultRules !== undefined ? { default_rules: options.defaultRules } : {}),
					} as unknown as Query).catch(() => null),
					this.session.query(rulesQuery as unknown as Query),
				]);

				const rules: MinimalRuleRow[] = listResp && listResp.result.kind === "rules_list"
					? normalizeRulesList(listResp.result.data.rows)
					: [];

				if (checkResp.result.kind === "rules_check") {
					return this.buildCheckResponse(checkResp.result.data, rules, startedAt, checkedAt, true);
				}
			}

			if (!root) {
				return this.emptyCheck("Inconcluant", "Aucun espace de travail actif.", checkedAt);
			}
			const args = ["check", root, "--format", "json", "--report"];
			if (options.defaultRules === false) args.push("--default-rules", "off");
			for (const preset of options.presets ?? []) args.push("--preset", preset);
			for (const file of options.file ?? []) args.push("--file", file);
			const out = await runCli(args, { binaryOverride: this.binaryOverride, timeoutMs: 60_000 });
			return this.parseCliCheckOutput(out, startedAt, checkedAt);
		} catch (error) {
			return this.emptyCheck("Échec", (error as Error).message, checkedAt);
		} finally {
			if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
		}
	}

	async savePresetConfig(next: Pick<PresetSelectionState, "defaultRules" | "presets" | "enable" | "disable">): Promise<{ ok: boolean; config: PresetSelectionState; error?: string }> {
		const root = this.activeRoot;
		if (!root) {
			return {
				ok: false,
				config: { ...next, hasFile: false, raw: "" },
				error: "Aucun espace de travail sélectionné.",
			};
		}
		const configPath = path.join(root, RULES_FILE_NAME);
		const currentRaw = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
		const updatedRaw = applyPresetSelection(currentRaw, next);
		try {
			writeFileSync(configPath, updatedRaw, "utf8");
			await this.session?.refresh().catch(() => {});
			return { ok: true, config: parsePresetSelection(updatedRaw, true) };
		} catch (error) {
			return { ok: false, config: parsePresetSelection(currentRaw, existsSync(configPath)), error: (error as Error).message };
		}
	}

	async initRulesFile(): Promise<{ ok: boolean; error?: string }> {
		if (!this.activeRoot) return { ok: false, error: "Aucun espace de travail actif." };
		const res = await runCli(["rules", "init", this.activeRoot], { binaryOverride: this.binaryOverride });
		if (res.kind !== "done") return { ok: false, error: res.kind === "missing" ? "Binaire introuvable." : res.message };
		if (res.code !== 0) return { ok: false, error: res.stderr.trim() || `Code de sortie ${res.code}` };
		return { ok: true };
	}

	async evalSandbox(options: { mode: "workspace" | "snippet"; toml: string; language?: string; snippet?: string }): Promise<SandboxEvalResponse> {
		const startedAt = Date.now();
		if (options.mode === "workspace") {
			const result = await this.runRulesCheck({ inlineRules: options.toml, defaultRules: false });
			return {
				ok: result.state !== "Échec",
				elapsedMs: Date.now() - startedAt,
				violations: result.violations,
				error: result.error,
			};
		}
		const tmpDir = mkdtempSync(path.join(tmpdir(), "cm-eval-"));
		try {
			const rulesPath = path.join(tmpDir, "rules.toml");
			writeFileSync(rulesPath, options.toml, "utf8");
			const lang = options.language || "ts";
			const ext = lang === "rust" || lang === "rs" ? "rs" : lang;
			const snippetPath = path.join(tmpDir, `sample.${ext}`);
			writeFileSync(snippetPath, options.snippet ?? "", "utf8");
			const [evalRes, ast] = await Promise.all([
				runCli(["check", snippetPath, "--rules", rulesPath, "--default-rules", "off", "--format", "json"], {
					binaryOverride: this.binaryOverride,
					timeoutMs: 15_000,
				}),
				this.syntaxParse(lang, options.snippet ?? "", 6),
			]);
			const parsed = this.parseCliCheckOutput(evalRes, startedAt, formatTimestamp(new Date()));
			return {
				ok: parsed.state !== "Échec",
				elapsedMs: Date.now() - startedAt,
				violations: parsed.violations,
				ast: ast ?? undefined,
				error: parsed.error,
			};
		} finally {
			rmSync(tmpDir, { recursive: true, force: true });
		}
	}

	async queryWitnessPath(options: { from: string; to: string; maxHops?: number }): Promise<{ ok: boolean; paths: string[][]; raw?: unknown; error?: string }> {
		if (!this.session?.ready) return { ok: false, paths: [], error: "Démon non connecté." };
		try {
			const resp = await this.session.query({
				op: "workspace_path",
				workspace: null,
				from: options.from,
				to: options.to,
				max_hops: options.maxHops ?? 8,
			} as unknown as Query);
			const data = resp.result.data as { paths?: Array<{ nodes?: string[] } | string[]> };
			const paths = (data.paths ?? []).map((p) => (Array.isArray(p) ? p : (p.nodes ?? [])));
			return { ok: true, paths, raw: data };
		} catch (error) {
			return { ok: false, paths: [], error: (error as Error).message };
		}
	}

	async queryWitnessCycle(options: { scope?: string; relation?: string[] } = {}): Promise<{ ok: boolean; cycles: string[][]; raw?: unknown; error?: string }> {
		if (!this.session?.ready) return { ok: false, cycles: [], error: "Démon non connecté." };
		try {
			const resp = await this.session.query({
				op: "workspace_cycle",
				workspace: null,
				scope: options.scope ?? "module",
				relation: options.relation ?? ["imports_module", "imports_symbol", "reexports"],
			} as unknown as Query);
			const data = resp.result.data as { cycles?: Array<{ nodes?: string[] } | string[]> };
			const cycles = (data.cycles ?? []).map((c) => (Array.isArray(c) ? c : (c.nodes ?? [])));
			return { ok: true, cycles, raw: data };
		} catch (error) {
			return { ok: false, cycles: [], error: (error as Error).message };
		}
	}

	async highlightSnippet(options: { file: string; lineRange?: [number, number] | null; contextLines?: number; language?: string; rawText?: string }): Promise<HighlightedSnippet | null> {
		if (options.rawText !== undefined) {
			return highlightCodeLines(options.file, options.lineRange?.[0] ?? 1, options.rawText.split(/\r?\n/), options.language);
		}
		if (!this.activeRoot) return null;
		return highlightFileRange(this.activeRoot, options.file, options.lineRange, options.contextLines ?? 6, options.language);
	}

	async listWorkspaceFiles(): Promise<WorkspaceFileEntry[]> {
		const root = this.activeRoot;
		if (!root) return [];
		const relPaths: string[] = [];
		const stack: string[] = [root];

		while (stack.length > 0 && relPaths.length < MAX_WORKSPACE_FILES) {
			const current = stack.pop()!;
			let entries;
			try {
				entries = await readdir(current, { withFileTypes: true });
			} catch {
				continue;
			}
			for (const entry of entries) {
				if (entry.isSymbolicLink()) continue;
				const name = entry.name;
				if (entry.isDirectory()) {
					if (EXCLUDED_DIRS.has(name)) continue;
					stack.push(path.join(current, name));
					continue;
				}
				if (!entry.isFile()) continue;
				const ext = path.extname(name).toLowerCase();
				if (EXCLUDED_FILE_EXTS.has(ext) || name.toLowerCase().endsWith(".lock")) continue;
				const rel = path.relative(root, path.join(current, name)).replace(/\\/g, "/");
				if (!rel || rel.startsWith("..")) continue;
				relPaths.push(rel);
				if (relPaths.length >= MAX_WORKSPACE_FILES) break;
			}
		}

		const sorted = relPaths.toSorted((a, b) => a.localeCompare(b, "fr"));
		const results: WorkspaceFileEntry[] = [];
		const batchSize = 32;
		for (let i = 0; i < sorted.length; i += batchSize) {
			const slice = sorted.slice(i, i + batchSize);
			const batch = await Promise.all(slice.map(async (relPath) => {
				let sizeBytes = 0;
				try {
					const st = await stat(path.join(root, relPath));
					sizeBytes = st.size;
				} catch {
					return null;
				}
				const ov = this.lastOverlay.violationsByFile[relPath];
				return {
					path: relPath,
					language: shikiLanguageFor(undefined, relPath),
					sizeBytes,
					errors: ov?.errors ?? 0,
					warnings: ov?.warnings ?? 0,
				};
			}));
			for (const item of batch) {
				if (item) results.push(item);
			}
		}
		return results;
	}

	async readSourceFile(options: { file: string; targetLine?: number }): Promise<SourceFilePayload> {
		const root = this.activeRoot;
		if (!root) {
			throw new Error("Aucun espace de travail actif.");
		}
		const resolved = resolveSafeWorkspacePath(root, options.file);
		if (!resolved) {
			throw new Error("Chemin de fichier invalide ou hors de l'espace de travail.");
		}
		const tokenized = await tokenizeSourceFile(root, resolved.absPath);

		let symbols: SymbolRecord[] = [];
		if (this.session?.ready) {
			try {
				const resp = await this.session.query(
					{
						op: "symbol_search",
						workspace: null,
						text: null,
						path: [resolved.relPath],
						lang: [],
						kind: [],
						shape: [],
						name: null,
						include_non_navigable: false,
						include_code: false,
						context_lines: 0,
						projection: [],
					},
					{ consistency: "stale_ok", limit: 500 },
				);
				if (resp.result.kind === "symbol_list") {
					symbols = (resp.result.data.rows as unknown as SymbolRecord[])
						.map((s) => ({ ...s, file: toRelativePosix(root, s.file) }))
						.filter((s) => s.file === resolved.relPath)
						.toSorted((a, b) => (a.line_range?.[0] ?? 0) - (b.line_range?.[0] ?? 0));
				}
			} catch {
				symbols = [];
			}
		}

		const violations = this.lastViolations
			.filter((v) => normalizeRelativePath(v.file, root) === resolved.relPath)
			.toSorted((a, b) => (a.line ?? 0) - (b.line ?? 0));

		return {
			file: resolved.relPath,
			language: tokenized.language,
			totalLines: tokenized.totalLines,
			byteSize: tokenized.byteSize,
			truncated: tokenized.truncated,
			lines: tokenized.lines,
			symbols,
			violations,
		};
	}

	async identityChildren(prefix: string, limit = 80): Promise<IdentityChildRecord[]> {
		if (!this.session?.ready) return [];
		const resp = await this.session.query({
			op: "identity_children",
			workspace: null,
			prefix,
			limit,
		});
		return resp.result.kind === "identity_children"
			? (resp.result.data.children as unknown as IdentityChildRecord[])
			: [];
	}

	async searchSymbols(options: { text?: string; path?: string[]; lang?: string[]; kind?: string[]; shape?: string[]; limit?: number } = {}): Promise<{ total: number; rows: SymbolRecord[] }> {
		if (!this.session?.ready) return { total: 0, rows: [] };
		const resp = await this.session.query(
			{
				op: "symbol_search",
				workspace: null,
				text: options.text?.trim() || null,
				path: options.path ?? [],
				lang: options.lang ?? [],
				kind: options.kind ?? [],
				shape: options.shape ?? [],
				name: null,
				include_non_navigable: false,
				include_code: false,
				context_lines: 0,
				projection: [],
			},
			{ limit: options.limit ?? 80 },
		);
		if (resp.result.kind !== "symbol_list") return { total: 0, rows: [] };
		return { total: resp.result.data.total, rows: resp.result.data.rows as unknown as SymbolRecord[] };
	}

	async symbolInsights(): Promise<{ total: number; byKind: Array<{ key: string; count: number }>; byLang: Array<{ key: string; count: number }>; byShape: Array<{ key: string; count: number }> }> {
		const empty = { total: 0, byKind: [], byLang: [], byShape: [] };
		if (!this.session?.ready) return empty;
		try {
			const resp = await this.session.query(
				{
					op: "symbol_search",
					workspace: null,
					text: null,
					path: [],
					lang: [],
					kind: [],
					shape: [],
					name: null,
					include_non_navigable: false,
					include_code: false,
					context_lines: 0,
					projection: ["kind", "language", "shape"],
				},
				{ limit: 1_500 },
			);
			if (resp.result.kind !== "symbol_list") return empty;
			const kindMap = new Map<string, number>();
			const langMap = new Map<string, number>();
			const shapeMap = new Map<string, number>();
			for (const row of resp.result.data.rows as unknown as SymbolRecord[]) {
				kindMap.set(row.kind, (kindMap.get(row.kind) ?? 0) + 1);
				langMap.set(row.language, (langMap.get(row.language) ?? 0) + 1);
				const shape = row.shape || "aucune";
				shapeMap.set(shape, (shapeMap.get(shape) ?? 0) + 1);
			}
			const sorted = (m: Map<string, number>) =>
				[...m.entries()].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count);
			return {
				total: resp.result.data.total,
				byKind: sorted(kindMap),
				byLang: sorted(langMap),
				byShape: sorted(shapeMap),
			};
		} catch {
			return empty;
		}
	}

	async symbolGraph(focus: string, limit = 40): Promise<SymbolGraphPayload | null> {
		if (!this.session?.ready) return null;
		const resp = await this.session.query({
			op: "symbol_graph",
			workspace: null,
			focus,
			direction: "both",
			relation: [],
			min_count: 1,
			include_internal: false,
			limit,
		});
		return resp.result.kind === "symbol_graph"
			? (resp.result.data as unknown as SymbolGraphPayload)
			: null;
	}

	async symbolDetail(uri: string, contextLines = 6): Promise<SymbolDetailPayload | null> {
		if (!this.session?.ready || !this.activeRoot) return null;
		const [detailResp, usagesResp] = await Promise.all([
			this.session.query({
				op: "symbol_detail",
				workspace: null,
				uri,
				context_lines: contextLines,
			}),
			this.session.query({
				op: "symbol_usages",
				workspace: null,
				uri,
				direction: "both",
				include_descendants: false,
				path: [],
				lang: [],
				projection: [],
			}, { limit: 120 }).catch(() => null),
		]);
		if (detailResp.result.kind !== "symbol_detail") return null;
		const detail = detailResp.result.data as unknown as { symbol: SymbolRecord; source?: { lines: Array<{ number: number; text: string }> } | null };
		const symbol: SymbolRecord = {
			...detail.symbol,
			file: toRelativePosix(this.activeRoot, detail.symbol.file),
		};
		const fromDisk = await highlightFileRange(this.activeRoot, symbol.file, symbol.line_range, contextLines, symbol.language);
		const snippet = fromDisk ?? (detail.source?.lines?.length
			? await highlightCodeLines(symbol.file, detail.source.lines[0].number, detail.source.lines.map((l) => l.text), symbol.language)
			: null);
		const usages = usagesResp && usagesResp.result.kind === "symbol_usages"
			? (usagesResp.result.data.rows as unknown as SymbolUsageRow[]).map((u) => ({
				...u,
				file: toRelativePosix(this.activeRoot, u.file),
			}))
			: [];
		let applicableRules: SymbolDetailPayload["applicableRules"] = [];
		try {
			const applicableResp = await this.session.query({
				op: "rules_applicable",
				workspace: null,
				uri,
			} as unknown as Query);
			const data = applicableResp.result.data as { rules?: SymbolDetailPayload["applicableRules"]; rows?: SymbolDetailPayload["applicableRules"] };
			applicableRules = data.rules ?? data.rows ?? [];
		} catch {
			// Optional query depending on daemon capabilities.
		}
		return { symbol, snippet, usages, applicableRules };
	}

	async syntaxTree(focus: string, maxDepth = 6, maxNodes = 120): Promise<SyntaxTreePayload | null> {
		if (!this.session?.ready) return null;
		try {
			const resp = await this.session.query({
				op: "syntax_tree",
				workspace: null,
				focus,
				max_depth: maxDepth,
				max_nodes: maxNodes,
				named_only: true,
				include_text: true,
				max_text_chars: 64,
			});
			if (resp.result.kind !== "syntax_tree") return null;
			return normalizeSyntaxTree(resp.result.data);
		} catch {
			return null;
		}
	}

	async syntaxParse(language: string, source: string, maxDepth = 6): Promise<SyntaxTreePayload | null> {
		if (!this.session?.ready) return null;
		try {
			const resp = await this.session.query({
				op: "syntax_parse",
				language,
				source,
				uri: null,
				max_depth: maxDepth,
				max_nodes: 120,
				named_only: true,
				include_text: true,
				max_text_chars: 64,
			});
			if (resp.result.kind !== "syntax_tree") return null;
			return normalizeSyntaxTree(resp.result.data);
		} catch {
			return null;
		}
	}

	async runGitImpact(options: { base?: string; head?: string } = {}): Promise<GitImpactResponse> {
		const startedAt = Date.now();
		const base = options.base?.trim() || "HEAD";
		const head = options.head?.trim() || "WORKTREE";
		if (!this.activeRoot) {
			return {
				ok: false, base, head, elapsedMs: 0,
				changedFiles: 0, analyzedFiles: 0, skippedFiles: 0,
				addedSymbols: [], removedSymbols: [], modifiedSymbols: [],
				impactedFiles: [], testFiles: [],
				error: "Aucun espace de travail actif.",
			};
		}
		try {
			const result = await diffImpactGit({
				repository: this.activeRoot,
				base,
				head: head === "WORKTREE" ? "HEAD" : head,
				binaryCandidates: [firstExistingBinary(this.binaryOverride)],
			});
			const artifact = result.artifact;
			const sem = artifact.semantic as unknown as {
				added?: Array<{ name?: string; kind?: string; file?: string; uri?: string }>;
				removed?: Array<{ name?: string; kind?: string; file?: string; uri?: string }>;
				modified?: Array<{ name?: string; kind?: string; file?: string; uri?: string }>;
				impacted_files?: string[];
			};
			const mapSym = (arr?: Array<{ name?: string; kind?: string; file?: string; uri?: string }>) =>
				(arr ?? []).map((s) => ({
					name: s.name ?? "",
					kind: s.kind ?? "",
					file: toRelativePosix(this.activeRoot, s.file ?? ""),
					uri: s.uri ?? "",
				}));
			return {
				ok: true,
				base: artifact.revisions.base.resolved,
				head: artifact.revisions.head.resolved,
				elapsedMs: Date.now() - startedAt,
				changedFiles: artifact.coverage.changedFiles,
				analyzedFiles: artifact.coverage.analyzedFiles,
				skippedFiles: artifact.coverage.skippedFiles,
				addedSymbols: mapSym(sem.added),
				removedSymbols: mapSym(sem.removed),
				modifiedSymbols: mapSym(sem.modified),
				impactedFiles: (sem.impacted_files ?? artifact.inventory.files.map((f) => f.newPath ?? f.oldPath ?? "").filter(Boolean))
					.map((f) => toRelativePosix(this.activeRoot, f)),
				testFiles: artifact.tests.files.map((f) => toRelativePosix(this.activeRoot, f)),
			};
		} catch (error) {
			return {
				ok: false, base, head, elapsedMs: Date.now() - startedAt,
				changedFiles: 0, analyzedFiles: 0, skippedFiles: 0,
				addedSymbols: [], removedSymbols: [], modifiedSymbols: [],
				impactedFiles: [], testFiles: [],
				error: (error as Error).message,
			};
		}
	}

	async loadSetupStatus(): Promise<SetupSnapshot> {
		const root = this.activeRoot ?? process.cwd();
		const rulesPath = path.join(root, RULES_FILE_NAME);
		const rulesPresent = existsSync(rulesPath);
		const checkedAt = formatTimestamp(new Date());
		const ver = await runCli(["--version"], { binaryOverride: this.binaryOverride, timeoutMs: 5_000 });
		if (ver.kind !== "done" || ver.code !== 0) {
			const err = ver.kind === "missing" ? "Binaire code-moniker introuvable." : ver.kind === "spawnError" ? ver.message : ver.stderr.trim();
			return {
				cliError: err,
				rulesPresent,
				rulesPath,
				checkedAt,
				integrations: AGENT_CLIENTS.map((client) => ({ client, label: CLIENT_LABELS[client], components: [], error: err })),
			};
		}
		const integrations = await Promise.all(AGENT_CLIENTS.map(async (client) => {
			const res = await runCli(["agent", "status", "--client", client, root], {
				binaryOverride: this.binaryOverride,
				timeoutMs: 8_000,
			});
			if (res.kind !== "done" || res.code !== 0) {
				return {
					client,
					label: CLIENT_LABELS[client],
					components: [],
					error: res.kind === "done" ? res.stderr.trim() || `Code ${res.code}` : "Erreur d'exécution",
				};
			}
			return {
				client,
				label: CLIENT_LABELS[client],
				components: parseAgentStatus(res.stdout),
			};
		}));
		return {
			cliVersion: ver.stdout.trim().split(/\s+/).pop(),
			rulesPresent,
			rulesPath,
			integrations,
			checkedAt,
		};
	}

	async runAgentAction(options: { action: "install" | "update" | "uninstall" | "doctor"; client: AgentClient }): Promise<{ ok: boolean; output: string; problems?: string[]; error?: string }> {
		const root = this.activeRoot ?? process.cwd();
		const args = ["agent", options.action, "--client", options.client];
		if (options.action === "install") args.push("--components", FULL_COMPONENTS);
		args.push(root);
		const res = await runCli(args, { binaryOverride: this.binaryOverride, timeoutMs: 15_000 });
		if (res.kind !== "done") {
			return { ok: false, output: "", error: res.kind === "missing" ? "Binaire introuvable." : res.message };
		}
		const combined = `${res.stdout}${res.stderr}`.trim();
		if (options.action === "doctor") {
			const problems = res.stdout.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("problem:")).map((l) => l.slice(8).trim());
			return { ok: res.code === 0, output: combined, problems };
		}
		return { ok: res.code === 0, output: combined, error: res.code !== 0 ? combined : undefined };
	}

	listScenarios() {
		return loadScenarioCatalog(this.activeRoot);
	}

	async runScenario(document: string, targetFile?: string): Promise<ScenarioRunResponse> {
		const startedAt = Date.now();
		const args = ["check", ".", "--scenario", "-", "--format", "json"];
		if (targetFile) args.push("--file", targetFile);
		const res = await runCli(args, { input: document, binaryOverride: this.binaryOverride, timeoutMs: 20_000 });
		if (res.kind !== "done") {
			return { ok: false, elapsedMs: Date.now() - startedAt, totalViolations: 0, violations: [], error: res.kind === "missing" ? "Binaire introuvable." : res.message };
		}
		if (res.code > 1) {
			return { ok: false, elapsedMs: Date.now() - startedAt, totalViolations: 0, violations: [], error: res.stderr.trim() || `Code ${res.code}` };
		}
		try {
			const parsed = JSON.parse(res.stdout) as { violations?: MinimalViolation[]; summary?: { total_violations?: number } };
			const violations = parsed.violations ?? [];
			return {
				ok: true,
				elapsedMs: Date.now() - startedAt,
				totalViolations: parsed.summary?.total_violations ?? violations.length,
				violations,
				rawOutput: res.stdout,
			};
		} catch (error) {
			return { ok: false, elapsedMs: Date.now() - startedAt, totalViolations: 0, violations: [], rawOutput: res.stdout, error: (error as Error).message };
		}
	}

	private async refreshWorkspaceMetadata(): Promise<void> {
		if (!this.session?.ready) return;
		try {
			const status = await this.session.workspaceStatus();
			const raw = status as unknown as {
				files?: number;
				symbols?: number;
				references?: number;
				summary?: { files?: number; symbols?: number; references?: number };
				languages?: Array<{ language: string; files: number; symbols: number }>;
			} | undefined;
			if (raw) {
				this.lastCounts = {
					files: raw.files ?? raw.summary?.files,
					symbols: raw.symbols ?? raw.summary?.symbols,
					references: raw.references ?? raw.summary?.references,
				};
				if (Array.isArray(raw.languages)) this.lastLanguages = raw.languages;
			}
			this.emitState();
		} catch {
			// Best effort metadata sync.
		}
	}

	private scheduleCityRecapture(): void {
		if (this.cityRefreshTimer) clearTimeout(this.cityRefreshTimer);
		this.cityRefreshTimer = setTimeout(() => {
			void this.captureCity().then((res) => {
				if (res.ok) this.onCityCapture(res.capture);
			});
		}, 450);
	}

	private buildCheckResponse(
		rawData: unknown,
		rules: MinimalRuleRow[],
		startedAt: number,
		checkedAt: string,
		persistOverlay: boolean,
	): RulesCheckResponse {
		const data = (rawData ?? {}) as {
			summary?: {
				files_scanned?: number;
				files_with_violations?: number;
				total_violations?: number;
				total_rule_errors?: number;
				total_errors?: number;
				total_warnings?: number;
				elapsed_ms?: number;
				failed_rules?: Array<string | { rule_id?: string }>;
			};
			violations?: Array<Record<string, unknown>>;
			rule_reports?: Array<Record<string, unknown>>;
			report?: { rules?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>;
			verdict?: string;
		};
		const rawReports = Array.isArray(data.rule_reports)
			? data.rule_reports
			: Array.isArray(data.report)
				? data.report
				: (data.report?.rules ?? []);
		const reportEntries = normalizeReportEntries(rawReports);
		const witnessByRule = extractWitnessesByRule(rawReports, this.activeRoot);
		const violations = normalizeViolations(data.violations ?? [], witnessByRule, this.activeRoot);
		const overlay = buildRuleOverlay(violations);
		if (persistOverlay) {
			this.lastOverlay = overlay;
			this.lastViolations = violations;
			this.emitState();
		}
		const summary = data.summary ?? {};
		const totalViolations = summary.total_violations ?? violations.length;
		const totalErrors = summary.total_rule_errors ?? violations.filter((v) => v.severity === "error").length;
		const totalWarnings = summary.total_warnings ?? violations.filter((v) => v.severity === "warn").length;
		const failedRules = (summary.failed_rules ?? []).map((item) =>
			typeof item === "string" ? item : (item.rule_id ?? ""),
		).filter(Boolean);
		const hasInconclusive = reportEntries.some((r) => r.status === "inconclusive");
		const state =
			data.verdict === "error"
				? "Échec"
				: totalViolations > 0 || failedRules.length > 0
					? "Non conforme"
					: hasInconclusive
						? "Inconcluant"
						: "Conforme";
		return {
			state,
			summary: {
				filesScanned: summary.files_scanned ?? 0,
				filesWithViolations: summary.files_with_violations ?? 0,
				totalViolations,
				totalErrors,
				totalWarnings,
				elapsedMs: summary.elapsed_ms ?? (Date.now() - startedAt),
				failedRules,
			},
			rules,
			violations,
			reportEntries,
			overlay,
			checkedAt,
		};
	}

	private parseCliCheckOutput(
		out: Awaited<ReturnType<typeof runCli>>,
		startedAt: number,
		checkedAt: string,
	): RulesCheckResponse {
		if (out.kind !== "done") {
			return this.emptyCheck("Échec", out.kind === "missing" ? "Binaire code-moniker introuvable." : out.message, checkedAt);
		}
		if (out.code > 1) {
			return this.emptyCheck("Échec", out.stderr.trim() || `Code de sortie ${out.code}`, checkedAt);
		}
		try {
			const parsed = JSON.parse(out.stdout) as unknown;
			return this.buildCheckResponse(parsed, [], startedAt, checkedAt, true);
		} catch (error) {
			return this.emptyCheck("Échec", `JSON invalide : ${(error as Error).message}`, checkedAt);
		}
	}

	private emptyCheck(state: "Échec" | "Inconcluant", error: string, checkedAt: string): RulesCheckResponse {
		return {
			state,
			summary: { filesScanned: 0, filesWithViolations: 0, totalViolations: 0, totalErrors: 0, totalWarnings: 0, elapsedMs: 0, failedRules: [] },
			rules: [],
			violations: [],
			reportEntries: [],
			overlay: this.lastOverlay,
			checkedAt,
			error,
		};
	}

	private activeSnapshot(): ActiveWorkspaceSnapshot {
		const session = this.session;
		return {
			root: this.activeRoot,
			roots: session?.workspaceRoots ?? [],
			endpoint: session?.endpoint,
			pid: session?.pid,
			connectionStatus: session?.connectionStatus ?? "disconnected",
			phase: session?.workspacePhase,
			state: workspacePhaseToUiState(
				session?.connectionStatus ?? "disconnected",
				session?.workspacePhase,
				Boolean(session?.protocolFault),
			),
			generation: session?.generation,
			filesCount: this.lastCounts.files,
			symbolsCount: this.lastCounts.symbols,
			referencesCount: this.lastCounts.references,
			languages: this.lastLanguages,
			capabilities: {
				queries: session?.capabilities?.queries ?? [],
				commands: session?.capabilities?.commands ?? [],
				events: session?.capabilities?.events ?? [],
			},
			protocolFault: session?.protocolFault,
			lastError: session?.lastError,
			binaryPath: firstExistingBinary(this.binaryOverride),
			updatedAt: formatTimestamp(new Date()),
		};
	}

	private emitState(): void {
		this.onPush({
			fleet: this.fleet.snapshot(this.activeRoot),
			active: this.activeSnapshot(),
			overlay: this.lastOverlay,
		});
	}
}

function normalizeRulesList(rows: unknown[]): MinimalRuleRow[] {
	return rows.map((raw) => {
		const r = (raw ?? {}) as Record<string, unknown>;
		return {
			id: String(r.id ?? r.rule_id ?? ""),
			severity: r.severity === "warn" ? "warn" : "error",
			source: typeof r.rule_root === "string" ? r.rule_root : undefined,
			domain: typeof r.plan === "string" ? r.plan : typeof r.domain === "string" ? r.domain : undefined,
			scope: typeof r.subject === "string" ? r.subject : typeof r.scope === "string" ? r.scope : undefined,
			lang: typeof r.lang === "string" ? r.lang : undefined,
			origin: typeof r.rule_root === "string" ? path.basename(r.rule_root) : typeof r.lang === "string" ? r.lang : "locale",
			message: typeof r.message === "string" ? r.message : undefined,
			rationale: typeof r.rationale === "string" ? r.rationale : undefined,
		};
	});
}

function normalizeReportEntries(rawReports: Array<Record<string, unknown>>): MinimalRuleReportEntry[] {
	return rawReports.map((r) => {
		const cov = r.coverage;
		const coverageRatio =
			typeof cov === "number"
				? cov
				: cov && typeof cov === "object" && typeof (cov as { percent?: unknown }).percent === "number"
					? (cov as { percent: number }).percent / 100
					: undefined;
		const evaluated = typeof r.evaluated === "number" ? r.evaluated : undefined;
		const violations = typeof r.violations === "number" ? r.violations : undefined;
		const verdict = typeof r.verdict === "string" ? r.verdict : typeof r.status === "string" ? r.status : undefined;
		return {
			id: String(r.rule_id ?? r.id ?? ""),
			severity: typeof r.severity === "string" ? r.severity : undefined,
			status: verdict,
			evaluated,
			violations,
			coverage: coverageRatio,
			domain: typeof r.domain === "string" ? r.domain : undefined,
		};
	});
}

function extractWitnessesByRule(
	rawReports: Array<Record<string, unknown>>,
	root: string | null,
): Map<string, MinimalViolation["witness"]> {
	const map = new Map<string, MinimalViolation["witness"]>();
	for (const r of rawReports) {
		const ruleId = String(r.rule_id ?? r.id ?? "");
		const pa = r.path_analysis as { witness?: Array<{ source?: string; target?: string; file?: string; line_range?: [number, number] | null }> } | null | undefined;
		if (!ruleId || !pa?.witness?.length) continue;
		const edges = pa.witness.map((step) => {
			const normFile = step.file ? toRelativePosix(root, step.file) : undefined;
			return {
				source: normFile || (step.source ? toRelativePosix(root, step.source) : ""),
				target: step.target ? toRelativePosix(root, step.target) : "",
				file: normFile,
				line: step.line_range?.[0] ?? undefined,
			};
		});
		map.set(ruleId, { edges });
	}
	return map;
}

function normalizeViolations(
	rawViolations: Array<Record<string, unknown>>,
	witnessByRule: Map<string, MinimalViolation["witness"]>,
	root: string | null,
): MinimalViolation[] {
	return rawViolations.map((v) => {
		const rule = String(v.rule_id ?? v.rule ?? "");
		const lines = Array.isArray(v.lines) ? v.lines : undefined;
		const line = typeof v.line === "number"
			? v.line
			: lines && typeof lines[0] === "number"
				? lines[0]
				: undefined;
		const existingWitness = v.witness as MinimalViolation["witness"] | undefined;
		const rawFile = String(v.path ?? v.file ?? "");
		return {
			rule,
			severity: v.severity === "warn" ? "warn" : "error",
			file: toRelativePosix(root, rawFile),
			uri: typeof v.moniker === "string" ? v.moniker : typeof v.uri === "string" ? v.uri : undefined,
			line,
			column: typeof v.column === "number" ? v.column : undefined,
			message: String(v.message ?? ""),
			status: typeof v.status === "string" ? v.status : undefined,
			witness: existingWitness ?? witnessByRule.get(rule),
		};
	});
}

function normalizeSyntaxTree(raw: unknown): SyntaxTreePayload {
	const data = raw as {
		language?: string;
		root?: { kind?: string };
		node_count?: number;
		truncated?: boolean;
		tree?: string;
		sexp?: string;
	};
	return {
		language: data.language ?? "text",
		rootKind: data.root?.kind ?? "program",
		nodeCount: data.node_count ?? 0,
		truncated: Boolean(data.truncated),
		treeText: data.tree ?? data.sexp ?? JSON.stringify(raw, null, 2),
	};
}

export { toFsPath };
