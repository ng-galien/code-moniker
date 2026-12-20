import { contextBridge, ipcRenderer } from "electron";
import { IPC, type DesktopApi, type DesktopCityCapture, type DesktopStatePush } from "../shared/protocol";

const api: DesktopApi = {
	getInitialState: () => ipcRenderer.invoke(IPC.getInitialState),
	listFleet: () => ipcRenderer.invoke(IPC.listFleet),
	selectWorkspace: (root) => ipcRenderer.invoke(IPC.selectWorkspace, root),
	openWorkspaceDialog: () => ipcRenderer.invoke(IPC.openWorkspaceDialog),
	refreshWorkspace: () => ipcRenderer.invoke(IPC.refreshWorkspace),
	reconnectWorkspace: () => ipcRenderer.invoke(IPC.reconnectWorkspace),
	stopDaemon: (root) => ipcRenderer.invoke(IPC.stopDaemon, root),
	setBinaryPath: (binaryPath) => ipcRenderer.invoke(IPC.setBinaryPath, binaryPath),
	onStateUpdate: (listener) => {
		const handler = (_event: Electron.IpcRendererEvent, payload: DesktopStatePush) => listener(payload);
		ipcRenderer.on(IPC.stateUpdate, handler);
		return () => ipcRenderer.removeListener(IPC.stateUpdate, handler);
	},

	captureCity: (options) => ipcRenderer.invoke(IPC.captureCity, options),
	onCityCapture: (listener) => {
		const handler = (_event: Electron.IpcRendererEvent, payload: DesktopCityCapture) => listener(payload);
		ipcRenderer.on(IPC.cityCapture, handler);
		return () => ipcRenderer.removeListener(IPC.cityCapture, handler);
	},

	getRulesPresets: () => ipcRenderer.invoke(IPC.getRulesPresets),
	runRulesCheck: (options) => ipcRenderer.invoke(IPC.runRulesCheck, options),
	savePresetConfig: (next) => ipcRenderer.invoke(IPC.savePresetConfig, next),
	initRulesFile: () => ipcRenderer.invoke(IPC.initRulesFile),
	evalSandbox: (options) => ipcRenderer.invoke(IPC.evalSandbox, options),
	queryWitnessPath: (options) => ipcRenderer.invoke(IPC.queryWitnessPath, options),
	queryWitnessCycle: (options) => ipcRenderer.invoke(IPC.queryWitnessCycle, options),
	highlightSnippet: (options) => ipcRenderer.invoke(IPC.highlightSnippet, options),

	listWorkspaceFiles: () => ipcRenderer.invoke(IPC.listWorkspaceFiles),
	readSourceFile: (options) => ipcRenderer.invoke(IPC.readSourceFile, options),

	identityChildren: (prefix, limit) => ipcRenderer.invoke(IPC.identityChildren, prefix, limit),
	searchSymbols: (options) => ipcRenderer.invoke(IPC.searchSymbols, options),
	symbolInsights: () => ipcRenderer.invoke(IPC.symbolInsights),
	symbolGraph: (focus, limit) => ipcRenderer.invoke(IPC.symbolGraph, focus, limit),
	symbolDetail: (uri, contextLines) => ipcRenderer.invoke(IPC.symbolDetail, uri, contextLines),
	syntaxTree: (focus, maxDepth, maxNodes) => ipcRenderer.invoke(IPC.syntaxTree, focus, maxDepth, maxNodes),
	syntaxParse: (language, source, maxDepth) => ipcRenderer.invoke(IPC.syntaxParse, language, source, maxDepth),

	runGitImpact: (options) => ipcRenderer.invoke(IPC.runGitImpact, options),
	loadSetupStatus: () => ipcRenderer.invoke(IPC.loadSetupStatus),
	runAgentAction: (options) => ipcRenderer.invoke(IPC.runAgentAction, options),
	listScenarios: () => ipcRenderer.invoke(IPC.listScenarios),
	runScenario: (document, targetFile) => ipcRenderer.invoke(IPC.runScenario, document, targetFile),
};

contextBridge.exposeInMainWorld("codeMoniker", api);
