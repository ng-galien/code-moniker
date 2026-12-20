import * as T from "three";
import type { CityLayout } from "./layout.js";
import { field, grain, planarUV, surfaceTexture } from "./materials.js";

type Point = { x: number; z: number };
function segmentDistance(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x,
    dz = b.z - a.z,
    l = dx * dx + dz * dz;
  const t = l
    ? T.MathUtils.clamp(((p.x - a.x) * dx + (p.z - a.z) * dz) / l, 0, 1)
    : 0;
  return Math.hypot(p.x - a.x - t * dx, p.z - a.z - t * dz);
}
function inDistrict(p: Point, polygon: Point[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!,
      b = polygon[j]!;
    if (segmentDistance(p, a, b) < 2) return true;
    if (
      a.z > p.z !== b.z > p.z &&
      p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x
    )
      inside = !inside;
  }
  return inside;
}

/** Scenic ground and planting: deliberately outside the semantic layout and picking. */
export function createEnvironment(layout: CityLayout) {
  const group = new T.Group();
  group.name = "Landscape (decorative, not graph data)";
  group.userData.decorative = true;
  const box = new T.Box2();
  for (const b of layout.buildings) {
    box.expandByPoint(new T.Vector2(b.x - b.width - 2, b.z - b.depth - 2));
    box.expandByPoint(new T.Vector2(b.x + b.width + 2, b.z + b.depth + 2));
  }
  for (const road of [...layout.roads, ...layout.streets])
    for (const p of road.points) box.expandByPoint(new T.Vector2(p.x, p.z));
  if (box.isEmpty()) box.set(new T.Vector2(-12, -12), new T.Vector2(12, 12));
  const center = box.getCenter(new T.Vector2()),
    size = box.getSize(new T.Vector2());
  const margin = Math.max(240, Math.max(size.x, size.y) * 1.2),
    width = size.x + margin * 2,
    depth = size.y + margin * 2;
  // The closest shore stays beyond every code parcel and road; no relocation.
  const coastAt = (x: number) =>
    box.max.y +
    12 +
    24 * (1 - Math.exp(-(((x - center.x - 8) / 42) ** 2))) +
    4 * Math.sin(x / 21);
  const heightAt = (x: number, z: number) => {
    const outside = Math.max(
      0,
      Math.abs(x - center.x) - size.x / 2 - 4,
      Math.abs(z - center.y) - size.y / 2 - 4,
    );
    const rise = T.MathUtils.smoothstep(outside, 0, margin * 0.8);
    const hills =
      -0.48 + rise * (2 + 10 * field(x / 23, z / 23) + 3 * field(x / 9, z / 9));
    const beach =
      -0.48 - 4 * T.MathUtils.smoothstep(z, coastAt(x) - 4, coastAt(x) + 8);
    return T.MathUtils.lerp(
      hills,
      beach,
      T.MathUtils.smoothstep(z, coastAt(x) - 12, coastAt(x) - 4),
    );
  };
  const terrain = new T.PlaneGeometry(width, depth, 112, 112);
  terrain.rotateX(-Math.PI / 2);
  terrain.translate(center.x, 0, center.y);
  const pos = terrain.getAttribute("position");
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      z = pos.getZ(i),
      height = heightAt(x, z);
    pos.setY(i, height);
    const color = new T.Color().lerpColors(
      new T.Color("#e8edf2"),
      new T.Color("#cbd5e1"),
      field(x / 19, z / 19) * 0.65,
    );
    if (height > 2)
      color.lerp(new T.Color("#94a3b8"), Math.min(0.45, (height - 2) / 14));
    if (z > coastAt(x) - 6) color.set("#e2e8f0");
    colors.set([color.r, color.g, color.b], i * 3);
  }
  terrain.setAttribute("color", new T.BufferAttribute(colors, 3));
  terrain.computeVertexNormals();
  planarUV(terrain, 24);
  const grass = surfaceTexture("grass");
  const groundMaterial = new T.MeshStandardMaterial({
    map: grass,
    vertexColors: true,
    roughness: 1,
  });
  const ground = new T.Mesh(terrain, groundMaterial);
  ground.receiveShadow = true;
  group.add(ground);
  // Continuation of the mainland; its cut edge is beyond the normal camera frame.
  const soilGeometry = new T.BoxGeometry(width, 1, depth);
  const soilMaterial = new T.MeshStandardMaterial({
    color: "#64748b",
    roughness: 1,
  });
  const soil = new T.Mesh(soilGeometry, soilMaterial);
  soil.position.set(center.x, -5, center.y);
  group.add(soil);
  const water = surfaceTexture("water");
  const waterGeometry = new T.PlaneGeometry(width + 80, depth + 120);
  waterGeometry.rotateX(-Math.PI / 2);
  waterGeometry.translate(center.x, -1.07, center.y + 30);
  planarUV(waterGeometry, 28);
  const waterMaterial = new T.MeshStandardMaterial({
    map: water,
    color: "#c5d8e8",
    roughness: 0.35,
    metalness: 0.08,
  });
  const sea = new T.Mesh(waterGeometry, waterMaterial);
  sea.name = "Bay (decorative)";
  group.add(sea);
  const beachVertices: number[] = [],
    foamVertices: number[] = [];
  for (let x = center.x - width / 2; x < center.x + width / 2; x += 1) {
    const next = Math.min(x + 1, center.x + width / 2),
      a = coastAt(x),
      b = coastAt(next);
    // Sandy bank above the water and a thin surf line, neither is a graph edge.
    beachVertices.push(
      x,
      -0.47,
      a - 5,
      next,
      -0.47,
      b - 5,
      next,
      -1.03,
      b - 1,
      x,
      -0.47,
      a - 5,
      next,
      -1.03,
      b - 1,
      x,
      -1.03,
      a - 1,
    );
    foamVertices.push(
      x,
      -1.02,
      a - 1,
      next,
      -1.02,
      b - 1,
      next,
      -1.02,
      b - 0.6,
      x,
      -1.02,
      a - 1,
      next,
      -1.02,
      b - 0.6,
      x,
      -1.02,
      a - 0.6,
    );
  }
  const beachGeometry = new T.BufferGeometry();
  beachGeometry.setAttribute(
    "position",
    new T.Float32BufferAttribute(beachVertices, 3),
  );
  beachGeometry.computeVertexNormals();
  const beachMaterial = new T.MeshStandardMaterial({
    color: "#cbd5e1",
    roughness: 1,
    side: T.DoubleSide,
  });
  const foamGeometry = new T.BufferGeometry();
  foamGeometry.setAttribute(
    "position",
    new T.Float32BufferAttribute(foamVertices, 3),
  );
  const foamMaterial = new T.MeshBasicMaterial({
    color: "#f1f5f9",
    side: T.DoubleSide,
  });
  group.add(
    new T.Mesh(beachGeometry, beachMaterial),
    new T.Mesh(foamGeometry, foamMaterial),
  );

  const paths = [...layout.roads, ...layout.streets].flatMap((r) =>
    r.points.slice(1).map((b, i) => [r.points[i]!, b] as const),
  );
  const candidates: Array<{
    x: number;
    z: number;
    height: number;
    scale: number;
  }> = [];
  const plantingWidth = size.x + 100,
    plantingDepth = size.y + 100;
  const step = Math.max(4, Math.sqrt((plantingWidth * plantingDepth) / 10000));
  for (
    let x = Math.floor((center.x - plantingWidth / 2 + 4) / step) * step;
    x < center.x + plantingWidth / 2 - 4;
    x += step
  )
    for (
      let z = Math.floor((center.y - plantingDepth / 2 + 4) / step) * step;
      z < center.y + plantingDepth / 2 - 4;
      z += step
    ) {
      const p = {
        x: x + (grain(x, z, 17) - 0.5) * 3.4,
        z: z + (grain(x, z, 27) - 0.5) * 3.4,
      };
      if (
        p.z > coastAt(p.x) - 8 ||
        field(x / 18, z / 18) < 0.47 ||
        grain(x, z, 31) > 0.8
      )
        continue;
      if (layout.districts.some((d) => inDistrict(p, d.boundary))) continue;
      if (
        layout.buildings.some(
          (b) =>
            Math.abs(p.x - b.x) < b.width / 2 + 2 &&
            Math.abs(p.z - b.z) < b.depth / 2 + 2,
        )
      )
        continue;
      if (paths.some(([a, b]) => segmentDistance(p, a, b) < 2)) continue;
      candidates.push({
        ...p,
        height: heightAt(p.x, p.z),
        scale: 0.65 + grain(x, z, 61) * 0.65,
      });
    }
  // Spatially ranked budget, never the first rows of a grid (which biases one side).
  const trees = candidates
    .sort(
      (a, b) =>
        grain(a.x * 100, a.z * 100, 241) - grain(b.x * 100, b.z * 100, 241),
    )
    .slice(0, 500);
  const trunkGeometry = new T.CylinderGeometry(0.1, 0.16, 1, 5);
  const crownGeometry = new T.IcosahedronGeometry(1, 1);
  const trunkMaterial = new T.MeshStandardMaterial({
    color: "#475569",
    roughness: 1,
  });
  const leafMaterial = new T.MeshStandardMaterial({
    color: "#94a3b8",
    roughness: 1,
    flatShading: true,
  });
  const trunks = new T.InstancedMesh(
    trunkGeometry,
    trunkMaterial,
    trees.length,
  );
  const crowns = new T.InstancedMesh(crownGeometry, leafMaterial, trees.length);
  const matrix = new T.Matrix4();
  trees.forEach((p, i) => {
    trunks.setMatrixAt(
      i,
      matrix
        .makeScale(p.scale, p.scale * 1.6, p.scale)
        .setPosition(p.x, p.height + 0.8 * p.scale, p.z),
    );
    crowns.setMatrixAt(
      i,
      matrix
        .makeScale(0.9 * p.scale, 1.3 * p.scale, 0.9 * p.scale)
        .setPosition(p.x, p.height + 2 * p.scale, p.z),
    );
    crowns.setColorAt(
      i,
      new T.Color().setHSL(
        0.58 + grain(p.x, p.z) * 0.02,
        0.09,
        0.62 + grain(p.x, p.z, 19) * 0.14,
      ),
    );
  });
  trunks.castShadow = crowns.castShadow = true;
  crowns.receiveShadow = true;
  group.add(trunks, crowns);
  return {
    group,
    treeCount: trees.length,
    heightAt,
    coastAt,
    framingPoints: [
      { x: box.min.x - 8, z: box.max.y + 12 },
      { x: box.max.x + 8, z: box.max.y + 12 },
      { x: center.x, z: coastAt(center.x) + 12 },
      { x: center.x, z: box.min.y - 15 },
    ],
    dispose() {
      for (const g of [
        terrain,
        soilGeometry,
        trunkGeometry,
        crownGeometry,
        waterGeometry,
        beachGeometry,
        foamGeometry,
      ])
        g.dispose();
      for (const m of [
        groundMaterial,
        soilMaterial,
        trunkMaterial,
        leafMaterial,
        waterMaterial,
        beachMaterial,
        foamMaterial,
      ])
        m.dispose();
      grass.dispose();
      water.dispose();
      trunks.dispose();
      crowns.dispose();
    },
  };
}
