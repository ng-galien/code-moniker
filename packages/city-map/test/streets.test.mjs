import test from "node:test";
import assert from "node:assert/strict";
import { analyze, buildTopology, layoutCity } from "../dist/index.js";
import {
  streetRouter,
  placeBuildings,
  segmentIntersectsBuilding,
  seedOffset,
} from "../dist/streets.js";

test("a hub is more central than its leaves, regardless of lexical position", () => {
  const ids = [...Array.from({ length: 16 }, (_, i) => `leaf${i}`), "zz-hub"];
  const edges = ids
    .slice(0, -1)
    .map((target) => ({ source: "zz-hub", target, weight: 1, kind: "calls" }));
  const neighbors = new Map(
    ids.map((id) => [
      id,
      new Set(id === "zz-hub" ? ids.slice(0, -1) : ["zz-hub"]),
    ]),
  );
  const positions = placeBuildings(ids, neighbors, edges, new Map());
  const hub = positions.find((b) => b.id === "zz-hub"),
    leaves = positions.filter((b) => b !== hub);
  const center = {
    x: leaves.reduce((sum, b) => sum + b.x, 0) / leaves.length,
    z: leaves.reduce((sum, b) => sum + b.z, 0) / leaves.length,
  };
  const distance = (b) => Math.hypot(b.x - center.x, b.z - center.z);
  assert.ok(
    distance(hub) <
      leaves.reduce((sum, b) => sum + distance(b), 0) / leaves.length,
  );
  assert.equal(hub.width, leaves[0].width); // equal inventory, independent of degree
  assert.ok(hub.depth > leaves[0].depth); // aspect ratio encodes unique neighbors
  for (let i = 0; i < positions.length; i++)
    for (let j = i + 1; j < positions.length; j++) {
      const a = positions[i],
        b = positions[j];
      assert.ok(
        Math.abs(a.x - b.x) >= (a.width + b.width) / 2 ||
          Math.abs(a.z - b.z) >= (a.depth + b.depth) / 2,
      );
    }
});

test("routed streets avoid buildings and are reproducible", () => {
  const buildings = [
    { id: "a", x: 0, z: 0, width: 2, depth: 2 },
    { id: "b", x: 24, z: 0, width: 2, depth: 2 },
    { id: "obstacle", x: 12, z: 0, width: 6, depth: 10 },
  ];
  const route = streetRouter(buildings),
    points = route(buildings[0], buildings[1]);
  assert.ok(points.length >= 3);
  assert.deepEqual(points, route(buildings[0], buildings[1]));
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    for (const box of buildings) {
      // Exact slab intersection with the building's rectangular footprint.
      let enter = 0,
        exit = 1;
      for (const [start, delta, min, max] of [
        [a.x, b.x - a.x, box.x - box.width / 2, box.x + box.width / 2],
        [a.z, b.z - a.z, box.z - box.depth / 2, box.z + box.depth / 2],
      ]) {
        if (!delta) {
          if (start < min || start > max) {
            enter = 1;
            exit = 0;
            break;
          }
        } else {
          const p = (min - start) / delta,
            q = (max - start) / delta;
          enter = Math.max(enter, Math.min(p, q));
          exit = Math.min(exit, Math.max(p, q));
        }
      }
      assert.ok(enter > exit);
    }
  }
});

test("every geographic connection has an indexed witness; isolates have no invented roads", () => {
  const graph = {
    nodes: ["a", "b", "c", "d", "isolate"].map((id) => ({ id, label: id })),
    edges: [
      { source: "a", target: "b", kind: "calls", weight: 20 },
      { source: "c", target: "d", kind: "calls", weight: 20 },
      { source: "b", target: "c", kind: "calls", weight: 1 },
    ],
  };
  const layout = layoutCity(analyze(graph));
  for (const row of [
    ...layout.streets,
    ...layout.roads.map((r) => ({
      source: r.gatewaySource,
      target: r.gatewayTarget,
    })),
  ]) {
    assert.ok(
      graph.edges.some(
        (e) =>
          (e.source === row.source && e.target === row.target) ||
          (e.source === row.target && e.target === row.source),
      ),
    );
    assert.notEqual(row.source, "isolate");
    assert.notEqual(row.target, "isolate");
  }
  assert.ok(layout.districts.every((d) => d.boundary.length >= 4));
});

test("empty and isolated inventories still produce complete finite geometry", () => {
  for (const nodes of [[], [{ id: "a", label: "a" }]]) {
    const layout = layoutCity(analyze({ nodes, edges: [] }));
    assert.equal(layout.buildings.length, nodes.length);
    assert.equal(layout.streets.length, 0);
    assert.equal(layout.roads.length, 0);
  }
});

