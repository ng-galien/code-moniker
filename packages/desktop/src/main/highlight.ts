import { createHighlighterCore, type HighlighterCore, type ThemeRegistrationRaw } from "@shikijs/core";
import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";
import c from "@shikijs/langs/c";
import cpp from "@shikijs/langs/cpp";
import csharp from "@shikijs/langs/csharp";
import css from "@shikijs/langs/css";
import go from "@shikijs/langs/go";
import html from "@shikijs/langs/html";
import java from "@shikijs/langs/java";
import javascript from "@shikijs/langs/javascript";
import json from "@shikijs/langs/json";
import jsx from "@shikijs/langs/jsx";
import kotlin from "@shikijs/langs/kotlin";
import markdown from "@shikijs/langs/markdown";
import python from "@shikijs/langs/python";
import rust from "@shikijs/langs/rust";
import shellscript from "@shikijs/langs/shellscript";
import sql from "@shikijs/langs/sql";
import toml from "@shikijs/langs/toml";
import tsx from "@shikijs/langs/tsx";
import typescript from "@shikijs/langs/typescript";
import yaml from "@shikijs/langs/yaml";
import { open, readFile, stat } from "node:fs/promises";
import { shikiLanguageFor } from "../shared/languages";
import type { HighlightedLine, HighlightedSnippet, HighlightedToken } from "../shared/protocol";
import { resolveSafeWorkspacePath, toFsPath } from "./paths";

const THEME_NAME = "mineral-slate";
const MAX_CACHE_ENTRIES = 24;
const MAX_LINES = 15_000;
const MAX_BYTES = 1_572_864; // 1.5 MiB
const MAX_LINE_CHARS_FOR_TOKENIZE = 4_000;

// Complete cool mineral/slate Shiki theme with distinct visual hierarchy.
export const MINERAL_SHIKI_THEME: ThemeRegistrationRaw = {
	name: THEME_NAME,
	type: "light",
	fg: "#1E293B",
	bg: "#FFFFFF",
	colors: {
		"editor.background": "#FFFFFF",
		"editor.foreground": "#1E293B",
	},
	settings: [
		{
			scope: ["source", "text"],
			settings: { foreground: "#1E293B" },
		},
		{
			scope: [
				"comment",
				"punctuation.definition.comment",
				"comment.line",
				"comment.block",
				"string.quoted.docstring",
				"comment.block.documentation",
			],
			settings: { foreground: "#64748B", fontStyle: "italic" },
		},
		{
			scope: [
				"keyword",
				"storage",
				"storage.type",
				"meta.preprocessor",
				"keyword.other.directive",
			],
			settings: { foreground: "#1D4ED8" },
		},
		{
			scope: [
				"keyword.control",
				"storage.modifier",
				"variable.language",
				"keyword.operator.new",
				"keyword.operator.expression",
				"keyword.operator.logical.python",
				"keyword.operator.wordlike",
				"keyword.other.using",
			],
			settings: { foreground: "#2563EB" },
		},
		{
			scope: [
				"entity.name.type",
				"entity.name.class",
				"entity.name.struct",
				"entity.name.enum",
				"entity.name.trait",
				"entity.name.interface",
				"entity.name.namespace",
				"entity.other.inherited-class",
				"support.type",
				"support.class",
				"storage.type.numeric.go",
				"storage.type.byte.go",
				"storage.type.boolean.go",
				"storage.type.string.go",
				"storage.type.primitive",
				"meta.type.annotation entity.name.type",
				"meta.type.name",
			],
			settings: { foreground: "#0369A1" },
		},
		{
			scope: [
				"entity.name.function",
				"entity.name.method",
				"support.function",
				"meta.function-call entity.name.function",
				"meta.function-call.generic",
				"entity.name.function.member",
			],
			settings: { foreground: "#0F172A", fontStyle: "bold" },
		},
		{
			scope: [
				"string",
				"string.quoted",
				"string.template",
				"string.regexp",
				"punctuation.definition.string",
				"punctuation.definition.string.begin",
				"punctuation.definition.string.end",
				"markup.inline.raw",
				"markup.fenced_code",
			],
			settings: { foreground: "#0F766E" },
		},
		{
			scope: [
				"constant.numeric",
				"constant.language",
				"constant.character",
				"constant.other",
				"entity.name.constant",
				"variable.other.constant",
				"variable.other.enummember",
				"support.constant",
				"keyword.other.unit",
			],
			settings: { foreground: "#4338CA" },
		},
		{
			scope: [
				"meta.attribute",
				"entity.name.attribute",
				"entity.other.attribute-name",
				"entity.name.tag",
				"entity.name.selector",
				"support.macro",
				"entity.name.function.macro",
				"meta.annotation",
				"punctuation.definition.attribute",
				"punctuation.definition.annotation",
				"meta.decorator",
				"entity.name.function.decorator",
			],
			settings: { foreground: "#0E7490" },
		},
		{
			scope: [
				"variable",
				"variable.parameter",
				"variable.other",
				"entity.name.variable",
				"meta.definition.variable.name",
				"support.variable",
			],
			settings: { foreground: "#1E293B" },
		},
		{
			scope: [
				"variable.other.property",
				"variable.other.object.property",
				"variable.other.member",
				"support.variable.property",
				"meta.object-literal.key",
				"support.type.property-name",
				"support.type.property-name.json",
				"entity.name.tag.yaml",
				"source.toml support.type.property-name",
			],
			settings: { foreground: "#334155" },
		},
		{
			scope: [
				"punctuation",
				"keyword.operator",
				"meta.brace",
				"punctuation.separator",
				"punctuation.terminator",
				"punctuation.accessor",
				"punctuation.definition.tag",
				"punctuation.section.embedded",
				"punctuation.definition.template-expression",
			],
			settings: { foreground: "#475569" },
		},
		{
			scope: ["markup.heading", "entity.name.section"],
			settings: { foreground: "#1D4ED8", fontStyle: "bold" },
		},
		{
			scope: ["markup.bold", "strong"],
			settings: { fontStyle: "bold", foreground: "#0F172A" },
		},
		{
			scope: ["markup.italic", "emphasis"],
			settings: { fontStyle: "italic", foreground: "#334155" },
		},
		{
			scope: ["invalid", "invalid.illegal"],
			settings: { foreground: "#B42318" },
		},
		{
			scope: ["markup.inserted"],
			settings: { foreground: "#15803D" },
		},
		{
			scope: ["markup.deleted"],
			settings: { foreground: "#B42318" },
		},
		{
			scope: ["constant.character.escape"],
			settings: { foreground: "#4338CA", fontStyle: "bold" },
		},
	],
};

