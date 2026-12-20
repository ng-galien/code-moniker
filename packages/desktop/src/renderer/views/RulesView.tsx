import { useEffect, useMemo, useState } from "react";
import type {
	ActiveWorkspaceSnapshot,
	HighlightedSnippet,
	RulesCheckResponse,
	RulesPresetsResponse,
	SandboxEvalResponse,
	SourceTarget,
} from "../../shared/protocol";
import { normalizeRelativePath } from "../../shared/codeSearch";
import { mergeRuleCorpus, type MinimalViolation } from "../../shared/ruleReport";
import { formatCount, formatInt, formatMs, formatPercent } from "../../shared/status";
import { applyPresetSelection, buildLineDiff } from "../../shared/tomlConfig";
import { CodeView } from "../components/CodeView";
import { CustomSelect, ModalDialog, SearchInput, StateBadge } from "../components/Primitives";
import { WorkbenchSplit } from "../components/SplitLayout";
import { Icon } from "../icons";

type RulesTab = "presets" | "corpus" | "sandbox";

const DEFAULT_SANDBOX_TOML = `[[lang.where]]
langs = ["ts", "tsx"]
kind = "module"
id = "exemple-sans-let"
severity = "warn"
expr = "none(ast, kind = 'lexical_declaration' AND operator = 'let')"
message = "Remplacer let par const."
`;

const DEFAULT_SANDBOX_SNIPPET = `export function total(items: readonly number[]): number {
  let acc = 0;
  for (const n of items) acc += n;
  return acc;
}
`;