test("multi-scale router routes long inter-district arteries around dense blocks with zero intersections", () => {
  const nodes = [];
  const edges = [];
  // Build 4 dense districts spread apart with inter-district arterial links.
  for (let d = 0; d < 4; d++) {
    const pkg = `pkg-${d}`;
    for (let i = 0; i < 24; i++) {
      nodes.push({
        id: `${pkg}/f${i}`,
        label: `f${i}`,
        file: `${pkg}/f${i}.ts`,
        package: pkg,
      });
      if (i > 0)
        edges.push({
          source: `${pkg}/f${i - 1}`,
          target: `${pkg}/f${i}`,
          kind: "calls",
          weight: 4,
        });
    }
  }
  for (let a = 0; a < 4; a++)
    for (let b = a + 1; b < 4; b++)
      edges.push({
        source: `pkg-${a}/f12`,
        target: `pkg-${b}/f12`,
        kind: "calls",
        weight: 2,
      });
  const topo = buildTopology({ nodes, edges }, "all", 1, {
    level: "files",
    grouping: "packages",
  });
  const layout = layoutCity(topo.analysis, "packages");
  assert.equal(layout.roads.length, 6);
  assert.equal(layout.unrouted, 0);
  for (const road of layout.roads) assert.ok(road.points.length >= 2);
  for (let i = 0; i < layout.buildings.length; i++) {
    const a = layout.buildings[i];
    for (let j = i + 1; j < layout.buildings.length; j++) {
      const b = layout.buildings[j];
      assert.ok(
        Math.abs(a.x - b.x) >= (a.width + b.width) / 2 ||
          Math.abs(a.z - b.z) >= (a.depth + b.depth) / 2,
      );
    }
  }
  for (const route of [...layout.roads, ...layout.streets]) {
    for (let i = 1; i < route.points.length; i++) {
      const p = route.points[i - 1];
      const q = route.points[i];
      for (const box of layout.buildings) {
        assert.equal(segmentIntersectsBuilding(p, q, box, 0), false);
      }
    }
  }
});

test("hash seeding is index-independent and previousLayout stabilizes cross-revision updates", () => {
  assert.deepEqual(seedOffset("crates/core/Cargo.toml", 40), seedOffset("crates/core/Cargo.toml", 40));
  assert.notDeepEqual(seedOffset("crates/core/Cargo.toml", 40), seedOffset("crates/cli/Cargo.toml", 40));

  const baseNodes = [];
  const baseEdges = [];
  for (let d = 0; d < 5; d++) {
    const pkg = `pkg-${d}`;
    for (let i = 0; i < 6; i++) {
      baseNodes.push({ id: `${pkg}/${i}`, label: `${i}`, file: `${pkg}/${i}.ts`, package: pkg });
      if (i > 0) baseEdges.push({ source: `${pkg}/${i - 1}`, target: `${pkg}/${i}`, kind: "calls", weight: 3 });
    }
  }
  baseEdges.push(
    { source: "pkg-0/0", target: "pkg-1/0", kind: "calls", weight: 2 },
    { source: "pkg-1/0", target: "pkg-2/0", kind: "calls", weight: 2 },
    { source: "pkg-2/0", target: "pkg-3/0", kind: "calls", weight: 2 },
    { source: "pkg-3/0", target: "pkg-4/0", kind: "calls", weight: 2 },
  );
  const t1 = buildTopology({ nodes: baseNodes, edges: baseEdges }, "all", 1, {
    level: "files",
    grouping: "packages",
  });
  const l1 = layoutCity(t1.analysis, "packages");

  // Add one new file and edge inside pkg-0 and verify warm-start keeps existing districts anchored.
  const t2 = buildTopology(
    {
      nodes: [...baseNodes, { id: "pkg-0/new", label: "new", file: "pkg-0/new.ts", package: "pkg-0" }],
      edges: [...baseEdges, { source: "pkg-0/new", target: "pkg-0/0", kind: "calls", weight: 1 }],
    },
    "all",
    1,
    { level: "files", grouping: "packages" },
  );
  const l2 = layoutCity(t2.analysis, "packages", { previousLayout: l1 });
  const prevDist = new Map(l1.districts.map((d) => [d.id, d]));
  const avgShift =
    l2.districts.reduce((s, d) => {
      const p = prevDist.get(d.id);
      return s + Math.hypot(d.x - p.x, d.z - p.z);
    }, 0) / l2.districts.length;
  assert.ok(avgShift < 8, `Expected low district drift, got ${avgShift}`);
  assert.deepEqual(
    layoutCity(t2.analysis, "packages", { previousLayout: l1 }),
    l2,
  );
});
