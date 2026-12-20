import { existsSync, realpathSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export function toFsPath(root: string, p: string): string {
	return path.isAbsolute(p) ? p : path.join(root, p);
}

export function toRelative(root: string, p: string): string {
	return path.isAbsolute(p) ? path.relative(root, p) : p;
}

export function toRelativePosix(root: string | null | undefined, p: string): string {
	if (!p) return "";
	if (!root) return p.replace(/\\/g, "/");
	const rel = toRelative(root, p).replace(/\\/g, "/");
	return rel.startsWith("./") ? rel.slice(2) : rel;
}

export function resolveSafeWorkspacePath(
	root: string,
	rawFile: string,
): { relPath: string; absPath: string } | null {
	if (!root || !rawFile || rawFile.includes("\0")) return null;
	const resolvedRoot = path.resolve(root);
	const candidate = path.isAbsolute(rawFile)
		? path.resolve(rawFile)
		: path.resolve(resolvedRoot, rawFile);
	const rel = path.relative(resolvedRoot, candidate);
	if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
	try {
		const realRoot = realpathSync(resolvedRoot);
		const realCandidate = realpathSync(candidate);
		const realRel = path.relative(realRoot, realCandidate);
		if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) return null;
		return { relPath: rel.replace(/\\/g, "/"), absPath: realCandidate };
	} catch {
		return null;
	}
}

export function repoCheckoutRoot(): string | undefined {
	// Walk upward from __dirname to locate a source checkout carrying target/release/code-moniker.
	let current = __dirname;
	for (let i = 0; i < 6; i++) {
		if (
			existsSync(path.join(current, "Cargo.toml")) &&
			existsSync(path.join(current, "crates", "cli", "assets", "learn"))
		) {
			return current;
		}
		const parent = path.dirname(current);
		if (parent === current) break;
		current = parent;
	}
	return undefined;
}

export function binaryCandidates(override?: string | null): string[] {
	const executable = process.platform === "win32" ? "code-moniker.exe" : "code-moniker";
	const envOverride = process.env.CODE_MONIKER_BINARY?.trim();
	const explicit = override?.trim() || envOverride;
	if (explicit) {
		return [explicit];
	}
	const candidates: string[] = [];
	const checkout = repoCheckoutRoot();
	if (checkout) {
		const rel = path.join(checkout, "target", "release", executable);
		if (existsSync(rel)) candidates.push(rel);
		const dbg = path.join(checkout, "target", "debug", executable);
		if (existsSync(dbg)) candidates.push(dbg);
	}
	candidates.push("code-moniker");
	const cargoBin = path.join(os.homedir(), ".cargo", "bin", executable);
	if (existsSync(cargoBin)) candidates.push(cargoBin);
	return [...new Set(candidates)];
}

export function firstExistingBinary(override?: string | null): string {
	return binaryCandidates(override)[0] ?? "code-moniker";
}
