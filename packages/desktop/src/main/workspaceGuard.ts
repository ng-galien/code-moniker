import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";

export const PROJECT_ROOT_MARKERS = [
	".git",
	".code-moniker.toml",
	"Cargo.toml",
	"package.json",
	"pyproject.toml",
	"go.mod",
	"pom.xml",
	"build.gradle",
	"build.gradle.kts",
	"composer.json",
	"Gemfile",
	"CMakeLists.txt",
	"Makefile",
	"tsconfig.json",
	"deno.json",
] as const;

export type WorkspaceRootValidation =
	| { ok: true; resolved: string }
	| { ok: false; reason: string };

export function validateWorkspaceRoot(
	root: string,
	options: { homeDir?: string } = {},
): WorkspaceRootValidation {
	const trimmed = root.trim();
	if (!trimmed) {
		return { ok: false, reason: "Chemin de dépôt vide." };
	}

	const candidate = path.resolve(trimmed);
	if (!existsSync(candidate)) {
		return { ok: false, reason: `Dossier introuvable : ${candidate}` };
	}

	let resolved = candidate;
	try {
		resolved = realpathSync(candidate);
	} catch {
		resolved = candidate;
	}

	try {
		if (!statSync(resolved).isDirectory()) {
			return { ok: false, reason: `Le chemin n'est pas un dossier : ${resolved}` };
		}
	} catch {
		return { ok: false, reason: `Dossier inaccessible : ${resolved}` };
	}

	if (path.dirname(resolved) === resolved) {
		return {
			ok: false,
			reason: `Refus d'indexer la racine du système (${resolved}). Sélectionnez un dépôt précis.`,
		};
	}

	const rawHome = options.homeDir ?? homedir();
	if (rawHome) {
		let resolvedHome = path.resolve(rawHome);
		try {
			resolvedHome = realpathSync(resolvedHome);
		} catch {
			// Keep resolvedHome fallback when home path cannot be canonicalized.
		}
		if (resolved === resolvedHome) {
			return {
				ok: false,
				reason: `Refus d'indexer le dossier personnel (${resolved}). Un démon se lance par racine de projet Git : sélectionnez un dépôt.`,
			};
		}
	}

	if (PROJECT_ROOT_MARKERS.some((marker) => existsSync(path.join(resolved, marker)))) {
		return { ok: true, resolved };
	}

	const childRepos: string[] = [];
	try {
		for (const entry of readdirSync(resolved, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			if (existsSync(path.join(resolved, entry.name, ".git"))) {
				childRepos.push(entry.name);
				if (childRepos.length >= 4) break;
			}
		}
	} catch {
		return { ok: true, resolved };
	}

	childRepos.sort((a, b) => a.localeCompare(b));
	if (childRepos.length >= 2) {
		const sample = childRepos.slice(0, 3).join(", ");
		return {
			ok: false,
			reason: `Refus d'indexer le dossier parent ${resolved} : il contient plusieurs dépôts Git (${sample}) sans être lui-même une racine de projet. Un démon se lance par racine de projet Git : sélectionnez l'un de ces dépôts. Pour indexer plusieurs projets ensemble, déclarez-les dans ${path.join(resolved, ".code-moniker.toml")} avec [[workspace.source_group]].`,
		};
	}

	return { ok: true, resolved };
}
