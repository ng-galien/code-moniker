import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { normalizeRelativePath } from "../shared/codeSearch";
import { baseName } from "../shared/identity";
import {
	COLLAPSED_RAIL_WIDTH,
	DEFAULT_RAIL_WIDTH,
	MAX_RAIL_WIDTH,
	MIN_RAIL_WIDTH,
} from "../shared/layoutState";
import type {
	ActiveWorkspaceSnapshot,
	DesktopCityCapture,
	FleetDaemonEntry,
	RulesCheckResponse,
	RulesPresetsResponse,
	SourceTarget,
	ViewId,
	WorkspaceFileEntry,
} from "../shared/protocol";
import type { RuleOverlayData } from "../shared/ruleReport";
import { formatCount, formatInt } from "../shared/status";
import {
	CommandPalette,
	type CommandPaletteAction,
	type CommandPaletteSymbol,
} from "./components/CommandPalette";
import { StateBadge } from "./components/Primitives";
import { WorkbenchSplit, usePersistedPane } from "./components/SplitLayout";
import { Icon, IconSprite, type IconName } from "./icons";
import { CityView } from "./views/CityView";
import { CodeExplorerView } from "./views/CodeExplorerView";
import { FleetView } from "./views/FleetView";
import { ImpactAgentsView } from "./views/ImpactAgentsView";
import { RulesView } from "./views/RulesView";
import { SymbolsView } from "./views/SymbolsView";

const EMPTY_OVERLAY: RuleOverlayData = { violationsByFile: {}, violationsByUri: {}, cycleEdges: [] };

const INITIAL_ACTIVE: ActiveWorkspaceSnapshot = {
	root: null,
	roots: [],
	connectionStatus: "disconnected",
	state: "Chargement",
	languages: [],
	capabilities: { queries: [], commands: [], events: [] },
	updatedAt: "—",
};

const NAV_ITEMS: ReadonlyArray<{ id: ViewId; label: string; icon: IconName }> = [
	{ id: "fleet", label: "Flotte des Index", icon: "fleet" },
	{ id: "city", label: "Carte Urbaine", icon: "city" },
	{ id: "code", label: "Code & Sources", icon: "code" },
	{ id: "rules", label: "Règles & Presets", icon: "rules" },
	{ id: "symbols", label: "Symboles & Graphe", icon: "symbols" },
	{ id: "impact", label: "Impact & Scénarios", icon: "impact" },
];