export interface TokenizedSourceFile {
	file: string;
	language: string;
	totalLines: number;
	byteSize: number;
	truncated: boolean;
	lines: HighlightedLine[];
}

interface CacheEntry extends TokenizedSourceFile {
	mtimeMs: number;
}

const fileCache = new Map<string, CacheEntry>();
let highlighterPromise: Promise<HighlighterCore> | undefined;

function getHighlighter(): Promise<HighlighterCore> {
	highlighterPromise ??= createHighlighterCore({
		themes: [MINERAL_SHIKI_THEME],
		langs: [
			c, cpp, csharp, css, go, html, java, javascript, json, jsx,
			kotlin, markdown, python, rust, shellscript, sql, toml, tsx, typescript, yaml,
		],
		engine: createJavaScriptRegexEngine(),
	});
	return highlighterPromise;
}

function plainLines(firstLine: number, rawLines: string[]): HighlightedLine[] {
	return rawLines.map((text, idx) => ({
		number: firstLine + idx,
		text,
		tokens: [{ text, color: "#1E293B" }],
	}));
}

async function tokenizeLines(
	firstLine: number,
	rawLines: string[],
	lang: string,
): Promise<HighlightedLine[]> {
	if (rawLines.length === 0) return [];
	if (lang === "text" || rawLines.some((l) => l.length > MAX_LINE_CHARS_FOR_TOKENIZE)) {
		return plainLines(firstLine, rawLines);
	}
	try {
		const highlighter = await getHighlighter();
		const code = rawLines.join("\n");
		const tokenized = highlighter.codeToTokensBase(code, {
			lang: lang as never,
			theme: THEME_NAME,
		});
		return rawLines.map((text, idx) => {
			const rawTokens = tokenized[idx] ?? [];
			const tokens: HighlightedToken[] =
				rawTokens.length > 0
					? rawTokens.map((t) => ({
						text: t.content,
						color: t.color ?? "#1E293B",
						fontStyle: t.fontStyle,
					}))
					: [{ text, color: "#1E293B" }];
			return { number: firstLine + idx, text, tokens };
		});
	} catch {
		return plainLines(firstLine, rawLines);
	}
}

