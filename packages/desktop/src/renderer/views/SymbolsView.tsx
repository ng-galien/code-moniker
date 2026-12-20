import { useEffect, useState } from "react";
import { segmentName } from "../../shared/identity";
import { normalizeRelativePath, parseUsageLine } from "../../shared/codeSearch";
import type {
	ActiveWorkspaceSnapshot,
	IdentityChildRecord,
	SourceTarget,
	SymbolDetailPayload,
	SymbolGraphPayload,
	SymbolRecord,
	SyntaxTreePayload,
} from "../../shared/protocol";
import type { RuleOverlayData } from "../../shared/ruleReport";
import { formatCount, formatInt } from "../../shared/status";
import { isTypeSymbolKind, usageActionFr, usageBuckets } from "../../shared/usageModel";
import { CodeView } from "../components/CodeView";
import { EgoGraph } from "../components/EgoGraph";
import { SearchInput, StateBadge } from "../components/Primitives";
import { WorkbenchSplit } from "../components/SplitLayout";
import { Icon } from "../icons";

export function SymbolsView({
	active,
	overlay,
	initialFocusUri,
	onOpenSource,
}: {
	active: ActiveWorkspaceSnapshot;
	overlay: RuleOverlayData;
	initialFocusUri: string | null;
	onOpenSource: (target: Omit<SourceTarget, "nonce">) => void;
}) {
	const [query, setQuery] = useState("");
	const [searchRows, setSearchRows] = useState<SymbolRecord[]>([]);
	const [searchTotal, setSearchTotal] = useState(0);
	const [treeItems, setTreeItems] = useState<IdentityChildRecord[]>([]);
	const [expanded, setExpanded] = useState<Record<string, IdentityChildRecord[]>>({});
	const [openNodes, setOpenNodes] = useState<Record<string, boolean>>({});
	const [insights, setInsights] = useState<{ total: number; byKind: Array<{ key: string; count: number }>; byLang: Array<{ key: string; count: number }>; byShape: Array<{ key: string; count: number }> } | null>(null);
	const [focusUri, setFocusUri] = useState<string | null>(initialFocusUri);
	const [graph, setGraph] = useState<SymbolGraphPayload | null>(null);
	const [detail, setDetail] = useState<SymbolDetailPayload | null>(null);
	const [ast, setAst] = useState<SyntaxTreePayload | null>(null);
	const [detailTab, setDetailTab] = useState<"code" | "usages" | "rules" | "ast">("code");
	const [codeContextLines, setCodeContextLines] = useState(8);
	const [centerTab, setCenterTab] = useState<"graph" | "insights">("graph");
	const [enabledGroups, setEnabledGroups] = useState({ calls: true, data: true, types: true, references: true });

	useEffect(() => {
		if (initialFocusUri) setFocusUri(initialFocusUri);
	}, [initialFocusUri]);

	useEffect(() => {
		if (active.state !== "Prêt" && active.state !== "Actualisation") return;
		void window.codeMoniker.identityChildren("", 80).then(setTreeItems);
		void window.codeMoniker.symbolInsights().then(setInsights);
	}, [active.root, active.state, active.generation]);

	useEffect(() => {
		const trimmed = query.trim();
		if (!trimmed) {
			setSearchRows([]);
			setSearchTotal(0);
			return;
		}
		const timer = setTimeout(() => {
			void window.codeMoniker.searchSymbols({ text: trimmed, limit: 40 }).then((res) => {
				setSearchRows(res.rows);
				setSearchTotal(res.total);
			});
		}, 160);
		return () => clearTimeout(timer);
	}, [query]);

	useEffect(() => {
		setCodeContextLines(8);
	}, [focusUri]);

	useEffect(() => {
		if (!focusUri) {
			setGraph(null);
			setDetail(null);
			setAst(null);
			return;
		}
		void window.codeMoniker.symbolGraph(focusUri, 40).then(setGraph);
		void window.codeMoniker.symbolDetail(focusUri, codeContextLines).then(setDetail);
		void window.codeMoniker.syntaxTree(focusUri, 6, 120).then(setAst);
	}, [focusUri, codeContextLines]);

	const toggleExpand = async (item: IdentityChildRecord) => {
		const isOpen = Boolean(openNodes[item.identity]);
		if (isOpen) {
			setOpenNodes((prev) => ({ ...prev, [item.identity]: false }));
			return;
		}
		setOpenNodes((prev) => ({ ...prev, [item.identity]: true }));
		if (!expanded[item.identity]) {
			const children = await window.codeMoniker.identityChildren(item.identity, 80);
			setExpanded((prev) => ({ ...prev, [item.identity]: children }));
		}
	};

	const renderTree = (items: IdentityChildRecord[], depth: number) =>
		items.map((item) => {
			const isOpen = Boolean(openNodes[item.identity]);
			const isSelected = Boolean(item.symbol && item.symbol.uri === focusUri);
			return (
				<div key={item.identity}>
					<button
						type="button"
						className={isSelected ? "tree-row selected" : "tree-row"}
						style={{ paddingLeft: 6 + depth * 12 }}
						onClick={() => {
							if (item.symbol) {
								setFocusUri(item.symbol.uri);
								setCenterTab("graph");
							}
							if (item.has_children) {
								void toggleExpand(item);
							}
						}}
					>
						<Icon
							name={item.has_children ? (isOpen ? "chevron-down" : "chevron-right") : "symbols"}
							size={11}
						/>
						<span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
							{item.symbol ? item.symbol.name : segmentName(item.identity)}
						</span>
						<span className="muted mono src-outline-line" style={{ marginLeft: "auto" }}>
							{item.kind}
						</span>
					</button>
					{isOpen && expanded[item.identity] && renderTree(expanded[item.identity], depth + 1)}
				</div>
			);
		});

	const buckets = detail ? usageBuckets(detail.usages, isTypeSymbolKind(detail.symbol.kind)) : [];
	const maxKind = Math.max(1, ...(insights?.byKind.map((x) => x.count) ?? [1]));
	const maxLang = Math.max(1, ...(insights?.byLang.map((x) => x.count) ?? [1]));

	return (
		<div className="view-container">
			<div className="view-header">
				<h1 className="view-title">
					<Icon name="symbols" size={15} />
					<span>Symboles, Graphe 2D &amp; Code</span>
					<StateBadge state={active.state} />
					{insights && <span className="telemetry-item">{formatCount(insights.total, "symbole")}</span>}
				</h1>
				<div className="toolbar-group">
					<SearchInput
						value={query}
						onChange={setQuery}
						placeholder="Rechercher un symbole…"
						ariaLabel="Rechercher un symbole"
						width={220}
					/>
					<button
						type="button"
						className={centerTab === "graph" ? "btn btn-chip active" : "btn btn-chip"}
						onClick={() => setCenterTab("graph")}
					>
						Graphe 2D
					</button>
					<button
						type="button"
						className={centerTab === "insights" ? "btn btn-chip active" : "btn btn-chip"}
						onClick={() => setCenterTab("insights")}
					>
						Répartition
					</button>
					{centerTab === "graph" && (["calls", "data", "types", "references"] as const).map((group) => (
						<button
							key={group}
							type="button"
							className={enabledGroups[group] ? "btn btn-chip active" : "btn btn-chip"}
							onClick={() => setEnabledGroups((prev) => ({ ...prev, [group]: !prev[group] }))}
						>
							{group === "calls" ? "Appels" : group === "data" ? "Données" : group === "types" ? "Types" : "Réf."}
						</button>
					))}
				</div>
			</div>

			<WorkbenchSplit
				storageKey="symbols"
				ariaLabel="Symboles, graphe et inspecteur"
				left={{
					id: "symbols-tree",
					label: "Arbre des identités",
					defaultWidth: 250,
					minWidth: 180,
					maxWidth: 440,
					expandLabel: "Déplier l'arbre des identités",
					content: (
						<div className="split-pane" style={{ flex: 1, background: "var(--bg-surface)" }}>
							<div className="pane-header">
								<span>{query.trim() ? `Résultats (${formatInt(searchTotal)})` : "Arbre des identités"}</span>
							</div>
							<div className="pane-scroll" style={{ padding: 6 }}>
								{query.trim() ? (
									searchRows.length === 0 ? (
										<div className="muted" style={{ padding: 8 }}>Aucun symbole trouvé.</div>
									) : (
										searchRows.map((sym) => (
											<button
												key={sym.uri}
												type="button"
												className={sym.uri === focusUri ? "tree-row selected" : "tree-row"}
												onClick={() => {
													setFocusUri(sym.uri);
													setCenterTab("graph");
												}}
											>
												<span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
													{sym.name}
												</span>
												<span className="muted mono" style={{ marginLeft: "auto" }}>{sym.kind}</span>
											</button>
										))
									)
								) : treeItems.length === 0 ? (
									<div className="muted" style={{ padding: 8 }}>
										Connectez un espace de travail indexé pour parcourir les monikers.
									</div>
								) : (
									renderTree(treeItems, 0)
								)}
							</div>
						</div>
					),
				}}
				center={
					<div className="split-pane" style={{ flex: 1 }}>
						{centerTab === "graph" ? (
							graph && graph.focus.kind === "symbol" ? (
								<EgoGraph
									graph={graph}
									selectedUri={detail?.symbol.uri ?? focusUri}
									overlay={overlay}
									enabledGroups={enabledGroups}
									onInspect={(uri) => void window.codeMoniker.symbolDetail(uri, 6).then(setDetail)}
									onFocus={(uri) => setFocusUri(uri)}
								/>
							) : (
								<div className="empty-state">
									<Icon name="graph" size={28} />
									<strong>Sélectionnez un symbole</strong>
									<span>Le graphe relationnel directionnel affiche jusqu'à 40 voisins directs (appelants à gauche, dépendances à droite).</span>
								</div>
							)
						) : (
							<div className="pane-scroll section-stack">
								<div className="panel-card">
									<div style={{ fontWeight: 700, marginBottom: 8 }}>Répartition par sorte (échantillon 1 500)</div>
									{(insights?.byKind ?? []).map((item) => (
										<div key={item.key} className="bar-row">
											<span className="mono">{item.key}</span>
											<div className="bar-track">
												<div className="bar-fill" style={{ width: `${(item.count / maxKind) * 100}%` }} />
											</div>
											<span className="mono num" style={{ textAlign: "right" }}>{formatInt(item.count)}</span>
										</div>
									))}
								</div>
								<div className="panel-card">
									<div style={{ fontWeight: 700, marginBottom: 8 }}>Répartition par langage</div>
									{(insights?.byLang ?? []).map((item) => (
										<div key={item.key} className="bar-row">
											<span className="mono">{item.key}</span>
											<div className="bar-track">
												<div className="bar-fill" style={{ width: `${(item.count / maxLang) * 100}%`, background: "#15803D" }} />
											</div>
											<span className="mono num" style={{ textAlign: "right" }}>{formatInt(item.count)}</span>
										</div>
									))}
								</div>
							</div>
						)}
					</div>
				}
				right={{
					id: "symbols-inspector",
					label: "Inspecteur",
					defaultWidth: 380,
					minWidth: 260,
					maxWidth: 620,
					expandLabel: "Déplier l'inspecteur de symbole",
					content: (
						<div className="split-pane" style={{ flex: 1 }}>
							<div className="pane-header">
								<span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
									{detail?.symbol.name ?? "Inspecteur"}
								</span>
							</div>
							<div className="subtabs">
								<button type="button" className={detailTab === "code" ? "subtab active" : "subtab"} onClick={() => setDetailTab("code")}>Code</button>
								<button type="button" className={detailTab === "usages" ? "subtab active" : "subtab"} onClick={() => setDetailTab("usages")}>
									Usages ({formatInt(detail?.usages.length ?? 0)})
								</button>
								<button type="button" className={detailTab === "rules" ? "subtab active" : "subtab"} onClick={() => setDetailTab("rules")}>
									Règles ({formatInt(detail?.applicableRules.length ?? 0)})
								</button>
								<button type="button" className={detailTab === "ast" ? "subtab active" : "subtab"} onClick={() => setDetailTab("ast")}>AST</button>
							</div>
							<div className="pane-scroll section-stack">
								{!detail ? (
									<div className="muted">Aucun symbole sélectionné.</div>
								) : detailTab === "code" ? (
									<>
										<div className="panel-card section-stack" style={{ padding: 8, gap: 6 }}>
											<div className="mono src-sym-uri">{detail.symbol.uri}</div>
											<div className="muted mono src-sym-meta">
												{normalizeRelativePath(detail.symbol.file, active.root)}
												{detail.symbol.line_range ? `:${detail.symbol.line_range[0]}-${detail.symbol.line_range[1]}` : ""}
												{` · ${detail.symbol.kind} · ${detail.symbol.language}`}
											</div>
											<div>
												<button
													type="button"
													className="btn btn-primary"
													onClick={() =>
														onOpenSource({
															file: normalizeRelativePath(detail.symbol.file, active.root),
															line: detail.symbol.line_range?.[0],
															endLine: detail.symbol.line_range?.[1],
															symbolUri: detail.symbol.uri,
														})
													}
												>
													<Icon name="code" size={12} />
													<span>Ouvrir le fichier complet</span>
												</button>
											</div>
										</div>
										{detail.snippet ? (
											<CodeView
												file={normalizeRelativePath(detail.snippet.file, active.root)}
												language={detail.snippet.language}
												lines={detail.snippet.lines}
												totalLines={detail.snippet.totalLines}
												byteSize={detail.snippet.byteSize}
												truncated={detail.snippet.truncated}
												mode="snippet"
												activeRange={detail.symbol.line_range}
												canExpandSnippet={Boolean(detail.snippet.totalLines && detail.snippet.lines.length < detail.snippet.totalLines)}
												onExpandSnippet={() => setCodeContextLines((c) => Math.min(120, c + 24))}
												onOpenFull={(file, line) =>
													onOpenSource({
														file: normalizeRelativePath(file, active.root),
														line: line ?? detail.symbol.line_range?.[0],
														endLine: detail.symbol.line_range?.[1],
														symbolUri: detail.symbol.uri,
													})
												}
											/>
										) : (
											<div className="muted">Extrait source indisponible.</div>
										)}
									</>
								) : detailTab === "usages" ? (
									buckets.map((bucket) => (
										<div key={bucket.kind} className="panel-card" style={{ padding: 8 }}>
											<div style={{ fontWeight: 700, marginBottom: 4 }}>
												{bucket.label} ({formatInt(bucket.rows.length)})
											</div>
											{bucket.rows.length === 0 ? (
												<div className="muted">Aucune référence.</div>
											) : (
												bucket.rows.slice(0, 40).map((u, idx) => {
													const uFile = normalizeRelativePath(u.file, active.root);
													const uLine = parseUsageLine(u);
													return (
														<button
															key={`${uFile}:${uLine ?? idx}:${idx}`}
															type="button"
															className="usage-link-btn mono"
															onClick={() =>
																onOpenSource({
																	file: uFile,
																	line: uLine,
																})
															}
														>
															<span className="usage-link-verb">{usageActionFr(u.kind)}</span>
															<span className="usage-link-path">
																{uFile}
																{uLine ? `:${uLine}` : u.location ? ` (${u.location})` : ""}
															</span>
														</button>
													);
												})
											)}
										</div>
									))
								) : detailTab === "rules" ? (
									detail.applicableRules.length === 0 ? (
										<div className="muted">Aucune règle applicable retournée pour ce symbole.</div>
									) : (
										detail.applicableRules.map((rule) => (
											<div key={rule.id} className="panel-card" style={{ padding: 8 }}>
												<div className="toolbar-group" style={{ justifyContent: "space-between" }}>
													<span className="mono" style={{ fontWeight: 700 }}>{rule.id}</span>
													<span className={rule.severity === "error" ? "state-badge error" : "state-badge warn"}>
														{rule.severity === "error" ? "erreur" : "avert."}
													</span>
												</div>
												{rule.message && <div className="src-problem-msg">{rule.message}</div>}
											</div>
										))
									)
								) : ast ? (
									<>
										<div className="muted mono src-sym-meta">
											{ast.language} · {ast.rootKind} · {formatCount(ast.nodeCount, "nœud")}
											{ast.truncated ? " (tronqué)" : ""}
										</div>
										<pre className="ast-pre">{ast.treeText}</pre>
									</>
								) : (
									<div className="muted">AST indisponible pour ce symbole.</div>
								)}
							</div>
						</div>
					),
				}}
			/>
		</div>
	);
}
