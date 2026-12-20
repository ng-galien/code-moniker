// Pure grouping/bucketing helper for symbol incoming & outgoing references (French UI).

export interface UsageLike {
	direction: string;
	kind: string;
	file: string;
	location?: string | null;
	actor?: string | null;
	context?: string | null;
	endpoint?: string | null;
	prefix?: string | null;
	line_range?: [number, number] | null;
	via?: string | null;
}

export type UsageBucketKind = "production" | "test" | "technical";

export interface UsageBucket<T extends UsageLike> {
	kind: UsageBucketKind;
	label: string;
	rows: T[];
}

const TYPE_SYMBOL_KINDS = new Set([
	"class",
	"struct",
	"enum",
	"interface",
	"trait",
	"type",
	"union",
	"object",
]);

export function isTypeSymbolKind(kind: string): boolean {
	return TYPE_SYMBOL_KINDS.has(kind.toLowerCase());
}

export function isTestFile(file: string): boolean {
	return (
		/(^|[/.])(__tests__|tests?|specs?)([/.]|$)/i.test(file) ||
		/\.(test|spec)\.[^.]+$/i.test(file)
	);
}

export function isTechnicalUsage(usage: UsageLike, typeTarget = false): boolean {
	const kind = usage.kind.toLowerCase();
	if (kind.startsWith("imports_") || kind === "annotates") return true;
	if (typeTarget) return false;
	return kind === "uses_type" || kind === "returns_type";
}

export function usageBuckets<T extends UsageLike>(rows: readonly T[], typeTarget = false): UsageBucket<T>[] {
	const buckets: UsageBucket<T>[] = [
		{ kind: "production", label: "Production", rows: [] },
		{ kind: "test", label: "Tests", rows: [] },
		{ kind: "technical", label: typeTarget ? "Imports" : "Types et imports", rows: [] },
	];
	for (const usage of rows) {
		if (isTechnicalUsage(usage, typeTarget)) buckets[2].rows.push(usage);
		else if (isTestFile(usage.file)) buckets[1].rows.push(usage);
		else buckets[0].rows.push(usage);
	}
	return buckets;
}

export function usageActionFr(kind: string): string {
	switch (kind.toLowerCase()) {
		case "calls":
		case "method_call":
			return "appelle";
		case "reads":
			return "lit";
		case "writes":
			return "écrit";
		case "instantiates":
			return "instancie";
		case "extends":
			return "étend";
		case "implements":
			return "implémente";
		case "annotates":
			return "annote";
		case "returns_type":
			return "retourne le type";
		case "uses_type":
			return "utilise le type";
		case "imports_symbol":
			return "importe le symbole";
		case "imports_module":
			return "importe le module";
		case "reexports":
			return "réexporte";
		default:
			return kind.replaceAll("_", " ");
	}
}
