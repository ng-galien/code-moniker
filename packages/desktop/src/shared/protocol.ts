// Typed IPC contract shared across Electron main, preload, and renderer.
import type { AgentClient, SetupSnapshot } from "./agentStatus";
import type {
	MinimalRuleReportEntry,
	MinimalRuleRow,
	MinimalViolation,
	RuleOverlayData,
} from "./ruleReport";
import type { ScenarioCatalogItem } from "./scenario";
import type { UiState } from "./status";
import type { PresetSelectionState } from "./tomlConfig";
import type { WorkspaceFileEntry } from "./sourceTree";

export type { WorkspaceFileEntry };

export type ViewId = "fleet" | "city" | "code" | "rules" | "symbols" | "impact";

export interface SourceTarget {
	file: string;
	line?: number;
	endLine?: number;
	symbolUri?: string;
	nonce: number;
}

export interface FleetDaemonEntry {
	id: string;
	workspaceRoot: string;
	workspaceRoots: string[];
	endpoint: string;
	pid: number;
	alive: boolean;
	fresh: boolean;
	version?: string;
	fingerprint?: string;
	heartbeatMs: number;
	state: UiState;
	phase?: string;
	generation?: number;
	symbolsCount?: number;
	filesCount?: number;
	referencesCount?: number;
	capabilities?: string[];
	protocolFault?: string;
	lastError?: string;
	isActive: boolean;
}

export interface ActiveWorkspaceSnapshot {
	root: string | null;
	roots: string[];
	endpoint?: string;
	pid?: number;
	connectionStatus: "disconnected" | "connecting" | "connected" | "error";
	phase?: string;
	state: UiState;
	generation?: number;
	filesCount?: number;
	symbolsCount?: number;
	referencesCount?: number;
	languages: Array<{ language: string; files: number; symbols: number }>;
	capabilities: { queries: string[]; commands: string[]; events: string[] };
	protocolFault?: string;
	lastError?: string;
	binaryPath?: string;
	updatedAt: string;
}

export interface PresetFeatureMeta {
	name: string;
	summary: string;
	defaultEnabled: boolean;
	languages: string[];
}

export interface PresetMeta {
	name: string;
	summary: string;
	languages: string[];
	features: PresetFeatureMeta[];
}

export interface RulesPresetsResponse {
	presets: PresetMeta[];
	config: PresetSelectionState;
	configPath: string;
	source: "daemon" | "cli" | "none";
	error?: string;
}

export interface RulesCheckResponse {
	state: UiState;
	summary: {
		filesScanned: number;
		filesWithViolations: number;
		totalViolations: number;
		totalErrors: number;
		totalWarnings: number;
		elapsedMs: number;
		failedRules: string[];
	};
	rules: MinimalRuleRow[];
	violations: MinimalViolation[];
	reportEntries: MinimalRuleReportEntry[];
	overlay: RuleOverlayData;
	checkedAt: string;
	error?: string;
}

export interface HighlightedToken {
	text: string;
	color?: string;
	fontStyle?: number;
}

export interface HighlightedLine {
	number: number;
	text: string;
	tokens: HighlightedToken[];
}

export interface HighlightedSnippet {
	file: string;
	language: string;
	firstLine: number;
	lastLine: number;
	totalLines?: number;
	byteSize?: number;
	truncated?: boolean;
	lines: HighlightedLine[];
}

export interface SourceFilePayload {
	file: string;
	language: string;
	totalLines: number;
	byteSize: number;
	truncated: boolean;
	lines: HighlightedLine[];
	symbols: SymbolRecord[];
	violations: MinimalViolation[];
}

export interface DesktopCityCapture {
	graph: {
		packages?: Array<{
			id: string;
			name: string;
			directory: string;
			manifest: string;
			kind: "cargo" | "npm";
		}>;
		nodes: Array<{
			id: string;
			uri: string;
			file: string;
			label: string;
			kind: string;
			root?: string;
			visibility?: string;
			package?: string;
			generated?: string;
			sourceRole?: string;
			isEntryPoint?: boolean;
		}>;
		edges: Array<{
			source: string;
			target: string;
			kind: string;
			weight: number;
		}>;
	};
	provenance: {
		root: string;
		generation: unknown;
		path: string[];
		capturedAt: string;
		symbols: number;
		resolvedReferences: number;
		outsideScope: number;
		indirectReferencesExcluded: number;
		unmappedSources: number;
		semantics: string;
		mode: "snapshot" | "fallback";
		elapsedMs: number;
	};
}

