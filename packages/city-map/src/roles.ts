import type { CityNode } from "./model.js";

export interface RepresentationProfile {
  family: "tests" | "code" | "contracts" | "data" | "docs" | "unknown";
  tests: number;
  executables: number;
  concrete: number;
  contracts: number;
  data: number;
  documentation: number;
  evidence: string[];
}
const executable = new Set([
  "fn",
  "func",
  "function",
  "async_function",
  "method",
  "constructor",
  "procedure",
  "trigger",
  "macro",
]);
const concrete = new Set(["class", "struct", "record", "enum", "object"]);
const contracts = new Set(["interface", "trait"]);
const data = new Set(["table", "view"]);
const docs = new Set(["document", "section"]);

/** Roles describe observed kinds, not file names, business importance or test outcomes. */
export function representationProfile(
  nodes: Iterable<CityNode>,
): RepresentationProfile {
  const p: RepresentationProfile = {
    family: "unknown",
    tests: 0,
    executables: 0,
    concrete: 0,
    contracts: 0,
    data: 0,
    documentation: 0,
    evidence: [],
  };
  for (const n of nodes) {
    const k = n.kind ?? "";
    if (k === "test") p.tests++;
    if (executable.has(k)) p.executables++;
    if (concrete.has(k)) p.concrete++;
    if (contracts.has(k)) p.contracts++;
    if (data.has(k)) p.data++;
    if (docs.has(k)) p.documentation++;
  }
  const code = p.executables + p.concrete;
  p.family =
    p.tests && !code && !p.data && !p.contracts
      ? "tests"
      : code
        ? "code"
        : p.contracts && !p.data
          ? "contracts"
          : p.data && !p.contracts
            ? "data"
            : p.documentation && !p.data && !p.contracts
              ? "docs"
              : "unknown";
  for (const [label, count] of [
    ["test", p.tests],
    ["exécutable hors test", p.executables],
    ["type concret", p.concrete],
    ["contrat interface/trait", p.contracts],
    ["table/vue", p.data],
    ["document/section", p.documentation],
  ] as const)
    if (count) p.evidence.push(`${count} kind ${label}`);
  return p;
}

export function representationLabel(profile?: RepresentationProfile): string {
  if (!profile) return "Rôle non déterminé";
  const names = {
    tests: "Vérification · bâtiment civique",
    code: "Code · atelier",
    contracts: "Contrats · portique",
    data: "Données · halle",
    docs: "Documentation · bibliothèque",
    unknown: "Rôle non déterminé",
  };
  return `${names[profile.family]}${profile.tests && profile.family !== "tests" ? " + annexe de tests" : ""}`;
}
