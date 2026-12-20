import { readFile } from "node:fs/promises";
import { dirname, resolve, relative, isAbsolute } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { CityGraph, CityPackage } from "./model.js";

const toPosix = (p: string) => p.replaceAll("\\", "/").replace(/^\.\//, "");

async function mapConcurrent<T>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, Math.max(1, items.length)) },
    async () => {
      while (index < items.length) {
        const current = items[index++]!;
        await fn(current);
      }
    },
  );
  await Promise.all(workers);
}

/** Manifest ownership is explicit naming, not an inferred architectural role. */
export async function annotateSources(
  graph: CityGraph,
  root: string,
): Promise<CityGraph> {
  const absRoot = resolve(root);
  const paths = new Set<string>(["Cargo.toml", "package.json"]);
  try {
    const { stdout } = await promisify(execFile)(
      "git",
      [
        "-C",
        absRoot,
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        "--",
        "**/Cargo.toml",
        "**/package.json",
        "Cargo.toml",
        "package.json",
      ],
      { maxBuffer: 4_000_000 },
    );
    for (const raw of stdout.split("\0")) {
      const normalized = toPosix(raw);
      if (normalized) paths.add(normalized);
    }
  } catch {
    /* Non-Git projects still resolve the ancestors of indexed sources. */
  }
  const sourcePaths = new Map<string, string>();
  for (const n of graph.nodes) {
    if (!n.file) continue;
    const rawFile = toPosix(n.file);
    const candidateBase =
      n.root && isAbsolute(n.root) ? resolve(n.root) : absRoot;
    let rel = toPosix(relative(absRoot, resolve(candidateBase, rawFile)));
    if ((rel.startsWith("../") || isAbsolute(rel)) && !isAbsolute(rawFile)) {
      // Handle logical workspace labels or symlinked root aliases returned by graph.snapshot.
      rel = rawFile;
    }
    if (rel.startsWith("../") || isAbsolute(rel)) continue;
    sourcePaths.set(n.id, rel);
    let dir = dirname(rel);
    while (dir !== "." && dir !== "/") {
      const posixDir = toPosix(dir);
      paths.add(`${posixDir}/Cargo.toml`);
      paths.add(`${posixDir}/package.json`);
      const next = dirname(dir);
      if (next === dir) break;
      dir = next;
    }
  }
  const packages: CityPackage[] = [];
  const manifestList = [...paths].sort();
  await mapConcurrent(manifestList, 32, async (manifestPath) => {
    try {
      const source = await readFile(resolve(absRoot, manifestPath), "utf8");
      const cargo = manifestPath.endsWith("Cargo.toml");
      // Only a literal package.name is accepted. No guess for inherited/complex TOML.
      const section = source.match(
        /^\[package\]\s*\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m,
      )?.[1];
      const name = cargo
        ? section?.match(/^name\s*=\s*["']([^"']+)["']/m)?.[1]
        : (JSON.parse(source) as { name?: unknown }).name;
      if (typeof name !== "string" || !name) return;
      packages.push({
        id: manifestPath,
        name,
        directory: toPosix(dirname(manifestPath)),
        manifest: manifestPath,
        kind: cargo ? "cargo" : "npm",
      });
    } catch {
      /* Absent or unreadable manifests are not fabricated. */
    }
  });
  packages.sort((a, b) => a.id.localeCompare(b.id));
  const generated = new Map<string, string>();
  const uniqueFiles = [...new Set(sourcePaths.values())];
  await mapConcurrent(uniqueFiles, 32, async (relPath) => {
    try {
      const source = (await readFile(resolve(absRoot, relPath), "utf8")).slice(
        0,
        4096,
      );
      const header = source
        .split("\n")
        .slice(0, 35)
        .find(
          (line) =>
            /^\s*(?:\/\/|\/\*|\*|#|<!--)/.test(line) &&
            /auto[- ]?generated|generated\s+(?:by|file|from)|do not edit/i.test(
              line,
            ),
        );
      if (header) generated.set(relPath, header.trim());
    } catch {
      /* Missing source is retained without a generated-code claim. */
    }
  });
  const ordered = [...packages].sort(
    (a, b) =>
      b.directory.length - a.directory.length || a.id.localeCompare(b.id),
  );
  return {
    ...graph,
    packages,
    nodes: graph.nodes.map((n) => {
      const relPath = sourcePaths.get(n.id);
      const pkg =
        relPath &&
        ordered.find(
          (p) => p.directory === "." || relPath.startsWith(p.directory + "/"),
        );
      return {
        ...n,
        package: pkg ? pkg.id : undefined,
        generated: relPath ? generated.get(relPath) : undefined,
      };
    }),
  };
}
