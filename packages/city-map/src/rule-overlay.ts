import type { CityLayout } from "./layout.js";
import type { CityNode } from "./model.js";
import type { Topology } from "./topology.js";

export interface RuleViolationSummary {
  errors: number;
  warnings: number;
  inconclusive?: number;
  ruleIds?: string[];
}

export interface RuleCycleEdge {
  source: string;
  target: string;
  ruleId?: string;
  severity?: "error" | "warn";
}

export interface RuleOverlay {
  violationsByFile?: Readonly<Record<string, RuleViolationSummary>>;
  violationsByUri?: Readonly<Record<string, RuleViolationSummary>>;
  cycleEdges?: readonly RuleCycleEdge[];
}

export type RuleStatus = "error" | "warn" | "inconclusive";

export interface BuildingRuleStatus {
  errors: number;
  warnings: number;
  inconclusive: number;
  ruleIds: string[];
  status: RuleStatus;
}

export interface DistrictRuleStatus {
  errors: number;
  warnings: number;
  inconclusive: number;
  status: RuleStatus;
}

export interface ResolvedCyclePair {
  source: string;
  target: string;
  severity: "error" | "warn";
  ruleId?: string;
}

export interface MappedRuleOverlay {
  buildings: Map<string, BuildingRuleStatus>;
  districts: Map<string, DistrictRuleStatus>;
  cycleRoadIndices: Map<number, "error" | "warn">;
  cycleStreetIndices: Map<number, "error" | "warn">;
  cyclePairs: ResolvedCyclePair[];
  totals: {
    errorBuildings: number;
    warnBuildings: number;
    errorDistricts: number;
    warnDistricts: number;
    cycleEdges: number;
  };
}

