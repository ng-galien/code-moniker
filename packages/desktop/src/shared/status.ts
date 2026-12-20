// Closed nominal French state lexicon for the entire desktop application.
export type UiState =
	| "Prêt"
	| "Chargement"
	| "Actualisation"
	| "Échec"
	| "Protocole incompatible"
	| "Conforme"
	| "Non conforme"
	| "Inconcluant";

export type UiStateTone = "ok" | "active" | "error" | "warn" | "neutral";

export function stateTone(state: UiState): UiStateTone {
	switch (state) {
		case "Prêt":
		case "Conforme":
			return "ok";
		case "Chargement":
		case "Actualisation":
			return "active";
		case "Échec":
		case "Protocole incompatible":
		case "Non conforme":
			return "error";
		case "Inconcluant":
			return "warn";
	}
}

export function workspacePhaseToUiState(
	connectionStatus: "disconnected" | "connecting" | "connected" | "error",
	phase: string | undefined,
	hasProtocolFault: boolean,
): UiState {
	if (hasProtocolFault) return "Protocole incompatible";
	if (connectionStatus === "connecting") return "Chargement";
	if (connectionStatus === "error") return "Échec";
	if (connectionStatus === "disconnected") return "Inconcluant";
	switch (phase) {
		case "ready":
			return "Prêt";
		case "refreshing":
			return "Actualisation";
		case "loading":
		case "indexing":
			return "Chargement";
		case "failed":
			return "Échec";
		default:
			return "Chargement";
	}
}

export function formatCount(value: number, singular: string, plural?: string): string {
	const formatted = formatInt(value);
	const unit = Math.abs(value) > 1 ? (plural ?? `${singular}s`) : singular;
	return `${formatted}\u00A0${unit}`;
}

export function formatInt(value: number): string {
	const rounded = Math.round(value);
	const sign = rounded < 0 ? "−" : "";
	const digits = Math.abs(rounded).toString();
	return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, "\u202F");
}

export function formatMs(ms: number): string {
	if (!Number.isFinite(ms) || ms < 0) return "0\u00A0ms";
	return `${formatInt(ms)}\u00A0ms`;
}

export function formatPercent(ratio: number): string {
	if (!Number.isFinite(ratio)) return "0\u00A0%";
	const clamped = Math.max(0, Math.min(100, ratio * 100));
	const fixed = clamped >= 99.95 || clamped === 0 ? clamped.toFixed(0) : clamped.toFixed(1).replace(".", ",");
	return `${fixed}\u00A0%`;
}

export function formatTimestamp(input: Date | number | string): string {
	const date = input instanceof Date ? input : new Date(input);
	if (Number.isNaN(date.getTime())) return "—";
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
