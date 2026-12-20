import { existsSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import Module from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(here, "..");
const packagesRoot = path.resolve(desktopRoot, "..");
const rendererDir = path.join(desktopRoot, "dist", "renderer");
const clientRoot = path.join(packagesRoot, "client");
const cityMapRoot = path.join(packagesRoot, "city-map");

const UNDEFINED_SENTINEL = "__cmBenchUndefined";

const MIME_TYPES = {
	".html": "text/html; charset=utf-8",
	".js": "application/javascript; charset=utf-8",
	".mjs": "application/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".map": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
};

const USAGE = [
	"Usage: node bench/server.mjs --workspace <repo-path> [--port <port>] [--host <host>]",
	"",
	"Options:",
	"  --workspace <path>  Chemin du dépôt cible (ou variable CODE_MONIKER_DESKTOP_WORKSPACE).",
	"  --port <port>       Port HTTP loopback (défaut: PORT / APP_PORT / 4476).",
	"  --host <host>       Hôte d'écoute (défaut: HOST / 127.0.0.1).",
	"  -h, --help          Affiche cette aide sans démarrer de serveur ni de démon.",
].join("\n");

function parseCliArgs(argv) {
	let port;
	let host;
	let workspace;
	let help = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "-h" || arg === "--help") {
			help = true;
		} else if (arg === "--port") {
			if (!argv[i + 1] || argv[i + 1].startsWith("-")) {
				throw new Error("Valeur manquante pour --port.");
			}
			port = Number(argv[++i]);
		} else if (arg.startsWith("--port=")) {
			port = Number(arg.slice("--port=".length));
		} else if (arg === "--host") {
			if (!argv[i + 1] || argv[i + 1].startsWith("-")) {
				throw new Error("Valeur manquante pour --host.");
			}
			host = argv[++i];
		} else if (arg.startsWith("--host=")) {
			host = arg.slice("--host=".length);
		} else if (arg === "--workspace") {
			if (!argv[i + 1] || argv[i + 1].startsWith("-")) {
				throw new Error("Valeur manquante pour --workspace.");
			}
			workspace = argv[++i];
		} else if (arg.startsWith("--workspace=")) {
			workspace = arg.slice("--workspace=".length);
		} else {
			throw new Error(`Argument inconnu : ${arg}`);
		}
	}
	return { port, host, workspace, help };
}

async function loadDesktopModules() {
	const result = await esbuild.build({
		stdin: {
			contents: [
				'export { DesktopBackend } from "../src/main/service";',
				'export { validateWorkspaceRoot } from "../src/main/workspaceGuard";',
				'export { IPC } from "../src/shared/protocol";',
			].join("\n"),
			resolveDir: here,
			sourcefile: "bench-backend-entry.ts",
			loader: "ts",
		},
		bundle: true,
		write: false,
		platform: "node",
		format: "cjs",
		target: "node22",
		sourcemap: "inline",
		alias: {
			"@code-moniker/city-map/node": path.join(cityMapRoot, "dist", "node.js"),
			"@code-moniker/client/node": path.join(clientRoot, "dist", "node.cjs"),
			"@code-moniker/client": path.join(clientRoot, "dist", "index.cjs"),
		},
		external: ["electron", "ws", "bufferutil", "utf-8-validate"],
		logLevel: "warning",
	});

	const virtualFile = path.join(here, ".bench-backend-virtual.cjs");
	const compiled = new Module(virtualFile);
	compiled.filename = virtualFile;
	compiled.paths = Module._nodeModulePaths(desktopRoot);
	compiled._compile(result.outputFiles[0].text, virtualFile);
	return compiled.exports;
}

function encodeArgValue(value) {
	return value === undefined ? { [UNDEFINED_SENTINEL]: true } : value;
}

function decodeArgValue(value) {
	if (
		value &&
		typeof value === "object" &&
		!Array.isArray(value) &&
		Object.keys(value).length === 1 &&
		value[UNDEFINED_SENTINEL] === true
	) {
		return undefined;
	}
	return value;
}