export interface SymbolRecord {
	id: string;
	uri: string;
	root: string;
	file: string;
	name: string;
	kind: string;
	shape?: string | null;
	language: string;
	visibility?: string | null;
	line_range?: [number, number] | null;
	signature?: string | null;
}

export interface IdentityChildRecord {
	identity: string;
	name: string;
	kind: string;
	has_children: boolean;
	count?: number;
	symbol?: SymbolRecord | null;
}

export interface SymbolNeighborRecord {
	symbol: SymbolRecord;
	count: number;
	kinds: string[];
}

export interface SymbolGraphPayload {
	focus: { kind: "symbol"; symbol: SymbolRecord } | { kind: "identity"; identity: string };
	callers: SymbolNeighborRecord[];
	callees: SymbolNeighborRecord[];
	coverage: {
		callers: { returned: number; total: number };
		callees: { returned: number; total: number };
	};
	unlinked: { unresolved: number };
}

export interface SymbolUsageRow {
	direction: string;
	kind: string;
	root: string;
	file: string;
	location?: string | null;
	actor?: string | null;
	context?: string | null;
	endpoint?: string | null;
	prefix?: string | null;
	line_range?: [number, number] | null;
	via?: string | null;
}

export interface SymbolDetailPayload {
	symbol: SymbolRecord;
	snippet: HighlightedSnippet | null;
	usages: SymbolUsageRow[];
	applicableRules: Array<{ id: string; severity: string; scope?: string; message?: string }>;
	astText?: string;
}

export interface SyntaxTreePayload {
	language: string;
	rootKind: string;
	nodeCount: number;
	truncated: boolean;
	treeText: string;
}

export interface SandboxEvalResponse {
	ok: boolean;
	elapsedMs: number;
	violations: MinimalViolation[];
	ast?: SyntaxTreePayload;
	rawOutput?: string;
	error?: string;
}

export interface GitImpactResponse {
	ok: boolean;
	base: string;
	head: string;
	elapsedMs: number;
	changedFiles: number;
	analyzedFiles: number;
	skippedFiles: number;
	addedSymbols: Array<{ name: string; kind: string; file: string; uri: string }>;
	removedSymbols: Array<{ name: string; kind: string; file: string; uri: string }>;
	modifiedSymbols: Array<{ name: string; kind: string; file: string; uri: string }>;
	impactedFiles: string[];
	testFiles: string[];
	error?: string;
}

export interface ScenarioRunResponse {
	ok: boolean;
	elapsedMs: number;
	totalViolations: number;
	violations: MinimalViolation[];
	rawOutput?: string;
	error?: string;
}

export interface DesktopStatePush {
	fleet: FleetDaemonEntry[];
	active: ActiveWorkspaceSnapshot;
	overlay?: RuleOverlayData;
}

export interface DesktopApi {
	// Lifecycle & fleet
	getInitialState(): Promise<DesktopStatePush>;
	listFleet(): Promise<FleetDaemonEntry[]>;
	selectWorkspace(root: string): Promise<ActiveWorkspaceSnapshot>;
	openWorkspaceDialog(): Promise<ActiveWorkspaceSnapshot | null>;
	refreshWorkspace(): Promise<void>;
	reconnectWorkspace(): Promise<ActiveWorkspaceSnapshot>;
	stopDaemon(root: string): Promise<FleetDaemonEntry[]>;
	setBinaryPath(binaryPath: string | null): Promise<ActiveWorkspaceSnapshot>;
	onStateUpdate(listener: (state: DesktopStatePush) => void): () => void;

	// City map live capture
	captureCity(options?: { path?: string[]; maxSymbols?: number }): Promise<{ ok: true; capture: DesktopCityCapture } | { ok: false; error: string }>;
	onCityCapture(listener: (capture: DesktopCityCapture) => void): () => void;

