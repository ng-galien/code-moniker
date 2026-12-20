import { useEffect, useMemo, useState } from "react";
import { integrationUiState, type AgentClient, type SetupSnapshot } from "../../shared/agentStatus";
import { normalizeRelativePath } from "../../shared/codeSearch";
import type {
	ActiveWorkspaceSnapshot,
	GitImpactResponse,
	HighlightedSnippet,
	ScenarioRunResponse,
	SourceTarget,
} from "../../shared/protocol";
import { parseScenarioMarkdown, type ScenarioCatalogItem } from "../../shared/scenario";
import { formatCount, formatInt, formatMs } from "../../shared/status";
import { CodeView } from "../components/CodeView";
import { SearchInput, StateBadge } from "../components/Primitives";
import { WorkbenchSplit } from "../components/SplitLayout";
import { Icon } from "../icons";

type ImpactTab = "git" | "agents" | "scenarios";

export function ImpactAgentsView({
	active,
	onOpenSource,
}: {
	active: ActiveWorkspaceSnapshot;
	onOpenSource: (target: Omit<SourceTarget, "nonce">) => void;
}) {
	const [tab, setTab] = useState<ImpactTab>("git");

	// Git Impact
	const [baseRef, setBaseRef] = useState("HEAD~1");
	const [headRef, setHeadRef] = useState("HEAD");
	const [impact, setImpact] = useState<GitImpactResponse | null>(null);
	const [impactRunning, setImpactRunning] = useState(false);

	// Agents Setup
	const [setup, setSetup] = useState<SetupSnapshot | null>(null);
	const [agentOutput, setAgentOutput] = useState<string>("");
	const [agentBusy, setAgentBusy] = useState(false);

	// Scenarios .cm.md
	const [scenarios, setScenarios] = useState<ScenarioCatalogItem[]>([]);
	const [scenarioFilter, setScenarioFilter] = useState("");
	const [selectedScenario, setSelectedScenario] = useState<ScenarioCatalogItem | null>(null);
	const [scenarioRun, setScenarioRun] = useState<ScenarioRunResponse | null>(null);
	const [scenarioRunning, setScenarioRunning] = useState(false);
	const [scenarioSnippets, setScenarioSnippets] = useState<Record<number, HighlightedSnippet>>({});

	useEffect(() => {
		if (tab === "agents" && !setup) {
			void window.codeMoniker.loadSetupStatus().then(setSetup);
		}
		if (tab === "scenarios" && scenarios.length === 0) {
			void window.codeMoniker.listScenarios().then((list) => {
				setScenarios(list);
				if (list.length > 0 && !selectedScenario) setSelectedScenario(list[0]);
			});
		}
	}, [selectedScenario, scenarios.length, setup, tab]);

	const runImpact = async () => {
		setImpactRunning(true);
		try {
			setImpact(await window.codeMoniker.runGitImpact({ base: baseRef, head: headRef }));
		} finally {
			setImpactRunning(false);
		}
	};

	const runAgent = async (action: "install" | "update" | "uninstall" | "doctor", client: AgentClient) => {
		setAgentBusy(true);
		try {
			const res = await window.codeMoniker.runAgentAction({ action, client });
			setAgentOutput(res.output || res.error || (res.ok ? "Opération terminée." : "Échec."));
			setSetup(await window.codeMoniker.loadSetupStatus());
		} finally {
			setAgentBusy(false);
		}
	};

	const runSelectedScenario = async () => {
		if (!selectedScenario) return;
		setScenarioRunning(true);
		try {
			setScenarioRun(await window.codeMoniker.runScenario(selectedScenario.document));
		} finally {
			setScenarioRunning(false);
		}
	};

	const filteredScenarios = useMemo(() => {
		const needle = scenarioFilter.trim().toLowerCase();
		if (!needle) return scenarios;
		return scenarios.filter(
			(s) =>
				s.title.toLowerCase().includes(needle) ||
				s.name.toLowerCase().includes(needle) ||
				(s.langId ?? "").toLowerCase().includes(needle) ||
				s.tags.some((t) => t.toLowerCase().includes(needle)),
		);
	}, [scenarioFilter, scenarios]);

	const parsedScenario = useMemo(
		() => (selectedScenario ? parseScenarioMarkdown(selectedScenario.document) : null),
		[selectedScenario],
	);

	useEffect(() => {
		if (!parsedScenario) {
			setScenarioSnippets({});
			return;
		}
		let cancelled = false;
		const nextEntries: Array<Promise<readonly [number, HighlightedSnippet] | null>> = [];
		parsedScenario.cells.forEach((cell, idx) => {
			if (cell.kind === "markup") return;
			const file = cell.kind === "file" ? cell.path : cell.kind === "rules" ? "regles.toml" : "attente.txt";
			const language = cell.kind === "rules" ? "toml" : cell.kind === "expect" ? "text" : cell.fence || undefined;
			nextEntries.push(
				window.codeMoniker
					.highlightSnippet({
						file,
						language,
						rawText: cell.value.replace(/\n$/, ""),
					})
					.then((snip) => (snip ? ([idx, snip] as const) : null)),
			);
		});
		void Promise.all(nextEntries).then((results) => {
			if (cancelled) return;
			const map: Record<number, HighlightedSnippet> = {};
			for (const entry of results) {
				if (entry) map[entry[0]] = entry[1];
			}
			setScenarioSnippets(map);
		});
		return () => {
			cancelled = true;
		};
	}, [parsedScenario]);

	return (
		<div className="view-container">
			<div className="view-header">
				<h1 className="view-title">
					<Icon name="impact" size={15} />
					<span>Impact Git, Agents &amp; Scénarios .cm.md</span>
					<StateBadge state={active.state} />
				</h1>
			</div>

			<div className="subtabs" role="tablist">
				<button type="button" role="tab" aria-selected={tab === "git"} className={tab === "git" ? "subtab active" : "subtab"} onClick={() => setTab("git")}>
					Impact Git
				</button>
				<button type="button" role="tab" aria-selected={tab === "agents"} className={tab === "agents" ? "subtab active" : "subtab"} onClick={() => setTab("agents")}>
					Intégrations Agents
				</button>
				<button type="button" role="tab" aria-selected={tab === "scenarios"} className={tab === "scenarios" ? "subtab active" : "subtab"} onClick={() => setTab("scenarios")}>
					Scénarios .cm.md ({formatInt(scenarios.length)})
				</button>
			</div>

			{tab === "git" && (
				<div className="view-container">
					<div className="view-header">
						<div className="toolbar-group">
							<span className="muted">Base :</span>
							<input type="text" className="input mono" style={{ width: 130 }} value={baseRef} onChange={(e) => setBaseRef(e.target.value)} />
							<span className="muted">Cible :</span>
							<input type="text" className="input mono" style={{ width: 130 }} value={headRef} onChange={(e) => setHeadRef(e.target.value)} />
							<button type="button" className="btn btn-primary" disabled={!active.root || impactRunning} onClick={runImpact}>
								<Icon name="play" size={12} />
								<span>Calculer le rayon d'impact</span>
							</button>
						</div>
						{impact && impact.ok && (
							<div className="toolbar-group">
								<span className="telemetry-item">{formatCount(impact.changedFiles, "fichier modifié", "fichiers modifiés")}</span>
								<span className="telemetry-item">{formatCount(impact.testFiles.length, "test impacté", "tests impactés")}</span>
								<span className="telemetry-item">{formatMs(impact.elapsedMs)}</span>
							</div>
						)}
					</div>
					{impact?.error && (
						<div className="banner error">
							<Icon name="error" size={14} />
							<span>{impact.error}</span>
						</div>
					)}
					<div className="table-wrap">
						<table className="dense-table">
							<thead>
								<tr>
									<th>Nature</th>
									<th>Symbole</th>
									<th>Sorte</th>
									<th>Fichier</th>
								</tr>
							</thead>
							<tbody>
								{!impact ? (
									<tr>
										<td colSpan={4} style={{ textAlign: "center", padding: 24, color: "var(--ink-muted)" }}>
											Lancez une comparaison Git pour analyser les symboles ajoutés, modifiés ou supprimés.
										</td>
									</tr>
								) : (
									[
										...impact.addedSymbols.map((s) => ({ status: "Ajouté", ...s })),
										...impact.modifiedSymbols.map((s) => ({ status: "Modifié", ...s })),
										...impact.removedSymbols.map((s) => ({ status: "Supprimé", ...s })),
									].map((row, idx) => {
										const relFile = normalizeRelativePath(row.file, active.root);
										const clickable = Boolean(relFile) && row.status !== "Supprimé";
										return (
											<tr key={idx}>
												<td>
													<span className={row.status === "Supprimé" ? "state-badge error" : row.status === "Ajouté" ? "state-badge ok" : "state-badge active"}>
														{row.status}
													</span>
												</td>
												<td className="mono">
													{clickable ? (
														<button
															type="button"
															className="inline-link-btn mono"
															onClick={() => onOpenSource({ file: relFile, symbolUri: row.uri || undefined })}
														>
															{row.name}
														</button>
													) : (
														row.name
													)}
												</td>
												<td className="mono muted">{row.kind}</td>
												<td className="mono muted">
													{relFile ? (
														<button
															type="button"
															className="inline-link-btn mono muted"
															onClick={() => onOpenSource({ file: relFile, symbolUri: row.uri || undefined })}
														>
															{relFile}
														</button>
													) : (
														"—"
													)}
												</td>
											</tr>
										);
									})
								)}
							</tbody>
						</table>
					</div>
					{impact && impact.ok && (impact.impactedFiles.length > 0 || impact.testFiles.length > 0) && (
						<div className="impact-files-strip">
							{impact.impactedFiles.length > 0 && (
								<div className="impact-file-group">
									<span className="muted">Fichiers impactés :</span>
									{impact.impactedFiles.slice(0, 16).map((f) => {
										const rel = normalizeRelativePath(f, active.root);
										return (
											<button
												key={rel}
												type="button"
												className="btn btn-chip mono"
												onClick={() => onOpenSource({ file: rel })}
											>
												{rel}
											</button>
										);
									})}
								</div>
							)}
							{impact.testFiles.length > 0 && (
								<div className="impact-file-group">
									<span className="muted">Tests impactés :</span>
									{impact.testFiles.slice(0, 12).map((f) => {
										const rel = normalizeRelativePath(f, active.root);
										return (
											<button
												key={rel}
												type="button"
												className="btn btn-chip mono"
												onClick={() => onOpenSource({ file: rel })}
											>
												{rel}
											</button>
										);
									})}
								</div>
							)}
						</div>
					)}
				</div>
			)}

			{tab === "agents" && (
				<div className="pane-scroll section-stack">
					<div className="panel-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
						<div>
							<strong>CLI : <code className="mono">{setup?.cliVersion ?? "—"}</code></strong>
							<div className="muted src-empty-hint" style={{ padding: 0 }}>
								Règles locales : <code className="mono">{setup?.rulesPresent ? "présentes" : "absentes"}</code>
								{setup?.checkedAt ? ` · vérifié le ${setup.checkedAt}` : ""}
							</div>
						</div>
						<button type="button" className="btn" onClick={() => void window.codeMoniker.loadSetupStatus().then(setSetup)}>
							<Icon name="refresh" size={12} />
							<span>Actualiser</span>
						</button>
					</div>

					<div className="table-wrap" style={{ flex: "none", border: "1px solid var(--border)", borderRadius: 4 }}>
						<table className="dense-table">
							<thead>
								<tr>
									<th>Client</th>
									<th>État</th>
									<th>Composants</th>
									<th>Actions</th>
								</tr>
							</thead>
							<tbody>
								{(setup?.integrations ?? []).map((integration) => (
									<tr key={integration.client}>
										<td className="mono" style={{ fontWeight: 600 }}>{integration.label}</td>
										<td><StateBadge state={integrationUiState(integration)} /></td>
										<td className="mono muted">
											{integration.error
												? integration.error
												: integration.components.length === 0
													? "aucun composant installé"
													: integration.components.map((c) => `${c.component}:${c.state}`).join(", ")}
										</td>
										<td>
											<div className="toolbar-group" style={{ flexWrap: "nowrap" }}>
												<button type="button" className="btn btn-chip" disabled={agentBusy} onClick={() => runAgent("install", integration.client)}>Installer</button>
												<button type="button" className="btn btn-chip" disabled={agentBusy} onClick={() => runAgent("doctor", integration.client)}>Diagnostiquer</button>
												<button type="button" className="btn btn-chip" disabled={agentBusy} onClick={() => runAgent("update", integration.client)}>Mettre à jour</button>
											</div>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>

					{agentOutput && <pre className="ast-pre">{agentOutput}</pre>}
				</div>
			)}

			{tab === "scenarios" && (
				<WorkbenchSplit
					storageKey="impact-scenarios"
					ariaLabel="Catalogue et détail de scénario"
					left={{
						id: "impact-scenarios-list",
						label: "Catalogue de scénarios",
						defaultWidth: 290,
						minWidth: 200,
						maxWidth: 460,
						expandLabel: "Déplier le catalogue de scénarios",
						content: (
							<div className="split-pane" style={{ flex: 1 }}>
								<div className="pane-header">
									<span>Catalogue ({formatInt(filteredScenarios.length)})</span>
									<SearchInput
										value={scenarioFilter}
										onChange={setScenarioFilter}
										placeholder="Filtrer…"
										ariaLabel="Filtrer les scénarios"
										width={110}
									/>
								</div>
								<div className="pane-scroll" style={{ padding: 0 }}>
									{filteredScenarios.map((item) => (
										<button
											key={item.id}
											type="button"
											className={selectedScenario?.id === item.id ? "scenario-list-item selected" : "scenario-list-item"}
											onClick={() => {
												setSelectedScenario(item);
												setScenarioRun(null);
											}}
										>
											<strong>{item.title}</strong>
											<span className="muted mono src-sym-meta">
												{item.category === "learn" ? "learn" : "sample"}
												{item.langId ? ` · ${item.langId}` : ""}
											</span>
										</button>
									))}
								</div>
							</div>
						),
					}}
					center={
						<div className="split-pane" style={{ flex: 1 }}>
							<div className="pane-header">
								<span>{selectedScenario?.title ?? "Scénario"}</span>
								<div className="toolbar-group">
									{scenarioRun && (
										<>
											<StateBadge state={scenarioRun.ok ? (scenarioRun.totalViolations > 0 ? "Non conforme" : "Conforme") : "Échec"} />
											<span className="telemetry-item">{formatMs(scenarioRun.elapsedMs)}</span>
										</>
									)}
									<button
										type="button"
										className="btn btn-primary"
										disabled={!selectedScenario || scenarioRunning}
										onClick={runSelectedScenario}
									>
										<Icon name="play" size={12} />
										<span>Exécuter</span>
									</button>
								</div>
							</div>
							<div className="pane-scroll section-stack">
								{selectedScenario && (
									<>
										<div className="muted">{selectedScenario.blurb}</div>
										{scenarioRun?.error && (
											<div className="banner error" style={{ border: "1px solid var(--error-border)", borderRadius: 4 }}>
												{scenarioRun.error}
											</div>
										)}
										{scenarioRun && scenarioRun.violations.length > 0 && (
											<div className="panel-card section-stack" style={{ gap: 4 }}>
												<strong>Violations détectées ({formatInt(scenarioRun.violations.length)})</strong>
												{scenarioRun.violations.map((v, idx) => (
													<div key={idx} className="mono" style={{ color: "var(--error)" }}>
														{v.rule} · {v.file}{v.line ? `:${v.line}` : ""} : {v.message}
													</div>
												))}
											</div>
										)}
										{parsedScenario?.cells.map((cell, idx) => {
											const snip = scenarioSnippets[idx];
											return (
												<div key={idx} className={cell.kind === "markup" ? "panel-card" : "scenario-code-cell"}>
													{cell.kind === "markup" ? (
														<div className="scenario-prose">{cell.value}</div>
													) : snip ? (
														<CodeView
															file={cell.kind === "rules" ? "cm:rules (TOML)" : cell.kind === "expect" ? "cm:expect" : cell.path}
															language={snip.language}
															lines={snip.lines}
															totalLines={snip.totalLines}
															mode="snippet"
															showHeader={true}
														/>
													) : (
														<>
															<div className="muted mono scenario-cell-label">
																{cell.kind === "rules" ? "cm:rules (TOML)" : cell.kind === "expect" ? "cm:expect" : `cm:file=${cell.path}`}
															</div>
															<pre className="ast-pre">{cell.value}</pre>
														</>
													)}
												</div>
											);
										})}
									</>
								)}
							</div>
						</div>
					}
				/>
			)}
		</div>
	);
}