function normalizePath(value: string): string {
  return value.replaceAll("\\", "/").replace(/^\.\//, "");
}

function statusOf(errors: number, warnings: number): RuleStatus {
  if (errors > 0) return "error";
  if (warnings > 0) return "warn";
  return "inconclusive";
}

function elevateSeverity(
  prev: "error" | "warn" | undefined,
  next: "error" | "warn",
): "error" | "warn" {
  return prev === "error" || next === "error" ? "error" : "warn";
}

/** Pure mapping from file/URI rule reports and cycle edges onto buildings, districts, and routes. */
export function mapRuleOverlay(
  overlay: RuleOverlay | null | undefined,
  topology: Topology,
  layout: CityLayout,
  rawNodes: readonly CityNode[] = [],
): MappedRuleOverlay {
  const buildings = new Map<string, BuildingRuleStatus>();
  const districts = new Map<string, DistrictRuleStatus>();
  const cycleRoadIndices = new Map<number, "error" | "warn">();
  const cycleStreetIndices = new Map<number, "error" | "warn">();
  const cyclePairs: ResolvedCyclePair[] = [];

  if (!overlay) {
    return {
      buildings,
      districts,
      cycleRoadIndices,
      cycleStreetIndices,
      cyclePairs,
      totals: {
        errorBuildings: 0,
        warnBuildings: 0,
        errorDistricts: 0,
        warnDistricts: 0,
        cycleEdges: 0,
      },
    };
  }

  const byFile = new Map<string, string[]>();
  const byUri = new Map<string, string[]>();
  const buildingIds = new Set(layout.buildings.map((b) => b.id));
  const addKey = (map: Map<string, string[]>, key: string, id: string) => {
    const list = map.get(key) ?? [];
    if (!list.includes(id)) list.push(id);
    map.set(key, list);
  };

  for (const component of topology.components) {
    if (!buildingIds.has(component.id)) continue;
    if (component.file) addKey(byFile, normalizePath(component.file), component.id);
    if (component.uri) addKey(byUri, component.uri, component.id);
    addKey(byUri, component.id, component.id);
  }
  for (const node of rawNodes) {
    const ownerId = topology.owner[node.id];
    if (!ownerId || !buildingIds.has(ownerId)) continue;
    if (node.file) addKey(byFile, normalizePath(node.file), ownerId);
    if (node.uri) addKey(byUri, node.uri, ownerId);
    addKey(byUri, node.id, ownerId);
  }

  const mergeIntoBuilding = (id: string, summary: RuleViolationSummary) => {
    const errors = Math.max(0, summary.errors || 0);
    const warnings = Math.max(0, summary.warnings || 0);
    const inconclusive = Math.max(0, summary.inconclusive || 0);
    if (!errors && !warnings && !inconclusive) return;
    const prev = buildings.get(id);
    const ruleSet = new Set(prev?.ruleIds ?? []);
    if (summary.ruleIds) for (const r of summary.ruleIds) ruleSet.add(r);
    const totalErrors = (prev?.errors ?? 0) + errors;
    const totalWarnings = (prev?.warnings ?? 0) + warnings;
    const totalInconclusive = (prev?.inconclusive ?? 0) + inconclusive;
    buildings.set(id, {
      errors: totalErrors,
      warnings: totalWarnings,
      inconclusive: totalInconclusive,
      ruleIds: [...ruleSet].sort(),
      status: statusOf(totalErrors, totalWarnings),
    });
  };

  const resolveFile = (rawKey: string): string[] => {
    const norm = normalizePath(rawKey);
    const direct = byFile.get(norm);
    if (direct) return direct;
    const matched: string[] = [];
    for (const [file, ids] of byFile) {
      if (norm.endsWith(`/${file}`) || file.endsWith(`/${norm}`)) {
        for (const id of ids) if (!matched.includes(id)) matched.push(id);
      }
    }
    return matched;
  };

  const resolveTarget = (rawKey: string): string[] => {
    const directUri = byUri.get(rawKey);
    if (directUri) return directUri;
    return resolveFile(rawKey);
  };

  if (overlay.violationsByFile) {
    for (const [file, summary] of Object.entries(overlay.violationsByFile)) {
      for (const id of resolveFile(file)) mergeIntoBuilding(id, summary);
    }
  }
  if (overlay.violationsByUri) {
    for (const [uri, summary] of Object.entries(overlay.violationsByUri)) {
      for (const id of resolveTarget(uri)) mergeIntoBuilding(id, summary);
    }
  }

  const districtOf = new Map<string, string>();
  for (const d of layout.districts) {
    let errors = 0,
      warnings = 0,
      inconclusive = 0;
    for (const memberId of d.members) {
      districtOf.set(memberId, d.id);
      const b = buildings.get(memberId);
      if (!b) continue;
      errors += b.errors;
      warnings += b.warnings;
      inconclusive += b.inconclusive;
    }
    if (errors || warnings || inconclusive) {
      districts.set(d.id, {
        errors,
        warnings,
        inconclusive,
        status: statusOf(errors, warnings),
      });
    }
  }

  const pairKey = (a: string, b: string) =>
    a < b ? `${a}\0${b}` : `${b}\0${a}`;
  const streetIndexByPair = new Map<string, number[]>();
  layout.streets.forEach((s, i) => {
    const k = pairKey(s.source, s.target);
    const list = streetIndexByPair.get(k) ?? [];
    list.push(i);
    streetIndexByPair.set(k, list);
  });
  const roadIndexByPair = new Map<string, number[]>();
  layout.roads.forEach((r, i) => {
    const k = pairKey(r.source, r.target);
    const list = roadIndexByPair.get(k) ?? [];
    list.push(i);
    roadIndexByPair.set(k, list);
  });

  const seenPairs = new Map<string, ResolvedCyclePair>();
  for (const edge of overlay.cycleEdges ?? []) {
    const severity: "error" | "warn" = edge.severity === "warn" ? "warn" : "error";
    const sources = resolveTarget(edge.source);
    const targets = resolveTarget(edge.target);
    for (const src of sources) {
      for (const dst of targets) {
        if (src === dst) continue;
        const dk = `${src}\0${dst}`;
        const prev = seenPairs.get(dk);
        if (prev) {
          prev.severity = elevateSeverity(prev.severity, severity);
          if (!prev.ruleId && edge.ruleId) prev.ruleId = edge.ruleId;
        } else {
          const item: ResolvedCyclePair = {
            source: src,
            target: dst,
            severity,
            ruleId: edge.ruleId,
          };
          seenPairs.set(dk, item);
          cyclePairs.push(item);
        }
        const pk = pairKey(src, dst);
        for (const si of streetIndexByPair.get(pk) ?? []) {
          cycleStreetIndices.set(
            si,
            elevateSeverity(cycleStreetIndices.get(si), severity),
          );
        }
        const da = districtOf.get(src);
        const db = districtOf.get(dst);
        if (da && db && da !== db) {
          for (const ri of roadIndexByPair.get(pairKey(da, db)) ?? []) {
            cycleRoadIndices.set(
              ri,
              elevateSeverity(cycleRoadIndices.get(ri), severity),
            );
          }
        }
      }
    }
  }

  let errorBuildings = 0,
    warnBuildings = 0,
    errorDistricts = 0,
    warnDistricts = 0;
  for (const b of buildings.values()) {
    if (b.status === "error") errorBuildings++;
    else if (b.status === "warn") warnBuildings++;
  }
  for (const d of districts.values()) {
    if (d.status === "error") errorDistricts++;
    else if (d.status === "warn") warnDistricts++;
  }

  return {
    buildings,
    districts,
    cycleRoadIndices,
    cycleStreetIndices,
    cyclePairs,
    totals: {
      errorBuildings,
      warnBuildings,
      errorDistricts,
      warnDistricts,
      cycleEdges: cyclePairs.length,
    },
  };
}