export function App() {
	const [view, setView] = useState<ViewId>("fleet");
	const [fleet, setFleet] = useState<FleetDaemonEntry[]>([]);
	const [active, setActive] = useState<ActiveWorkspaceSnapshot>(INITIAL_ACTIVE);
	const [overlay, setOverlay] = useState<RuleOverlayData>(EMPTY_OVERLAY);
	const [cityCapture, setCityCapture] = useState<DesktopCityCapture | null>(null);
	const [cityLoading, setCityLoading] = useState(false);
	const [cityError, setCityError] = useState<string | null>(null);
	const [presetsState, setPresetsState] = useState<RulesPresetsResponse | null>(null);
	const [checkResult, setCheckResult] = useState<RulesCheckResponse | null>(null);
	const [checking, setChecking] = useState(false);
	const [focusSymbolUri, setFocusSymbolUri] = useState<string | null>(null);
	const [sourceTarget, setSourceTarget] = useState<SourceTarget | null>(null);
	const sourceNonceRef = useRef(0);
	const [workspaceFiles, setWorkspaceFiles] = useState<WorkspaceFileEntry[]>([]);
	const [filesLoading, setFilesLoading] = useState(false);
	const [paletteOpen, setPaletteOpen] = useState(false);
	const [legendOpen, setLegendOpen] = useState(false);
	const [railPrefs, setRailPrefs] = usePersistedPane("app-rail-collapsed", { collapsed: false });

	useEffect(() => {
		let mounted = true;
		void window.codeMoniker.getInitialState().then((state) => {
			if (!mounted) return;
			setFleet(state.fleet);
			setActive(state.active);
			if (state.overlay) setOverlay(state.overlay);
		});
		const unsubState = window.codeMoniker.onStateUpdate((state) => {
			setFleet(state.fleet);
			setActive(state.active);
			if (state.overlay) setOverlay(state.overlay);
		});
		const unsubCity = window.codeMoniker.onCityCapture((capture) => {
			setCityCapture(capture);
		});
		return () => {
			mounted = false;
			unsubState();
			unsubCity();
		};
	}, []);

	const loadPresets = useCallback(async () => {
		setPresetsState(await window.codeMoniker.getRulesPresets());
	}, []);

	const runCheck = useCallback(async (opts?: { presets?: string[]; defaultRules?: boolean }) => {
		setChecking(true);
		try {
			const res = await window.codeMoniker.runRulesCheck(opts);
			setCheckResult(res);
			setOverlay(res.overlay);
		} finally {
			setChecking(false);
		}
	}, []);

	const captureCity = useCallback(async () => {
		setCityLoading(true);
		setCityError(null);
		try {
			const res = await window.codeMoniker.captureCity();
			if (res.ok) setCityCapture(res.capture);
			else setCityError(res.error);
		} finally {
			setCityLoading(false);
		}
	}, []);

	useEffect(() => {
		if (!active.root) return;
		if (view === "rules" && !presetsState) {
			void loadPresets();
		}
		if (view === "city" && !cityCapture && !cityLoading && !cityError && active.state === "Prêt") {
			void captureCity();
		}
	}, [active.root, active.state, captureCity, cityCapture, cityError, cityLoading, loadPresets, presetsState, view]);

	const refreshWorkspaceFiles = useCallback(async () => {
		if (!active.root) {
			setWorkspaceFiles([]);
			return;
		}
		setFilesLoading(true);
		try {
			setWorkspaceFiles(await window.codeMoniker.listWorkspaceFiles());
		} catch {
			setWorkspaceFiles([]);
		} finally {
			setFilesLoading(false);
		}
	}, [active.root]);

	useEffect(() => {
		void refreshWorkspaceFiles();
	}, [active.root, active.generation, overlay, refreshWorkspaceFiles]);

	// Cmd/Ctrl+B toggles the left navigation rail globally.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.isComposing) return;
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "b") {
				event.preventDefault();
				setRailPrefs((prev) => ({ collapsed: !prev.collapsed }));
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [setRailPrefs]);

	const handleSelectWorkspace = useCallback(async (root: string) => {
		setCityCapture(null);
		setCityError(null);
		setPresetsState(null);
		setCheckResult(null);
		setFocusSymbolUri(null);
		setSourceTarget(null);
		setWorkspaceFiles([]);
		setActive(await window.codeMoniker.selectWorkspace(root));
	}, []);

	const handleOpenFolder = useCallback(async () => {
		const next = await window.codeMoniker.openWorkspaceDialog();
		if (next) {
			setCityCapture(null);
			setCityError(null);
			setPresetsState(null);
			setCheckResult(null);
			setFocusSymbolUri(null);
			setSourceTarget(null);
			setWorkspaceFiles([]);
			setActive(next);
		}
	}, []);

	const handleOpenSymbol = useCallback((uri: string) => {
		setFocusSymbolUri(uri);
		setView("symbols");
	}, []);

	const handleOpenSource = useCallback((target: Omit<SourceTarget, "nonce">) => {
		sourceNonceRef.current += 1;
		setSourceTarget({ ...target, nonce: sourceNonceRef.current });
		setView("code");
	}, []);

	const handleSaveConfig = useCallback(async (next: { defaultRules: boolean; presets: string[]; enable: string[]; disable: string[] }) => {
		const res = await window.codeMoniker.savePresetConfig(next);
		await loadPresets();
		return res.ok;
	}, [loadPresets]);

	const handleSearchPaletteSymbols = useCallback(async (query: string): Promise<readonly CommandPaletteSymbol[]> => {
		if (!active.root) return [];
		const res = await window.codeMoniker.searchSymbols({ text: query, limit: 20 });
		return res.rows.map((s) => ({
			id: s.id,
			name: s.name,
			kind: s.kind,
			file: normalizeRelativePath(s.file, active.root),
			uri: s.uri,
			line: s.line_range?.[0],
		}));
	}, [active.root]);

	const paletteActions = useMemo<CommandPaletteAction[]>(
		() => [
			{
				id: "toggle-rail",
				label: railPrefs.collapsed ? "Déplier la barre latérale" : "Replier la barre latérale",
				description: "Basculer entre le rail complet et la gouttière d'icônes",
				shortcut: "⌘B",
				icon: "panel-right",
				keywords: ["sidebar", "rail", "barre", "replier", "deplier"],
				onSelect: () => setRailPrefs((prev) => ({ collapsed: !prev.collapsed })),
			},
			{
				id: "run-rules-check",
				label: "Exécuter rules.check",
				description: "Analyser le dépôt actif et mettre à jour les diagnostics inline",
				icon: "rules",
				keywords: ["regles", "check", "lint", "violation"],
				disabled: !active.root || checking,
				onSelect: () => void runCheck(),
			},
			{
				id: "refresh-index",
				label: "Actualiser l'index et l'arborescence",
				description: "Relancer la synchronisation du démon et la liste des fichiers",
				icon: "refresh",
				keywords: ["actualiser", "refresh", "index"],
				disabled: !active.root,
				onSelect: () => {
					void window.codeMoniker.refreshWorkspace();
					void refreshWorkspaceFiles();
				},
			},
			{
				id: "open-workspace",
				label: "Ouvrir un dépôt local",
				description: "Sélectionner un autre répertoire de travail",
				icon: "folder",
				keywords: ["ouvrir", "dossier", "depot", "workspace"],
				onSelect: () => void handleOpenFolder(),
			},
			{
				id: "toggle-legend",
				label: legendOpen ? "Masquer la légende" : "Afficher la légende",
				description: "États nominaux et codes couleur de l'interface",
				icon: "help",
				keywords: ["legende", "aide", "couleurs"],
				onSelect: () => setLegendOpen((v) => !v),
			},
		],
		[active.root, checking, handleOpenFolder, legendOpen, railPrefs.collapsed, refreshWorkspaceFiles, runCheck, setRailPrefs],
	);

	const overlayErrorCount = Object.values(overlay.violationsByFile).reduce((sum, v) => sum + v.errors, 0);
	const overlayWarningCount = Object.values(overlay.violationsByFile).reduce((sum, v) => sum + v.warnings, 0);
	const errorCount = checkResult ? checkResult.summary.totalErrors : overlayErrorCount;
	const warningCount = checkResult ? checkResult.summary.totalWarnings : overlayWarningCount;

	const railContent = (
		<aside className="rail" aria-label="Navigation et flotte">
			<nav className="rail-nav" aria-label="Navigation principale">
				{NAV_ITEMS.map((item) => (
					<button
						key={item.id}
						type="button"
						className={view === item.id ? "rail-btn active" : "rail-btn"}
						aria-current={view === item.id ? "page" : undefined}
						onClick={() => setView(item.id)}
					>
						<Icon name={item.icon} size={14} />
						<span>{item.label}</span>
					</button>
				))}
			</nav>

			<div className="rail-section-title">
				<span>Démons détectés</span>
				<span className="mono">{formatInt(fleet.length)}</span>
			</div>
			<div className="rail-fleet">
				{fleet.length === 0 ? (
					<div className="muted rail-empty-note">Aucun démon actif</div>
				) : (
					fleet.map((entry) => (
						<button
							key={entry.id}
							type="button"
							className={entry.isActive ? "fleet-mini active" : "fleet-mini"}
							title={entry.workspaceRoot}
							onClick={() => void handleSelectWorkspace(entry.workspaceRoot)}
						>
							<span className="fleet-mini-name">{baseName(entry.workspaceRoot)}</span>
							<span className="fleet-mini-meta mono">
								<span>PID {entry.pid}</span>
								<span>{entry.state}</span>
							</span>
						</button>
					))
				)}
			</div>

			<div className="rail-footer">
				<button
					type="button"
					className="btn btn-ghost"
					style={{ flex: 1, justifyContent: "flex-start" }}
					onClick={() => setLegendOpen((v) => !v)}
				>
					<Icon name="help" size={13} />
					<span>Légende</span>
				</button>
				<button
					type="button"
					className="btn btn-ghost btn-icon"
					title="Replier la barre latérale (Cmd/Ctrl+B)"
					aria-label="Replier la barre latérale"
					onClick={() => setRailPrefs({ collapsed: true })}
				>
					<Icon name="arrow-left" size={12} />
				</button>
			</div>
		</aside>
	);

	const collapsedRailContent = (
		<aside className="rail-collapsed" aria-label="Navigation compacte">
			<button
				type="button"
				className="rail-icon-btn"
				title="Déplier la barre latérale (Cmd/Ctrl+B)"
				aria-label="Déplier la barre latérale"
				onClick={() => setRailPrefs({ collapsed: false })}
			>
				<Icon name="arrow-right" size={13} />
			</button>
			{NAV_ITEMS.map((item) => (
				<button
					key={item.id}
					type="button"
					className={view === item.id ? "rail-icon-btn active" : "rail-icon-btn"}
					title={item.label}
					aria-label={item.label}
					aria-current={view === item.id ? "page" : undefined}
					onClick={() => setView(item.id)}
				>
					<Icon name={item.icon} size={15} />
				</button>
			))}
			<div className="rail-collapsed-spacer" />
			<button
				type="button"
				className="rail-icon-btn"
				title="Légende des états"
				aria-label="Légende des états"
				onClick={() => setLegendOpen((v) => !v)}
			>
				<Icon name="help" size={14} />
			</button>
		</aside>
	);

	return (
		<div className="app-shell">
			<IconSprite />

			{/* Top Telemetry Strip */}
			<header className="topbar">
				<button
					type="button"
					className="btn btn-ghost btn-icon"
					title={railPrefs.collapsed ? "Déplier la barre latérale (Cmd/Ctrl+B)" : "Replier la barre latérale (Cmd/Ctrl+B)"}
					aria-label={railPrefs.collapsed ? "Déplier la barre latérale" : "Replier la barre latérale"}
					onClick={() => setRailPrefs((prev) => ({ collapsed: !prev.collapsed }))}
				>
					<Icon name="layers" size={13} />
				</button>

				<div className="brand">
					<span className="brand-mark">
						<Icon name="shield" size={12} />
					</span>
					<span>Code Moniker</span>
				</div>

				<div className="telemetry-strip">
					<StateBadge state={active.state} />
					<span className="telemetry-item telemetry-root mono" title={active.root ?? "Aucun dépôt"}>
						{active.root ? baseName(active.root) : "Aucun dépôt"}
					</span>
					{active.generation !== undefined && (
						<span className="telemetry-item mono">gén. {active.generation}</span>
					)}
					{active.symbolsCount !== undefined && (
						<span className="telemetry-item mono">{formatCount(active.symbolsCount, "symbole")}</span>
					)}
					{active.filesCount !== undefined && (
						<span className="telemetry-item mono">{formatCount(active.filesCount, "fichier")}</span>
					)}
					{active.referencesCount !== undefined && (
						<span className="telemetry-item mono">{formatCount(active.referencesCount, "réf.", "réf.")}</span>
					)}
					{errorCount > 0 && (
						<span className="telemetry-item error mono">{formatCount(errorCount, "erreur")}</span>
					)}
					{warningCount > 0 && (
						<span className="telemetry-item mono">{formatCount(warningCount, "avert.", "avert.")}</span>
					)}
					{active.endpoint && (
						<span className="telemetry-item mono muted">{active.endpoint}</span>
					)}
				</div>

				<div className="topbar-actions">
					<button
						type="button"
						className="palette-trigger"
						title="Ouvrir la palette de commandes (Cmd/Ctrl+K)"
						aria-label="Ouvrir la palette de commandes"
						onClick={() => setPaletteOpen(true)}
					>
						<Icon name="search" size={12} />
						<span>Rechercher…</span>
						<span className="wb-kbd mono">⌘K</span>
					</button>
					<button type="button" className="btn" onClick={handleOpenFolder}>
						<Icon name="folder" size={12} />
						<span>Ouvrir</span>
					</button>
					<button type="button" className="btn btn-icon" title="Actualiser l'index" aria-label="Actualiser l'index" onClick={() => void window.codeMoniker.refreshWorkspace()}>
						<Icon name="refresh" size={13} />
					</button>
					<button type="button" className="btn btn-icon" title="Reconnecter au démon" aria-label="Reconnecter au démon" onClick={() => void window.codeMoniker.reconnectWorkspace()}>
						<Icon name="reconnect" size={13} />
					</button>
				</div>
			</header>

			<WorkbenchSplit
				storageKey="app-shell"
				narrowBreakpoint={720}
				ariaLabel="Espace de travail principal"
				left={{
					id: "app-rail",
					label: "Navigation latérale",
					defaultWidth: DEFAULT_RAIL_WIDTH,
					minWidth: MIN_RAIL_WIDTH,
					maxWidth: MAX_RAIL_WIDTH,
					collapsedWidth: COLLAPSED_RAIL_WIDTH,
					collapsed: railPrefs.collapsed,
					onCollapsedChange: (collapsed) => setRailPrefs({ collapsed }),
					expandLabel: "Déplier la navigation",
					content: railContent,
					collapsedContent: collapsedRailContent,
				}}
				center={
					<main className="workspace-main">
						{view === "fleet" && (
							<FleetView
								fleet={fleet}
								active={active}
								onSelect={(root) => void handleSelectWorkspace(root)}
								onOpenFolder={() => void handleOpenFolder()}
								onRefresh={() => void window.codeMoniker.refreshWorkspace()}
								onReconnect={() => void window.codeMoniker.reconnectWorkspace()}
								onStop={(root) => void window.codeMoniker.stopDaemon(root).then(setFleet)}
								onSaveBinary={(path) => void window.codeMoniker.setBinaryPath(path).then(setActive)}
							/>
						)}
						{view === "city" && (
							<CityView
								active={active}
								capture={cityCapture}
								overlay={overlay}
								totalErrors={errorCount}
								totalWarnings={warningCount}
								loading={cityLoading}
								error={cityError}
								onCapture={() => void captureCity()}
								onRunRules={() => void runCheck()}
								onOpenSymbol={handleOpenSymbol}
								onOpenEgoGraph={handleOpenSymbol}
								onOpenSource={handleOpenSource}
							/>
						)}
						{view === "code" && (
							<CodeExplorerView
								active={active}
								overlay={overlay}
								checkResult={checkResult}
								checking={checking}
								sourceTarget={sourceTarget}
								workspaceFiles={workspaceFiles}
								workspaceFilesLoading={filesLoading}
								onRefreshFiles={() => void refreshWorkspaceFiles()}
								onRunCheck={() => void runCheck()}
								onOpenSymbol={handleOpenSymbol}
							/>
						)}
						{view === "rules" && (
							<RulesView
								active={active}
								presetsState={presetsState}
								checkResult={checkResult}
								checking={checking}
								onReloadPresets={() => void loadPresets()}
								onRunCheck={(opts) => void runCheck(opts)}
								onSaveConfig={handleSaveConfig}
								onInitRules={() => void window.codeMoniker.initRulesFile().then(() => loadPresets())}
								onOpenSource={handleOpenSource}
							/>
						)}
						{view === "symbols" && (
							<SymbolsView
								active={active}
								overlay={overlay}
								initialFocusUri={focusSymbolUri}
								onOpenSource={handleOpenSource}
							/>
						)}
						{view === "impact" && (
							<ImpactAgentsView active={active} onOpenSource={handleOpenSource} />
						)}
					</main>
				}
			/>

			<CommandPalette
				open={paletteOpen}
				onOpen={() => setPaletteOpen(true)}
				onClose={() => setPaletteOpen(false)}
				activeView={view}
				onNavigate={setView}
				files={workspaceFiles}
				onOpenFile={(file, line) => handleOpenSource({ file, line })}
				onSearchSymbols={handleSearchPaletteSymbols}
				onOpenSymbol={(sym) => handleOpenSource({ file: sym.file, line: sym.line, symbolUri: sym.uri })}
				actions={paletteActions}
			/>

			{legendOpen && (
				<dialog open className="legend-popover" aria-label="Légende des états et symboles">
					<div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
						<strong>Légende des états</strong>
						<button type="button" className="btn btn-ghost btn-icon" onClick={() => setLegendOpen(false)} aria-label="Fermer">
							<Icon name="close" size={12} />
						</button>
					</div>
					<div className="legend-row"><span>Prêt / Conforme</span><span className="state-badge ok">Conforme</span></div>
					<div className="legend-row"><span>Chargement / Actualisation</span><span className="state-badge active">Chargement</span></div>
					<div className="legend-row"><span>Inconcluant / Avertissement</span><span className="state-badge warn">Inconcluant</span></div>
					<div className="legend-row"><span>Échec / Bloquant / Cycle</span><span className="state-badge error">Non conforme</span></div>
					<div className="legend-row"><span>Accent / Appels</span><span className="mono" style={{ color: "#2563EB" }}>#2563EB</span></div>
					<div className="legend-row"><span>Données / Conforme</span><span className="mono" style={{ color: "#15803D" }}>#15803D</span></div>
					<div className="legend-row"><span>Erreur / Cycle</span><span className="mono" style={{ color: "#B42318" }}>#B42318</span></div>
				</dialog>
			)}
		</div>
	);
}
