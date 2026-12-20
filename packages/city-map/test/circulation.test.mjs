import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { directedRoutes, createCirculation } from "../dist/circulation.js";
test("ground circulation follows observed directions, including opposite artery traffic", () => {
  const points = [
    { x: 0, z: 0 },
    { x: 10, z: 4 },
  ];
  const route = {
    id: "r",
    kind: "artery",
    source: "A",
    target: "B",
    points,
    edges: [
      { source: "a", target: "b", kind: "calls", weight: 5 },
      { source: "b", target: "a", kind: "uses_type", weight: 1 },
      { source: "x", target: "y", kind: "calls", weight: 99 },
    ],
  };
  const layout = {
    districts: [
      { id: "A", members: ["a"] },
      { id: "B", members: ["b"] },
    ],
  };
  const paths = directedRoutes([route], layout);
  assert.equal(paths.length, 2);
  assert.deepEqual(paths[0].points, points);
  assert.deepEqual(paths[1].points, [...points].reverse());
  assert.equal(paths[0].edges[0].weight, 5);
  assert.equal(paths[1].edges[0].weight, 1);
  assert.equal(directedRoutes([{ ...route, points: [] }], layout).length, 0);
  assert.equal(directedRoutes([{ ...route, edges: [] }], layout).length, 0);
});
test("circulation advances on the exact curve, is bounded, and releases resources", () => {
  const curve = new T.LineCurve3(
    new T.Vector3(0, 0.2, 0),
    new T.Vector3(100, 0.2, 0),
  );
  const t = { id: "test", curve, color: "#aa7744" };
  const animation = createCirculation([t, t], 1);
  assert.equal(animation.shown, 1);
  assert.equal(animation.omitted, 1);
  const matrix = new T.Matrix4();
  animation.update(1);
  animation.mesh.getMatrixAt(0, matrix);
  const p = new T.Vector3().setFromMatrixPosition(matrix);
  assert.ok(Math.abs(p.x - 12) < 1e-5);
  assert.ok(Math.abs(p.y - 0.2) < 1e-5);
  let disposed = 0;
  animation.mesh.geometry.addEventListener("dispose", () => disposed++);
  animation.mesh.material.addEventListener("dispose", () => disposed++);
  animation.dispose();
  assert.equal(disposed, 2);
});
