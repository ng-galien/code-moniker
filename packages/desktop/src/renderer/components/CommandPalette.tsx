import {
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { ViewId } from "../../shared/protocol";
import type { WorkspaceFileEntry } from "../../shared/sourceTree";
import { Icon, type IconName } from "../icons";

export type CommandPaletteCategory = "navigation" | "action" | "file" | "symbol";

export interface CommandPaletteAction {
	id: string;
	label: string;
	description?: string;
	category?: CommandPaletteCategory;
	shortcut?: string;
	icon?: IconName;
	keywords?: readonly string[];
	disabled?: boolean;
	onSelect: () => void;
}

export interface CommandPaletteSymbol {
	id: string;
	name: string;
	kind?: string;
	file: string;
	uri: string;
	line?: number;
}

export interface CommandPaletteProps {
	open: boolean;
	onClose: () => void;
	onOpen?: () => void;
	onNavigate?: (view: ViewId) => void;
	activeView?: ViewId;
	files?: readonly WorkspaceFileEntry[];
	onOpenFile?: (file: string, line?: number) => void;
	symbols?: readonly CommandPaletteSymbol[];
	onSearchSymbols?: (query: string) => Promise<readonly CommandPaletteSymbol[]>;
	onOpenSymbol?: (symbol: CommandPaletteSymbol) => void;
	actions?: readonly CommandPaletteAction[];
	placeholder?: string;
	enableGlobalShortcut?: boolean;
}

interface PaletteEntry {
	id: string;
	category: CommandPaletteCategory;
	label: string;
	description?: string;
	shortcut?: string;
	badge?: string;
	icon: IconName;
	score: number;
	disabled: boolean;
	onSelect: () => void;
}

const DEFAULT_VIEWS: ReadonlyArray<{
	id: ViewId;
	label: string;
	description: string;
	icon: IconName;
	keywords: readonly string[];
}> = [
	{
		id: "fleet",
		label: "Flotte des Index",
		description: "Démons actifs, état et configuration binaire",
		icon: "fleet",
		keywords: ["flotte", "daemon", "demon", "index", "workspace"],
	},
	{
		id: "city",
		label: "Carte Urbaine",
		description: "Projection 3D et plan 2D des dépendances",
		icon: "city",
		keywords: ["carte", "urbaine", "city", "3d", "plan", "cycles"],
	},
	{
		id: "code",
		label: "Code & Sources",
		description: "Explorateur de fichiers, coloration et diagnostics",
		icon: "code",
		keywords: ["code", "source", "sources", "fichier", "explorateur", "editeur"],
	},
	{
		id: "rules",
		label: "Règles & Presets",
		description: "Vérification, presets, configuration TOML et bac à sable",
		icon: "rules",
		keywords: ["regles", "rules", "preset", "toml", "sandbox", "rapport"],
	},
	{
		id: "symbols",
		label: "Symboles & Graphe",
		description: "Recherche de symboles, graphe 2D et AST",
		icon: "symbols",
		keywords: ["symbole", "symboles", "graphe", "ast", "ego", "usages"],
	},
	{
		id: "impact",
		label: "Impact & Scénarios",
		description: "Analyse Git, intégration agents et scénarios",
		icon: "impact",
		keywords: ["impact", "git", "scenario", "scenarios", "agent", "agents"],
	},
];

const CATEGORY_ORDER: readonly CommandPaletteCategory[] = [
	"navigation",
	"action",
	"file",
	"symbol",
];

const CATEGORY_LABELS: Record<CommandPaletteCategory, string> = {
	navigation: "Navigation",
	action: "Actions workbench",
	file: "Fichiers",
	symbol: "Symboles",
};

const MAX_FILES = 36;
const MAX_SYMBOLS = 24;
const SYMBOL_DEBOUNCE_MS = 120;

function normalizeText(value: string): string {
	return value
		.toLowerCase()
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "");
}

function matchScore(query: string, primary: string, secondary: string = "", keywords: readonly string[] = []): number {
	const needle = normalizeText(query.trim());
	if (!needle) return 1;
	const tokens = needle.split(/\s+/).filter(Boolean);
	const hayPrimary = normalizeText(primary);
	const haySecondary = normalizeText(secondary);
	const hayKeywords = keywords.map(normalizeText).join(" ");
	const combined = `${hayPrimary} ${haySecondary} ${hayKeywords}`;

	for (const token of tokens) {
		if (!combined.includes(token)) return 0;
	}

	if (hayPrimary === needle) return 1000;
	if (hayPrimary.startsWith(needle)) return 750;
	if (hayPrimary.includes(`/${needle}`) || hayPrimary.includes(` ${needle}`)) return 550;
	if (hayPrimary.includes(needle)) return 400;
	if (haySecondary.startsWith(needle)) return 260;
	if (haySecondary.includes(`/${needle}`)) return 220;
	if (haySecondary.includes(needle)) return 160;
	return 80;
}

