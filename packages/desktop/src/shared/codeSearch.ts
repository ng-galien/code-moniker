// Pure path normalization, French byte formatting, and in-file search helpers.
// Safe in browser renderer, preload, main process, and Node unit tests.

export interface HighlightedTokenLike {
	text: string;
	color?: string;
	fontStyle?: number;
}

export interface CodeSearchMatch {
	line: number;
	start: number;
	end: number;
	index: number;
}

export interface TokenSegment {
	text: string;
	color?: string;
	fontStyle?: number;
	matchState?: "match" | "active";
}

export interface PathBreadcrumb {
	label: string;
	path: string;
}

export function normalizeRelativePath(rawPath: string, root?: string | null): string {
	let normalized = rawPath.replace(/\\/g, "/").trim();
	if (!normalized) return "";
	if (root) {
		const normRoot = root.replace(/\\/g, "/").replace(/\/+$/, "");
		if (normRoot) {
			if (normalized === normRoot) return "";
			if (normalized.startsWith(`${normRoot}/`)) {
				normalized = normalized.slice(normRoot.length + 1);
			}
		}
	}
	while (normalized.startsWith("./")) {
		normalized = normalized.slice(2);
	}
	return normalized;
}

export function isSafeRelativePath(relPath: string): boolean {
	if (!relPath || relPath.includes("\0")) return false;
	const norm = relPath.replace(/\\/g, "/");
	if (norm.startsWith("/") || /^[a-zA-Z]:/.test(norm)) return false;
	const parts = norm.split("/");
	return parts.every((part) => part !== "..");
}

export function pathBreadcrumbs(relPath: string): PathBreadcrumb[] {
	const norm = normalizeRelativePath(relPath);
	if (!norm) return [];
	const parts = norm.split("/").filter(Boolean);
	return parts.map((label, idx) => ({
		label,
		path: parts.slice(0, idx + 1).join("/"),
	}));
}

export function formatByteSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return "0\u00A0o";
	if (bytes < 1024) return `${Math.round(bytes)}\u00A0o`;
	if (bytes < 1024 * 1024) {
		const ko = bytes / 1024;
		const formatted = ko >= 100 ? Math.round(ko).toString() : ko.toFixed(1).replace(".", ",");
		return `${formatted}\u00A0ko`;
	}
	const mo = bytes / (1024 * 1024);
	return `${mo.toFixed(1).replace(".", ",")}\u00A0Mo`;
}

export function findMatchesInLines(
	lines: readonly { number: number; text: string }[],
	query: string,
	options: { caseSensitive?: boolean; maxMatches?: number } = {},
): CodeSearchMatch[] {
	if (!query) return [];
	const caseSensitive = Boolean(options.caseSensitive);
	const maxMatches = options.maxMatches ?? 5_000;
	const needle = caseSensitive ? query : query.toLowerCase();
	if (!needle) return [];

	const matches: CodeSearchMatch[] = [];
	for (const line of lines) {
		const hay = caseSensitive ? line.text : line.text.toLowerCase();
		let fromIndex = 0;
		while (fromIndex <= hay.length - needle.length) {
			const pos = hay.indexOf(needle, fromIndex);
			if (pos < 0) break;
			const start = Math.min(pos, line.text.length);
			const end = Math.min(pos + needle.length, line.text.length);
			if (end > start) {
				matches.push({ line: line.number, start, end, index: matches.length });
				if (matches.length >= maxMatches) return matches;
			}
			fromIndex = pos + Math.max(1, needle.length);
		}
	}
	return matches;
}

export function groupMatchesByLine(matches: readonly CodeSearchMatch[]): Map<number, CodeSearchMatch[]> {
	const map = new Map<number, CodeSearchMatch[]>();
	for (const m of matches) {
		const bucket = map.get(m.line);
		if (bucket) bucket.push(m);
		else map.set(m.line, [m]);
	}
	return map;
}

export function sliceTokenRanges(
	tokens: readonly HighlightedTokenLike[],
	lineMatches: readonly CodeSearchMatch[] | undefined,
	activeMatchIndex: number,
): TokenSegment[] {
	if (!lineMatches || lineMatches.length === 0) {
		return tokens.map((t) => ({ text: t.text, color: t.color, fontStyle: t.fontStyle }));
	}
	const segments: TokenSegment[] = [];
	let col = 0;
	let matchCursor = 0;

	for (const tok of tokens) {
		const tokStart = col;
		const tokEnd = col + tok.text.length;
		col = tokEnd;

		if (tok.text.length === 0) {
			segments.push({ text: "", color: tok.color, fontStyle: tok.fontStyle });
			continue;
		}

		while (matchCursor < lineMatches.length && lineMatches[matchCursor].end <= tokStart) {
			matchCursor += 1;
		}

		let localPos = tokStart;
		let scan = matchCursor;
		while (scan < lineMatches.length && lineMatches[scan].start < tokEnd) {
			const m = lineMatches[scan];
			if (m.start > localPos) {
				segments.push({
					text: tok.text.slice(localPos - tokStart, m.start - tokStart),
					color: tok.color,
					fontStyle: tok.fontStyle,
				});
			}
			const hitStart = Math.max(localPos, m.start);
			const hitEnd = Math.min(tokEnd, m.end);
			if (hitEnd > hitStart) {
				segments.push({
					text: tok.text.slice(hitStart - tokStart, hitEnd - tokStart),
					color: tok.color,
					fontStyle: tok.fontStyle,
					matchState: m.index === activeMatchIndex ? "active" : "match",
				});
				localPos = hitEnd;
			}
			if (m.end <= tokEnd) {
				scan += 1;
			} else {
				break;
			}
		}

		if (localPos < tokEnd) {
			segments.push({
				text: tok.text.slice(localPos - tokStart),
				color: tok.color,
				fontStyle: tok.fontStyle,
			});
		}
	}

	return segments;
}

export function parseUsageLine(usage: {
	line_range?: [number, number] | null;
	location?: string | null;
}): number | undefined {
	const rangeStart = usage.line_range?.[0];
	if (typeof rangeStart === "number" && Number.isFinite(rangeStart) && rangeStart > 0) {
		return Math.trunc(rangeStart);
	}
	const loc = usage.location?.trim();
	if (!loc) return undefined;
	const match = /(?:^|:|\bL)(\d+)(?::\d+)?\b/i.exec(loc) ?? /\bligne\s+(\d+)\b/i.exec(loc);
	if (!match) return undefined;
	const parsed = Number.parseInt(match[1], 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}
