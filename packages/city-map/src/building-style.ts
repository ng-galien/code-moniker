import type { RepresentationProfile } from "./roles.js";

/** Evidence selects a family; identity only supplies the legacy neutral variation. */
export function buildingStyle(id: string, profile?: RepresentationProfile) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++)
    hash = Math.imul(hash ^ id.charCodeAt(i), 16777619) >>> 0;
  const family = profile?.family;
  const civicAnnex = !!profile?.tests && family !== "tests";
  const variant =
    family === "tests"
      ? 4
      : family === "contracts"
        ? 6
        : family === "data"
          ? 1
          : family === "docs"
            ? 0
            : family === "code"
              ? profile!.concrete || civicAnnex
                ? 3
                : 0
              : profile
                ? 2
                : hash % 6;
  const walls = {
    tests: "#dce7f5",
    code: "#e2e8f0",
    contracts: "#dce6e2",
    data: "#d8dee9",
    docs: "#eef2f6",
    unknown: "#cbd5e1",
  };
  const roofs = {
    tests: "#3b5b82",
    code: "#475569",
    contracts: "#2e6a56",
    data: "#334155",
    docs: "#64748b",
    unknown: "#64748b",
  };
  return {
    variant,
    width: [0.8, 0.86, 0.64, 0.85, 0.94, 0.87, 0.9][variant]!,
    depth: [0.78, 0.72, 0.68, 0.82, 0.94, 0.8, 0.72][variant]!,
    wall: family
      ? walls[family]
      : ["#f1f5f9", "#e2e8f0", "#cbd5e1", "#dce4ec"][(hash >>> 5) % 4]!,
    roof: family
      ? roofs[family]
      : ["#334155", "#475569", "#64748b"][(hash >>> 9) % 3]!,
    pitched: variant === 0,
    civicAnnex,
    civic: family === "tests" || civicAnnex,
  };
}

/** Concave footprints in normalized parcel space: L, courtyard U, chamfered wing. */
export const footprints: Array<Array<[number, number]>> = [
  [
    [-0.5, -0.5],
    [0.5, -0.5],
    [0.5, -0.12],
    [-0.08, -0.12],
    [-0.08, 0.5],
    [-0.5, 0.5],
  ],
  [
    [-0.5, -0.5],
    [0.5, -0.5],
    [0.5, 0.5],
    [0.22, 0.5],
    [0.22, -0.16],
    [-0.22, -0.16],
    [-0.22, 0.5],
    [-0.5, 0.5],
  ],
  [
    [-0.5, -0.3],
    [-0.25, -0.5],
    [0.25, -0.5],
    [0.5, -0.25],
    [0.5, 0.1],
    [0.08, 0.1],
    [0.08, 0.5],
    [-0.5, 0.5],
  ],
];
