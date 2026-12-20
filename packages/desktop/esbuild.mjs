import * as esbuild from "esbuild";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const watch = process.argv.includes("--watch");
const clientRoot = join(here, "..", "client");
const cityMapRoot = join(here, "..", "city-map");

const distDir = join(here, "dist");
mkdirSync(join(distDir, "main"), { recursive: true });
mkdirSync(join(distDir, "preload"), { recursive: true });
mkdirSync(join(distDir, "renderer"), { recursive: true });

function copyRendererHtml() {
	cpSync(
		join(here, "src", "renderer", "index.html"),
		join(distDir, "renderer", "index.html"),
	);
}

const mainConfig = {
	entryPoints: [join(here, "src", "main", "index.ts")],
	bundle: true,
	outfile: join(distDir, "main", "index.cjs"),
	platform: "node",
	format: "cjs",
	target: "node22",
	alias: {
		"@code-moniker/city-map/node": join(cityMapRoot, "dist", "node.js"),
		"@code-moniker/client/node": join(clientRoot, "dist", "node.cjs"),
		"@code-moniker/client": join(clientRoot, "dist", "index.cjs"),
	},
	external: ["electron", "ws", "bufferutil", "utf-8-validate"],
	sourcemap: true,
	logLevel: "info",
};

const preloadConfig = {
	entryPoints: [join(here, "src", "preload", "index.ts")],
	bundle: true,
	outfile: join(distDir, "preload", "index.cjs"),
	platform: "node",
	format: "cjs",
	target: "node22",
	external: ["electron"],
	sourcemap: true,
	logLevel: "info",
};

const rendererConfig = {
	entryPoints: [join(here, "src", "renderer", "index.tsx")],
	bundle: true,
	outfile: join(distDir, "renderer", "app.js"),
	platform: "browser",
	format: "iife",
	target: "es2023",
	jsx: "automatic",
	define: {
		"process.env.NODE_ENV": JSON.stringify("production"),
	},
	alias: {
		"@code-moniker/city-map/viewport": join(cityMapRoot, "dist", "viewport.js"),
		"@code-moniker/city-map/three": join(cityMapRoot, "dist", "three.js"),
		"@code-moniker/city-map": join(cityMapRoot, "dist", "index.js"),
		"@code-moniker/client": join(clientRoot, "dist", "index.js"),
	},
	loader: {
		".woff2": "dataurl",
		".svg": "dataurl",
	},
	minify: true,
	sourcemap: true,
	logLevel: "info",
};

// Pure shared modules compiled to ESM for fast Node unit testing.
const sharedTestConfig = {
	entryPoints: [
		join(here, "src", "shared", "status.ts"),
		join(here, "src", "shared", "identity.ts"),
		join(here, "src", "shared", "tomlConfig.ts"),
		join(here, "src", "shared", "scenario.ts"),
		join(here, "src", "shared", "agentStatus.ts"),
		join(here, "src", "shared", "usageModel.ts"),
		join(here, "src", "shared", "ruleReport.ts"),
		join(here, "src", "shared", "parseCallable.ts"),
		join(here, "src", "shared", "codeSearch.ts"),
		join(here, "src", "shared", "sourceTree.ts"),
		join(here, "src", "shared", "layoutState.ts"),
		join(here, "src", "main", "sessionSupport.ts"),
		join(here, "src", "main", "workspaceGuard.ts"),
	],
	bundle: true,
	outdir: join(distDir, "shared-test"),
	platform: "node",
	format: "esm",
	target: "node22",
	external: ["toml-eslint-parser", "@code-moniker/client"],
	logLevel: "warning",
};

async function run() {
	if (!watch) {
		rmSync(distDir, { recursive: true, force: true });
		mkdirSync(join(distDir, "main"), { recursive: true });
		mkdirSync(join(distDir, "preload"), { recursive: true });
		mkdirSync(join(distDir, "renderer"), { recursive: true });
	}
	copyRendererHtml();
	if (watch) {
		const contexts = await Promise.all([
			esbuild.context(mainConfig),
			esbuild.context(preloadConfig),
			esbuild.context(rendererConfig),
		]);
		await Promise.all(contexts.map((ctx) => ctx.watch()));
		return;
	}
	await Promise.all([
		esbuild.build(mainConfig),
		esbuild.build(preloadConfig),
		esbuild.build(rendererConfig),
		esbuild.build(sharedTestConfig),
	]);
}

run().catch((error) => {
	console.error(error);
	process.exit(1);
});
