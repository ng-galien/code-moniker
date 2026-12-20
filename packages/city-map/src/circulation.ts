import * as T from "three";
import type { RouteEvidence } from "./route-evidence.js";
import type { CityLayout } from "./layout.js";

/** Observed directions only. A geometric crossing is never a connection. */
export function directedRoutes(routes: RouteEvidence[], layout: CityLayout) {
  const owner = new Map(
    layout.districts.flatMap((d) => d.members.map((id) => [id, d.id] as const)),
  );
  return routes.flatMap((route) => {
    if (route.points.length < 2) return [];
    return [false, true].flatMap((reverse) => {
      const source = reverse ? route.target : route.source;
      const target = reverse ? route.source : route.target;
      const edges = route.edges.filter(
        (e) =>
          (route.kind === "artery" ? owner.get(e.source) : e.source) ===
            source &&
          (route.kind === "artery" ? owner.get(e.target) : e.target) === target,
      );
      return edges.length
        ? [
            {
              ...route,
              source,
              target,
              edges,
              points: reverse ? [...route.points].reverse() : route.points,
            },
          ]
        : [];
    });
  });
}
export interface CirculationTrack {
  id: string;
  curve: T.Curve<T.Vector3>;
  color: string;
}

/** Constant illustrative speed, independent of weights. Not execution telemetry. */
export function createCirculation(tracks: CirculationTrack[], budget = 64) {
  const shown = tracks.slice(0, budget);
  const geometry = new T.ConeGeometry(0.32, 1.05, 5);
  const material = new T.MeshBasicMaterial({ color: "#f8fafc" });
  const mesh = new T.InstancedMesh(geometry, material, shown.length * 3);
  mesh.name = "Illustrative directed circulation (not telemetry)";
  mesh.frustumCulled = false;
  const lengths = shown.map((t) => Math.max(1, t.curve.getLength()));
  const matrix = new T.Matrix4(),
    quaternion = new T.Quaternion(),
    up = new T.Vector3(0, 1, 0),
    scale = new T.Vector3(1, 1, 1);
  shown.forEach((t, i) => {
    for (let j = 0; j < 3; j++)
      mesh.setColorAt(i * 3 + j, new T.Color(t.color));
  });
  function update(seconds: number) {
    shown.forEach((track, i) => {
      for (let j = 0; j < 3; j++) {
        const phase = ((seconds * 12) / lengths[i]! + j / 3) % 1;
        const p = track.curve.getPointAt(phase);
        quaternion.setFromUnitVectors(
          up,
          track.curve.getTangentAt(phase).normalize(),
        );
        mesh.setMatrixAt(i * 3 + j, matrix.compose(p, quaternion, scale));
      }
    });
    mesh.instanceMatrix.needsUpdate = true;
  }
  update(0);
  return {
    mesh,
    shown: shown.length,
    omitted: tracks.length - shown.length,
    update,
    dispose() {
      mesh.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}
