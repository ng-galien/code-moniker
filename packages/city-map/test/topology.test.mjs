import test from "node:test";
import assert from "node:assert/strict";
import { buildTopology, projectComponents, layoutCity } from "../dist/index.js";

const node = (id, kind = "function", uri = id, extra = {}) => ({
  id,
  label: id,
  kind,
  uri,
  root: "/repo",
  file: "a.ts",
  ...extra,
});
const edge = (source, target, weight = 1, kind = "calls") => ({
  source,
  target,
  weight,
  kind,
});
const fixture = () => ({
  nodes: [
    node("A", "class"),
    node("A/m", "method"),
    node("A/m/p", "param"),
    node("B"),
    node("B/p", "param"),
    node("C", "interface"),
    node("isolated"),
  ],
  edges: [
    edge("A/m/p", "A/m", 2, "reads"),
    edge("A/m", "B", 3),
    edge("A", "B/p", 4),
    edge("B", "A/m", 5),
    edge("B", "C", 6, "uses_type"),
  ],
});

test("containment preserves every member and directed weighted reference without fabricating edges", () => {
  const graph = fixture(),
    projected = projectComponents(graph);
  assert.deepEqual(
    projected.nodes.map((n) => [n.id, n.members]),
    [
      ["A", ["A", "A/m", "A/m/p"]],
      ["B", ["B", "B/p"]],
      ["C", ["C"]],
      ["isolated", ["isolated"]],
    ],
  );
  assert.deepEqual(
    projected.nodes.flatMap((n) => n.members).sort(),
    graph.nodes.map((n) => n.id).sort(),
  );
  assert.equal(projected.nodes.find((n) => n.id === "A").internalReferences, 2);
  assert.equal(
    projected.edges.reduce((s, e) => s + e.weight, 0),
    20,
  );
  assert.equal(
    projected.edges.find((e) => e.source === "A" && e.target === "B").weight,
    7,
  );
  assert.equal(
    projected.edges.find((e) => e.source === "B" && e.target === "A").weight,
    5,
  );
  for (const e of projected.edges)
    assert.ok(
      graph.edges.some(
        (raw) =>
          projected.owner[raw.source] === e.source &&
          projected.owner[raw.target] === e.target &&
          raw.kind === e.kind,
      ),
    );
  assert.deepEqual(
    projectComponents({
      nodes: [...graph.nodes].reverse(),
      edges: [...graph.edges].reverse(),
    }),
    projected,
  );
});

test("ownership never crosses roots or files and ambiguous ancestors stay ungrouped", () => {
  const nodes = [
    node("class1", "class", "A"),
    node("class2", "class", "A"),
    node("member", "field", "A/m"),
    node("foreign", "field", "A/n", { root: "/other" }),
    node("file", "field", "A/p", { file: "b.ts" }),
  ];
  const result = projectComponents({ nodes, edges: [] });
  assert.equal(result.nodes.length, 5);
  assert.equal(result.owner.member, "member");
  assert.equal(result.owner.foreign, "foreign");
  assert.equal(result.owner.file, "file");
});

test("legacy root IDs and URI segment boundaries retain correct ownership", () => {
  const legacy = (root, uri, kind) =>
    node(JSON.stringify([root, "a.ts", uri]), kind, uri, { root: undefined });
  const a = legacy("/one", "A", "class"),
    p = legacy("/one", "A/p", "field"),
    b = legacy("/two", "A/p", "field"),
    near = legacy("/one", "AB/p", "field");
  const result = projectComponents({ nodes: [a, p, b, near], edges: [] });
  assert.equal(result.owner[p.id], a.id);
  assert.equal(result.owner[b.id], b.id);
  assert.equal(result.owner[near.id], near.id);
});

test("module fallback groups only indexed descendants lacking a semantic owner", () => {
  const result = projectComponents({
    nodes: [
      node("mod", "module"),
      node("mod/value", "const"),
      node("mod/fn", "function"),
      node("mod/fn/p", "param"),
    ],
    edges: [],
  });
  assert.deepEqual(
    result.nodes.map((n) => n.members),
    [
      ["mod", "mod/value"],
      ["mod/fn", "mod/fn/p"],
    ],
  );
});

test("lenses distinguish capture-disconnected components from filter-only omissions", () => {
  const graph = fixture(),
    all = buildTopology(graph),
    execution = buildTopology(graph, "execution"),
    types = buildTopology(graph, "types");
  assert.equal(all.foldedSymbols, 3);
  assert.deepEqual(all.disconnected, ["isolated"]);
  assert.deepEqual(all.filteredOnly, []);
  assert.deepEqual(all.cycles, [["A", "B"]]);
  assert.equal(execution.retainedReferences, 12);
  assert.deepEqual(execution.filteredOnly, ["C"]);
  assert.deepEqual(execution.disconnected, ["isolated"]);
  assert.deepEqual(types.filteredOnly, ["A"]);
  assert.deepEqual(types.cycles, []);
  assert.deepEqual(
    types.components.flatMap((n) => n.members),
    all.components.flatMap((n) => n.members),
  );
  assert.equal(types.totalReferences, 20);
});

test("empty graphs, internal-only components and invalid parameters fail honestly", () => {
  const empty = buildTopology({ nodes: [], edges: [] });
  assert.equal(empty.components.length, 0);
  assert.deepEqual(empty.cycles, []);
  const internal = buildTopology({
    nodes: [node("A", "class"), node("A/p", "field")],
    edges: [edge("A/p", "A", 2)],
  });
  assert.deepEqual(internal.disconnected, ["A"]);
  assert.equal(internal.retainedReferences, 2);
  assert.deepEqual(internal.cycles, []);
  assert.equal(layoutCity(internal.analysis).roads.length, 0);
  assert.throws(
    () => buildTopology(fixture(), "toString"),
    /Unknown relation lens/,
  );
  assert.throws(() => buildTopology(fixture(), "all", NaN), /Resolution/);
  assert.throws(
    () => buildTopology({ nodes: [], edges: [edge("a", "b")] }),
    /endpoint/,
  );
});

test("district roads retain both directions of their observed coupling", () => {
  const graph = {
    nodes: ["a", "b", "c", "d"].map((id) => node(id)),
    edges: [
      edge("a", "b", 30),
      edge("c", "d", 30),
      edge("b", "c", 2),
      edge("c", "b", 3),
    ],
  };
  const layout = layoutCity(buildTopology(graph).analysis);
  assert.equal(layout.version, 3);
  assert.equal(layout.roads.length, 1);
  assert.equal(layout.roads[0].forwardWeight, 2);
  assert.equal(layout.roads[0].reverseWeight, 3);
  assert.equal(layout.roads[0].weight, 5);
});
