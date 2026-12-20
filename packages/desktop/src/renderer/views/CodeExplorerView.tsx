import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { normalizeRelativePath, parseUsageLine } from "../../shared/codeSearch";
import { langById } from "../../shared/languages";
import type {
	ActiveWorkspaceSnapshot,
	RulesCheckResponse,
	SourceFilePayload,
	SourceTarget,
	SymbolDetailPayload,
	SymbolRecord,
	SyntaxTreePayload,
	WorkspaceFileEntry,
} from "../../shared/protocol";
import type { RuleOverlayData } from "../../shared/ruleReport";
import {
	ancestorDirKeys,
	buildSourceTree,
	collectAllDirKeys,
	highlightPathMatches,
	languageCountsFromFiles,
	type SourceTreeNode,
} from "../../shared/sourceTree";
import { formatCount, formatInt } from "../../shared/status";
import { isTypeSymbolKind, usageActionFr, usageBuckets } from "../../shared/usageModel";
import { CodeView } from "../components/CodeView";
import { CustomSelect, SearchInput, StateBadge } from "../components/Primitives";
import { WorkbenchSplit, usePersistedPane } from "../components/SplitLayout";
import { Icon } from "../icons";

interface HistoryEntry {
	file: string;
	line?: number;
	endLine?: number;
	symbolUri?: string;
}

type InspectorTab = "outline" | "problems" | "symbol";

function renderHighlighted(text: string, query: string) {
	const parts = highlightPathMatches(text, query);
	return parts.map((p, idx) =>
		p.hit ? (
			<mark key={idx} className="tree-hit">
				{p.text}
			</mark>
		) : (
			<span key={idx}>{p.text}</span>
		),
	);
}

function langLabel(lang: string): string {
	return langById(lang)?.label ?? (lang === "shellscript" ? "Shell" : lang === "text" ? "Texte" : lang.toUpperCase());
}

function langShortTag(lang: string): string {
	const def = langById(lang);
	return (def?.cliTag ?? lang.slice(0, 3)).toUpperCase();
}

