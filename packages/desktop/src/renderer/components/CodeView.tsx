import {
	Fragment,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type KeyboardEvent as ReactKeyboardEvent,
	type UIEvent,
} from "react";
import {
	findMatchesInLines,
	formatByteSize,
	groupMatchesByLine,
	pathBreadcrumbs,
	sliceTokenRanges,
} from "../../shared/codeSearch";
import { langById } from "../../shared/languages";
import type { HighlightedLine, SymbolRecord } from "../../shared/protocol";
import type { MinimalViolation } from "../../shared/ruleReport";
import { formatCount, formatInt } from "../../shared/status";
import { Icon } from "../icons";

const VIRTUALIZE_THRESHOLD = 350;
const ROW_HEIGHT = 20;
const DIAG_ROW_ESTIMATE = 36;
const OVERSCAN = 32;

function languageDisplayLabel(lang: string): string {
	const def = langById(lang);
	if (def) return def.label;
	if (lang === "shellscript") return "Shell";
	if (lang === "text") return "Texte";
	return lang.toUpperCase();
}

function witnessSummary(v: MinimalViolation): string | null {
	const nodes = v.witness?.nodes;
	if (nodes && nodes.length > 0) return nodes.join(" → ");
	const edges = v.witness?.edges;
	if (edges && edges.length > 0) {
		return edges
			.map((e) => `${e.source ?? e.from ?? "?"} → ${e.target ?? e.to ?? "?"}`)
			.join(" · ");
	}
	return null;
}

export interface CodeViewProps {
	file: string;
	language: string;
	lines: readonly HighlightedLine[];
	totalLines?: number;
	byteSize?: number;
	truncated?: boolean;
	mode?: "full" | "snippet";
	activeRange?: [number, number] | null;
	targetLine?: number | null;
	targetNonce?: number;
	selectedLine?: number | null;
	onSelectLine?: (line: number) => void;
	violations?: readonly MinimalViolation[];
	violationLines?: ReadonlySet<number>;
	symbols?: readonly SymbolRecord[];
	onSelectSymbol?: (symbol: SymbolRecord) => void;
	onOpenFull?: (file: string, line?: number) => void;
	onExpandSnippet?: () => void;
	canExpandSnippet?: boolean;
	onBreadcrumbClick?: (dirPath: string) => void;
	showHeader?: boolean;
	showDiagnosticsDefault?: boolean;
	searchSignal?: number;
	className?: string;
}

