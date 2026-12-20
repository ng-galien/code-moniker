import type { Analysis, CityEdge, CityGraph, CityNode } from "./model.js";
import { prepare, summarize } from "./graph.js";
import { representationProfile } from "./roles.js";
import {
  components,
  multilevelLouvain,
  stronglyConnected,
} from "./algorithms.js";

export type Lens = "all" | "execution" | "types" | "data";
export interface Component extends CityNode {
  members: string[];
  internalReferences: number;
}
export interface Topology {
  level: "components" | "files";
  grouping: "communities" | "packages";
  analysis: Analysis;
  components: Component[];
  owner: Record<string, string>;
  rawIsolated: string[];
  disconnected: string[];
  filteredOnly: string[];
  cycles: string[][];
  lens: Lens;
  totalReferences: number;
  retainedReferences: number;
  foldedSymbols: number;
}

/** File projection keeps every symbol and every directed weighted relation. */
export function projectFiles(
  graph: CityGraph,
): ReturnType<typeof projectComponents> {
  const nodes = new Map<string, Component>();
  const owner: Record<string, string> = Object.create(null);
  const prepared = prepare(graph);
  const raw = new Map(prepared.nodes.map((n) => [n.id, n]));
  for (const n of prepared.nodes) {
    const id = n.file ? JSON.stringify([sourceRoot(n), "file", n.file]) : n.id;
    owner[n.id] = id;
    const unit = nodes.get(id) ?? {
      ...n,
      id,
      uri: undefined,
      label: n.file?.split("/").pop() ?? n.label,
      kind: "file",
      members: [],
      internalReferences: 0,
    };
    unit.members.push(n.id);
    if (n.generated) unit.generated = n.generated;
    nodes.set(id, unit);
  }
  const edges = new Map<string, CityEdge>();
  for (const e of prepared.edges) {
    const source = owner[e.source]!,
      target = owner[e.target]!;
    const key = JSON.stringify([source, target, e.kind]);
    const edge = edges.get(key) ?? { source, target, kind: e.kind, weight: 0 };
    edge.weight += e.weight;
    edges.set(key, edge);
    if (source === target) nodes.get(source)!.internalReferences += e.weight;
  }
  return {
    nodes: [...nodes.values()]
      .map((n) => ({
        ...n,
        symbolCount: n.members.length,
        representation: representationProfile(
          n.members.map((id) => raw.get(id)!),
        ),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...edges.values()],
    owner,
  };
}
const containers = new Set([
  "class",
  "struct",
  "enum",
  "interface",
  "trait",
  "object",
  "function",
  "fn",
  "method",
  "constructor",
  "procedure",
]);
const families: Record<Exclude<Lens, "all">, Set<string>> = {
  execution: new Set(["calls", "method_call", "instantiates"]),
  types: new Set(["uses_type", "extends", "implements", "inherits"]),
  data: new Set(["reads", "writes"]),
};

function sourceRoot(node: CityNode): string {
  if (node.root) return node.root;
  // Version-1 captures encode the source root in the stable ID.
  try {
    const id = JSON.parse(node.id);
    return Array.isArray(id) ? String(id[0]) : "";
  } catch {
    return "";
  }
}

/** Ownership is containment, never a fabricated dependency. Ambiguous owners stay separate. */
export function projectComponents(graph: CityGraph): {
  nodes: Component[];
  edges: CityEdge[];
  owner: Record<string, string>;
} {
  const prepared = prepare(graph);
  const nodes = prepared.nodes;
  const scopes = new Map<string, CityNode[]>();
  for (const n of nodes) {
    const key = JSON.stringify([sourceRoot(n), n.file]);
    const group = scopes.get(key) ?? [];
    group.push(n);
    scopes.set(key, group);
  }
  const owner: Record<string, string> = Object.create(null);
  const units = new Map<string, Component>();
  for (const group of scopes.values()) {
    const candidates = group
      .filter((n) => n.uri && containers.has(n.kind ?? ""))
      .sort(
        (a, b) => a.uri!.length - b.uri!.length || a.id.localeCompare(b.id),
      );
    const modules = group.filter((n) => n.kind === "module" && n.uri);
    for (const n of group) {
      const ancestors = candidates.filter(
        (p) => p.id === n.id || n.uri?.startsWith(p.uri! + "/"),
      );
      const first = ancestors[0];
      const ambiguous =
        first && ancestors.filter((p) => p.uri === first.uri).length > 1;
      const module = modules.filter((p) => n.uri?.startsWith(p.uri! + "/"));
      const host = ambiguous
        ? n
        : (first ?? (module.length === 1 ? module[0]! : n));
      owner[n.id] = host.id;
      const unit = units.get(host.id) ?? {
        ...host,
        members: [],
        internalReferences: 0,
      };
      unit.members.push(n.id);
      units.set(host.id, unit);
    }
  }
  const aggregates = new Map<string, CityEdge>();
  for (const edge of prepared.edges) {
    const source = owner[edge.source]!,
      target = owner[edge.target]!;
    const key = JSON.stringify([source, target, edge.kind]);
    const row = aggregates.get(key) ?? { ...edge, source, target, weight: 0 };
    row.weight += edge.weight;
    aggregates.set(key, row);
    if (source === target) units.get(source)!.internalReferences += edge.weight;
  }
  return {
    nodes: [...units.values()].sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...aggregates.values()],
    owner,
  };
}

/** Complementary stages: semantic containment -> connected regions -> Louvain districts -> directed cycles. */
export function buildTopology(
  graph: CityGraph,
  lens: Lens = "all",
  resolution = 1,
  options: {
    level?: "components" | "files";
    grouping?: "communities" | "packages";
  } = {},
): Topology {
  if (!(lens === "all" || Object.hasOwn(families, lens)))
    throw new Error("Unknown relation lens");
  if (!Number.isFinite(resolution) || resolution <= 0)
    throw new Error("Resolution must be positive");
  const level = options.level ?? "components";
  const grouping = options.grouping ?? "communities";
  const projected =
    level === "files" ? projectFiles(graph) : projectComponents(graph);
  const edges = projected.edges.filter(
    (e) => lens === "all" || families[lens].has(e.kind),
  );
  const selected = prepare({ nodes: projected.nodes, edges });
  const rawLinked = new Set(
    graph.edges.flatMap((e) =>
      e.source === e.target ? [] : [e.source, e.target],
    ),
  );
  const linked = (rows: CityEdge[]) =>
    new Set(
      rows.flatMap((e) => (e.source === e.target ? [] : [e.source, e.target])),
    );
  const allLinked = linked(projected.edges),
    currentLinked = linked(edges);
  const scc = stronglyConnected(selected);
  const named = new Map<string, string[]>();
  for (const n of projected.nodes) {
    const key = n.package ?? "unassigned";
    const members = named.get(key) ?? [];
    members.push(n.id);
    named.set(key, members);
  }
  const packageOrdinals = new Map([...named.keys()].map((id, i) => [id, i]));
  const packagePartition = summarize(
    selected,
    "packages",
    selected.nodes.map((n) => packageOrdinals.get(n.package ?? "unassigned")!),
  );
  for (const c of packagePartition.communities)
    c.id =
      projected.nodes.find((n) => n.id === c.members[0])?.package ??
      "unassigned";
  return {
    level,
    grouping,
    analysis: {
      version: 1,
      graph: {
        nodes: selected.nodes,
        edges: selected.edges,
        packages: graph.packages,
      },
      partitions: [
        grouping === "packages"
          ? packagePartition
          : summarize(
              selected,
              "louvain",
              multilevelLouvain(selected, resolution),
            ),
        summarize(
          selected,
          "connected-components",
          components(selected.adjacency),
        ),
      ],
      stronglyConnectedComponents: scc,
      parameters: { resolution, jaccardThreshold: 0.5 },
    },
    components: projected.nodes,
    owner: projected.owner,
    lens,
    rawIsolated: graph.nodes
      .filter((n) => !rawLinked.has(n.id))
      .map((n) => n.id)
      .sort(),
    disconnected: projected.nodes
      .filter((n) => !allLinked.has(n.id))
      .map((n) => n.id),
    filteredOnly: projected.nodes
      .filter((n) => allLinked.has(n.id) && !currentLinked.has(n.id))
      .map((n) => n.id),
    cycles: scc.filter((c) => c.length > 1),
    totalReferences: graph.edges.reduce((s, e) => s + e.weight, 0),
    retainedReferences: edges.reduce((s, e) => s + e.weight, 0),
    foldedSymbols: graph.nodes.length - projected.nodes.length,
  };
}
