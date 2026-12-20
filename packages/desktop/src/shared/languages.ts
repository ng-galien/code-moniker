// Language table shared across syntax highlighting, rule parsing, and scenarios.

export interface LangDef {
	id: string;
	shikiId: string;
	cliTag?: string;
	tomlSection?: string;
	label: string;
}

export const LANGS: readonly LangDef[] = [
	{ id: "rust", shikiId: "rust", cliTag: "rs", tomlSection: "rust", label: "Rust" },
	{ id: "typescript", shikiId: "typescript", cliTag: "ts", tomlSection: "ts", label: "TypeScript" },
	{ id: "tsx", shikiId: "tsx", cliTag: "tsx", tomlSection: "tsx", label: "TSX" },
	{ id: "javascript", shikiId: "javascript", cliTag: "js", tomlSection: "js", label: "JavaScript" },
	{ id: "jsx", shikiId: "jsx", cliTag: "jsx", tomlSection: "jsx", label: "JSX" },
	{ id: "astro", shikiId: "html", cliTag: "astro", tomlSection: "astro", label: "Astro" },
	{ id: "css", shikiId: "css", cliTag: "css", tomlSection: "css", label: "CSS" },
	{ id: "html", shikiId: "html", cliTag: "html", tomlSection: "html", label: "HTML" },
	{ id: "json", shikiId: "json", cliTag: "json", tomlSection: "json", label: "JSON" },
	{ id: "python", shikiId: "python", cliTag: "python", tomlSection: "python", label: "Python" },
	{ id: "go", shikiId: "go", cliTag: "go", tomlSection: "go", label: "Go" },
	{ id: "java", shikiId: "java", cliTag: "java", tomlSection: "java", label: "Java" },
	{ id: "kotlin", shikiId: "kotlin", cliTag: "kotlin", tomlSection: "kotlin", label: "Kotlin" },
	{ id: "c", shikiId: "c", cliTag: "c", tomlSection: "c", label: "C" },
	{ id: "cpp", shikiId: "cpp", cliTag: "cpp", tomlSection: "cpp", label: "C++" },
	{ id: "csharp", shikiId: "csharp", cliTag: "cs", tomlSection: "cs", label: "C#" },
	{ id: "sql", shikiId: "sql", cliTag: "sql", tomlSection: "sql", label: "SQL" },
	{ id: "toml", shikiId: "toml", label: "TOML" },
	{ id: "yaml", shikiId: "yaml", label: "YAML" },
	{ id: "markdown", shikiId: "markdown", label: "Markdown" },
];

export function langById(id: string): LangDef | undefined {
	return LANGS.find((lang) => lang.id === id);
}

export function langByMetadataTag(tag: string): LangDef | undefined {
	const lowered = tag.toLowerCase();
	return LANGS.find(
		(lang) => lang.id === lowered || lang.cliTag === lowered || lang.tomlSection === lowered,
	);
}

export function langByTomlSection(section: string): LangDef | undefined {
	return LANGS.find((lang) => lang.tomlSection === section);
}

export function shikiLanguageFor(language: string | undefined, file: string): string {
	const norm = (language ?? "").toLowerCase();
	if (norm === "typescriptreact") return "tsx";
	if (norm === "javascriptreact") return "jsx";
	if (norm === "rs") return "rust";
	if (norm === "ts") return "typescript";
	if (norm === "js") return "javascript";
	if (norm === "cs") return "csharp";
	const known = langByMetadataTag(norm);
	if (known) return known.shikiId;
	const ext = file.split(".").pop()?.toLowerCase() ?? "";
	const byExt = langByMetadataTag(ext);
	if (byExt) return byExt.shikiId;
	if (ext === "mts" || ext === "cts") return "typescript";
	if (ext === "mjs" || ext === "cjs") return "javascript";
	if (ext === "sh" || ext === "zsh") return "shellscript";
	if (ext === "yml") return "yaml";
	return "text";
}