export function RulesView({
	active,
	presetsState,
	checkResult,
	checking,
	onReloadPresets,
	onRunCheck,
	onSaveConfig,
	onInitRules,
	onOpenSource,
}: {
	active: ActiveWorkspaceSnapshot;
	presetsState: RulesPresetsResponse | null;
	checkResult: RulesCheckResponse | null;
	checking: boolean;
	onReloadPresets: () => void;
	onRunCheck: (opts?: { presets?: string[]; defaultRules?: boolean }) => void;
	onSaveConfig: (next: { defaultRules: boolean; presets: string[]; enable: string[]; disable: string[] }) => Promise<boolean>;
	onInitRules: () => void;
	onOpenSource: (target: Omit<SourceTarget, "nonce">) => void;
}) {
	const [tab, setTab] = useState<RulesTab>("presets");

	// Preset editor state synced with loaded .code-moniker.toml
	const [draftDefaultRules, setDraftDefaultRules] = useState(true);
	const [draftPresets, setDraftPresets] = useState<string[]>([]);
	const [draftEnable, setDraftEnable] = useState<string[]>([]);
	const [draftDisable, setDraftDisable] = useState<string[]>([]);
	const [diffOpen, setDiffOpen] = useState(false);

	useEffect(() => {
		if (!presetsState) return;
		setDraftDefaultRules(presetsState.config.defaultRules);
		setDraftPresets(presetsState.config.presets);
		setDraftEnable(presetsState.config.enable);
		setDraftDisable(presetsState.config.disable);
	}, [presetsState]);

	// Corpus & report filters
	const [corpusSearch, setCorpusSearch] = useState("");
	const [verdictFilter, setVerdictFilter] = useState<"all" | "Non conforme" | "Conforme" | "Inconcluant">("all");
	const [selectedViolation, setSelectedViolation] = useState<MinimalViolation | null>(null);
	const [snippet, setSnippet] = useState<HighlightedSnippet | null>(null);
	const [snippetContext, setSnippetContext] = useState(8);
	const [witnessFrom, setWitnessFrom] = useState("");
	const [witnessTo, setWitnessTo] = useState("");
	const [witnessResult, setWitnessResult] = useState<{ paths: string[][]; error?: string } | null>(null);

	// Sandbox DSL
	const [sandboxMode, setSandboxMode] = useState<"snippet" | "workspace">("snippet");
	const [sandboxLang, setSandboxLang] = useState<"ts" | "tsx" | "rust" | "python" | "js">("ts");
	const [sandboxToml, setSandboxToml] = useState(DEFAULT_SANDBOX_TOML);
	const [sandboxCode, setSandboxCode] = useState(DEFAULT_SANDBOX_SNIPPET);
	const [sandboxResult, setSandboxResult] = useState<SandboxEvalResponse | null>(null);
	const [sandboxRunning, setSandboxRunning] = useState(false);

	useEffect(() => {
		setSnippetContext(8);
	}, [selectedViolation]);

	useEffect(() => {
		if (!selectedViolation?.file) {
			setSnippet(null);
			return;
		}
		const line = selectedViolation.line ?? 1;
		void window.codeMoniker.highlightSnippet({
			file: selectedViolation.file,
			lineRange: [line, line],
			contextLines: snippetContext,
		}).then(setSnippet);
	}, [selectedViolation, snippetContext]);

	const draftToml = useMemo(() => {
		return applyPresetSelection(presetsState?.config.raw ?? "", {
			defaultRules: draftDefaultRules,
			presets: draftPresets,
			enable: draftEnable,
			disable: draftDisable,
		});
	}, [draftDefaultRules, draftDisable, draftEnable, draftPresets, presetsState?.config.raw]);

	const diffLines = useMemo(
		() => buildLineDiff(presetsState?.config.raw ?? "", draftToml),
		[draftToml, presetsState?.config.raw],
	);

	const corpusRows = useMemo(() => {
		const merged = mergeRuleCorpus(
			checkResult?.rules ?? [],
			checkResult?.violations ?? [],
			checkResult?.reportEntries ?? [],
		);
		const needle = corpusSearch.trim().toLowerCase();
		return merged.filter((r) => {
			if (verdictFilter !== "all" && r.verdict !== verdictFilter) return false;
			if (!needle) return true;
			return r.id.toLowerCase().includes(needle) || r.origin.toLowerCase().includes(needle) || r.message.toLowerCase().includes(needle);
		});
	}, [checkResult, corpusSearch, verdictFilter]);

	const togglePreset = (name: string) => {
		setDraftPresets((prev) =>
			prev.includes(name) ? prev.filter((p) => p !== name) : [...prev, name],
		);
	};

	const toggleFeature = (presetName: string, featureName: string, defaultEnabled: boolean) => {
		const fullId = `${presetName}:${featureName}`;
		const currentlyEnabled = draftEnable.includes(fullId)
			? true
			: draftDisable.includes(fullId)
				? false
				: defaultEnabled;
		const nextEnabled = !currentlyEnabled;
		setDraftEnable((prev) => {
			const cleaned = prev.filter((id) => id !== fullId);
			return nextEnabled && !defaultEnabled ? [...cleaned, fullId] : cleaned;
		});
		setDraftDisable((prev) => {
			const cleaned = prev.filter((id) => id !== fullId);
			return !nextEnabled && defaultEnabled ? [...cleaned, fullId] : cleaned;
		});
	};

	const runSandbox = async () => {
		setSandboxRunning(true);
		try {
			const res = await window.codeMoniker.evalSandbox({
				mode: sandboxMode,
				toml: sandboxToml,
				language: sandboxLang,
				snippet: sandboxCode,
			});
			setSandboxResult(res);
		} finally {
			setSandboxRunning(false);
		}
	};

	const runWitnessPath = async () => {
		if (!witnessFrom.trim() || !witnessTo.trim()) return;
		const res = await window.codeMoniker.queryWitnessPath({
			from: witnessFrom.trim(),
			to: witnessTo.trim(),
		});
		setWitnessResult({ paths: res.paths, error: res.error });
	};

	return (
		<div className="view-container">
			<div className="view-header">
				<h1 className="view-title">
					<Icon name="rules" size={15} />
					<span>Règles, Presets &amp; Bac à Sable</span>
					<StateBadge state={checking ? "Chargement" : checkResult?.state ?? "Inconcluant"} />
					{checkResult && (
						<>
							<span className="telemetry-item">{formatCount(checkResult.summary.filesScanned, "fichier")}</span>
							<span className="telemetry-item error">{formatCount(checkResult.summary.totalErrors, "erreur")}</span>
							<span className="telemetry-item">{formatCount(checkResult.summary.totalWarnings, "avertissement")}</span>
							<span className="telemetry-item">{formatMs(checkResult.summary.elapsedMs)}</span>
						</>
					)}
				</h1>
				<div className="toolbar-group">
					{presetsState && !presetsState.config.hasFile && (
						<button type="button" className="btn" onClick={onInitRules}>
							<Icon name="plus" size={12} />
							<span>Initialiser .code-moniker.toml</span>
						</button>
					)}
					<button
						type="button"
						className="btn"
						onClick={onReloadPresets}
					>
						<Icon name="refresh" size={12} />
						<span>Recharger presets</span>
					</button>
					<button
						type="button"
						className="btn btn-primary"
						disabled={!active.root || checking}
						onClick={() => onRunCheck({ presets: draftPresets, defaultRules: draftDefaultRules })}
					>
						<Icon name="play" size={12} />
						<span>Exécuter rules.check</span>
					</button>
				</div>
			</div>

			{checkResult?.error && (
				<div className="banner error" role="alert">
					<Icon name="error" size={14} />
					<span>{checkResult.error}</span>
				</div>
			)}

			<div className="subtabs" role="tablist">
				<button
					type="button"
					role="tab"
					aria-selected={tab === "presets"}
					className={tab === "presets" ? "subtab active" : "subtab"}
					onClick={() => setTab("presets")}
				>
					Presets &amp; Commutateurs
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={tab === "corpus"}
					className={tab === "corpus" ? "subtab active" : "subtab"}
					onClick={() => setTab("corpus")}
				>
					Corpus &amp; Rapport ({formatInt(corpusRows.length)})
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={tab === "sandbox"}
					className={tab === "sandbox" ? "subtab active" : "subtab"}
					onClick={() => setTab("sandbox")}
				>
					Bac à Sable DSL
				</button>
			</div>

			{tab === "presets" && (
				<div className="pane-scroll section-stack">
					<div className="panel-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
						<div>
							<strong>Configuration active : <code className="mono">{presetsState?.configPath ?? ".code-moniker.toml"}</code></strong>
							<div className="muted src-empty-hint" style={{ padding: 0 }}>
								Source des presets : <code className="mono">{presetsState?.source ?? "aucune"}</code>
								{" · "}
								<label style={{ cursor: "pointer", marginLeft: 4 }}>
									<input
										type="checkbox"
										checked={draftDefaultRules}
										onChange={(e) => setDraftDefaultRules(e.target.checked)}
										style={{ verticalAlign: "middle", accentColor: "var(--accent)", marginRight: 5 }}
									/>
									Règles par défaut (<code className="mono">default_rules</code>)
								</label>
							</div>
						</div>
						<div className="toolbar-group">
							<button type="button" className="btn" onClick={() => setDiffOpen(true)}>
								<Icon name="code" size={12} />
								<span>Prévisualiser le diff TOML</span>
							</button>
							<button
								type="button"
								className="btn btn-primary"
								disabled={!active.root}
								onClick={async () => {
									const ok = await onSaveConfig({
										defaultRules: draftDefaultRules,
										presets: draftPresets,
										enable: draftEnable,
										disable: draftDisable,
									});
									if (ok) {
										onRunCheck({ presets: draftPresets, defaultRules: draftDefaultRules });
									}
								}}
							>
								<Icon name="save" size={12} />
								<span>Écrire &amp; vérifier</span>
							</button>
						</div>
					</div>

					{presetsState?.error && (
						<div className="banner warn">
							<Icon name="warn" size={14} />
							<span>{presetsState.error}</span>
						</div>
					)}

					{(presetsState?.presets ?? []).length === 0 ? (
						<div className="panel-card muted">
							Aucun preset exposé. Vérifiez que le démon actif ou le binaire CLI supporte <code className="mono">rules.presets</code>.
						</div>
					) : (
						presetsState!.presets.map((preset) => {
							const activePreset = draftPresets.includes(preset.name);
							return (
								<div key={preset.name} className={activePreset ? "preset-block" : "preset-block inactive"}>
									<div className="preset-header">
										<div style={{ display: "flex", alignItems: "center", gap: 10 }}>
											<label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", fontWeight: 700 }}>
												<input
													type="checkbox"
													checked={activePreset}
													onChange={() => togglePreset(preset.name)}
													style={{ accentColor: "var(--accent)" }}
												/>
												<span className="mono" style={{ whiteSpace: "nowrap", flexShrink: 0 }}>{preset.name}</span>
											</label>
											{!activePreset && (
												<span className="telemetry-item muted">inactif</span>
											)}
											<span className="muted" style={{ fontSize: "0.8125rem" }}>{preset.summary}</span>
										</div>
										<div className="toolbar-group">
											{preset.languages.map((lang) => (
												<span key={lang} className="telemetry-item mono">{lang}</span>
											))}
										</div>
									</div>
									<div className="feature-grid">
										{preset.features.map((feature) => {
											const fullId = `${preset.name}:${feature.name}`;
											const enabled = draftEnable.includes(fullId)
												? true
												: draftDisable.includes(fullId)
													? false
													: feature.defaultEnabled;
											const activeFeature = activePreset && enabled;
											return (
												<label
													key={fullId}
													className={activeFeature ? "feature-item on" : activePreset ? "feature-item" : "feature-item disabled"}
												>
													<input
														type="checkbox"
														checked={activeFeature}
														disabled={!activePreset}
														onChange={() => toggleFeature(preset.name, feature.name, feature.defaultEnabled)}
													/>
													<div style={{ minWidth: 0 }}>
														<div className="mono" style={{ fontWeight: 600, fontSize: "0.8125rem" }}>
															{feature.name}
															{!activePreset && feature.defaultEnabled && (
																<span className="muted" style={{ marginLeft: 5, fontWeight: 400 }}>(par défaut · inactif)</span>
															)}
															{!feature.defaultEnabled && (
																<span className="muted" style={{ marginLeft: 5, fontWeight: 400 }}>(opt-in)</span>
															)}
														</div>
														<div className="muted" style={{ fontSize: "0.75rem" }}>{feature.summary}</div>
													</div>
												</label>
											);
										})}
									</div>
								</div>
							);
						})
					)}
				</div>
			)}

			{tab === "corpus" && (
				<WorkbenchSplit
					storageKey="rules-corpus"
					ariaLabel="Corpus et violations"
					left={{
						id: "rules-corpus-table",
						label: "Corpus & Rapport",
						defaultWidth: 720,
						minWidth: 380,
						maxWidth: 1080,
						expandLabel: "Déplier le corpus",
						content: (
							<div className="split-pane" style={{ flex: 1 }}>
								<div className="pane-header">
									<span>Corpus et rapport d'exécution</span>
									<div className="toolbar-group">
										<SearchInput
											value={corpusSearch}
											onChange={setCorpusSearch}
											placeholder="Filtrer ID, origine…"
											ariaLabel="Filtrer les règles"
											width={150}
										/>
										<CustomSelect
											ariaLabel="Filtrer par verdict"
											value={verdictFilter}
											onChange={setVerdictFilter}
											minWidth={124}
											options={[
												{ value: "all", label: "Tous verdicts" },
												{ value: "Non conforme", label: "Non conforme" },
												{ value: "Inconcluant", label: "Inconcluant" },
												{ value: "Conforme", label: "Conforme" },
											]}
										/>
									</div>
								</div>
								<div className="table-wrap">
									<table className="dense-table corpus-table">
										<colgroup>
											<col />
											<col style={{ width: 72 }} />
											<col style={{ width: 68 }} />
											<col style={{ width: 42 }} />
											<col style={{ width: 54 }} />
											<col style={{ width: 44 }} />
											<col style={{ width: 52 }} />
											<col style={{ width: 112 }} />
										</colgroup>
										<thead>
											<tr>
												<th>ID</th>
												<th>Origine</th>
												<th>Sévérité</th>
												<th>Plan</th>
												<th>Sujets</th>
												<th>Viol.</th>
												<th>Couv.</th>
												<th>Verdict</th>
											</tr>
										</thead>
										<tbody>
											{corpusRows.length === 0 ? (
												<tr>
													<td colSpan={8} style={{ textAlign: "center", padding: 20, color: "var(--ink-muted)" }}>
														Exécutez <code className="mono">rules.check</code> pour afficher le corpus évalué.
													</td>
												</tr>
											) : (
												corpusRows.map((row) => (
													<tr key={row.id}>
														<td className="mono" title={row.message ? `${row.id} : ${row.message}` : row.id}>{row.id}</td>
														<td className="mono muted" title={row.origin}>{row.origin}</td>
														<td>
															<span className={row.severity === "error" ? "state-badge error" : "state-badge warn"}>
																{row.severity === "error" ? "erreur" : "avert."}
															</span>
														</td>
														<td className="mono">{row.plan}</td>
														<td className="mono num">{formatInt(row.evaluated)}</td>
														<td className="mono num">{formatInt(row.violations)}</td>
														<td className="mono num">{formatPercent(row.coverage)}</td>
														<td><StateBadge state={row.verdict} /></td>
													</tr>
												))
											)}
										</tbody>
									</table>
								</div>
							</div>
						),
					}}
					center={
						<div className="split-pane" style={{ flex: 1 }}>
							<div className="pane-header">
								<span>Violations ({formatInt(checkResult?.summary.totalViolations ?? checkResult?.violations.length ?? 0)}) &amp; Témoins</span>
							</div>
							<div className="pane-scroll section-stack">
								<div style={{ maxHeight: 230, overflow: "auto", border: "1px solid var(--border)", borderRadius: 4 }}>
									<table className="dense-table">
										<thead>
											<tr>
												<th>Règle</th>
												<th>Fichier:ligne</th>
											</tr>
										</thead>
										<tbody>
											{(checkResult?.violations ?? []).slice(0, 200).map((v, idx) => {
												const relFile = normalizeRelativePath(v.file, active.root);
												return (
													<tr
														key={`${v.rule}:${relFile}:${v.line ?? idx}`}
														className={selectedViolation === v ? "selected" : undefined}
														style={{ cursor: "pointer" }}
														onClick={() => setSelectedViolation(v)}
													>
														<td className="mono" title={v.rule}>{v.rule}</td>
														<td className="mono muted" title={relFile}>
															{relFile}{v.line ? `:${v.line}` : ""}
														</td>
													</tr>
												);
											})}
										</tbody>
									</table>
								</div>

								{selectedViolation && (
									<div className="section-stack">
										<div className="panel-card section-stack" style={{ padding: 8, gap: 6 }}>
											<div className="src-problem-head">
												<span className={selectedViolation.severity === "warn" ? "state-badge warn" : "state-badge error"}>
													{selectedViolation.severity === "warn" ? "avert." : "erreur"}
												</span>
												<span style={{ fontWeight: 700 }} className="mono">{selectedViolation.rule}</span>
											</div>
											<div className="src-problem-msg">{selectedViolation.message}</div>
											<div className="toolbar-group">
												<button
													type="button"
													className="btn btn-primary"
													onClick={() =>
														onOpenSource({
															file: normalizeRelativePath(selectedViolation.file, active.root),
															line: selectedViolation.line ?? 1,
															symbolUri: selectedViolation.uri ?? undefined,
														})
													}
												>
													<Icon name="code" size={12} />
													<span>Ouvrir dans Code &amp; Sources</span>
												</button>
											</div>
										</div>
										{snippet && (
											<CodeView
												file={normalizeRelativePath(snippet.file, active.root)}
												language={snippet.language}
												lines={snippet.lines}
												totalLines={snippet.totalLines}
												byteSize={snippet.byteSize}
												truncated={snippet.truncated}
												mode="snippet"
												targetLine={selectedViolation.line ?? 1}
												violations={[selectedViolation]}
												canExpandSnippet={Boolean(snippet.totalLines && snippet.lines.length < snippet.totalLines)}
												onExpandSnippet={() => setSnippetContext((c) => Math.min(120, c + 24))}
												onOpenFull={(file, line) =>
													onOpenSource({
														file: normalizeRelativePath(file, active.root),
														line: line ?? selectedViolation.line ?? 1,
														symbolUri: selectedViolation.uri ?? undefined,
													})
												}
											/>
										)}
										{(selectedViolation.witness?.nodes?.length ?? 0) > 0 && (
											<div className="witness-chain">
												{selectedViolation.witness!.nodes!.map((node, i) => (
													<span key={i} className="witness-node cycle">{normalizeRelativePath(node, active.root)}</span>
												))}
											</div>
										)}
									</div>
								)}

								<div className="panel-card section-stack">
									<strong>Témoin de chemin (<code className="mono">workspace.path</code>)</strong>
									<div className="toolbar-group">
										<input
											type="text"
											className="input mono"
											style={{ flex: 1, minWidth: 110 }}
											placeholder="Source (fichier ou URI)"
											value={witnessFrom}
											onChange={(e) => setWitnessFrom(e.target.value)}
										/>
										<input
											type="text"
											className="input mono"
											style={{ flex: 1, minWidth: 110 }}
											placeholder="Cible (fichier ou URI)"
											value={witnessTo}
											onChange={(e) => setWitnessTo(e.target.value)}
										/>
										<button type="button" className="btn" onClick={runWitnessPath}>
											Tracer
										</button>
									</div>
									{witnessResult?.error && <div className="muted">{witnessResult.error}</div>}
									{witnessResult?.paths.map((p, idx) => (
										<div key={idx} className="witness-chain">
											{p.map((n, j) => (
												<span key={j} className="witness-node">{n}</span>
											))}
										</div>
									))}
								</div>
							</div>
						</div>
					}
				/>
			)}

			{tab === "sandbox" && (
				<WorkbenchSplit
					storageKey="rules-sandbox"
					ariaLabel="Bac à sable DSL"
					left={{
						id: "rules-sandbox-editor",
						label: "Règle TOML / DSL",
						defaultWidth: 560,
						minWidth: 320,
						maxWidth: 920,
						expandLabel: "Déplier l'éditeur TOML",
						content: (
							<div className="split-pane" style={{ flex: 1 }}>
								<div className="pane-header">
									<span>Règle TOML / DSL</span>
									<div className="toolbar-group">
										<CustomSelect
											ariaLabel="Mode d'évaluation"
											value={sandboxMode}
											onChange={setSandboxMode}
											minWidth={128}
											options={[
												{ value: "snippet", label: "Extrait isolé" },
												{ value: "workspace", label: "Dépôt actif" },
											]}
										/>
										{sandboxMode === "snippet" && (
											<CustomSelect
												ariaLabel="Langage de l'extrait"
												value={sandboxLang}
												onChange={setSandboxLang}
												minWidth={100}
												options={[
													{ value: "ts", label: "TypeScript" },
													{ value: "tsx", label: "TSX" },
													{ value: "js", label: "JavaScript" },
													{ value: "rust", label: "Rust" },
													{ value: "python", label: "Python" },
												]}
											/>
										)}
										<button type="button" className="btn btn-primary" onClick={runSandbox} disabled={sandboxRunning}>
											<Icon name="play" size={12} />
											<span>Évaluer</span>
										</button>
									</div>
								</div>
								<div className="pane-scroll section-stack">
									<textarea
										className="textarea"
										style={{ height: sandboxMode === "snippet" ? 200 : 380 }}
										value={sandboxToml}
										onChange={(e) => setSandboxToml(e.target.value)}
										aria-label="Éditeur de règle TOML"
									/>
									{sandboxMode === "snippet" && (
										<>
											<div className="muted" style={{ fontWeight: 600 }}>Extrait source</div>
											<textarea
												className="textarea"
												style={{ height: 180 }}
												value={sandboxCode}
												onChange={(e) => setSandboxCode(e.target.value)}
												aria-label="Éditeur d'extrait source"
											/>
										</>
									)}
								</div>
							</div>
						),
					}}
					center={
						<div className="split-pane" style={{ flex: 1 }}>
							<div className="pane-header">
								<span>Résultat d'évaluation</span>
								{sandboxResult && (
									<span className="telemetry-item">{formatMs(sandboxResult.elapsedMs)}</span>
								)}
							</div>
							<div className="pane-scroll section-stack">
								{!sandboxResult ? (
									<div className="muted">Cliquez sur « Évaluer » pour tester la règle.</div>
								) : (
									<>
										<div className="toolbar-group">
											<StateBadge state={!sandboxResult.ok ? "Échec" : sandboxResult.violations.length > 0 ? "Non conforme" : "Conforme"} />
											<span className="telemetry-item">{formatCount(sandboxResult.violations.length, "violation")}</span>
										</div>
										{sandboxResult.error && (
											<div className="banner error" style={{ border: "1px solid var(--error-border)", borderRadius: 4 }}>
												{sandboxResult.error}
											</div>
										)}
										{sandboxResult.violations.map((v, idx) => (
											<div key={idx} className="panel-card">
												<div className="mono" style={{ fontWeight: 700, color: "var(--error)" }}>
													{v.rule} · {normalizeRelativePath(v.file, active.root)}{v.line ? `:${v.line}` : ""}
												</div>
												<div className="src-problem-msg">{v.message}</div>
											</div>
										))}
										{sandboxResult.ast && (
											<>
												<div className="muted" style={{ fontWeight: 600 }}>
													AST ({sandboxResult.ast.language} · {formatCount(sandboxResult.ast.nodeCount, "nœud")})
												</div>
												<pre className="ast-pre">{sandboxResult.ast.treeText}</pre>
											</>
										)}
									</>
								)}
							</div>
						</div>
					}
				/>
			)}

			<ModalDialog
				open={diffOpen}
				title="Diff TOML prévu (.code-moniker.toml)"
				onClose={() => setDiffOpen(false)}
				footer={
					<>
						<button type="button" className="btn" onClick={() => setDiffOpen(false)}>Fermer</button>
						<button
							type="button"
							className="btn btn-primary"
							onClick={async () => {
								const ok = await onSaveConfig({
									defaultRules: draftDefaultRules,
									presets: draftPresets,
									enable: draftEnable,
									disable: draftDisable,
								});
								if (ok) {
									setDiffOpen(false);
									onRunCheck({ presets: draftPresets, defaultRules: draftDefaultRules });
								}
							}}
						>
							<Icon name="save" size={12} />
							<span>Appliquer</span>
						</button>
					</>
				}
			>
				{diffLines.length === 0 ? (
					<div className="muted">Aucune modification détectée.</div>
				) : (
					<div className="diff-view">
						{diffLines.map((line, idx) => (
							<div key={idx} className={`diff-line ${line.kind}`}>
								<span style={{ color: "var(--ink-muted)", textAlign: "right" }}>{line.lineNo}</span>
								<span>{line.kind === "add" ? "+" : line.kind === "remove" ? "−" : " "}</span>
								<span>{line.text}</span>
							</div>
						))}
					</div>
				)}
			</ModalDialog>
		</div>
	);
}