function buildBridgeScript(ipcChannels, pushChannels) {
	const payload = JSON.stringify({
		ipc: ipcChannels,
		push: pushChannels,
		undefinedKey: UNDEFINED_SENTINEL,
	});
	return `(() => {
	const cfg = ${payload};
	const listeners = {
		stateUpdate: new Set(),
		cityCapture: new Set(),
	};
	let eventSource = null;

	function ensureEvents() {
		if (eventSource) return;
		eventSource = new EventSource("/api/events");
		eventSource.addEventListener("stateUpdate", (event) => {
			try {
				const data = JSON.parse(event.data);
				for (const fn of listeners.stateUpdate) fn(data);
			} catch (err) {
				console.error("stateUpdate parse error:", err);
			}
		});
		eventSource.addEventListener("cityCapture", (event) => {
			try {
				const data = JSON.parse(event.data);
				for (const fn of listeners.cityCapture) fn(data);
			} catch (err) {
				console.error("cityCapture parse error:", err);
			}
		});
	}

	function subscribe(kind, listener) {
		ensureEvents();
		listeners[kind].add(listener);
		return () => listeners[kind].delete(listener);
	}

	async function invoke(channel, ...rawArgs) {
		const args = rawArgs.map((value) =>
			value === undefined ? { [cfg.undefinedKey]: true } : value
		);
		const response = await fetch("/api/ipc/" + encodeURIComponent(channel), {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ args }),
		});
		const body = await response.json().catch(() => ({
			ok: false,
			error: "Réponse JSON invalide du serveur de banc",
		}));
		if (!response.ok || !body.ok) {
			throw new Error(body.error || "Erreur IPC HTTP " + response.status);
		}
		return body.hasResult ? body.result : undefined;
	}

	const api = {};
	for (const [key, channel] of Object.entries(cfg.ipc)) {
		if (key === cfg.push.stateUpdateKey) {
			api.onStateUpdate = (listener) => subscribe("stateUpdate", listener);
		} else if (key === cfg.push.cityCaptureKey) {
			api.onCityCapture = (listener) => subscribe("cityCapture", listener);
		} else {
			api[key] = (...args) => invoke(channel, ...args);
		}
	}
	Object.defineProperty(window, "codeMoniker", {
		value: Object.freeze(api),
		writable: false,
		configurable: false,
	});
	ensureEvents();
})();
`;
}

function readJsonBody(req, limitBytes = 16 * 1024 * 1024) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		req.on("data", (chunk) => {
			size += chunk.length;
			if (size > limitBytes) {
				reject(new Error("Corps de requête trop volumineux."));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			if (chunks.length === 0) {
				resolve({});
				return;
			}
			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
			} catch {
				reject(new Error("JSON invalide."));
			}
		});
		req.on("error", reject);
	});
}

function sendJson(res, status, data) {
	const body = JSON.stringify(data);
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		"Cache-Control": "no-store",
	});
	res.end(body);
}

function resolveStaticPath(urlPath) {
	const clean = urlPath === "/" ? "/index.html" : urlPath;
	let decoded;
	try {
		decoded = decodeURIComponent(clean);
	} catch {
		return null;
	}
	const resolved = path.resolve(rendererDir, "." + decoded);
	const rel = path.relative(rendererDir, resolved);
	if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
	return resolved;
}

function buildHandlers(backend, IPC) {
	const handlers = new Map([
		[IPC.getInitialState, () => backend.getInitialState()],
		[IPC.listFleet, () => backend.listFleet()],
		[IPC.selectWorkspace, (root) => backend.selectWorkspace(root)],
		[IPC.openWorkspaceDialog, () => null],
		[IPC.refreshWorkspace, () => backend.refreshWorkspace()],
		[IPC.reconnectWorkspace, () => backend.reconnectWorkspace()],
		[IPC.stopDaemon, (root) => backend.stopDaemon(root)],
		[IPC.setBinaryPath, (binaryPath) => backend.setBinaryPath(binaryPath)],
		[IPC.captureCity, (options) => backend.captureCity(options)],
		[IPC.getRulesPresets, () => backend.getRulesPresets()],
		[IPC.runRulesCheck, (options) => backend.runRulesCheck(options)],
		[IPC.savePresetConfig, (next) => backend.savePresetConfig(next)],
		[IPC.initRulesFile, () => backend.initRulesFile()],
		[IPC.evalSandbox, (options) => backend.evalSandbox(options)],
		[IPC.queryWitnessPath, (options) => backend.queryWitnessPath(options)],
		[IPC.queryWitnessCycle, (options) => backend.queryWitnessCycle(options)],
		[IPC.highlightSnippet, (options) => backend.highlightSnippet(options)],
		[IPC.listWorkspaceFiles, () => backend.listWorkspaceFiles()],
		[IPC.readSourceFile, (options) => backend.readSourceFile(options)],
		[IPC.identityChildren, (prefix, limit) => backend.identityChildren(prefix, limit)],
		[IPC.searchSymbols, (options) => backend.searchSymbols(options)],
		[IPC.symbolInsights, () => backend.symbolInsights()],
		[IPC.symbolGraph, (focus, limit) => backend.symbolGraph(focus, limit)],
		[IPC.symbolDetail, (uri, contextLines) => backend.symbolDetail(uri, contextLines)],
		[IPC.syntaxTree, (focus, maxDepth, maxNodes) => backend.syntaxTree(focus, maxDepth, maxNodes)],
		[IPC.syntaxParse, (language, source, maxDepth) => backend.syntaxParse(language, source, maxDepth)],
		[IPC.runGitImpact, (options) => backend.runGitImpact(options)],
		[IPC.loadSetupStatus, () => backend.loadSetupStatus()],
		[IPC.runAgentAction, (options) => backend.runAgentAction(options)],
		[IPC.listScenarios, () => backend.listScenarios()],
		[IPC.runScenario, (document, targetFile) => backend.runScenario(document, targetFile)],
	]);

	// Keep the handler table strictly synchronized with src/shared/protocol.ts.
	const pushChannels = new Set([IPC.stateUpdate, IPC.cityCapture]);
	const missing = [];
	for (const [key, channel] of Object.entries(IPC)) {
		if (pushChannels.has(channel)) continue;
		if (typeof backend[key] === "function" && !handlers.has(channel)) {
			handlers.set(channel, (...args) => backend[key](...args));
		} else if (!handlers.has(channel)) {
			missing.push(`${key} (${channel})`);
		}
	}
	if (missing.length > 0) {
		throw new Error(`Canaux IPC non raccordés : ${missing.join(", ")}`);
	}
	return handlers;
}