export function CodeExplorerView({
	active,
	overlay,
	checkResult,
	checking,
	sourceTarget,
	workspaceFiles,
	workspaceFilesLoading,
	onRefreshFiles,
	onRunCheck,
	onOpenSymbol,
}: {
	active: ActiveWorkspaceSnapshot;
	overlay: RuleOverlayData;
	checkResult: RulesCheckResponse | null;
	checking: boolean;
	sourceTarget: SourceTarget | null;
	workspaceFiles?: WorkspaceFileEntry[];
	workspaceFilesLoading?: boolean;
	onRefreshFiles?: () => void;
	onRunCheck: () => void;
	onOpenSymbol: (uri: string) => void;
}) {
	const [localFiles, setLocalFiles] = useState<WorkspaceFileEntry[]>([]);
	const [localFilesLoading, setLocalFilesLoading] = useState(false);
	const files = workspaceFiles ?? localFiles;
	const filesLoading = workspaceFilesLoading ?? localFilesLoading;
	const [fileQuery, setFileQuery] = useState("");
	const [violationsOnly, setViolationsOnly] = useState(false);
	const [languageFilter, setLanguageFilter] = useState("all");
	const [openDirs, setOpenDirs] = useState<Record<string, boolean>>({});
	const [initializedRoot, setInitializedRoot] = useState<string | null>(null);

	const [openTabs, setOpenTabs] = useState<string[]>([]);
	const [activeFile, setActiveFile] = useState<string | null>(null);
	const [payloadCache, setPayloadCache] = useState<Record<string, SourceFilePayload>>({});
	const [loadingFile, setLoadingFile] = useState<string | null>(null);
	const [fileError, setFileError] = useState<string | null>(null);

	const [navHistory, setNavHistory] = useState<{ entries: HistoryEntry[]; index: number }>({
		entries: [],
		index: -1,
	});

	const [selectedLine, setSelectedLine] = useState<number | null>(null);
	const [activeRange, setActiveRange] = useState<[number, number] | null>(null);
	const [targetLine, setTargetLine] = useState<number | null>(null);
	const [targetNonce, setTargetNonce] = useState(0);
	const [searchSignal, setSearchSignal] = useState(0);

	const [rightPrefs, setRightPrefs] = usePersistedPane("code-explorer-right", { collapsed: false });
	const rightOpen = !rightPrefs.collapsed;
	const setRightOpen = useCallback(
		(next: boolean | ((prev: boolean) => boolean)) => {
			setRightPrefs((prev) => {
				const curOpen = !prev.collapsed;
				const nextOpen = typeof next === "function" ? next(curOpen) : next;
				return { collapsed: !nextOpen };
			});
		},
		[setRightPrefs],
	);
	const [inspectorTab, setInspectorTab] = useState<InspectorTab>("outline");
	const [outlineFilter, setOutlineFilter] = useState("");
	const [selectedSymbolUri, setSelectedSymbolUri] = useState<string | null>(null);
	const [symbolDetail, setSymbolDetail] = useState<SymbolDetailPayload | null>(null);
	const [symbolAst, setSymbolAst] = useState<SyntaxTreePayload | null>(null);

	const lastTargetNonceRef = useRef<number>(-1);
	const activeRootRef = useRef<string | null>(active.root);

	// Reset explorer state cleanly when workspace changes.
	useEffect(() => {
		if (activeRootRef.current !== active.root) {
			activeRootRef.current = active.root;
			setLocalFiles([]);
			setOpenTabs([]);
			setActiveFile(null);
			setPayloadCache({});
			setFileError(null);
			setNavHistory({ entries: [], index: -1 });
			setSelectedLine(null);
			setActiveRange(null);
			setTargetLine(null);
			setSelectedSymbolUri(null);
			setSymbolDetail(null);
			setSymbolAst(null);
			setInitializedRoot(null);
		}
	}, [active.root]);

	const refreshFiles = useCallback(async () => {
		if (onRefreshFiles) {
			onRefreshFiles();
			return;
		}
		if (!active.root) {
			setLocalFiles([]);
			return;
		}
		setLocalFilesLoading(true);
		try {
			const list = await window.codeMoniker.listWorkspaceFiles();
			setLocalFiles(list);
		} finally {
			setLocalFilesLoading(false);
		}
	}, [active.root, onRefreshFiles]);

	useEffect(() => {
		if (workspaceFiles) return;
		void refreshFiles();
	}, [active.root, active.generation, overlay, refreshFiles, workspaceFiles]);

	// Overlay fresh diagnostics onto already-cached file payloads when rules.check completes.
	useEffect(() => {
		if (!activeFile || !active.root) return;
		if (!checkResult) return;
		void window.codeMoniker
			.readSourceFile({ file: activeFile })
			.then((data) => {
				setPayloadCache((prev) => ({ ...prev, [data.file]: data }));
			})
			.catch(() => {});
	}, [active.root, activeFile, checkResult]);

	const loadFile = useCallback(
		async (
			rawFile: string,
			opts: { line?: number; endLine?: number; symbolUri?: string; pushHistory?: boolean; reveal?: boolean } = {},
		) => {
			const relFile = normalizeRelativePath(rawFile, active.root);
			if (!relFile) return;

			setOpenTabs((prev) => (prev.includes(relFile) ? prev : [...prev, relFile]));
			setActiveFile(relFile);
			setFileError(null);

			if (opts.line) {
				setTargetLine(opts.line);
				setSelectedLine(opts.line);
				setActiveRange([opts.line, opts.endLine ?? opts.line]);
				setTargetNonce((n) => n + 1);
			} else {
				setTargetLine(null);
				setSelectedLine(null);
				setActiveRange(null);
			}

			if (opts.symbolUri) {
				setSelectedSymbolUri(opts.symbolUri);
				setInspectorTab("symbol");
				setRightOpen(true);
			}

			if (opts.pushHistory !== false) {
				setNavHistory((prev) => {
					const trimmed = prev.entries.slice(0, prev.index + 1);
					const nextEntry: HistoryEntry = {
						file: relFile,
						line: opts.line,
						endLine: opts.endLine,
						symbolUri: opts.symbolUri,
					};
					const last = trimmed[trimmed.length - 1];
					if (last && last.file === nextEntry.file && last.line === nextEntry.line) {
						return { entries: trimmed, index: trimmed.length - 1 };
					}
					const entries = [...trimmed, nextEntry].slice(-60);
					return { entries, index: entries.length - 1 };
				});
			}

			setLoadingFile(relFile);
			try {
				const data = await window.codeMoniker.readSourceFile({ file: relFile, targetLine: opts.line });
				setPayloadCache((prev) => ({ ...prev, [data.file]: data }));
				if (data.file !== relFile) {
					setActiveFile(data.file);
					setOpenTabs((prev) => prev.map((t) => (t === relFile ? data.file : t)));
				}
			} catch (error) {
				setFileError((error as Error).message);
			} finally {
				setLoadingFile((cur) => (cur === relFile ? null : cur));
			}
		},
		[active.root],
	);

	// React to cross-view sourceTarget jumps.
	useEffect(() => {
		if (!sourceTarget || sourceTarget.nonce === lastTargetNonceRef.current) return;
		lastTargetNonceRef.current = sourceTarget.nonce;
		void loadFile(sourceTarget.file, {
			line: sourceTarget.line,
			endLine: sourceTarget.endLine,
			symbolUri: sourceTarget.symbolUri,
			pushHistory: true,
			reveal: true,
		});
	}, [loadFile, sourceTarget]);

	// Keep symbol detail & AST synced with selectedSymbolUri.
	useEffect(() => {
		if (!selectedSymbolUri) {
			setSymbolDetail(null);
			setSymbolAst(null);
			return;
		}
		let cancelled = false;
		void window.codeMoniker.symbolDetail(selectedSymbolUri, 6).then((d) => {
			if (!cancelled) setSymbolDetail(d);
		});
		void window.codeMoniker.syntaxTree(selectedSymbolUri, 6, 120).then((a) => {
			if (!cancelled) setSymbolAst(a);
		});
		return () => {
			cancelled = true;
		};
	}, [selectedSymbolUri]);

	const langOptions = useMemo(() => {
		const counts = languageCountsFromFiles(files);
		return [
			{ value: "all", label: "Tous langages", meta: formatInt(files.length) },
			...counts.map((c) => ({
				value: c.language,
				label: langLabel(c.language),
				meta: formatInt(c.count),
			})),
		];
	}, [files]);

	const treeNodes = useMemo(
		() =>
			buildSourceTree(files, {
				query: fileQuery,
				violationsOnly,
				language: languageFilter,
				compact: true,
			}),
		[fileQuery, files, languageFilter, violationsOnly],
	);

	// Expand top-level dirs once when a workspace loads.
	useEffect(() => {
		if (!active.root || treeNodes.length === 0 || initializedRoot === active.root) return;
		const next: Record<string, boolean> = {};
		for (const node of treeNodes) {
			if (node.kind === "dir") next[node.key] = true;
		}
		setOpenDirs(next);
		setInitializedRoot(active.root);
	}, [active.root, initializedRoot, treeNodes]);

	// Reveal active file whenever it changes via external jump.
	useEffect(() => {
		if (!activeFile || treeNodes.length === 0) return;
		const keys = ancestorDirKeys(treeNodes, activeFile);
		if (keys.length === 0) return;
		setOpenDirs((prev) => {
			let changed = false;
			const next = { ...prev };
			for (const k of keys) {
				if (!next[k]) {
					next[k] = true;
					changed = true;
				}
			}
			return changed ? next : prev;
		});
	}, [activeFile, treeNodes]);

	const forceExpand = Boolean(fileQuery.trim() || violationsOnly || languageFilter !== "all");
	const activePayload = activeFile ? payloadCache[activeFile] ?? null : null;

	// Global Cmd/Ctrl+F inside Code & Sources focuses CodeView search bar.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f" && activePayload) {
				const tag = (event.target as HTMLElement | null)?.tagName;
				if (tag === "INPUT" && (event.target as HTMLInputElement).getAttribute("aria-label") === "Filtrer les fichiers") {
					return;
				}
				event.preventDefault();
				setSearchSignal((n) => n + 1);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [activePayload]);

	const handleCloseTab = (filePath: string) => {
		setOpenTabs((prev) => {
			const next = prev.filter((p) => p !== filePath);
			if (activeFile === filePath) {
				const idx = prev.indexOf(filePath);
				const fallback = next[Math.min(idx, next.length - 1)] ?? null;
				setActiveFile(fallback);
				setFileError(null);
			}
			return next;
		});
	};

	const navigateHistory = (delta: -1 | 1) => {
		const nextIdx = navHistory.index + delta;
		if (nextIdx < 0 || nextIdx >= navHistory.entries.length) return;
		const entry = navHistory.entries[nextIdx];
		setNavHistory((prev) => ({ ...prev, index: nextIdx }));
		void loadFile(entry.file, {
			line: entry.line,
			endLine: entry.endLine,
			symbolUri: entry.symbolUri,
			pushHistory: false,
		});
	};

	const handleRevealActive = () => {
		if (!activeFile) return;
		const keys = ancestorDirKeys(treeNodes, activeFile);
		setOpenDirs((prev) => {
			const next = { ...prev };
			for (const k of keys) next[k] = true;
			return next;
		});
	};

	const handleCollapseAll = () => {
		setOpenDirs({});
	};

	const handleBreadcrumbClick = (dirPath: string) => {
		const all = collectAllDirKeys(treeNodes);
		setFileQuery(`${dirPath}/`);
		const next: Record<string, boolean> = {};
		for (const k of all) next[k] = true;
		setOpenDirs(next);
	};

	const handleSelectSymbol = (sym: SymbolRecord) => {
		setSelectedSymbolUri(sym.uri);
		setInspectorTab("symbol");
		setRightOpen(true);
		if (sym.line_range) {
			setTargetLine(sym.line_range[0]);
			setSelectedLine(sym.line_range[0]);
			setActiveRange([sym.line_range[0], sym.line_range[1]]);
			setTargetNonce((n) => n + 1);
		}
	};

	const filteredSymbols = useMemo(() => {
		const list = activePayload?.symbols ?? [];
		const q = outlineFilter.trim().toLowerCase();
		if (!q) return list;
		return list.filter(
			(s) => s.name.toLowerCase().includes(q) || s.kind.toLowerCase().includes(q),
		);
	}, [activePayload?.symbols, outlineFilter]);

	const fileViolations = activePayload?.violations ?? [];
	const usageList = useMemo(
		() => (symbolDetail ? usageBuckets(symbolDetail.usages, isTypeSymbolKind(symbolDetail.symbol.kind)) : []),
		[symbolDetail],
	);

	const totalOverlayViolations = useMemo(
		() => files.filter((f) => f.errors > 0 || f.warnings > 0).length,
		[files],
	);

	const renderTree = (nodes: readonly SourceTreeNode[], depth: number) =>
		nodes.map((node) => {
			if (node.kind === "dir") {
				const isOpen = forceExpand || Boolean(openDirs[node.key]);
				return (
					<div key={node.key}>
						<button
							type="button"
							className="src-tree-row dir"
							style={{ paddingLeft: 6 + depth * 12 }}
							onClick={() => setOpenDirs((prev) => ({ ...prev, [node.key]: !prev[node.key] }))}
							title={node.path}
						>
							<Icon name={isOpen ? "chevron-down" : "chevron-right"} size={11} />
							<Icon name="folder" size={12} className="src-tree-ico" />
							<span className="src-tree-label mono">
								{renderHighlighted(node.name, fileQuery)}
							</span>
							<span className="src-tree-badges">
								{node.errors > 0 && <span className="mini-count error mono">{formatInt(node.errors)}</span>}
								{node.warnings > 0 && <span className="mini-count warn mono">{formatInt(node.warnings)}</span>}
							</span>
						</button>
						{isOpen && renderTree(node.children, depth + 1)}
					</div>
				);
			}
			const isActive = activeFile === node.path;
			return (
				<button
					key={node.key}
					type="button"
					className={isActive ? "src-tree-row file active" : "src-tree-row file"}
					style={{ paddingLeft: 18 + depth * 12 }}
					onClick={() => void loadFile(node.path)}
					title={node.path}
				>
					<span className="src-lang-tag mono">{langShortTag(node.language)}</span>
					<span className="src-tree-label mono">
						{renderHighlighted(node.name, fileQuery)}
					</span>
					<span className="src-tree-badges">
						{node.errors > 0 && <span className="mini-count error mono">{formatInt(node.errors)}</span>}
						{node.warnings > 0 && <span className="mini-count warn mono">{formatInt(node.warnings)}</span>}
					</span>
				</button>
			);
		});

	return (
		<div className="view-container">
			<div className="view-header">
				<h1 className="view-title">
					<Icon name="code" size={15} />
					<span>Code &amp; Sources</span>
					<StateBadge state={active.state} />
					<span className="telemetry-item">{formatCount(files.length, "fichier")}</span>
					{activePayload && (
						<span className="telemetry-item mono">
							{formatCount(activePayload.symbols.length, "symbole")}
						</span>
					)}
				</h1>
				<div className="toolbar-group">
					{!checkResult && (
						<button type="button" className="btn" disabled={!active.root || checking} onClick={onRunCheck}>
							<Icon name="rules" size={12} />
							<span>{checking ? "Vérification…" : "Exécuter rules.check"}</span>
						</button>
					)}
					<button
						type="button"
						className={rightOpen ? "btn btn-chip active" : "btn btn-chip"}
						onClick={() => setRightOpen((v) => !v)}
					>
						<Icon name="panel-right" size={12} />
						<span>Plan &amp; Inspecteur</span>
					</button>
				</div>
			</div>

			<WorkbenchSplit
				storageKey="code-explorer"
				ariaLabel="Explorateur de sources"
				left={{
					id: "code-explorer-files",
					label: "Explorateur de fichiers",
					defaultWidth: 284,
					minWidth: 220,
					maxWidth: 480,
					expandLabel: "Déplier l'explorateur de fichiers",
					className: "src-explorer",
					content: (
						<aside className="split-pane src-explorer" style={{ flex: 1 }}>
							<div className="pane-header">
								<span>Explorateur ({formatInt(files.length)})</span>
								<div className="toolbar-group" style={{ gap: 2 }}>
									<button
										type="button"
										className="btn btn-ghost btn-icon code-tiny-btn"
										title="Révéler le fichier actif"
										aria-label="Révéler le fichier actif"
										disabled={!activeFile}
										onClick={handleRevealActive}
									>
										<Icon name="locate" size={12} />
									</button>
									<button
										type="button"
										className="btn btn-ghost btn-icon code-tiny-btn"
										title="Tout replier"
										aria-label="Tout replier"
										onClick={handleCollapseAll}
									>
										<Icon name="collapse-all" size={12} />
									</button>
									<button
										type="button"
										className="btn btn-ghost btn-icon code-tiny-btn"
										title="Actualiser la liste des fichiers"
										aria-label="Actualiser la liste des fichiers"
										onClick={() => void refreshFiles()}
									>
										<Icon name="refresh" size={12} />
									</button>
								</div>
							</div>
							<div className="src-explorer-controls">
								<SearchInput
									value={fileQuery}
									onChange={setFileQuery}
									placeholder="Filtrer les fichiers…"
									ariaLabel="Filtrer les fichiers"
									width={220}
								/>
								<div className="src-filter-row">
									<button
										type="button"
										className={!violationsOnly ? "btn btn-chip active" : "btn btn-chip"}
										onClick={() => setViolationsOnly(false)}
									>
										Tous
									</button>
									<button
										type="button"
										className={violationsOnly ? "btn btn-chip active" : "btn btn-chip"}
										onClick={() => setViolationsOnly(true)}
									>
										Violations ({formatInt(totalOverlayViolations)})
									</button>
									<CustomSelect
										ariaLabel="Filtrer par langage"
										value={languageFilter}
										onChange={setLanguageFilter}
										minWidth={102}
										options={langOptions}
									/>
								</div>
							</div>
							<div className="pane-scroll src-tree-scroll">
								{!active.root ? (
									<div className="muted src-empty-hint">Ouvrez un dépôt pour parcourir les sources.</div>
								) : filesLoading && files.length === 0 ? (
									<div className="muted src-empty-hint">Analyse de l'arborescence…</div>
								) : treeNodes.length === 0 ? (
									<div className="muted src-empty-hint">Aucun fichier ne correspond aux filtres.</div>
								) : (
									renderTree(treeNodes, 0)
								)}
							</div>
						</aside>
					),
				}}
				center={
					<section className="split-pane src-center" style={{ flex: 1 }}>
						<div className="src-tabbar">
							<div className="src-history-btns">
								<button
									type="button"
									className="btn btn-ghost btn-icon code-tiny-btn"
									title="Navigation arrière"
									aria-label="Navigation arrière"
									disabled={navHistory.index <= 0}
									onClick={() => navigateHistory(-1)}
								>
									<Icon name="arrow-left" size={12} />
								</button>
								<button
									type="button"
									className="btn btn-ghost btn-icon code-tiny-btn"
									title="Navigation avant"
									aria-label="Navigation avant"
									disabled={navHistory.index < 0 || navHistory.index >= navHistory.entries.length - 1}
									onClick={() => navigateHistory(1)}
								>
									<Icon name="arrow-right" size={12} />
								</button>
							</div>
							<div className="src-tabs-scroll" role="tablist" aria-label="Fichiers ouverts">
								{openTabs.map((tabPath) => {
									const name = tabPath.split("/").pop() ?? tabPath;
									const ov = overlay.violationsByFile[tabPath];
									const isActive = activeFile === tabPath;
									return (
										<div key={tabPath} className={isActive ? "src-tab active" : "src-tab"} title={tabPath}>
											<button
												type="button"
												role="tab"
												aria-selected={isActive}
												className="src-tab-btn mono"
												onClick={() => void loadFile(tabPath)}
											>
												<Icon name="file" size={11} />
												<span>{name}</span>
												{ov && ov.errors > 0 && (
													<span className="mini-count error mono">{formatInt(ov.errors)}</span>
												)}
												{ov && ov.errors === 0 && ov.warnings > 0 && (
													<span className="mini-count warn mono">{formatInt(ov.warnings)}</span>
												)}
											</button>
											<button
												type="button"
												className="src-tab-close"
												aria-label={`Fermer ${name}`}
												onClick={() => handleCloseTab(tabPath)}
											>
												<Icon name="close" size={10} />
											</button>
										</div>
									);
								})}
							</div>
						</div>

						{fileError && (
							<div className="banner error" role="alert">
								<Icon name="error" size={14} />
								<span>{fileError}</span>
							</div>
						)}

						<div className="src-editor-host">
							{!activeFile ? (
								<div className="empty-state">
									<Icon name="code" size={30} />
									<strong>Aucun fichier ouvert</strong>
									<span>
										Sélectionnez un fichier dans l'explorateur à gauche ou sautez depuis Carte Urbaine,
										Règles &amp; Presets, Symboles ou Impact Git.
									</span>
									<span className="muted mono">Cmd/Ctrl+F : rechercher · Cmd/Ctrl+K : palette</span>
								</div>
							) : loadingFile === activeFile && !activePayload ? (
								<div className="empty-state">
									<Icon name="refresh" size={24} />
									<strong>Chargement de {activeFile}…</strong>
								</div>
							) : activePayload ? (
								<CodeView
									file={activePayload.file}
									language={activePayload.language}
									lines={activePayload.lines}
									totalLines={activePayload.totalLines}
									byteSize={activePayload.byteSize}
									truncated={activePayload.truncated}
									mode="full"
									activeRange={activeRange}
									targetLine={targetLine}
									targetNonce={targetNonce}
									selectedLine={selectedLine}
									onSelectLine={setSelectedLine}
									violations={activePayload.violations}
									symbols={activePayload.symbols}
									onSelectSymbol={handleSelectSymbol}
									onBreadcrumbClick={handleBreadcrumbClick}
									searchSignal={searchSignal}
								/>
							) : null}
						</div>
					</section>
				}
				right={{
					id: "code-explorer-inspector",
					label: "Plan & Inspecteur",
					defaultWidth: 320,
					minWidth: 230,
					maxWidth: 560,
					collapsed: !rightOpen,
					onCollapsedChange: (collapsed) => setRightOpen(!collapsed),
					expandLabel: "Déplier le plan et l'inspecteur",
					className: "src-inspector",
					content: (
						<aside className="split-pane src-inspector" style={{ flex: 1 }}>
							<div className="subtabs">
								<button
									type="button"
									className={inspectorTab === "outline" ? "subtab active" : "subtab"}
									onClick={() => setInspectorTab("outline")}
								>
									Plan ({formatInt(activePayload?.symbols.length ?? 0)})
								</button>
								<button
									type="button"
									className={inspectorTab === "problems" ? "subtab active" : "subtab"}
									onClick={() => setInspectorTab("problems")}
								>
									Problèmes ({formatInt(fileViolations.length)})
								</button>
								<button
									type="button"
									className={inspectorTab === "symbol" ? "subtab active" : "subtab"}
									onClick={() => setInspectorTab("symbol")}
								>
									Symbole
								</button>
							</div>

							{inspectorTab === "outline" && (
								<div className="src-inspector-body">
									<div className="src-inspector-filter">
										<SearchInput
											value={outlineFilter}
											onChange={setOutlineFilter}
											placeholder="Filtrer les symboles…"
											ariaLabel="Filtrer le plan"
											width={260}
										/>
									</div>
									<div className="pane-scroll src-list-scroll">
										{!activePayload ? (
											<div className="muted src-empty-hint">Ouvrez un fichier pour afficher son plan.</div>
										) : filteredSymbols.length === 0 ? (
											<div className="muted src-empty-hint">Aucun symbole indexé pour ce fichier.</div>
										) : (
											filteredSymbols.map((sym) => {
												const start = sym.line_range?.[0];
												const end = sym.line_range?.[1];
												const containsLine = Boolean(
													selectedLine && start && end && selectedLine >= start && selectedLine <= end,
												);
												const isSelected = selectedSymbolUri === sym.uri || containsLine;
												return (
													<button
														key={`${sym.uri}:${start ?? 0}`}
														type="button"
														className={isSelected ? "src-outline-row active" : "src-outline-row"}
														onClick={() => handleSelectSymbol(sym)}
														title={sym.signature ?? sym.uri}
													>
														<span className="src-kind-pill mono">{sym.kind}</span>
														<span className="src-outline-name mono">{sym.name}</span>
														{start !== undefined && (
															<span className="muted mono src-outline-line">L{start}</span>
														)}
													</button>
												);
											})
										)}
									</div>
								</div>
							)}

							{inspectorTab === "problems" && (
								<div className="pane-scroll section-stack">
									{!checkResult ? (
										<div className="panel-card section-stack">
											<span className="muted">
												Aucune vérification <code className="mono">rules.check</code> exécutée pour cette session.
											</span>
											<button type="button" className="btn btn-primary" disabled={!active.root || checking} onClick={onRunCheck}>
												<Icon name="play" size={12} />
												<span>Exécuter rules.check</span>
											</button>
										</div>
									) : fileViolations.length === 0 ? (
										<div className="panel-card muted">Aucune violation détectée dans ce fichier.</div>
									) : (
										fileViolations.map((v, idx) => {
											const isWarn = v.severity === "warn";
											return (
												<button
													key={`${v.rule}:${v.line ?? idx}:${idx}`}
													type="button"
													className="src-problem-card"
													onClick={() => {
														if (v.line) {
															setTargetLine(v.line);
															setSelectedLine(v.line);
															setActiveRange([v.line, v.line]);
															setTargetNonce((n) => n + 1);
														}
													}}
												>
													<div className="src-problem-head">
														<span className={isWarn ? "state-badge warn" : "state-badge error"}>
															{isWarn ? "avert." : "erreur"}
														</span>
														<span className="mono src-problem-rule">{v.rule}</span>
														{v.line && <span className="muted mono">L{v.line}</span>}
													</div>
													<div className="src-problem-msg">{v.message}</div>
												</button>
											);
										})
									)}
								</div>
							)}

							{inspectorTab === "symbol" && (
								<div className="pane-scroll section-stack">
									{!symbolDetail ? (
										<div className="muted src-empty-hint">
											Cliquez un symbole dans le plan ou un marqueur de gouttière pour inspecter ses usages et son AST.
										</div>
									) : (
										<>
											<div className="panel-card section-stack" style={{ gap: 6 }}>
												<div className="src-sym-title mono">{symbolDetail.symbol.name}</div>
												<div className="muted mono src-sym-meta">
													{symbolDetail.symbol.kind} · {symbolDetail.symbol.language}
													{symbolDetail.symbol.line_range
														? ` · L${symbolDetail.symbol.line_range[0]}–${symbolDetail.symbol.line_range[1]}`
														: ""}
												</div>
												<div className="mono src-sym-uri" title={symbolDetail.symbol.uri}>
													{symbolDetail.symbol.uri}
												</div>
												<button
													type="button"
													className="btn btn-primary"
													onClick={() => onOpenSymbol(symbolDetail.symbol.uri)}
												>
													<Icon name="graph" size={12} />
													<span>Ouvrir dans Graphe 2D</span>
												</button>
											</div>

											<div className="panel-card section-stack" style={{ gap: 6 }}>
												<strong>Usages ({formatInt(symbolDetail.usages.length)})</strong>
												{usageList.map((bucket) =>
													bucket.rows.length === 0 ? null : (
														<div key={bucket.kind} className="src-usage-group">
															<div className="src-usage-label">
																{bucket.label} ({formatInt(bucket.rows.length)})
															</div>
															{bucket.rows.slice(0, 40).map((u, idx) => {
																const uFile = normalizeRelativePath(u.file, active.root);
																const uLine = parseUsageLine(u);
																return (
																	<button
																		key={`${uFile}:${uLine ?? idx}:${idx}`}
																		type="button"
																		className="usage-link-btn mono"
																		onClick={() =>
																			void loadFile(uFile, {
																				line: uLine,
																				pushHistory: true,
																				reveal: true,
																			})
																		}
																	>
																		<span className="usage-link-verb">{usageActionFr(u.kind)}</span>
																		<span className="usage-link-path">
																			{uFile}
																			{uLine ? `:${uLine}` : ""}
																		</span>
																	</button>
																);
															})}
														</div>
													),
												)}
												{symbolDetail.usages.length === 0 && (
													<div className="muted">Aucune référence enregistrée.</div>
												)}
											</div>

											{symbolDetail.applicableRules.length > 0 && (
												<div className="panel-card section-stack" style={{ gap: 6 }}>
													<strong>Règles applicables ({formatInt(symbolDetail.applicableRules.length)})</strong>
													{symbolDetail.applicableRules.map((rule) => (
														<div key={rule.id} className="src-rule-row">
															<div className="src-problem-head">
																<span className={rule.severity === "error" ? "state-badge error" : "state-badge warn"}>
																	{rule.severity === "error" ? "erreur" : "avert."}
																</span>
																<span className="mono src-problem-rule">{rule.id}</span>
															</div>
															{rule.message && <div className="muted">{rule.message}</div>}
														</div>
													))}
												</div>
											)}

											{symbolAst && (
												<div className="panel-card section-stack" style={{ gap: 6 }}>
													<strong>
														AST ({symbolAst.language} · {formatCount(symbolAst.nodeCount, "nœud")})
													</strong>
													<pre className="ast-pre">{symbolAst.treeText}</pre>
												</div>
											)}
										</>
									)}
								</div>
							)}
						</aside>
					),
				}}
			/>
		</div>
	);
}
