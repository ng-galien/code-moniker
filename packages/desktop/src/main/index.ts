import { app, BrowserWindow, dialog, ipcMain } from "electron";
import * as path from "node:path";
import { IPC } from "../shared/protocol";
import { DesktopBackend } from "./service";

let mainWindow: BrowserWindow | null = null;
let backend: DesktopBackend | null = null;

function createWindow() {
	const preloadPath = path.join(__dirname, "..", "preload", "index.cjs");
	const htmlPath = path.join(__dirname, "..", "renderer", "index.html");
	const headless = process.env.CODE_MONIKER_DESKTOP_SMOKE_TEST === "1";

	mainWindow = new BrowserWindow({
		width: 1480,
		height: 920,
		minWidth: 1080,
		minHeight: 680,
		show: !headless,
		backgroundColor: "#F8FAFC",
		title: "Code Moniker",
		webPreferences: {
			preload: preloadPath,
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			spellcheck: false,
		},
	});

	void mainWindow.loadFile(htmlPath);
	mainWindow.on("closed", () => {
		mainWindow = null;
	});
}

function registerIpc(service: DesktopBackend) {
	ipcMain.handle(IPC.getInitialState, () => service.getInitialState());
	ipcMain.handle(IPC.listFleet, () => service.listFleet());
	ipcMain.handle(IPC.selectWorkspace, (_e, root: string) => service.selectWorkspace(root));
	ipcMain.handle(IPC.openWorkspaceDialog, async () => {
		if (!mainWindow) return null;
		const result = await dialog.showOpenDialog(mainWindow, {
			title: "Ouvrir un dépôt local",
			properties: ["openDirectory"],
		});
		if (result.canceled || result.filePaths.length === 0) return null;
		return service.selectWorkspace(result.filePaths[0]);
	});
	ipcMain.handle(IPC.refreshWorkspace, () => service.refreshWorkspace());
	ipcMain.handle(IPC.reconnectWorkspace, () => service.reconnectWorkspace());
	ipcMain.handle(IPC.stopDaemon, (_e, root: string) => service.stopDaemon(root));
	ipcMain.handle(IPC.setBinaryPath, (_e, binaryPath: string | null) => service.setBinaryPath(binaryPath));

	ipcMain.handle(IPC.captureCity, (_e, options) => service.captureCity(options));

	ipcMain.handle(IPC.getRulesPresets, () => service.getRulesPresets());
	ipcMain.handle(IPC.runRulesCheck, (_e, options) => service.runRulesCheck(options));
	ipcMain.handle(IPC.savePresetConfig, (_e, next) => service.savePresetConfig(next));
	ipcMain.handle(IPC.initRulesFile, () => service.initRulesFile());
	ipcMain.handle(IPC.evalSandbox, (_e, options) => service.evalSandbox(options));
	ipcMain.handle(IPC.queryWitnessPath, (_e, options) => service.queryWitnessPath(options));
	ipcMain.handle(IPC.queryWitnessCycle, (_e, options) => service.queryWitnessCycle(options));
	ipcMain.handle(IPC.highlightSnippet, (_e, options) => service.highlightSnippet(options));

	ipcMain.handle(IPC.listWorkspaceFiles, () => service.listWorkspaceFiles());
	ipcMain.handle(IPC.readSourceFile, (_e, options) => service.readSourceFile(options));

	ipcMain.handle(IPC.identityChildren, (_e, prefix: string, limit?: number) => service.identityChildren(prefix, limit));
	ipcMain.handle(IPC.searchSymbols, (_e, options) => service.searchSymbols(options));
	ipcMain.handle(IPC.symbolInsights, () => service.symbolInsights());
	ipcMain.handle(IPC.symbolGraph, (_e, focus: string, limit?: number) => service.symbolGraph(focus, limit));
	ipcMain.handle(IPC.symbolDetail, (_e, uri: string, contextLines?: number) => service.symbolDetail(uri, contextLines));
	ipcMain.handle(IPC.syntaxTree, (_e, focus: string, maxDepth?: number, maxNodes?: number) => service.syntaxTree(focus, maxDepth, maxNodes));
	ipcMain.handle(IPC.syntaxParse, (_e, language: string, source: string, maxDepth?: number) => service.syntaxParse(language, source, maxDepth));

	ipcMain.handle(IPC.runGitImpact, (_e, options) => service.runGitImpact(options));
	ipcMain.handle(IPC.loadSetupStatus, () => service.loadSetupStatus());
	ipcMain.handle(IPC.runAgentAction, (_e, options) => service.runAgentAction(options));
	ipcMain.handle(IPC.listScenarios, () => service.listScenarios());
	ipcMain.handle(IPC.runScenario, (_e, document: string, targetFile?: string) => service.runScenario(document, targetFile));
}

app.whenReady().then(() => {
	backend = new DesktopBackend(
		{
			onPush: (payload) => {
				if (mainWindow && !mainWindow.isDestroyed()) {
					mainWindow.webContents.send(IPC.stateUpdate, payload);
				}
			},
			onCityCapture: (capture) => {
				if (mainWindow && !mainWindow.isDestroyed()) {
					mainWindow.webContents.send(IPC.cityCapture, capture);
				}
			},
		},
		{
			initialWorkspace: process.env.CODE_MONIKER_DESKTOP_WORKSPACE || null,
		},
	);
	registerIpc(backend);
	backend.start();
	createWindow();

	app.on("activate", () => {
		if (BrowserWindow.getAllWindows().length === 0) createWindow();
	});
});

app.on("window-all-closed", () => {
	if (process.platform !== "darwin") {
		app.quit();
	}
});

app.on("before-quit", () => {
	void backend?.dispose();
});
