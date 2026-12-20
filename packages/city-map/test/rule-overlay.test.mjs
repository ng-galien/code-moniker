import test from "node:test";
import assert from "node:assert/strict";
import { buildTopology, layoutCity, mapRuleOverlay } from "../dist/index.js";

const node = (id, file, pkg, uri = id) => ({
  id,
  label: id,
  file,
  root: "/repo",
  package: pkg,
  uri,
  kind: "function",
});

test("mapRuleOverlay maps file paths, raw member URIs, district rollups, and cycle routes", () => {
  const graph = {
    nodes: [
      node("sym-a", "crates/a/src/lib.rs", "pkg-a", "crate::a::fn_a"),
      node("sym-b", "crates/a/src/helper.rs", "pkg-a", "crate::a::helper"),
      node("sym-c", "crates/b/src/main.rs", "pkg-b", "crate::b::run"),
    ],
    edges: [
      { source: "sym-a", target: "sym-b", kind: "calls", weight: 3 },
      { source: "sym-b", target: "sym-c", kind: "calls", weight: 5 },
      { source: "sym-c", target: "sym-a", kind: "calls", weight: 2 },
    ],
  };
  const topology = buildTopology(graph, "all", 1, {
    level: "files",
    grouping: "packages",
  });
  const layout = layoutCity(topology.analysis, "packages");

  const mapped = mapRuleOverlay(
    {
      violationsByFile: {
        "./crates\\a\\src\\lib.rs": {
          errors: 2,
          warnings: 1,
          ruleIds: ["rule.err"],
        },
        "crates/a/src/helper.rs": {
          errors: 0,
          warnings: 3,
          ruleIds: ["rule.warn"],
        },
      },
      violationsByUri: {
        "crate::b::run": {
          errors: 0,
          warnings: 1,
          inconclusive: 1,
          ruleIds: ["rule.uri"],
        },
      },
      cycleEdges: [
        {
          source: "crate::a::fn_a",
          target: "crates/a/src/helper.rs",
          severity: "warn",
          ruleId: "workspace.cycle.mod",
        },
        {
          source: "crates/a/src/helper.rs",
          target: "crate::b::run",
          severity: "error",
          ruleId: "workspace.cycle.cross",
        },
        {
          source: "crates/b/src/main.rs",
          target: "crates/a/src/lib.rs",
          severity: "error",
          ruleId: "workspace.cycle.cross",
        },
      ],
    },
    topology,
    layout,
    graph.nodes,
  );

  const idA = topology.owner["sym-a"];
  const idB = topology.owner["sym-b"];
  const idC = topology.owner["sym-c"];

  assert.equal(mapped.buildings.get(idA).status, "error");
  assert.equal(mapped.buildings.get(idA).errors, 2);
  assert.equal(mapped.buildings.get(idA).warnings, 1);
  assert.deepEqual(mapped.buildings.get(idA).ruleIds, ["rule.err"]);

  assert.equal(mapped.buildings.get(idB).status, "warn");
  assert.equal(mapped.buildings.get(idB).warnings, 3);

  assert.equal(mapped.buildings.get(idC).status, "warn");
  assert.equal(mapped.buildings.get(idC).inconclusive, 1);

  assert.equal(mapped.districts.get("pkg-a").status, "error");
  assert.equal(mapped.districts.get("pkg-a").errors, 2);
  assert.equal(mapped.districts.get("pkg-a").warnings, 4);
  assert.equal(mapped.districts.get("pkg-b").status, "warn");

  assert.equal(mapped.totals.errorBuildings, 1);
  assert.equal(mapped.totals.warnBuildings, 2);
  assert.equal(mapped.totals.errorDistricts, 1);
  assert.equal(mapped.totals.warnDistricts, 1);
  assert.equal(mapped.totals.cycleEdges, 3);

  assert.equal(mapped.cycleStreetIndices.get(0), "warn");
  assert.equal(mapped.cycleRoadIndices.get(0), "error");
});

test("mapRuleOverlay handles null overlay and suffix-matched absolute paths", () => {
  const graph = {
    nodes: [node("x", "src/index.ts", "pkg-x", "mod::x")],
    edges: [],
  };
  const topology = buildTopology(graph, "all", 1, {
    level: "files",
    grouping: "packages",
  });
  const layout = layoutCity(topology.analysis, "packages");

  const empty = mapRuleOverlay(null, topology, layout, graph.nodes);
  assert.equal(empty.buildings.size, 0);
  assert.equal(empty.totals.cycleEdges, 0);

  const abs = mapRuleOverlay(
    {
      violationsByFile: {
        "/workspace/repo/src/index.ts": { errors: 1, warnings: 0 },
      },
    },
    topology,
    layout,
    graph.nodes,
  );
  assert.equal(abs.totals.errorBuildings, 1);
});