	// Rules, presets, TOML & sandbox
	getRulesPresets(): Promise<RulesPresetsResponse>;
	runRulesCheck(options?: { presets?: string[]; defaultRules?: boolean; file?: string[]; inlineRules?: string }): Promise<RulesCheckResponse>;
	savePresetConfig(next: { defaultRules: boolean; presets: string[]; enable: string[]; disable: string[] }): Promise<{ ok: boolean; config: PresetSelectionState; error?: string }>;
	initRulesFile(): Promise<{ ok: boolean; error?: string }>;
	evalSandbox(options: { mode: "workspace" | "snippet"; toml: string; language?: string; snippet?: string }): Promise<SandboxEvalResponse>;
	queryWitnessPath(options: { from: string; to: string; maxHops?: number }): Promise<{ ok: boolean; paths: string[][]; raw?: unknown; error?: string }>;
	queryWitnessCycle(options: { scope?: string; relation?: string[] }): Promise<{ ok: boolean; cycles: string[][]; raw?: unknown; error?: string }>;
	highlightSnippet(options: { file: string; lineRange?: [number, number] | null; contextLines?: number; language?: string; rawText?: string }): Promise<HighlightedSnippet | null>;

	// Source explorer & full-file reader
	listWorkspaceFiles(): Promise<WorkspaceFileEntry[]>;
	readSourceFile(options: { file: string; targetLine?: number }): Promise<SourceFilePayload>;

	// Symbols, 2D Ego Graph & AST
	identityChildren(prefix: string, limit?: number): Promise<IdentityChildRecord[]>;
	searchSymbols(options: { text?: string; path?: string[]; lang?: string[]; kind?: string[]; shape?: string[]; limit?: number }): Promise<{ total: number; rows: SymbolRecord[] }>;
	symbolInsights(): Promise<{ total: number; byKind: Array<{ key: string; count: number }>; byLang: Array<{ key: string; count: number }>; byShape: Array<{ key: string; count: number }> }>;
	symbolGraph(focus: string, limit?: number): Promise<SymbolGraphPayload | null>;
	symbolDetail(uri: string, contextLines?: number): Promise<SymbolDetailPayload | null>;
	syntaxTree(focus: string, maxDepth?: number, maxNodes?: number): Promise<SyntaxTreePayload | null>;
	syntaxParse(language: string, source: string, maxDepth?: number): Promise<SyntaxTreePayload | null>;

	// Git impact, agent setup & scenarios
	runGitImpact(options: { base?: string; head?: string }): Promise<GitImpactResponse>;
	loadSetupStatus(): Promise<SetupSnapshot>;
	runAgentAction(options: { action: "install" | "update" | "uninstall" | "doctor"; client: AgentClient }): Promise<{ ok: boolean; output: string; problems?: string[]; error?: string }>;
	listScenarios(): Promise<ScenarioCatalogItem[]>;
	runScenario(document: string, targetFile?: string): Promise<ScenarioRunResponse>;
}

export const IPC = {
	getInitialState: "cm:getInitialState",
	listFleet: "cm:listFleet",
	selectWorkspace: "cm:selectWorkspace",
	openWorkspaceDialog: "cm:openWorkspaceDialog",
	refreshWorkspace: "cm:refreshWorkspace",
	reconnectWorkspace: "cm:reconnectWorkspace",
	stopDaemon: "cm:stopDaemon",
	setBinaryPath: "cm:setBinaryPath",
	stateUpdate: "cm:stateUpdate",

	captureCity: "cm:captureCity",
	cityCapture: "cm:cityCapture",

	getRulesPresets: "cm:getRulesPresets",
	runRulesCheck: "cm:runRulesCheck",
	savePresetConfig: "cm:savePresetConfig",
	initRulesFile: "cm:initRulesFile",
	evalSandbox: "cm:evalSandbox",
	queryWitnessPath: "cm:queryWitnessPath",
	queryWitnessCycle: "cm:queryWitnessCycle",
	highlightSnippet: "cm:highlightSnippet",

	listWorkspaceFiles: "cm:listWorkspaceFiles",
	readSourceFile: "cm:readSourceFile",

	identityChildren: "cm:identityChildren",
	searchSymbols: "cm:searchSymbols",
	symbolInsights: "cm:symbolInsights",
	symbolGraph: "cm:symbolGraph",
	symbolDetail: "cm:symbolDetail",
	syntaxTree: "cm:syntaxTree",
	syntaxParse: "cm:syntaxParse",

	runGitImpact: "cm:runGitImpact",
	loadSetupStatus: "cm:loadSetupStatus",
	runAgentAction: "cm:runAgentAction",
	listScenarios: "cm:listScenarios",
	runScenario: "cm:runScenario",
} as const;
