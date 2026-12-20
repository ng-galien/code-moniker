// Pure .code-moniker.toml preset / feature switch reader, updater & diff builder.
// Preserves all unrelated lines, comments, and rule tables intact.

export interface PresetSelectionState {
	defaultRules: boolean;
	/** Presets listed under `presets = [...]` (e.g. ["modern-web", "functional"]). */
	presets: string[];
	/** Individual feature switches listed under `enable = [...]` / `disable = [...]`. */
	enable: string[];
	disable: string[];
	/** Whether `[presets]` or top-level keys were present. */
	hasFile: boolean;
	raw: string;
}

export interface DiffLine {
	kind: "context" | "add" | "remove";
	lineNo: number;
	text: string;
}

export function parsePresetSelection(raw: string, hasFile = true): PresetSelectionState {
	if (!raw.trim()) {
		return { defaultRules: true, presets: [], enable: [], disable: [], hasFile, raw };
	}
	const lines = raw.split(/\r?\n/);
	let section = "";
	let defaultRules = true;
	let presets: string[] = [];
	let enable: string[] = [];
	let disable: string[] = [];

	for (const line of lines) {
		const trimmed = stripInlineComment(line).trim();
		if (!trimmed) continue;
		const sectionMatch = /^\[([^\[\]]+)\]$/.exec(trimmed);
		if (sectionMatch) {
			section = sectionMatch[1].trim();
			continue;
		}
		if (trimmed.startsWith("[[")) {
			section = trimmed;
			continue;
		}
		const kvMatch = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(trimmed);
		if (!kvMatch) continue;
		const key = kvMatch[1];
		const value = kvMatch[2].trim();
		if (section === "") {
			if (key === "default_rules") {
				if (value === "false" || value === "\"off\"") defaultRules = false;
				else if (value === "true" || value === "\"on\"") defaultRules = true;
			} else if (key === "presets") {
				presets = parseStringArray(value);
			} else if (key === "enable") {
				enable = parseStringArray(value);
			} else if (key === "disable") {
				disable = parseStringArray(value);
			}
		}
	}

	return { defaultRules, presets, enable, disable, hasFile, raw };
}

export function applyPresetSelection(
	raw: string,
	next: Pick<PresetSelectionState, "defaultRules" | "presets" | "enable" | "disable">,
): string {
	const newline = raw.includes("\r\n") ? "\r\n" : "\n";
	const lines = raw.length > 0 ? raw.split(/\r?\n/) : [];
	const updated = new Set<string>();
	const desired: Record<string, string | null> = {
		default_rules: next.defaultRules ? "true" : "false",
		presets: next.presets.length > 0 ? formatStringArray(next.presets) : null,
		enable: next.enable.length > 0 ? formatStringArray(next.enable) : null,
		disable: next.disable.length > 0 ? formatStringArray(next.disable) : null,
	};

	const out: string[] = [];
	let inTopLevel = true;
	let firstSectionIndex = -1;

	for (const line of lines) {
		const trimmed = stripInlineComment(line).trim();
		if (trimmed.startsWith("[")) {
			if (inTopLevel) {
				firstSectionIndex = out.length;
				inTopLevel = false;
			}
			out.push(line);
			continue;
		}
		if (inTopLevel) {
			const kvMatch = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(trimmed);
			if (kvMatch && kvMatch[1] in desired) {
				const key = kvMatch[1];
				const val = desired[key];
				updated.add(key);
				if (val !== null) {
					out.push(`${key} = ${val}`);
				}
				continue;
			}
		}
		out.push(line);
	}

	const missingLines: string[] = [];
	for (const key of ["default_rules", "presets", "enable", "disable"] as const) {
		if (!updated.has(key) && desired[key] !== null) {
			missingLines.push(`${key} = ${desired[key]}`);
		}
	}

	if (missingLines.length > 0) {
		if (firstSectionIndex >= 0) {
			const insertAt = findTopLevelInsertPoint(out, firstSectionIndex);
			const suffixBlank = out[insertAt]?.trim() !== "" ? [""] : [];
			out.splice(insertAt, 0, ...missingLines, ...suffixBlank);
		} else {
			out.push(...missingLines);
		}
	}

	const joined = out.join(newline).replace(/(\r?\n){3,}/g, `${newline}${newline}`).trimEnd();
	return joined.length > 0 ? joined + newline : "";
}

export function buildLineDiff(before: string, after: string): DiffLine[] {
	const a = before ? before.replace(/\r\n/g, "\n").split("\n") : [];
	const b = after ? after.replace(/\r\n/g, "\n").split("\n") : [];
	if (a.length > 0 && a[a.length - 1] === "") a.pop();
	if (b.length > 0 && b[b.length - 1] === "") b.pop();

	// Fast prefix/suffix trim before LCS so large .code-moniker.toml files diff instantaneously.
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA--;
		endB--;
	}

	const result: DiffLine[] = [];
	const contextBefore = Math.max(0, start - 2);
	for (let i = contextBefore; i < start; i++) {
		result.push({ kind: "context", lineNo: i + 1, text: a[i] });
	}
	for (let i = start; i < endA; i++) {
		result.push({ kind: "remove", lineNo: i + 1, text: a[i] });
	}
	for (let i = start; i < endB; i++) {
		result.push({ kind: "add", lineNo: i + 1, text: b[i] });
	}
	const contextAfter = Math.min(a.length, endA + 2);
	for (let i = endA; i < contextAfter; i++) {
		result.push({ kind: "context", lineNo: i + 1, text: a[i] });
	}
	return result;
}

function findTopLevelInsertPoint(lines: string[], firstSectionIndex: number): number {
	let idx = firstSectionIndex;
	while (idx > 0 && lines[idx - 1].trim() === "") idx--;
	return idx;
}

function stripInlineComment(line: string): string {
	let quote: string | null = null;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (quote) {
			if (ch === "\\" && quote === "\"") i++;
			else if (ch === quote) quote = null;
		} else if (ch === "\"" || ch === "'") {
			quote = ch;
		} else if (ch === "#") {
			return line.slice(0, i);
		}
	}
	return line;
}

function parseStringArray(raw: string): string[] {
	const trimmed = raw.trim();
	if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return [];
	const inner = trimmed.slice(1, -1).trim();
	if (!inner) return [];
	const values: string[] = [];
	const regex = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'/g;
	let match: RegExpExecArray | null;
	while ((match = regex.exec(inner)) !== null) {
		values.push(match[1] ?? match[2] ?? "");
	}
	return [...new Set(values)];
}

function formatStringArray(values: readonly string[]): string {
	const unique = [...new Set(values.map((v) => v.trim()).filter(Boolean))];
	return `[${unique.map((v) => JSON.stringify(v)).join(", ")}]`;
}