export function CodeView({
	file,
	language,
	lines,
	totalLines,
	byteSize,
	truncated,
	mode = "full",
	activeRange,
	targetLine,
	targetNonce,
	selectedLine,
	onSelectLine,
	violations,
	violationLines,
	symbols,
	onSelectSymbol,
	onOpenFull,
	onExpandSnippet,
	canExpandSnippet,
	onBreadcrumbClick,
	showHeader = true,
	showDiagnosticsDefault = true,
	searchSignal,
	className,
}: CodeViewProps) {
	const scrollerRef = useRef<HTMLDivElement | null>(null);
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const [wrapLines, setWrapLines] = useState(false);
	const [showDiagnostics, setShowDiagnostics] = useState(showDiagnosticsDefault);
	const [searchOpen, setSearchOpen] = useState(false);
	const [searchQuery, setSearchQuery] = useState("");
	const [caseSensitive, setCaseSensitive] = useState(false);
	const [activeMatchIdx, setActiveMatchIdx] = useState(0);
	const [copiedKind, setCopiedKind] = useState<"path" | "code" | null>(null);
	const [scrollTop, setScrollTop] = useState(0);
	const [viewportHeight, setViewportHeight] = useState(640);

	// Reset ephemeral feedback when switching files.
	useEffect(() => {
		setCopiedKind(null);
		setActiveMatchIdx(0);
	}, [file]);

	// External Cmd/Ctrl+F trigger from parent view.
	useEffect(() => {
		if (!searchSignal) return;
		setSearchOpen(true);
		requestAnimationFrame(() => searchInputRef.current?.focus());
	}, [searchSignal]);

	// Observe viewport height for accurate virtualization.
	useEffect(() => {
		const el = scrollerRef.current;
		if (!el) return;
		const update = () => setViewportHeight(el.clientHeight || 640);
		update();
		const observer = new ResizeObserver(update);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	const breadcrumbs = useMemo(() => pathBreadcrumbs(file), [file]);
	const shownCrumbs = useMemo(() => {
		if (breadcrumbs.length <= 3) return breadcrumbs;
		return [{ label: "…", path: "" }, ...breadcrumbs.slice(-2)];
	}, [breadcrumbs]);

	const violationsByLine = useMemo(() => {
		const map = new Map<number, MinimalViolation[]>();
		for (const v of violations ?? []) {
			if (!v.line || v.line <= 0) continue;
			const bucket = map.get(v.line);
			if (bucket) bucket.push(v);
			else map.set(v.line, [v]);
		}
		return map;
	}, [violations]);

	const severityByLine = useMemo(() => {
		const map = new Map<number, "error" | "warn">();
		for (const lineNo of violationLines ?? []) {
			map.set(lineNo, "error");
		}
		for (const [lineNo, list] of violationsByLine.entries()) {
			const hasError = list.some((v) => v.severity !== "warn");
			map.set(lineNo, hasError ? "error" : "warn");
		}
		return map;
	}, [violationLines, violationsByLine]);

	const sortedViolationLines = useMemo(
		() => [...severityByLine.keys()].toSorted((a, b) => a - b),
		[severityByLine],
	);

	const errorCount = useMemo(
		() => (violations ?? []).filter((v) => v.severity !== "warn").length,
		[violations],
	);
	const warnCount = useMemo(
		() => (violations ?? []).filter((v) => v.severity === "warn").length,
		[violations],
	);

	const symbolByStartLine = useMemo(() => {
		const map = new Map<number, SymbolRecord>();
		for (const sym of symbols ?? []) {
			const start = sym.line_range?.[0];
			if (start && start > 0 && !map.has(start)) {
				map.set(start, sym);
			}
		}
		return map;
	}, [symbols]);

	const searchMatches = useMemo(
		() => (searchOpen && searchQuery ? findMatchesInLines(lines, searchQuery, { caseSensitive }) : []),
		[caseSensitive, lines, searchOpen, searchQuery],
	);

	const matchesByLine = useMemo(() => groupMatchesByLine(searchMatches), [searchMatches]);

	const clampedActiveMatchIdx =
		searchMatches.length === 0 ? 0 : ((activeMatchIdx % searchMatches.length) + searchMatches.length) % searchMatches.length;

	const useVirtualization = lines.length > VIRTUALIZE_THRESHOLD && !wrapLines;

	const layoutOffsets = useMemo(() => {
		const offsets: number[] = [];
		let acc = 0;
		for (const line of lines) {
			offsets.push(acc);
			const diagCount = showDiagnostics ? (violationsByLine.get(line.number)?.length ?? 0) : 0;
			acc += ROW_HEIGHT + diagCount * DIAG_ROW_ESTIMATE;
		}
		return { offsets, totalHeight: acc };
	}, [lines, showDiagnostics, violationsByLine]);

	const lineIndexByNumber = useMemo(() => {
		const map = new Map<number, number>();
		lines.forEach((l, idx) => map.set(l.number, idx));
		return map;
	}, [lines]);

	const scrollToLine = useCallback(
		(lineNumber: number) => {
			const scroller = scrollerRef.current;
			if (!scroller) return;
			const idx = lineIndexByNumber.get(lineNumber);
			if (idx === undefined) return;
			const approxTop = layoutOffsets.offsets[idx] ?? 0;
			const desired = Math.max(0, approxTop - scroller.clientHeight / 2 + ROW_HEIGHT / 2);
			scroller.scrollTop = desired;
			setScrollTop(desired);
			// Refine once virtualized DOM row mounts using offsetTop (no layout-thrashing rAF loop).
			const rowEl = scroller.querySelector<HTMLElement>(`[data-line="${lineNumber}"]`);
			if (rowEl) {
				const exact = Math.max(0, rowEl.offsetTop - scroller.clientHeight / 2 + rowEl.offsetHeight / 2);
				scroller.scrollTop = exact;
				setScrollTop(exact);
			}
		},
		[layoutOffsets.offsets, lineIndexByNumber],
	);

	// Auto-scroll to requested target line or active range start.
	useEffect(() => {
		const dest = targetLine ?? activeRange?.[0] ?? null;
		if (!dest) return;
		const id = requestAnimationFrame(() => scrollToLine(dest));
		return () => cancelAnimationFrame(id);
	}, [activeRange?.[0], file, scrollToLine, targetLine, targetNonce]);

	// Jump to active search match line.
	useEffect(() => {
		if (!searchOpen || searchMatches.length === 0) return;
		const current = searchMatches[clampedActiveMatchIdx];
		if (current) scrollToLine(current.line);
	}, [clampedActiveMatchIdx, scrollToLine, searchMatches, searchOpen]);

	const handleCopy = async (kind: "path" | "code") => {
		const text = kind === "path" ? file : lines.map((l) => l.text).join("\n");
		try {
			await navigator.clipboard.writeText(text);
			setCopiedKind(kind);
			setTimeout(() => setCopiedKind((prev) => (prev === kind ? null : prev)), 1400);
		} catch {
			// Ignore clipboard permission errors in headless runs.
		}
	};

	const jumpViolation = (delta: 1 | -1) => {
		if (sortedViolationLines.length === 0) return;
		const anchor = selectedLine ?? targetLine ?? lines[0]?.number ?? 0;
		let nextLine: number;
		if (delta === 1) {
			nextLine = sortedViolationLines.find((l) => l > anchor) ?? sortedViolationLines[0];
		} else {
			nextLine = [...sortedViolationLines].toReversed().find((l) => l < anchor) ?? sortedViolationLines[sortedViolationLines.length - 1];
		}
		onSelectLine?.(nextLine);
		scrollToLine(nextLine);
	};

	const stepMatch = (delta: 1 | -1) => {
		if (searchMatches.length === 0) return;
		setActiveMatchIdx((prev) => (prev + delta + searchMatches.length) % searchMatches.length);
	};

	const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
			event.preventDefault();
			event.stopPropagation();
			setSearchOpen(true);
			requestAnimationFrame(() => searchInputRef.current?.focus());
		} else if (event.key === "Escape" && searchOpen) {
			event.stopPropagation();
			setSearchOpen(false);
		}
	};

	const handleScroll = (event: UIEvent<HTMLDivElement>) => {
		if (useVirtualization) {
			setScrollTop(event.currentTarget.scrollTop);
		}
	};

	const maxLineNo = lines.length > 0 ? lines[lines.length - 1].number : 1;
	const gutterDigits = Math.max(3, String(maxLineNo).length);
	const gutterWidth = `calc(${gutterDigits}ch + 36px)`;

	// Compute visible slice for virtualized mode via binary search on offsets.
	const { startIdx, endIdx, topSpacer, bottomSpacer } = useMemo(() => {
		if (!useVirtualization) {
			return { startIdx: 0, endIdx: lines.length, topSpacer: 0, bottomSpacer: 0 };
		}
		const offsets = layoutOffsets.offsets;
		let lo = 0;
		let hi = offsets.length - 1;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (offsets[mid] < scrollTop) lo = mid + 1;
			else hi = mid;
		}
		const start = Math.max(0, lo - OVERSCAN);
		const viewBottom = scrollTop + viewportHeight;
		let end = lo;
		while (end < offsets.length && offsets[end] <= viewBottom) end += 1;
		end = Math.min(lines.length, end + OVERSCAN);
		const top = offsets[start] ?? 0;
		const endOffset = end < offsets.length ? offsets[end] : layoutOffsets.totalHeight;
		const bottom = Math.max(0, layoutOffsets.totalHeight - endOffset);
		return { startIdx: start, endIdx: end, topSpacer: top, bottomSpacer: bottom };
	}, [layoutOffsets.offsets, layoutOffsets.totalHeight, lines.length, scrollTop, useVirtualization, viewportHeight]);

	const visibleLines = useMemo(
		() => (useVirtualization ? lines.slice(startIdx, endIdx) : lines),
		[endIdx, lines, startIdx, useVirtualization],
	);

	const displayedLineCount = totalLines ?? lines.length;
	const hasDiagnostics = (violations?.length ?? 0) > 0;
	const rootCls = [
		"code-viewer",
		mode === "snippet" ? "snippet" : "full",
		wrapLines ? "wrap" : "nowrap",
		className ?? "",
	].filter(Boolean).join(" ");

	return (
		<div className={rootCls} tabIndex={-1} onKeyDown={handleKeyDown}>
			{showHeader && (
				<div className="code-toolbar">
					<div className="code-toolbar-left">
						<div className="code-breadcrumbs" title={file}>
							{shownCrumbs.map((crumb, idx) => {
								const isLast = idx === shownCrumbs.length - 1;
								if (crumb.path === "") {
									return (
										<Fragment key="ellipsis">
											{idx > 0 && <span className="code-crumb-sep">›</span>}
											<span className="code-crumb-dir mono" title={file}>…</span>
										</Fragment>
								);
								}
								return (
									<Fragment key={crumb.path}>
										{idx > 0 && <span className="code-crumb-sep">›</span>}
										{!isLast && onBreadcrumbClick ? (
											<button
												type="button"
												className="code-crumb-btn mono"
												onClick={() => onBreadcrumbClick(crumb.path)}
											>
												{crumb.label}
											</button>
										) : (
											<span className={isLast ? "code-crumb-file mono" : "code-crumb-dir mono"}>
												{crumb.label}
											</span>
										)}
									</Fragment>
								);
							})}
						</div>
						<span className="code-meta-pill mono">{languageDisplayLabel(language)}</span>
						<span className="code-meta-text mono">
							{formatCount(displayedLineCount, "ligne")}
							{byteSize !== undefined ? ` · ${formatByteSize(byteSize)}` : ""}
						</span>
						{truncated && (
							<span className="state-badge warn" title="Fichier tronqué au plafond sûr de lecture (15 000 lignes / 1,5 Mio).">
								Tronqué
							</span>
						)}
						{sortedViolationLines.length > 0 && (
							<div className="code-viol-nav">
								<span className={errorCount > 0 || !hasDiagnostics ? "state-badge error" : "state-badge warn"}>
									{hasDiagnostics
										? `${formatCount(errorCount, "erreur")}${warnCount > 0 ? ` · ${formatInt(warnCount)}\u00A0avert.` : ""}`
										: formatCount(sortedViolationLines.length, "ligne en alerte")}
								</span>
								<button
									type="button"
									className="btn btn-ghost btn-icon code-tiny-btn"
									title="Violation précédente"
									aria-label="Violation précédente"
									onClick={() => jumpViolation(-1)}
								>
									<Icon name="arrow-up" size={11} />
								</button>
								<button
									type="button"
									className="btn btn-ghost btn-icon code-tiny-btn"
									title="Violation suivante"
									aria-label="Violation suivante"
									onClick={() => jumpViolation(1)}
								>
									<Icon name="arrow-down" size={11} />
								</button>
							</div>
						)}
					</div>

					<div className="code-toolbar-right">
						<button
							type="button"
							className={searchOpen ? "btn btn-chip active" : "btn btn-chip"}
							title="Rechercher dans le fichier (Cmd/Ctrl+F)"
							aria-label="Rechercher dans le fichier"
							onClick={() => {
								setSearchOpen((prev) => {
									const next = !prev;
									if (next) requestAnimationFrame(() => searchInputRef.current?.focus());
									return next;
								});
							}}
						>
							<Icon name="search" size={16} />
							<span>Rech.</span>
						</button>
						<button
							type="button"
							className={wrapLines ? "btn btn-chip active" : "btn btn-chip"}
							title="Retour à la ligne"
							aria-label="Retour à la ligne"
							onClick={() => setWrapLines((v) => !v)}
						>
							<Icon name="wrap" size={16} />
							<span>Ligne</span>
						</button>
						{hasDiagnostics && (
							<button
								type="button"
								className={showDiagnostics ? "btn btn-chip active" : "btn btn-chip"}
								title="Afficher ou masquer les diagnostics inline"
								aria-label="Basculer les diagnostics"
								onClick={() => setShowDiagnostics((v) => !v)}
							>
								<Icon name="warn" size={16} />
								<span>Diag.</span>
							</button>
						)}
						<button
							type="button"
							className="btn btn-chip btn-icon"
							title="Copier le chemin relatif"
							aria-label={copiedKind === "path" ? "Chemin copié" : "Copier le chemin relatif"}
							onClick={() => void handleCopy("path")}
						>
							<Icon name="copy" size={16} />
						</button>
						<button
							type="button"
							className="btn btn-chip"
							title="Copier le code affiché"
							onClick={() => void handleCopy("code")}
						>
							<Icon name="copy" size={16} />
							<span>{copiedKind === "code" ? "Copié" : "Code"}</span>
						</button>
						{mode === "snippet" && canExpandSnippet && onExpandSnippet && (
							<button type="button" className="btn btn-chip" onClick={onExpandSnippet}>
								<Icon name="plus" size={11} />
								<span>Afficher plus</span>
							</button>
						)}
						{mode === "snippet" && onOpenFull && (
							<button
								type="button"
								className="btn btn-chip active"
								onClick={() => onOpenFull(file, targetLine ?? activeRange?.[0] ?? lines[0]?.number)}
							>
								<Icon name="code" size={11} />
								<span>Ouvrir dans Code &amp; Sources</span>
							</button>
						)}
					</div>
				</div>
			)}

			{searchOpen && (
				<div className="code-search-bar">
					<Icon name="search" size={12} />
					<input
						ref={searchInputRef}
						type="search"
						className="code-search-input mono"
						placeholder="Rechercher dans ce fichier…"
						aria-label="Rechercher dans le fichier"
						value={searchQuery}
						onChange={(e) => {
							setSearchQuery(e.target.value);
							setActiveMatchIdx(0);
						}}
						onKeyDown={(e) => {
							if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
								e.preventDefault();
								stepMatch(e.shiftKey ? -1 : 1);
							} else if (e.key === "Escape") {
								e.preventDefault();
								setSearchOpen(false);
							}
						}}
					/>
					<button
						type="button"
						className={caseSensitive ? "btn btn-chip active code-case-btn mono" : "btn btn-chip code-case-btn mono"}
						title="Respecter la casse"
						aria-label="Respecter la casse"
						onClick={() => setCaseSensitive((v) => !v)}
					>
						Aa
					</button>
					<span className="code-search-count mono">
						{searchMatches.length === 0
							? "0 / 0"
							: `${formatInt(clampedActiveMatchIdx + 1)} / ${formatInt(searchMatches.length)}`}
					</span>
					<button
						type="button"
						className="btn btn-ghost btn-icon code-tiny-btn"
						title="Occurrence précédente (Maj+Entrée)"
						aria-label="Occurrence précédente"
						disabled={searchMatches.length === 0}
						onClick={() => stepMatch(-1)}
					>
						<Icon name="arrow-up" size={11} />
					</button>
					<button
						type="button"
						className="btn btn-ghost btn-icon code-tiny-btn"
						title="Occurrence suivante (Entrée)"
						aria-label="Occurrence suivante"
						disabled={searchMatches.length === 0}
						onClick={() => stepMatch(1)}
					>
						<Icon name="arrow-down" size={11} />
					</button>
					<button
						type="button"
						className="btn btn-ghost btn-icon code-tiny-btn"
						title="Fermer la recherche (Échap)"
						aria-label="Fermer la recherche"
						onClick={() => setSearchOpen(false)}
					>
						<Icon name="close" size={11} />
					</button>
				</div>
			)}

			<div ref={scrollerRef} className="code-scroller" onScroll={handleScroll}>
				<div className="code-inner">
					{topSpacer > 0 && <div style={{ height: topSpacer }} aria-hidden="true" />}
					{visibleLines.map((line) => {
						const sev = severityByLine.get(line.number);
						const isSelected = selectedLine === line.number;
						const isActive = Boolean(
							activeRange && line.number >= activeRange[0] && line.number <= activeRange[1],
						);
						const symDef = symbolByStartLine.get(line.number);
						const lineDiags = showDiagnostics ? violationsByLine.get(line.number) : undefined;
						const lineMatches = searchOpen ? matchesByLine.get(line.number) : undefined;
						const segments = sliceTokenRanges(
							line.tokens,
							lineMatches,
							searchMatches.length > 0 ? clampedActiveMatchIdx : -1,
						);

						const rowCls = [
							"code-row",
							sev === "error" ? "sev-error" : sev === "warn" ? "sev-warn" : "",
							isActive ? "active" : "",
							isSelected ? "selected" : "",
						].filter(Boolean).join(" ");

						return (
							<Fragment key={line.number}>
								<div className={rowCls} data-line={line.number}>
									<div className="code-gutter" style={{ width: gutterWidth }}>
										<span className="code-sev-slot" aria-hidden="true">
											{sev === "error" && <span className="code-sev-dot error" />}
											{sev === "warn" && <span className="code-sev-dot warn" />}
										</span>
										<button
											type="button"
											className="code-line-num mono"
											onClick={() => onSelectLine?.(line.number)}
											aria-label={`Ligne ${line.number}`}
										>
											{line.number}
										</button>
										<span className="code-sym-slot">
											{symDef && (
												<button
													type="button"
													className="code-sym-dot"
													title={`${symDef.kind} ${symDef.name}`}
													aria-label={`Définition ${symDef.name}`}
													onClick={() => onSelectSymbol?.(symDef)}
												/>
											)}
										</span>
									</div>
									<code className="code-src mono">
										{segments.map((seg, idx) => {
											const style = {
												color: seg.color ?? "#1E293B",
												fontStyle: seg.fontStyle && (seg.fontStyle & 1) ? "italic" : undefined,
												fontWeight: seg.fontStyle && (seg.fontStyle & 2) ? 600 : undefined,
											};
											if (seg.matchState) {
												return (
													<mark
														key={idx}
														className={seg.matchState === "active" ? "code-hit active" : "code-hit"}
														style={style}
													>
														{seg.text}
													</mark>
												);
											}
											return (
												<span key={idx} style={style}>
													{seg.text}
												</span>
											);
										})}
									</code>
								</div>

								{lineDiags && lineDiags.map((diag, dIdx) => {
									const isWarn = diag.severity === "warn";
									const witness = witnessSummary(diag);
									return (
										<div
											key={`diag-${line.number}-${dIdx}`}
											className={isWarn ? "code-diag-row warn" : "code-diag-row error"}
											style={{ paddingLeft: `calc(${gutterWidth} + 10px)` }}
										>
											<span className={isWarn ? "state-badge warn code-diag-badge" : "state-badge error code-diag-badge"}>
												{isWarn ? "avert." : "erreur"}
											</span>
											<span className="code-diag-rule mono">{diag.rule}</span>
											<span className="code-diag-msg">{diag.message}</span>
											{witness && <span className="code-diag-witness mono">{witness}</span>}
										</div>
									);
								})}
							</Fragment>
						);
					})}
					{bottomSpacer > 0 && <div style={{ height: bottomSpacer }} aria-hidden="true" />}
				</div>
			</div>
		</div>
	);
}
