import type { CityViewportController, CityViewportViewOptions } from "@code-moniker/city-map/viewport";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ActiveWorkspaceSnapshot, DesktopCityCapture, SourceTarget } from "../../shared/protocol";
import { normalizeRelativePath } from "../../shared/codeSearch";
import type { RuleOverlayData } from "../../shared/ruleReport";
import { formatCount, formatInt, formatMs, formatTimestamp } from "../../shared/status";
import { CityMapPanel } from "../components/CityMapPanel";
import { CustomSelect, SearchInput, StateBadge } from "../components/Primitives";
import { ResizableDrawer } from "../components/SplitLayout";
import { Icon } from "../icons";

interface SelectedBuildingInfo {
	id?: string;
	label?: string;
	file?: string;
	uri?: string;
	kind?: string;
	memberCount?: number;
	errors?: number;
	warnings?: number;
}

export function CityView({
	active,
	capture,
	overlay,
	totalErrors: summaryErrors,
	totalWarnings: summaryWarnings,
	loading,
	error,
	onCapture,
	onRunRules,
	onOpenSymbol,
	onOpenEgoGraph,
	onOpenSource,
}: {
	active: ActiveWorkspaceSnapshot;
	capture: DesktopCityCapture | null;
	overlay: RuleOverlayData;
	totalErrors?: number;
	totalWarnings?: number;
	loading: boolean;
	error: string | null;
	onCapture: () => void;
	onRunRules: () => void;
	onOpenSymbol: (uri: string) => void;
	onOpenEgoGraph: (uri: string) => void;
	onOpenSource: (target: Omit<SourceTarget, "nonce">) => void;
}) {
	const controllerRef = useRef<CityViewportController | null>(null);
	const [lens, setLens] = useState<CityViewportViewOptions["lens"]>("all");
	const [grouping, setGrouping] = useState<CityViewportViewOptions["grouping"]>("packages");
	const [viewMode, setViewMode] = useState<CityViewportViewOptions["viewMode"]>("3d");
	const [gestureMode, setGestureMode] = useState<CityViewportViewOptions["gestureMode"]>("rotate");
	const [resolution, setResolution] = useState<string>("1");
	const [circulation, setCirculation] = useState(false);
	const [showRoutes, setShowRoutes] = useState(true);
	const [showDisconnected, setShowDisconnected] = useState(true);
	const [search, setSearch] = useState("");
	const [searchResults, setSearchResults] = useState<Array<{ id: string; label: string; kind?: string }>>([]);
	const [selected, setSelected] = useState<SelectedBuildingInfo | null>(null);
	const [panelTab, setPanelTab] = useState<"selection" | "isolates" | "cycles">("selection");
	const [panelOpen, setPanelOpen] = useState(true);
	const [viewportError, setViewportError] = useState<string | null>(null);

	useEffect(() => {
		const q = search.trim();
		if (!q || !controllerRef.current) {
			setSearchResults([]);
			return;
		}
		try {
			const res = controllerRef.current.search(q, 12) as Array<{ id: string; label: string; kind?: string }>;
			setSearchResults(Array.isArray(res) ? res : []);
		} catch {
			setSearchResults([]);
		}
	}, [search]);

	const handleSelectBuilding = useCallback((raw: unknown) => {
		if (!raw || typeof raw !== "object") {
			setSelected(null);
			return;
		}
		const obj = raw as Record<string, unknown>;
		const comp = (obj.component && typeof obj.component === "object" ? obj.component : obj) as Record<string, unknown>;
		const file = typeof comp.file === "string" ? normalizeRelativePath(comp.file, active.root) : undefined;
		const uri = typeof comp.uri === "string" ? comp.uri : undefined;
		const fileViol = file ? overlay.violationsByFile[file] : undefined;
		const uriViol = uri ? overlay.violationsByUri[uri] : undefined;
		setSelected({
			id: typeof comp.id === "string" ? comp.id : undefined,
			label: typeof comp.label === "string" ? comp.label : typeof obj.label === "string" ? obj.label : undefined,
			file,
			uri,
			kind: typeof comp.kind === "string" ? comp.kind : undefined,
			memberCount: Array.isArray(comp.members) ? comp.members.length : undefined,
			errors: (fileViol?.errors ?? 0) + (uriViol?.errors ?? 0),
			warnings: (fileViol?.warnings ?? 0) + (uriViol?.warnings ?? 0),
		});
		setPanelTab("selection");
		setPanelOpen(true);
	}, [active.root, overlay]);

	const isolates = (() => {
		try {
			return controllerRef.current?.getIsolateInventory() ?? { disconnected: [], filteredOnly: [] };
		} catch {
			return { disconnected: [], filteredOnly: [] };
		}
	})();

	const cycles = (() => {
		try {
			return controllerRef.current?.getCycles() ?? [];
		} catch {
			return [];
		}
	})();

	const totalErrors = summaryErrors ?? Object.values(overlay.violationsByFile).reduce((s, v) => s + v.errors, 0);
	const totalWarnings = summaryWarnings ?? Object.values(overlay.violationsByFile).reduce((s, v) => s + v.warnings, 0);

	return (
		<div className="view-container">
			<div className="view-header">
				<h1 className="view-title">
					<Icon name="city" size={16} />
					<span>Carte Urbaine</span>
					<StateBadge state={loading ? "Chargement" : error || viewportError ? "Échec" : active.state} />
					{capture && (
						<>
							<span className="telemetry-item">{formatCount(capture.graph.nodes.length, "symbole")}</span>
							<span className="telemetry-item">{formatCount(capture.graph.edges.length, "lien")}</span>
							<span className="telemetry-item">{formatMs(capture.provenance.elapsedMs)}</span>
							<span className="telemetry-item">{capture.provenance.mode === "snapshot" ? "bulk" : "repli"}</span>
						</>
					)}
				</h1>
				<div className="toolbar-group">
					<button type="button" className="btn" onClick={onRunRules} disabled={!active.root}>
						<Icon name="rules" size={16} />
						<span>Superposer règles</span>
					</button>
					<button type="button" className="btn btn-primary" onClick={onCapture} disabled={!active.root || loading}>
						<Icon name="refresh" size={16} />
						<span>Capturer</span>
					</button>
				</div>
			</div>
			<div className="city-toolbar-bar">
					<SearchInput
						value={search}
						onChange={setSearch}
						placeholder="Rechercher un composant…"
						ariaLabel="Rechercher sur la carte"
						width={165}
					/>
					<CustomSelect
						ariaLabel="Lentille de relation"
						value={lens}
						onChange={setLens}
						minWidth={112}
						options={[
							{ value: "all", label: "Toutes relations" },
							{ value: "execution", label: "Exécution" },
							{ value: "types", label: "Types" },
							{ value: "data", label: "Données" },
						]}
					/>
					<CustomSelect
						ariaLabel="Regroupement"
						value={grouping}
						onChange={setGrouping}
						minWidth={116}
						options={[
							{ value: "communities", label: "Communautés" },
							{ value: "packages", label: "Paquets" },
						]}
					/>
					<CustomSelect
						ariaLabel="Résolution des communautés"
						value={resolution}
						onChange={setResolution}
						minWidth={84}
						options={[
							{ value: "0.6", label: "Rés. 0,6" },
							{ value: "1", label: "Rés. 1,0" },
							{ value: "1.8", label: "Rés. 1,8" },
						]}
					/>
					<button
						type="button"
						className={viewMode === "3d" ? "btn btn-chip active" : "btn btn-chip"}
						onClick={() => setViewMode("3d")}
					>
						3D
					</button>
					<button
						type="button"
						className={viewMode === "plan" ? "btn btn-chip active" : "btn btn-chip"}
						onClick={() => setViewMode("plan")}
					>
						Plan
					</button>
					<button
						type="button"
						className={gestureMode === "rotate" ? "btn btn-chip active" : "btn btn-chip"}
						onClick={() => setGestureMode(gestureMode === "rotate" ? "pan" : "rotate")}
					>
						{gestureMode === "rotate" ? "Rotation" : "Panoramique"}
					</button>
					<button
						type="button"
						className={circulation ? "btn btn-chip active" : "btn btn-chip"}
						onClick={() => setCirculation((v) => !v)}
					>
						Flux
					</button>
					<button
						type="button"
						className={showRoutes ? "btn btn-chip active" : "btn btn-chip"}
						onClick={() => setShowRoutes((v) => !v)}
					>
						Artères
					</button>
					<button
						type="button"
						className={showDisconnected ? "btn btn-chip active" : "btn btn-chip"}
						onClick={() => setShowDisconnected((v) => !v)}
					>
						Isolats
					</button>
			</div>

			{(error || viewportError) && (
				<div className="banner error" role="alert">
					<Icon name="error" size={14} />
					<span>{error ?? viewportError}</span>
				</div>
			)}

			<div className="city-stage">
				{!capture ? (
					<div className="empty-state">
						<Icon name={loading ? "refresh" : "city"} size={28} />
						<strong>{loading ? "Chargement de la capture…" : "Aucune capture cartographique chargée"}</strong>
						<span>{loading ? "Lecture de l'instantané du démon actif." : "Cliquez sur « Capturer » pour projeter l'index actif en 3D et plan 2D."}</span>
					</div>
				) : (
					<CityMapPanel
						capture={capture}
						overlay={overlay}
						controllerRef={controllerRef}
						options={{
							lens,
							grouping,
							resolution: Number(resolution),
							viewMode,
							gestureMode,
							circulation,
							showRoutes,
							showDisconnected,
							showEnvironment: true,
						}}
						onSelectBuilding={handleSelectBuilding}
						onOpenSymbol={onOpenSymbol}
						onOpenEgoGraph={(target) => onOpenEgoGraph(target.uri ?? target.file ?? target.id)}
						onError={setViewportError}
					/>
				)}

				{/* Resizable & collapsible corner drawer inspector */}
				<ResizableDrawer
					storageKey="city-inspector"
					side="right"
					title="Inspecteur"
					defaultSize={340}
					minSize={250}
					maxSize={560}
					collapsed={!panelOpen}
					onCollapsedChange={(collapsed) => setPanelOpen(!collapsed)}
					expandLabel="Inspecteur"
					collapseLabel="Masquer le panneau"
					headerContent={
						<div className="toolbar-group">
							<button
								type="button"
								className={panelTab === "selection" ? "btn btn-chip active" : "btn btn-chip"}
								onClick={() => setPanelTab("selection")}
							>
								Fiche
							</button>
							<button
								type="button"
								className={panelTab === "isolates" ? "btn btn-chip active" : "btn btn-chip"}
								onClick={() => setPanelTab("isolates")}
							>
								Isolats ({formatInt(isolates.disconnected.length)})
							</button>
							<button
								type="button"
								className={panelTab === "cycles" ? "btn btn-chip active" : "btn btn-chip"}
								onClick={() => setPanelTab("cycles")}
							>
								Cycles ({formatInt(cycles.length + overlay.cycleEdges.length)})
							</button>
						</div>
					}
				>
					<div className="src-empty-hint" style={{ padding: 0 }}>
							{searchResults.length > 0 && (
								<div style={{ marginBottom: 8 }}>
									<div className="muted" style={{ marginBottom: 4 }}>Résultats ({searchResults.length})</div>
									{searchResults.map((res) => (
										<button
											key={res.id}
											type="button"
											className="tree-row"
											onClick={() => {
												controllerRef.current?.focusTarget(res.id);
												setSearch("");
											}}
										>
											<Icon name="target" size={12} />
											<span className="mono">{res.label}</span>
										</button>
									))}
								</div>
							)}

							{panelTab === "selection" && (
								selected ? (
									<div className="section-stack">
										<div>
											<div style={{ fontWeight: 700 }} className="mono">{selected.label ?? selected.id}</div>
											{selected.file && <div className="muted mono">{selected.file}</div>}
										</div>
										<div className="toolbar-group">
											{selected.kind && <span className="telemetry-item">{selected.kind}</span>}
											{selected.memberCount !== undefined && (
												<span className="telemetry-item">{formatCount(selected.memberCount, "membre")}</span>
											)}
											{(selected.errors ?? 0) > 0 && (
												<span className="state-badge error">{formatCount(selected.errors ?? 0, "erreur")}</span>
											)}
											{(selected.warnings ?? 0) > 0 && (
												<span className="state-badge warn">{formatCount(selected.warnings ?? 0, "avertissement")}</span>
											)}
										</div>
										<div className="toolbar-group">
											{selected.file && (
												<button
													type="button"
													className="btn btn-primary"
													onClick={() => onOpenSource({ file: selected.file!, symbolUri: selected.uri })}
												>
													<Icon name="code" size={12} />
													<span>Voir le source</span>
												</button>
											)}
											{selected.uri && (
												<button type="button" className="btn" onClick={() => onOpenSymbol(selected.uri!)}>
													<Icon name="symbols" size={12} />
													<span>Ouvrir le symbole</span>
												</button>
											)}
											{(selected.uri || selected.file) && (
												<button
													type="button"
													className="btn"
													onClick={() => onOpenEgoGraph(selected.uri ?? selected.file!)}
												>
													<Icon name="graph" size={12} />
													<span>Graphe 2D</span>
												</button>
											)}
										</div>
									</div>
								) : (
									<div className="muted">
										Sélectionnez un bâtiment ou un quartier sur la carte.
										{capture && (
											<div className="mono" style={{ marginTop: 8 }}>
												Capture : {formatTimestamp(capture.provenance.capturedAt)}
												<br />
												Hors périmètre : {formatInt(capture.provenance.outsideScope)}
												<br />
												Réf. indirectes exclues : {formatInt(capture.provenance.indirectReferencesExcluded)}
											</div>
										)}
									</div>
								)
							)}

							{panelTab === "isolates" && (
								<div className="section-stack">
									{isolates.disconnected.length === 0 ? (
										<span className="muted">Aucun composant isolé.</span>
									) : (
										isolates.disconnected.slice(0, 60).map((item) => (
											<button
												key={item.id}
												type="button"
												className="tree-row"
												onClick={() => controllerRef.current?.selectBuilding(item.id, true)}
											>
												<Icon name="target" size={12} />
												<span className="mono">{item.label ?? item.id}</span>
											</button>
										))
									)}
								</div>
							)}

							{panelTab === "cycles" && (
								<div className="section-stack">
									{cycles.length === 0 && overlay.cycleEdges.length === 0 ? (
										<span className="muted">Aucun cycle détecté.</span>
									) : (
										<>
											{cycles.slice(0, 20).map((cycle, idx) => (
												<button
													key={idx}
													type="button"
													className="witness-chain"
													style={{ cursor: "pointer", textAlign: "left" }}
													onClick={() => controllerRef.current?.selectCycle(cycle)}
												>
													<Icon name="cycle" size={12} />
													<span className="mono">{cycle.join(" → ")}</span>
												</button>
											))}
											{overlay.cycleEdges.slice(0, 25).map((edge, idx) => (
												<div key={`ov-${idx}`} className="witness-node cycle">
													{edge.source} → {edge.target}
													{edge.ruleId ? ` (${edge.ruleId})` : ""}
												</div>
											))}
										</>
									)}
								</div>
							)}
					</div>
				</ResizableDrawer>

				<div className="city-legend-corner">
					<span><span className="legend-swatch" style={{ background: "#2563EB" }} />Accent / Appel</span>
					<span><span className="legend-swatch" style={{ background: "#15803D" }} />Conforme / Donnée</span>
					<span><span className="legend-swatch" style={{ background: "#B42318" }} />Erreur ({formatInt(totalErrors)}) / Cycle</span>
					<span>
						<span className="legend-swatch" style={{ background: "#F1F5F9", border: "1px dashed #475569" }} />
						Avert. ({formatInt(totalWarnings)})
					</span>
					<button
						type="button"
						className="btn btn-ghost"
						style={{ height: 20, padding: "0 5px" }}
						onClick={() => controllerRef.current?.resetView()}
					>
						Réinitialiser vue
					</button>
				</div>
			</div>
		</div>
	);
}
