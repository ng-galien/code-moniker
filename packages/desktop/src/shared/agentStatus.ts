import type { UiState } from "./status";

export const AGENT_CLIENTS = ["claude", "codex", "gemini"] as const;
export type AgentClient = (typeof AGENT_CLIENTS)[number];

export const CLIENT_LABELS: Readonly<Record<AgentClient, string>> = {
	claude: "claude",
	codex: "codex",
	gemini: "gemini",
};

export const FULL_COMPONENTS = "skill,mcp,hooks";

export interface AgentComponent {
	component: string;
	scope: string;
	state: string;
	version: string;
	location: string;
}

export interface AgentIntegration {
	client: AgentClient;
	label: string;
	components: AgentComponent[];
	error?: string;
}

export interface SetupSnapshot {
	cliVersion?: string;
	cliError?: string;
	rulesPresent: boolean;
	rulesPath: string;
	integrations: AgentIntegration[];
	checkedAt: string;
}

export function integrationUiState(integration: AgentIntegration): UiState {
	if (integration.error !== undefined) return "Échec";
	if (integration.components.length === 0) return "Inconcluant";
	return integration.components.some((c) => c.state === "missing") ? "Non conforme" : "Conforme";
}

export function parseAgentStatus(stdout: string): AgentComponent[] {
	const rows: AgentComponent[] = [];
	for (const line of stdout.split("\n")) {
		const cells = line.trim().split(/\s{2,}/);
		if (cells.length < 6 || cells[0] === "client") continue;
		rows.push({
			component: cells[1],
			scope: cells[2],
			state: cells[3],
			version: cells[4],
			location: cells.slice(5).join("  "),
		});
	}
	return rows;
}
