import test from "node:test";
import assert from "node:assert/strict";
import { nearestTraces } from "../dist/connection-picking.js";
test("connections have an eight pixel hit corridor at every projected scale", () => {
  for (const length of [20, 200, 2000]) {
    const traces = [
      {
        value: "link",
        points: [
          { x: 0, y: 20 },
          { x: length, y: 20 },
        ],
      },
    ];
    assert.deepEqual(nearestTraces(traces, { x: length / 2, y: 27 }), ["link"]);
    assert.deepEqual(nearestTraces(traces, { x: length / 2, y: 29 }), []);
  }
});
test("picking preserves coincident traces, rejects distant neighbors and clipped paths", () => {
  const points = [
    { x: 0, y: 0 },
    { x: 20, y: 0 },
  ];
  const traces = [
    { value: "a", points },
    { value: "b", points },
    { value: "near", points: points.map((p) => ({ ...p, y: 7 })) },
    { value: "clipped", points: points.map((p) => ({ ...p, z: 2 })) },
  ];
  assert.deepEqual(nearestTraces(traces, { x: 10, y: 1 }), ["a", "b"]);
  assert.deepEqual(nearestTraces([], { x: 0, y: 0 }), []);
});
