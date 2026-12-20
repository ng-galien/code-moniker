// Pure aggregation of rules.check output into table verdicts and city-map overlays.
import type { UiState } from "./status";

export interface MinimalRuleRow {
	id: string;
	severity: string;
	source?: string | null;
	domain?: string | null;
	scope?: string | null;
	lang?: string | null;
	origin?: string | null;
	message?: string | null;
	rationale?: string | null;
}

export interface MinimalViolation {
	rule: string;
	severity: string;
	file: string;
	uri?: string | null;
	line?: number | null;
	column?: number | null;
	message: string;
	status?: string | null;
	witness?: {
		nodes?: string[];
		edges?: Array<{ source?: string; target?: string; from?: string; to?: string; file?: string; line?: number }>;
	} | null;
}

export interface MinimalRuleReportEntry {
	id: string;
	severity?: string;
	status?: string;
	evaluated?: number;
	total?: number;
	violations?: number;
	coverage?: number;
	domain?: string;
}

export interface RuleCorpusRow {
	id: string;
	origin: string;
	severity: "error" | "warn";
	plan: string;
	evaluated: number;
	violations: number;
	coverage: number;
	verdict: UiState;
	message: string;
	rationale: string;
}

export interface RuleOverlayData {
	violationsByFile: Record<string, { errors: number; warnings: number; inconclusive: number; ruleIds: string[] }>;
	violationsByUri: Record<string, { errors: number; warnings: number; inconclusive: number; ruleIds: string[] }>;
	cycleEdges: Array<{ source: string; target: string; ruleId?: string; severity?: "error" | "warn" }>;
}

export function rulePlanLabel(scopeOrDomain?: string | null): string {
	const value = (scopeOrDomain ?? "").toLowerCase();
	if (value.includes("workspace") || value.includes("cycle") || value.includes("path") || value.includes("t2")) {
		return "t2";
	}
	if (value.includes("ast") || value.includes("syntax")) return "ast";
	return "t1";
}

export function ruleVerdict(entry: {
	status?: string | null;
	violations: number;
	coverage: number;
	minCoverage?: number;
}): UiState {
	const status = (entry.status ?? "").toLowerCase();
	if (status === "fail" || status === "failed" || entry.violations > 0) return "Non conforme";
	if (status === "inconclusive") return "Inconcluant";
	if (entry.minCoverage !== undefined && entry.coverage < entry.minCoverage) return "Inconcluant";
	if (status === "pass" || status === "ok") return "Conforme";
	return entry.violations === 0 ? "Conforme" : "Non conforme";
}

