export interface ScreenPoint {
  x: number;
  y: number;
  z?: number;
}
export interface ScreenTrace<T> {
  value: T;
  points: ScreenPoint[];
}

/** A CSS-pixel corridor, independent of camera scale. Keep genuine overlaps. */
export function nearestTraces<T>(
  traces: ScreenTrace<T>[],
  pointer: ScreenPoint,
  radius = 8,
): T[] {
  const candidates = traces
    .map(({ value, points }) => {
      let distance = Infinity;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!,
          b = points[i]!;
        if (
          (a.z !== undefined && Math.abs(a.z) > 1) ||
          (b.z !== undefined && Math.abs(b.z) > 1)
        )
          continue;
        const dx = b.x - a.x,
          dy = b.y - a.y;
        const t = Math.max(
          0,
          Math.min(
            1,
            ((pointer.x - a.x) * dx + (pointer.y - a.y) * dy) /
              (dx * dx + dy * dy || 1),
          ),
        );
        distance = Math.min(
          distance,
          Math.hypot(pointer.x - a.x - t * dx, pointer.y - a.y - t * dy),
        );
      }
      return { value, distance };
    })
    .filter((c) => c.distance <= radius)
    .sort((a, b) => a.distance - b.distance);
  return candidates
    .filter((c) => c.distance <= (candidates[0]?.distance ?? 0) + 2)
    .map((c) => c.value);
}
