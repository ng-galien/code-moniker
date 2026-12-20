// Scenario Markdown parser/serializer + TOML rule block extractor.

import { AST, parseTOML } from "toml-eslint-parser";
import { langByTomlSection } from "./languages";

export type ScenarioCell =
	| { kind: "markup"; value: string }
	| { kind: "rules"; value: string }
	| { kind: "file"; path: string; fence: string; value: string }
	| { kind: "expect"; value: string };

export interface ScenarioDocument {
	frontMatter?: string;
	cells: ScenarioCell[];
}

export interface ScenarioCatalogItem {
	id: string;
	category: "learn" | "sample";
	name: string;
	title: string;
	langId?: string;
	blurb: string;
	learnPath?: string;
	learnOrder?: number;
	tags: string[];
	document: string;
	sourceFile: string;
}

export interface ParsedRuleEntry {
	scope: string;
	id: string;
	severity: string;
	line: number;
	blockText: string;
	sampleLang?: string;
}

export function parseScenarioMarkdown(text: string): ScenarioDocument {
	const lines = text.split("\n");
	const document: ScenarioDocument = { cells: [] };
	let cursor = consumeFrontMatter(lines, document);
	let prose: string[] = [];
	while (cursor < lines.length) {
		const fence = fenceLength(lines[cursor]);
		const block = fence ? classifyInfo(lines[cursor]) : undefined;
		if (!fence || !block) {
			prose.push(lines[cursor]);
			cursor += 1;
			continue;
		}
		flushProse(prose, document.cells);
		prose = [];
		const close = findClosingFence(lines, cursor + 1, fence);
		const value = joinBlock(lines.slice(cursor + 1, close));
		document.cells.push(blockCell(block, value));
		cursor = close + 1;
	}
	flushProse(prose, document.cells);
	return document;
}

export function serializeScenarioMarkdown(document: ScenarioDocument): string {
	const blocks: string[] = [];
	if (document.frontMatter !== undefined) {
		blocks.push(`---\n${ensureTrailingNewline(document.frontMatter)}---`);
	}
	for (const cell of document.cells) {
		blocks.push(serializeCell(cell));
	}
	return blocks.join("\n\n") + "\n";
}

export function parseScenarioFrontMatter(document: string): Record<string, string> {
	const match = /^---\n([\s\S]*?)\n---/.exec(document);
	if (!match) return {};
	const meta: Record<string, string> = {};
	for (const line of match[1].split("\n")) {
		const pair = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line.trim());
		if (pair) meta[pair[1]] = pair[2].trim();
	}
	return meta;
}

export function parseRuleBlocks(text: string): ParsedRuleEntry[] {
	try {
		const program = parseTOML(text);
		const top = program.body[0];
		const rules: ParsedRuleEntry[] = [];
		for (const node of top.body) {
			if (node.type !== "TOMLTable") continue;
			const path = keyPath(node.key);
			if (!isRuleTable(node, path)) continue;
			const scope = isWorkspaceTable(path) ? path.join(".") : path.slice(0, -1).join(".");
			const id = tableStringField(node, "id") ?? `${scope}.where[${rules.length}]`;
			const severity = tableStringField(node, "severity") ?? "error";
			const section = scope.split(".")[0];
			rules.push({
				scope,
				id,
				severity,
				line: node.loc.start.line - 1,
				blockText: text.slice(node.range[0], node.range[1]).trimEnd() + "\n",
				sampleLang: langByTomlSection(section)?.id,
			});
		}
		return rules;
	} catch {
		return [];
	}
}

interface BlockInfo {
	cmType: "rules" | "file" | "expect";
	path?: string;
	fence: string;
}

function serializeCell(cell: ScenarioCell): string {
	if (cell.kind === "markup") return cell.value.trim();
	const body = cell.value.length ? ensureTrailingNewline(cell.value) : "";
	const fence = pickFence(body);
	if (cell.kind === "rules") return `${fence}toml cm:rules\n${body}${fence}`;
	if (cell.kind === "expect") return `${fence}cm:expect\n${body}${fence}`;
	const tag = cell.fence ? `${cell.fence} ` : "";
	return `${fence}${tag}cm:file=${cell.path}\n${body}${fence}`;
}

function pickFence(body: string): string {
	let fence = "```";
	while (body.includes(fence)) fence += "`";
	return fence;
}

function blockCell(block: BlockInfo, value: string): ScenarioCell {
	if (block.cmType === "rules") return { kind: "rules", value };
	if (block.cmType === "expect") return { kind: "expect", value };
	return { kind: "file", path: block.path ?? "", fence: block.fence, value };
}

function consumeFrontMatter(lines: string[], document: ScenarioDocument): number {
	if (lines[0]?.trim() !== "---") return 0;
	const close = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
	if (close < 0) return 0;
	document.frontMatter = joinBlock(lines.slice(1, close));
	return close + 1;
}

function flushProse(prose: string[], cells: ScenarioCell[]): void {
	const value = prose.join("\n").trim();
	if (value.length) cells.push({ kind: "markup", value });
}

function fenceLength(line: string): number {
	let length = 0;
	while (line[length] === "`") length += 1;
	return length >= 3 ? length : 0;
}

function findClosingFence(lines: string[], from: number, fence: number): number {
	for (let index = from; index < lines.length; index++) {
		const length = fenceLength(lines[index]);
		if (length >= fence && lines[index].trim().replace(/`/g, "") === "") return index;
	}
	return lines.length;
}

function classifyInfo(line: string): BlockInfo | undefined {
	const info = line.replace(/^`+/, "").trim();
	const tokens = info.split(/\s+/).filter(Boolean);
	const language = tokens[0]?.startsWith("cm:") ? "" : tokens[0] ?? "";
	for (const token of tokens) {
		if (token === "cm:rules") return { cmType: "rules", fence: language };
		if (token === "cm:expect") return { cmType: "expect", fence: language };
		if (token.startsWith("cm:file=")) {
			return { cmType: "file", path: token.slice("cm:file=".length), fence: language };
		}
	}
	return undefined;
}

function joinBlock(lines: string[]): string {
	return lines.length ? lines.join("\n") + "\n" : "";
}

function ensureTrailingNewline(text: string): string {
	return text.endsWith("\n") || text.length === 0 ? text : `${text}\n`;
}

function isRuleTable(node: AST.TOMLTable, path: string[]): boolean {
	return node.kind === "array" && (
		isWorkspaceTable(path) || (path.length >= 2 && path[path.length - 1] === "where")
	);
}

function isWorkspaceTable(path: string[]): boolean {
	return path.length === 2 && path[0] === "workspace" && (path[1] === "path" || path[1] === "cycle");
}

function tableStringField(table: AST.TOMLTable, name: string): string | undefined {
	const item = table.body.find((candidate) => keyPath(candidate.key).join(".") === name);
	return item && item.value.type === "TOMLValue" && item.value.kind === "string"
		? item.value.value
		: undefined;
}

function keyPath(key: AST.TOMLKey): string[] {
	return key.keys.map((part) => part.type === "TOMLBare" ? part.name : part.value);
}