export async function highlightCodeLines(
	file: string,
	firstLine: number,
	rawLines: string[],
	language?: string,
): Promise<HighlightedSnippet> {
	const lang = shikiLanguageFor(language, file);
	const lines = await tokenizeLines(firstLine, rawLines, lang);
	return {
		file,
		language: lang,
		firstLine,
		lastLine: firstLine + Math.max(0, rawLines.length - 1),
		totalLines: rawLines.length,
		lines,
	};
}

async function readFileBounded(absPath: string, sizeBytes: number): Promise<{ text: string; byteTruncated: boolean }> {
	if (sizeBytes <= MAX_BYTES) {
		return { text: await readFile(absPath, "utf8"), byteTruncated: false };
	}
	const handle = await open(absPath, "r");
	try {
		const buffer = Buffer.allocUnsafe(MAX_BYTES);
		const { bytesRead } = await handle.read(buffer, 0, MAX_BYTES, 0);
		return {
			text: buffer.subarray(0, bytesRead).toString("utf8").replace(/\uFFFD$/, ""),
			byteTruncated: true,
		};
	} finally {
		await handle.close();
	}
}

function setCacheEntry(key: string, entry: CacheEntry): void {
	if (fileCache.has(key)) fileCache.delete(key);
	fileCache.set(key, entry);
	while (fileCache.size > MAX_CACHE_ENTRIES) {
		const oldest = fileCache.keys().next().value;
		if (oldest === undefined) break;
		fileCache.delete(oldest);
	}
}

export async function tokenizeSourceFile(
	root: string,
	file: string,
	language?: string,
): Promise<TokenizedSourceFile> {
	const resolved = resolveSafeWorkspacePath(root, file);
	if (!resolved) {
		throw new Error("Chemin de fichier invalide ou hors de l'espace de travail.");
	}
	const { absPath, relPath } = resolved;
	const fileStat = await stat(absPath);
	if (!fileStat.isFile()) {
		throw new Error("La cible demandée n'est pas un fichier.");
	}

	const cached = fileCache.get(absPath);
	if (cached && cached.mtimeMs === fileStat.mtimeMs && cached.byteSize === fileStat.size) {
		// Refresh LRU position.
		fileCache.delete(absPath);
		fileCache.set(absPath, cached);
		return { ...cached, file: relPath };
	}

	const lang = shikiLanguageFor(language, relPath);
	const { text, byteTruncated } = await readFileBounded(absPath, fileStat.size);
	const allLines = text.split(/\r?\n/);
	const lineTruncated = allLines.length > MAX_LINES;
	const sliced = lineTruncated ? allLines.slice(0, MAX_LINES) : allLines;
	const lines = await tokenizeLines(1, sliced, lang);

	const entry: CacheEntry = {
		mtimeMs: fileStat.mtimeMs,
		file: relPath,
		language: lang,
		totalLines: allLines.length,
		byteSize: fileStat.size,
		truncated: byteTruncated || lineTruncated,
		lines,
	};
	setCacheEntry(absPath, entry);
	return entry;
}

export async function highlightFileRange(
	root: string,
	file: string,
	lineRange?: [number, number] | null,
	contextLines = 6,
	language?: string,
): Promise<HighlightedSnippet | null> {
	try {
		const target = toFsPath(root, file);
		const full = await tokenizeSourceFile(root, target, language);
		const maxLine = Math.max(1, full.lines.length);
		const startLine = lineRange ? Math.max(1, Math.min(maxLine, lineRange[0] - contextLines)) : 1;
		const endLine = lineRange
			? Math.min(maxLine, Math.max(startLine, lineRange[1] + contextLines))
			: Math.min(maxLine, 120);
		return {
			file: full.file,
			language: full.language,
			firstLine: startLine,
			lastLine: endLine,
			totalLines: full.totalLines,
			byteSize: full.byteSize,
			truncated: full.truncated,
			lines: full.lines.slice(startLine - 1, endLine),
		};
	} catch {
		return null;
	}
}