function injectBridgeTag(html) {
	const tag = '\t\t<script src="./__bench/bridge.js"></script>\n';
	const appTag = '<script src="./app.js"></script>';
	if (html.includes(appTag)) {
		return html.replace(appTag, `${tag}\t\t${appTag}`);
	}
	return html.replace("</body>", `${tag}\t</body>`);
}

async function main() {
	let cli;
	try {
		cli = parseCliArgs(process.argv.slice(2));
	} catch (error) {
		console.error(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
		process.exit(2);
	}
	if (cli.help) {
		console.log(USAGE);
		process.exit(0);
	}
	const host = cli.host || process.env.HOST || "127.0.0.1";
	const rawPort = cli.port ?? Number(process.env.PORT || process.env.APP_PORT || 4476);
	const port = Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65535 ? rawPort : 4476;
	const rawWorkspace = cli.workspace || process.env.CODE_MONIKER_DESKTOP_WORKSPACE;
	if (!rawWorkspace || !rawWorkspace.trim()) {
		console.error(`Paramètre --workspace (ou CODE_MONIKER_DESKTOP_WORKSPACE) requis.\n\n${USAGE}`);
		process.exit(2);
	}
	const workspace = path.resolve(rawWorkspace);

	if (!existsSync(path.join(rendererDir, "index.html"))) {
		throw new Error("dist/renderer/index.html introuvable. Lancez npm run build dans packages/desktop.");
	}

	const { DesktopBackend, validateWorkspaceRoot, IPC } = await loadDesktopModules();
	const check = validateWorkspaceRoot(workspace);
	if (!check.ok) {
		console.error(check.reason);
		process.exit(2);
	}
	const validWorkspace = check.resolved;
	const sseClients = new Set();

	let initDone = false;
	let initError = null;

	function broadcast(eventName, payload) {
		const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
		for (const res of sseClients) {
			if (!res.writableEnded) {
				res.write(frame);
			}
		}
	}

	const backend = new DesktopBackend(
		{
			onPush: (payload) => broadcast("stateUpdate", payload),
			onCityCapture: (capture) => broadcast("cityCapture", capture),
		},
		{ initialWorkspace: validWorkspace },
	);
	const handlers = buildHandlers(backend, IPC);
	const bridgeScript = buildBridgeScript(IPC, {
		stateUpdateKey: "stateUpdate",
		cityCaptureKey: "cityCapture",
	});

	const server = http.createServer(async (req, res) => {
		const method = req.method || "GET";
		const url = new URL(req.url || "/", `http://${host}:${port || 80}`);
		const pathname = url.pathname;

		if (method === "GET" && pathname === "/health") {
			const snapshot = backend.getInitialState().active;
			const phaseReady = !snapshot.phase || snapshot.phase === "ready" || snapshot.phase === "refreshing";
			const isReady = initDone && snapshot.connectionStatus === "connected" && phaseReady;
			if (isReady) {
				sendJson(res, 200, {
					ok: true,
					workspace: snapshot.root || workspace,
					ready: true,
					connectionStatus: snapshot.connectionStatus,
					phase: snapshot.phase ?? null,
				});
			} else {
				sendJson(res, 503, {
					ok: false,
					workspace: snapshot.root || workspace,
					ready: false,
					connectionStatus: snapshot.connectionStatus,
					phase: snapshot.phase ?? null,
					error: initError || snapshot.lastError || null,
				});
			}
			return;
		}

		if (method === "GET" && pathname === "/__bench/bridge.js") {
			res.writeHead(200, {
				"Content-Type": "application/javascript; charset=utf-8",
				"Cache-Control": "no-store",
			});
			res.end(bridgeScript);
			return;
		}

		if (method === "GET" && pathname === "/api/events") {
			res.writeHead(200, {
				"Content-Type": "text/event-stream; charset=utf-8",
				"Cache-Control": "no-cache, no-transform",
				Connection: "keep-alive",
			});
			res.write(": connected\n\n");
			sseClients.add(res);
			req.on("close", () => {
				sseClients.delete(res);
			});
			return;
		}

		if (method === "POST" && pathname.startsWith("/api/ipc/")) {
			const channel = decodeURIComponent(pathname.slice("/api/ipc/".length));
			const handler = handlers.get(channel);
			if (!handler) {
				sendJson(res, 404, { ok: false, error: `Canal IPC inconnu : ${channel}` });
				return;
			}
			let body;
			try {
				body = await readJsonBody(req);
			} catch (error) {
				sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
				return;
			}
			const rawArgs = Array.isArray(body) ? body : Array.isArray(body?.args) ? body.args : [];
			const args = rawArgs.map(decodeArgValue);
			try {
				const result = await handler(...args);
				if (result === undefined) {
					sendJson(res, 200, { ok: true, hasResult: false });
				} else {
					sendJson(res, 200, { ok: true, hasResult: true, result });
				}
			} catch (error) {
				sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
			}
			return;
		}

		if (method !== "GET" && method !== "HEAD") {
			sendJson(res, 405, { ok: false, error: "Méthode non autorisée." });
			return;
		}

		const staticPath = resolveStaticPath(pathname);
		if (!staticPath || !existsSync(staticPath) || !statSync(staticPath).isFile()) {
			sendJson(res, 404, { ok: false, error: "Ressource introuvable." });
			return;
		}

		if (pathname === "/" || pathname === "/index.html") {
			const html = injectBridgeTag(readFileSync(staticPath, "utf8"));
			res.writeHead(200, {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
			});
			res.end(method === "HEAD" ? undefined : html);
			return;
		}

		const ext = path.extname(staticPath).toLowerCase();
		const contentType = MIME_TYPES[ext] || "application/octet-stream";
		const data = readFileSync(staticPath);
		res.writeHead(200, {
			"Content-Type": contentType,
			"Cache-Control": ext === ".map" ? "no-store" : "no-cache",
		});
		res.end(method === "HEAD" ? undefined : data);
	});

	const pingTimer = setInterval(() => {
		for (const res of sseClients) {
			if (!res.writableEnded) res.write(": ping\n\n");
		}
	}, 15_000);
	pingTimer.unref();

	let shuttingDown = false;
	async function shutdown(signal) {
		if (shuttingDown) return;
		shuttingDown = true;
		clearInterval(pingTimer);
		for (const res of sseClients) {
			if (!res.writableEnded) res.end();
		}
		sseClients.clear();
		const closeHttp = new Promise((resolve) => {
			server.close(() => resolve());
			if (typeof server.closeAllConnections === "function") {
				server.closeAllConnections();
			}
		});
		try {
			await Promise.allSettled([backend.dispose(), closeHttp]);
		} finally {
			process.exit(signal === "SIGINT" ? 130 : 0);
		}
	}

	process.on("SIGINT", () => {
		void shutdown("SIGINT");
	});
	process.on("SIGTERM", () => {
		void shutdown("SIGTERM");
	});

	await new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, host, () => resolve());
	});

	const address = server.address();
	const actualPort = typeof address === "object" && address ? address.port : port;
	console.log(`code-moniker desktop bench listening on http://${host}:${actualPort} (workspace: ${validWorkspace})`);

	backend.start();
	try {
		const active = await backend.selectWorkspace(validWorkspace);
		initDone = true;
		if (active.connectionStatus === "connected") {
			console.log(`workspace initialized: ${active.root} (${active.connectionStatus}${active.phase ? `, ${active.phase}` : ""})`);
		} else {
			initError = active.lastError || `Connexion au démon en état ${active.connectionStatus}`;
			console.error(`workspace initialized with ${active.connectionStatus}: ${initError}`);
		}
	} catch (error) {
		initError = error instanceof Error ? error.message : String(error);
		console.error(`workspace initialization failed: ${initError}`);
	}
}

main().catch((error) => {
	console.error(error instanceof Error ? error.stack || error.message : String(error));
	process.exit(1);
});

export { encodeArgValue, decodeArgValue };