export function mergeRuleCorpus(
	rules: readonly MinimalRuleRow[],
	violations: readonly MinimalViolation[],
	reportEntries: readonly MinimalRuleReportEntry[],
): RuleCorpusRow[] {
	const violationCounts = new Map<string, number>();
	for (const v of violations) {
		violationCounts.set(v.rule, (violationCounts.get(v.rule) ?? 0) + 1);
	}
	const severityRank = (status?: string | null): number => {
		const s = (status ?? "").toLowerCase();
		if (s === "fail" || s === "failed" || s === "non conforme") return 2;
		if (s === "inconclusive" || s === "inconcluant") return 1;
		return 0;
	};
	// Aggregate multi-projection report entries sharing the same rule_id.
	const reportById = new Map<string, MinimalRuleReportEntry>();
	for (const r of reportEntries) {
		const prev = reportById.get(r.id);
		if (!prev) {
			reportById.set(r.id, { ...r });
			continue;
		}
		const prevCov = prev.coverage;
		const nextCov = r.coverage;
		const mergedCov =
			prevCov !== undefined && nextCov !== undefined
				? Math.min(prevCov, nextCov)
				: (prevCov ?? nextCov);
		const worstStatus = severityRank(r.status) > severityRank(prev.status) ? r.status : prev.status;
		reportById.set(r.id, {
			id: r.id,
			severity: prev.severity === "error" || r.severity === "error" ? "error" : (r.severity ?? prev.severity),
			status: worstStatus,
			evaluated: (prev.evaluated ?? prev.total ?? 0) + (r.evaluated ?? r.total ?? 0),
			violations: (prev.violations ?? 0) + (r.violations ?? 0),
			coverage: mergedCov,
			domain: prev.domain ?? r.domain,
		});
	}
	const seen = new Set<string>();
	const rows: RuleCorpusRow[] = [];

	for (const rule of rules) {
		if (seen.has(rule.id)) continue;
		seen.add(rule.id);
		const rep = reportById.get(rule.id);
		const violCount = rep?.violations ?? violationCounts.get(rule.id) ?? 0;
		const evaluated = rep?.evaluated ?? rep?.total ?? 0;
		const coverage = rep?.coverage ?? (evaluated > 0 ? 1 : 0);
		rows.push({
			id: rule.id,
			origin: rule.origin ?? rule.source ?? rule.lang ?? "locale",
			severity: rule.severity === "warn" ? "warn" : "error",
			plan: rulePlanLabel(rep?.domain ?? rule.domain ?? rule.scope ?? rule.id),
			evaluated,
			violations: violCount,
			coverage,
			verdict: ruleVerdict({ status: rep?.status, violations: violCount, coverage }),
			message: rule.message ?? "",
			rationale: rule.rationale ?? "",
		});
	}

	for (const [ruleId, rep] of reportById.entries()) {
		if (seen.has(ruleId)) continue;
		seen.add(ruleId);
		const sample = violations.find((v) => v.rule === ruleId);
		const violCount = rep.violations ?? violationCounts.get(ruleId) ?? 0;
		const evaluated = rep.evaluated ?? rep.total ?? violCount;
		const coverage = rep.coverage ?? (evaluated > 0 ? 1 : 0);
		rows.push({
			id: ruleId,
			origin: "exécution",
			severity: rep.severity === "warn" || sample?.severity === "warn" ? "warn" : "error",
			plan: rulePlanLabel(rep.domain ?? ruleId),
			evaluated,
			violations: violCount,
			coverage,
			verdict: ruleVerdict({ status: rep.status, violations: violCount, coverage }),
			message: sample?.message ?? "",
			rationale: "",
		});
	}

	for (const [ruleId, count] of violationCounts.entries()) {
		if (seen.has(ruleId)) continue;
		const rep = reportById.get(ruleId);
		const sample = violations.find((v) => v.rule === ruleId);
		rows.push({
			id: ruleId,
			origin: "exécution",
			severity: sample?.severity === "warn" ? "warn" : "error",
			plan: rulePlanLabel(rep?.domain ?? ruleId),
			evaluated: rep?.evaluated ?? count,
			violations: count,
			coverage: rep?.coverage ?? 1,
			verdict: ruleVerdict({ status: rep?.status, violations: count, coverage: rep?.coverage ?? 1 }),
			message: sample?.message ?? "",
			rationale: "",
		});
	}

	return rows.sort((a, b) => {
		const order = (v: UiState) => (v === "Non conforme" ? 0 : v === "Inconcluant" ? 1 : 2);
		return order(a.verdict) - order(b.verdict) || b.violations - a.violations || a.id.localeCompare(b.id);
	});
}

export function buildRuleOverlay(violations: readonly MinimalViolation[]): RuleOverlayData {
	const violationsByFile: RuleOverlayData["violationsByFile"] = {};
	const violationsByUri: RuleOverlayData["violationsByUri"] = {};
	const cycleEdges: RuleOverlayData["cycleEdges"] = [];
	const seenEdge = new Set<string>();

	const bump = (
		map: Record<string, { errors: number; warnings: number; inconclusive: number; ruleIds: string[] }>,
		key: string,
		violation: MinimalViolation,
	) => {
		if (!key) return;
		const bucket = (map[key] ??= { errors: 0, warnings: 0, inconclusive: 0, ruleIds: [] });
		if (violation.status === "inconclusive") bucket.inconclusive += 1;
		else if (violation.severity === "warn") bucket.warnings += 1;
		else bucket.errors += 1;
		if (!bucket.ruleIds.includes(violation.rule)) bucket.ruleIds.push(violation.rule);
	};

	for (const v of violations) {
		const normalizedFile = v.file.replace(/\\/g, "/");
		bump(violationsByFile, normalizedFile, v);
		if (v.uri) bump(violationsByUri, v.uri, v);

		const severity: "error" | "warn" = v.severity === "warn" ? "warn" : "error";
		const edges = v.witness?.edges ?? [];
		for (const e of edges) {
			const source = e.source ?? e.from;
			const target = e.target ?? e.to;
			if (!source || !target) continue;
			const k = `${source}\0${target}\0${v.rule}`;
			if (seenEdge.has(k)) continue;
			seenEdge.add(k);
			cycleEdges.push({ source, target, ruleId: v.rule, severity });
		}
		if (edges.length === 0 && (v.witness?.nodes?.length ?? 0) >= 2) {
			const nodes = v.witness!.nodes!;
			for (let i = 0; i < nodes.length - 1; i++) {
				const source = nodes[i];
				const target = nodes[i + 1];
				const k = `${source}\0${target}\0${v.rule}`;
				if (seenEdge.has(k)) continue;
				seenEdge.add(k);
				cycleEdges.push({ source, target, ruleId: v.rule, severity });
			}
		}
	}

	return { violationsByFile, violationsByUri, cycleEdges };
}
