// Pure compacted file-tree builder with filtering, search highlighting, and diagnostic aggregation.

export interface WorkspaceFileEntry {
	path: string;
	language: string;
	sizeBytes: number;
	errors: number;
	warnings: number;
}

export interface SourceDirNode {
	kind: "dir";
	key: string;
	name: string;
	path: string;
	errors: number;
	warnings: number;
	fileCount: number;
	children: SourceTreeNode[];
}

export interface SourceFileNode {
	kind: "file";
	key: string;
	name: string;
	path: string;
	language: string;
	sizeBytes: number;
	errors: number;
	warnings: number;
}

export type SourceTreeNode = SourceDirNode | SourceFileNode;

export interface SourceTreeFilterOptions {
	query?: string;
	violationsOnly?: boolean;
	language?: string;
	compact?: boolean;
}

interface MutableDir {
	name: string;
	path: string;
	dirs: Map<string, MutableDir>;
	files: SourceFileNode[];
}

export function buildSourceTree(
	files: readonly WorkspaceFileEntry[],
	options: SourceTreeFilterOptions = {},
): SourceTreeNode[] {
	const needle = options.query?.trim().toLowerCase() ?? "";
	const violationsOnly = Boolean(options.violationsOnly);
	const languageFilter = options.language && options.language !== "all" ? options.language : "";
	const compact = options.compact !== false;

	const root: MutableDir = { name: "", path: "", dirs: new Map(), files: [] };

	for (const entry of files) {
		const normPath = entry.path.replace(/\\/g, "/").replace(/^\/+/, "");
		if (!normPath) continue;
		if (violationsOnly && entry.errors <= 0 && entry.warnings <= 0) continue;
		if (languageFilter && entry.language !== languageFilter) continue;
		if (needle && !normPath.toLowerCase().includes(needle)) continue;

		const segments = normPath.split("/").filter(Boolean);
		if (segments.length === 0) continue;
		let current = root;
		let acc = "";
		for (let i = 0; i < segments.length - 1; i++) {
			const seg = segments[i];
			acc = acc ? `${acc}/${seg}` : seg;
			let child = current.dirs.get(seg);
			if (!child) {
				child = { name: seg, path: acc, dirs: new Map(), files: [] };
				current.dirs.set(seg, child);
			}
			current = child;
		}
		const fileName = segments[segments.length - 1];
		current.files.push({
			kind: "file",
			key: `file:${normPath}`,
			name: fileName,
			path: normPath,
			language: entry.language,
			sizeBytes: entry.sizeBytes,
			errors: entry.errors,
			warnings: entry.warnings,
		});
	}

	const finalizeDir = (dir: MutableDir): SourceDirNode => {
		let cur = dir;
		let displayName = dir.name;
		if (compact) {
			while (cur.dirs.size === 1 && cur.files.length === 0) {
				const onlyChild = cur.dirs.values().next().value as MutableDir;
				displayName = `${displayName}/${onlyChild.name}`;
				cur = onlyChild;
			}
		}

		const subDirs = [...cur.dirs.values()]
			.map(finalizeDir)
			.toSorted((a, b) => a.name.localeCompare(b.name, "fr", { sensitivity: "base" }));
		const sortedFiles = cur.files.toSorted((a, b) =>
			a.name.localeCompare(b.name, "fr", { sensitivity: "base" }),
		);
		const children: SourceTreeNode[] = [...subDirs, ...sortedFiles];

		let errors = 0;
		let warnings = 0;
		let fileCount = 0;
		for (const child of children) {
			errors += child.errors;
			warnings += child.warnings;
			fileCount += child.kind === "dir" ? child.fileCount : 1;
		}

		return {
			kind: "dir",
			key: `dir:${cur.path}`,
			name: displayName,
			path: cur.path,
			errors,
			warnings,
			fileCount,
			children,
		};
	};

	const topDirs = [...root.dirs.values()]
		.map(finalizeDir)
		.toSorted((a, b) => a.name.localeCompare(b.name, "fr", { sensitivity: "base" }));
	const topFiles = root.files.toSorted((a, b) =>
		a.name.localeCompare(b.name, "fr", { sensitivity: "base" }),
	);
	return [...topDirs, ...topFiles];
}

export function collectAllDirKeys(nodes: readonly SourceTreeNode[]): string[] {
	const keys: string[] = [];
	const walk = (list: readonly SourceTreeNode[]) => {
		for (const node of list) {
			if (node.kind === "dir") {
				keys.push(node.key);
				walk(node.children);
			}
		}
	};
	walk(nodes);
	return keys;
}

export function ancestorDirKeys(nodes: readonly SourceTreeNode[], filePath: string): string[] {
	const norm = filePath.replace(/\\/g, "/");
	const keys: string[] = [];
	const walk = (list: readonly SourceTreeNode[]) => {
		for (const node of list) {
			if (node.kind === "dir" && norm.startsWith(`${node.path}/`)) {
				keys.push(node.key);
				walk(node.children);
				return;
			}
		}
	};
	walk(nodes);
	return keys;
}

export function highlightPathMatches(text: string, query: string): Array<{ text: string; hit: boolean }> {
	const needle = query.trim().toLowerCase();
	if (!needle) return [{ text, hit: false }];
	const lower = text.toLowerCase();
	const parts: Array<{ text: string; hit: boolean }> = [];
	let cursor = 0;
	while (cursor < text.length) {
		const idx = lower.indexOf(needle, cursor);
		if (idx < 0) {
			parts.push({ text: text.slice(cursor), hit: false });
			break;
		}
		if (idx > cursor) {
			parts.push({ text: text.slice(cursor, idx), hit: false });
		}
		const end = Math.min(text.length, idx + needle.length);
		parts.push({ text: text.slice(idx, end), hit: true });
		cursor = end;
	}
	return parts.length > 0 ? parts : [{ text, hit: false }];
}

export function languageCountsFromFiles(
	files: readonly WorkspaceFileEntry[],
): Array<{ language: string; count: number }> {
	const counts = new Map<string, number>();
	for (const f of files) {
		counts.set(f.language, (counts.get(f.language) ?? 0) + 1);
	}
	return [...counts.entries()]
		.map(([language, count]) => ({ language, count }))
		.toSorted((a, b) => b.count - a.count || a.language.localeCompare(b.language, "fr"));
}
