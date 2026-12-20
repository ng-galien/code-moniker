import { existsSync, readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { langByMetadataTag } from "../shared/languages";
import { parseScenarioFrontMatter, type ScenarioCatalogItem } from "../shared/scenario";
import { repoCheckoutRoot } from "./paths";

export function loadScenarioCatalog(workspaceRoot: string | null): ScenarioCatalogItem[] {
	const searchRoots = [...new Set([workspaceRoot, repoCheckoutRoot()].filter((r): r is string => Boolean(r)))];
	const items: ScenarioCatalogItem[] = [];
	const seen = new Set<string>();

	const groups: Array<{ category: "learn" | "sample"; relDir: string }> = [
		{ category: "learn", relDir: path.join("crates", "cli", "assets", "learn") },
		{ category: "learn", relDir: path.join("samples", "learn") },
		{ category: "sample", relDir: path.join("samples", "catalog") },
	];

	for (const root of searchRoots) {
		for (const group of groups) {
			const dir = path.join(root, group.relDir);
			if (!existsSync(dir)) continue;
			let entries: string[];
			try {
				entries = readdirSync(dir).filter((name) => name.endsWith(".cm.md")).sort();
			} catch {
				continue;
			}
			for (const fileName of entries) {
				const full = path.join(dir, fileName);
				let document: string;
				try {
					document = readFileSync(full, "utf8");
				} catch {
					continue;
				}
				const meta = parseScenarioFrontMatter(document);
				const name = meta.name || fileName.replace(/\.cm\.md$/, "");
				const id = `${group.category}:${name}`;
				if (seen.has(id) || meta.published === "false") continue;
				seen.add(id);
				items.push({
					id,
					category: group.category,
					name,
					title: meta.title?.trim() || name,
					langId: meta.lang ? langByMetadataTag(meta.lang)?.id : undefined,
					blurb: meta.blurb?.trim() || meta.summary?.trim() || `Scénario ${name}.`,
					learnPath: meta.learn_path?.trim() || undefined,
					learnOrder: meta.learn_order ? Number.parseInt(meta.learn_order, 10) : undefined,
					tags: (meta.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean),
					document,
					sourceFile: path.relative(root, full),
				});
			}
		}
	}

	return items.sort((a, b) => {
		if (a.category !== b.category) return a.category === "learn" ? -1 : 1;
		const orderDiff = (a.learnOrder ?? 999) - (b.learnOrder ?? 999);
		return orderDiff !== 0 ? orderDiff : a.title.localeCompare(b.title);
	});
}