function baseFileName(path: string): string {
	const norm = path.replace(/\\/g, "/");
	const idx = norm.lastIndexOf("/");
	return idx >= 0 ? norm.slice(idx + 1) : norm;
}

export function CommandPalette({
	open,
	onClose,
	onOpen,
	onNavigate,
	activeView,
	files = [],
	onOpenFile,
	symbols = [],
	onSearchSymbols,
	onOpenSymbol,
	actions = [],
	placeholder = "Aller à une vue, un fichier, un symbole ou une action…",
	enableGlobalShortcut = true,
}: CommandPaletteProps) {
	const dialogRef = useRef<HTMLDialogElement | null>(null);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const returnFocusRef = useRef<HTMLElement | null>(null);
	const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const searchSeqRef = useRef(0);
	const listboxId = useId();

	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const [remoteSymbols, setRemoteSymbols] = useState<readonly CommandPaletteSymbol[]>([]);
	const [searchingSymbols, setSearchingSymbols] = useState(false);

	// Global Cmd/Ctrl+K shortcut
	useEffect(() => {
		if (!enableGlobalShortcut) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
				event.preventDefault();
				if (open) onClose();
				else onOpen?.();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [enableGlobalShortcut, onClose, onOpen, open]);

	// Native <dialog> modal lifecycle + focus restoration
	useEffect(() => {
		const el = dialogRef.current;
		if (!el) return;
		if (open) {
			if (document.activeElement instanceof HTMLElement && !el.contains(document.activeElement)) {
				returnFocusRef.current = document.activeElement;
			}
			if (!el.open && typeof el.showModal === "function") {
				el.showModal();
			}
			setQuery("");
			setActiveIndex(0);
			setRemoteSymbols([]);
			setSearchingSymbols(false);
			requestAnimationFrame(() => {
				inputRef.current?.focus();
			});
		} else if (el.open) {
			el.close();
			const target = returnFocusRef.current;
			returnFocusRef.current = null;
			if (target && target.isConnected) {
				target.focus();
			}
		}
	}, [open]);

	// Debounced live symbol lookup when caller provides onSearchSymbols
	useEffect(() => {
		if (!open || !onSearchSymbols) return;
		const trimmed = query.trim();
		if (trimmed.length < 2) {
			setRemoteSymbols([]);
			setSearchingSymbols(false);
			return;
		}
		const seq = searchSeqRef.current + 1;
		searchSeqRef.current = seq;
		setSearchingSymbols(true);
		const timer = window.setTimeout(() => {
			void onSearchSymbols(trimmed)
				.then((found) => {
					if (searchSeqRef.current !== seq) return;
					setRemoteSymbols(found);
				})
				.catch(() => {
					if (searchSeqRef.current !== seq) return;
					setRemoteSymbols([]);
				})
				.finally(() => {
					if (searchSeqRef.current !== seq) return;
					setSearchingSymbols(false);
				});
		}, SYMBOL_DEBOUNCE_MS);
		return () => window.clearTimeout(timer);
	}, [onSearchSymbols, open, query]);

	const entries = useMemo<PaletteEntry[]>(() => {
		const list: PaletteEntry[] = [];
		const trimmed = query.trim();

		if (onNavigate) {
			for (const view of DEFAULT_VIEWS) {
				const score = matchScore(trimmed, view.label, view.description, view.keywords);
				if (score <= 0) continue;
				list.push({
					id: `nav:${view.id}`,
					category: "navigation",
					label: view.label,
					description: view.description,
					badge: activeView === view.id ? "Actif" : undefined,
					icon: view.icon,
					score,
					disabled: false,
					onSelect: () => onNavigate(view.id),
				});
			}
		}

		for (const action of actions) {
			const category = action.category ?? "action";
			const score = matchScore(trimmed, action.label, action.description ?? "", action.keywords ?? []);
			if (score <= 0) continue;
			list.push({
				id: `act:${action.id}`,
				category,
				label: action.label,
				description: action.description,
				shortcut: action.shortcut,
				icon: action.icon ?? "terminal",
				score,
				disabled: Boolean(action.disabled),
				onSelect: action.onSelect,
			});
		}

		if (onOpenFile && files.length > 0) {
			const matchedFiles: PaletteEntry[] = [];
			for (const file of files) {
				const name = baseFileName(file.path);
				const score = matchScore(trimmed, name, file.path, [file.language]);
				if (score <= 0) continue;
				const badgeParts: string[] = [file.language];
				if (file.errors > 0) badgeParts.push(`${file.errors} err.`);
				else if (file.warnings > 0) badgeParts.push(`${file.warnings} av.`);
				matchedFiles.push({
					id: `file:${file.path}`,
					category: "file",
					label: name,
					description: file.path,
					badge: badgeParts.join(" · "),
					icon: "file",
					score,
					disabled: false,
					onSelect: () => onOpenFile(file.path),
				});
			}
			const topFiles = matchedFiles
				.toSorted(
					(a, b) =>
						b.score - a.score || (a.description ?? "").localeCompare(b.description ?? "", "fr"),
				)
				.slice(0, MAX_FILES);
			list.push(...topFiles);
		}

		const mergedSymbols = new Map<string, CommandPaletteSymbol>();
		const remoteSymbolKeys = new Set<string>();
		for (const sym of symbols) mergedSymbols.set(sym.uri || sym.id, sym);
		for (const sym of remoteSymbols) {
			const key = sym.uri || sym.id;
			mergedSymbols.set(key, sym);
			remoteSymbolKeys.add(key);
		}

		if (mergedSymbols.size > 0 && (onOpenSymbol || onOpenFile)) {
			const matchedSymbols: PaletteEntry[] = [];
			for (const [key, sym] of mergedSymbols.entries()) {
				const rawScore = matchScore(trimmed, sym.name, sym.file, sym.kind ? [sym.kind] : []);
				const score = onSearchSymbols && remoteSymbolKeys.has(key) ? Math.max(rawScore, 100) : rawScore;
				if (score <= 0) continue;
				const location = sym.line ? `${sym.file}:${sym.line}` : sym.file;
				matchedSymbols.push({
					id: `sym:${sym.uri || sym.id}`,
					category: "symbol",
					label: sym.name,
					description: location,
					badge: sym.kind,
					icon: "symbols",
					score,
					disabled: false,
					onSelect: () => {
						if (onOpenSymbol) onOpenSymbol(sym);
						else if (onOpenFile) onOpenFile(sym.file, sym.line);
					},
				});
			}
			const topSymbols = matchedSymbols
				.toSorted((a, b) => b.score - a.score || a.label.localeCompare(b.label, "fr"))
				.slice(0, MAX_SYMBOLS);
			list.push(...topSymbols);
		}

		return list;
	}, [
		actions,
		activeView,
		files,
		onNavigate,
		onOpenFile,
		onOpenSymbol,
		onSearchSymbols,
		query,
		remoteSymbols,
		symbols,
	]);

	const grouped = useMemo(() => {
		const groups: Array<{ category: CommandPaletteCategory; label: string; items: PaletteEntry[] }> = [];
		for (const category of CATEGORY_ORDER) {
			const items = entries
				.filter((entry) => entry.category === category)
				.toSorted((a, b) => (query.trim() ? b.score - a.score : 0));
			if (items.length > 0) {
				groups.push({ category, label: CATEGORY_LABELS[category], items });
			}
		}
		return groups;
	}, [entries, query]);

	const flatItems = useMemo(() => grouped.flatMap((g) => g.items), [grouped]);

	useEffect(() => {
		setActiveIndex((prev) => {
			if (flatItems.length === 0) return 0;
			return Math.min(prev, flatItems.length - 1);
		});
	}, [flatItems.length]);

	useEffect(() => {
		if (!open || flatItems.length === 0) return;
		const el = itemRefs.current[activeIndex];
		if (el && typeof el.scrollIntoView === "function") {
			el.scrollIntoView({ block: "nearest" });
		}
	}, [activeIndex, flatItems.length, open]);

	const runEntry = useCallback(
		(entry: PaletteEntry | undefined) => {
			if (!entry || entry.disabled) return;
			onClose();
			entry.onSelect();
		},
		[onClose],
	);

	const handleKeyDown = useCallback(
		(event: ReactKeyboardEvent<HTMLDialogElement>) => {
			if (event.key === "ArrowDown") {
				event.preventDefault();
				if (flatItems.length === 0) return;
				setActiveIndex((prev) => (prev + 1) % flatItems.length);
			} else if (event.key === "ArrowUp") {
				event.preventDefault();
				if (flatItems.length === 0) return;
				setActiveIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length);
			} else if (event.key === "Enter") {
				if (event.nativeEvent.isComposing || event.keyCode === 229) return;
				if (event.target !== inputRef.current) return;
				event.preventDefault();
				runEntry(flatItems[activeIndex]);
			} else if (event.key === "Escape") {
				event.preventDefault();
				onClose();
			}
		},
		[activeIndex, flatItems, onClose, runEntry],
	);

	const activeItem = flatItems[activeIndex];
	const activeOptionId = activeItem ? `${listboxId}-opt-${activeIndex}` : undefined;
	itemRefs.current = [];
	let runningIndex = 0;

	return (
		<dialog
			ref={dialogRef}
			className="wb-palette"
			aria-label="Palette de commandes"
			onCancel={(event) => {
				event.preventDefault();
				onClose();
			}}
			onKeyDown={handleKeyDown}
			onClick={(event) => {
				if (event.target === dialogRef.current) onClose();
			}}
		>
			{open && (
				<div className="wb-palette-surface">
					<div className="wb-palette-search">
						<Icon name="search" size={16} className="wb-palette-search-icon" />
						<input
							ref={inputRef}
							type="search"
							role="combobox"
							aria-expanded={true}
							aria-autocomplete="list"
							aria-controls={listboxId}
							aria-activedescendant={activeOptionId}
							aria-label="Rechercher dans la palette de commandes"
							className="wb-palette-input"
							placeholder={placeholder}
							value={query}
							onChange={(event) => {
								setQuery(event.target.value);
								setActiveIndex(0);
							}}
						/>
						<button
							type="button"
							className="btn btn-ghost btn-icon"
							aria-label="Fermer la palette de commandes"
							onClick={onClose}
						>
							<Icon name="close" size={16} />
						</button>
					</div>

					<div id={listboxId} role="listbox" aria-label="Résultats de la palette de commandes" className="wb-palette-list">
						{flatItems.length === 0 ? (
							<div className="wb-palette-empty">
								<Icon name={searchingSymbols ? "refresh" : "search"} size={20} />
								<strong>
									{searchingSymbols
										? "Recherche de symboles…"
										: query.trim()
											? `Aucun résultat pour « ${query.trim()} »`
											: "Aucune commande disponible"}
								</strong>
								<span className="muted">
									Essayez un nom de vue, un chemin de fichier, un symbole ou une action.
								</span>
							</div>
						) : (
							grouped.map((group) => (
								<div key={group.category} className="wb-palette-group" role="group" aria-label={group.label}>
									<div className="wb-palette-group-title" role="presentation">
										{group.label}
									</div>
									{group.items.map((entry) => {
										const itemIdx = runningIndex;
										runningIndex += 1;
										const isSelected = itemIdx === activeIndex;
										return (
											<button
												key={entry.id}
												ref={(node) => {
													itemRefs.current[itemIdx] = node;
												}}
												id={`${listboxId}-opt-${itemIdx}`}
												type="button"
												role="option"
												aria-selected={isSelected}
												disabled={entry.disabled}
												className={isSelected ? "wb-palette-item selected" : "wb-palette-item"}
												onMouseMove={() => {
													if (activeIndex !== itemIdx) setActiveIndex(itemIdx);
												}}
												onClick={() => runEntry(entry)}
											>
												<Icon name={entry.icon} size={16} className="wb-palette-item-icon" />
												<span className="wb-palette-item-body">
													<span className="wb-palette-item-label">{entry.label}</span>
													{entry.description && (
														<span className="wb-palette-item-desc mono">{entry.description}</span>
													)}
												</span>
												<span className="wb-palette-item-meta">
													{entry.badge && <span className="wb-palette-badge mono">{entry.badge}</span>}
													{entry.shortcut && <kbd className="wb-kbd">{entry.shortcut}</kbd>}
												</span>
											</button>
										);
									})}
								</div>
							))
						)}
					</div>

					<div className="wb-palette-footer">
						<span className="wb-palette-hint">
							<kbd className="wb-kbd">
								<Icon name="arrow-up" size={16} />
							</kbd>
							<kbd className="wb-kbd">
								<Icon name="arrow-down" size={16} />
							</kbd>
							<span>naviguer</span>
						</span>
						<span className="wb-palette-hint">
							<kbd className="wb-kbd">Entrée</kbd>
							<span>ouvrir</span>
						</span>
						<span className="wb-palette-hint">
							<kbd className="wb-kbd">Échap</kbd>
							<span>fermer</span>
						</span>
						{searchingSymbols && <span className="wb-palette-status">Recherche de symboles…</span>}
					</div>
				</div>
			)}
		</dialog>
	);
}
