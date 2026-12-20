import type { CityEdge, CityGraph } from "./model.js";
import type { CityLayout } from "./layout.js";
import type { Point } from "./streets.js";

export interface RouteEvidence {
  id: string;
  kind: "artery" | "street" | "selection";
  source: string;
  target: string;
  points: Point[];
  edges: CityEdge[];
}
const pair = (a: string, b: string) => JSON.stringify([a, b].sort());
export function routeEvidence(
  graph: CityGraph,
  layout: CityLayout,
): RouteEvidence[] {
  const district = new Map(
    layout.districts.flatMap((d) => d.members.map((id) => [id, d.id] as const)),
  );
  const between = new Map<string, CityEdge[]>(),
    local = new Map<string, CityEdge[]>();
  for (const e of graph.edges) {
    if (e.source === e.target) continue;
    const a = district.get(e.source),
      b = district.get(e.target);
    const map = a && b && a !== b ? between : local;
    const key = map === between ? pair(a!, b!) : pair(e.source, e.target);
    const rows = map.get(key) ?? [];
    rows.push(e);
    map.set(key, rows);
  }
  return [
    ...layout.roads.map((r, i) => ({
      id: `artery:${i}`,
      kind: "artery" as const,
      source: r.source,
      target: r.target,
      points: r.points,
      edges: between.get(pair(r.source, r.target)) ?? [],
    })),
    ...layout.streets.map((r, i) => ({
      id: `street:${i}`,
      kind: "street" as const,
      source: r.source,
      target: r.target,
      points: r.points,
      edges: local.get(pair(r.source, r.target)) ?? [],
    })),
  ].filter((r) => r.points.length > 1);
}
/** Return every nearby trace, including shared corridors and geometric crossings. */
export function routesAt(
  routes: RouteEvidence[],
  point: Point,
  tolerance: number,
): RouteEvidence[] {
  return routes.filter((r) =>
    r.points.some((b, i) => {
      if (!i) return false;
      const a = r.points[i - 1]!,
        dx = b.x - a.x,
        dz = b.z - a.z;
      const t = Math.max(
        0,
        Math.min(
          1,
          ((point.x - a.x) * dx + (point.z - a.z) * dz) /
            (dx * dx + dz * dz || 1),
        ),
      );
      return (
        Math.hypot(point.x - a.x - t * dx, point.z - a.z - t * dz) <= tolerance
      );
    }),
  );
}
