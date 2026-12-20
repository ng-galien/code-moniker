import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import type { Analysis } from "./model.js";
import { layoutCity, type CityLayout } from "./layout.js";
import { createEnvironment } from "./environment.js";
import { planarUV, surfaceTexture } from "./materials.js";
import { buildingStyle, footprints } from "./building-style.js";
import type { MappedRuleOverlay } from "./rule-overlay.js";

const palette = {
  body: "#e2e8f0",
  contract: "#dce6e2",
  quiet: "#cbd5e1",
  active: "#2563eb",
  error: "#b42318",
  errorTint: "#f1d4d2",
  errorPlate: "#f7e6e4",
  warnBorder: "#1e293b",
  warnPlate: "#d6dde6",
  neighbor: "#475569",
  faded: "#e2e8f0",
};

/** Renderer adapter: no clustering, data acquisition or dependency inference here. */
export function createCityScene(
  analysis: Analysis,
  algorithm = "louvain",
  suppliedLayout?: CityLayout,
) {
  const layout =
    suppliedLayout?.version === 3
      ? suppliedLayout
      : layoutCity(analysis, algorithm);
  const group = new T.Group();
  const profiles = new Map(
    analysis.graph.nodes.map((n) => [n.id, n.representation]),
  );
  const styleFor = (id: string) => buildingStyle(id, profiles.get(id));
  group.name = "City Map topology";
  const environment = createEnvironment(layout);
  group.add(environment.group);
  const stone = surfaceTexture("stone"),
    paving = surfaceTexture("paving"),
    roof = surfaceTexture("roof"),
    asphalt = surfaceTexture("asphalt");
  const geometry = new RoundedBoxGeometry(1, 1, 1, 2, 0.055);
  const material = new T.MeshStandardMaterial({
    map: stone,
    roughness: 0.88,
    metalness: 0.02,
  });
  const capMaterial = new T.MeshStandardMaterial({
    map: roof,
    roughness: 0.65,
    metalness: 0.2,
  });
  const mesh = new T.InstancedMesh(geometry, material, layout.buildings.length);
  const compound = footprints.map((points) => {
    const shape = new T.Shape(points.map(([x, z]) => new T.Vector2(x, -z)));
    const geo = new T.ExtrudeGeometry(shape, {
      depth: 1,
      bevelEnabled: false,
      steps: 1,
    });
    geo.rotateX(-Math.PI / 2);
    const body = new T.InstancedMesh(geo, material, layout.buildings.length);
    body.castShadow = body.receiveShadow = true;
    return body;
  });
  const gates = Array.from(
    { length: 3 },
    () => new T.InstancedMesh(geometry, material, layout.buildings.length),
  );
  const civicAnnex = new T.InstancedMesh(
    geometry,
    material,
    layout.buildings.length,
  );
  const civicRoof = new T.InstancedMesh(
    compound[1]!.geometry,
    capMaterial,
    layout.buildings.length,
  );
  const civicBeacon = new T.InstancedMesh(
    geometry,
    capMaterial,
    layout.buildings.length,
  );
  const features = [...gates, civicAnnex, civicRoof, civicBeacon];
  civicAnnex.name = "Observed test annexes";
  civicRoof.name = "Civic verification courtyards";
  features.forEach((m) => {
    m.castShadow = m.receiveShadow = true;
  });
  const podium = new T.InstancedMesh(
    geometry,
    material,
    layout.buildings.length,
  );
  const caps = new T.InstancedMesh(
    geometry,
    capMaterial,
    layout.buildings.length,
  );
  const fins = new T.InstancedMesh(
    geometry,
    capMaterial,
    layout.buildings.length * 5,
  );
  const annex = new T.InstancedMesh(
    geometry,
    material,
    layout.buildings.length,
  );
  const gableShape = new T.Shape([
    new T.Vector2(-0.5, 0),
    new T.Vector2(0, 1),
    new T.Vector2(0.5, 0),
  ]);
  const gableGeometry = new T.ExtrudeGeometry(gableShape, {
    depth: 1,
    bevelEnabled: false,
    steps: 1,
  });
  gableGeometry.translate(0, 0, -0.5);
  const gables = new T.InstancedMesh(
    gableGeometry,
    capMaterial,
    layout.buildings.length,
  );
  const nodes = new Map(analysis.graph.nodes.map((n) => [n.id, n]));
  const incoming = new Map<string, number>();
  for (const e of analysis.graph.edges)
    if (e.source !== e.target)
      incoming.set(e.target, (incoming.get(e.target) ?? 0) + e.weight);
  const isolated = new Set(layout.isolated);
  const nodeByInstance = layout.buildings.map((b) => b.id);
  const positions = new Map<string, T.Vector3>();
  const transform = new T.Matrix4();
  const panes: Array<{ id: string; matrix: T.Matrix4 }> = [];
  for (const b of layout.buildings) {
    const style = styleFor(b.id);
    const height = 1.4 + Math.log2(1 + (incoming.get(b.id) ?? 0)) * 1.5;
    const width = b.width * style.width,
      depth = b.depth * style.depth;
    for (let y = 0.95; y < height + 0.05; y += 1.6)
      for (const side of [-1, 1]) {
        const columns = Math.max(1, Math.floor(width / 0.7)),
          rows = Math.max(1, Math.floor(depth / 0.7));
        for (let i = 0; i < columns; i++)
          panes.push({
            id: b.id,
            matrix: new T.Matrix4()
              .makeScale((width / columns) * 0.28, 0.34, 0.035)
              .setPosition(
                b.x + (((i - (columns - 1) / 2) * width) / columns) * 0.8,
                y,
                b.z + side * (depth / 2 + 0.01),
              ),
          });
        for (let i = 0; i < rows; i++)
          panes.push({
            id: b.id,
            matrix: new T.Matrix4()
              .makeScale(0.035, 0.34, (depth / rows) * 0.28)
              .setPosition(
                b.x + side * (width / 2 + 0.01),
                y,
                b.z + (((i - (rows - 1) / 2) * depth) / rows) * 0.8,
              ),
          });
      }
  }
  const windowGeometry = new T.BoxGeometry(1, 1, 1);
  const windowMaterial = new T.MeshStandardMaterial({
    color: "#475569",
    roughness: 0.38,
    metalness: 0.25,
  });
  const windows = new T.InstancedMesh(
    windowGeometry,
    windowMaterial,
    panes.length,
  );
  windows.name = "Facade details (decorative)";
  windows.userData.decorative = true;
  const roofUnits = new T.InstancedMesh(
    geometry,
    capMaterial,
    layout.buildings.length,
  );
  roofUnits.name = "Roof details (decorative)";
  roofUnits.userData.decorative = true;
  const ruleBadgeGeometry = new T.BoxGeometry(1, 1, 1);
  const ruleBadgeMaterial = new T.MeshBasicMaterial({ color: palette.error });
  const ruleBadges = new T.InstancedMesh(
    ruleBadgeGeometry,
    ruleBadgeMaterial,
    layout.buildings.length,
  );
  ruleBadges.name = "Rule violation badges";
  ruleBadges.userData.overlay = true;
  let showDisconnected = algorithm === "packages";
  let selection: string | undefined;
  let neighbors = new Set<string>();
  let ruleOverlay: MappedRuleOverlay | null = null;
  const base = (id: string) => styleFor(id).wall;
  function paint() {
    layout.buildings.forEach((b, i) => {
      const rule = ruleOverlay?.buildings.get(b.id);
      const color = new T.Color(base(b.id));
      if (rule?.status === "error") {
        color.lerp(new T.Color(palette.errorTint), 0.72);
      }
      if (selection && b.id !== selection && !neighbors.has(b.id))
        color.lerp(new T.Color(palette.faded), 0.32);
      mesh.setColorAt(i, color);
      compound.forEach((m) => m.setColorAt(i, color));
      annex.setColorAt(i, color);
      podium.setColorAt(
        i,
        b.id === selection
          ? new T.Color(palette.active)
          : rule?.status === "error"
            ? new T.Color(palette.error)
            : rule?.status === "warn"
              ? new T.Color(palette.warnBorder)
              : color.clone().multiplyScalar(0.88),
      );
      const roofColor =
        rule?.status === "error"
          ? new T.Color(palette.error)
          : new T.Color(styleFor(b.id).roof);
      caps.setColorAt(i, roofColor);
      gables.setColorAt(i, roofColor);
      roofUnits.setColorAt(i, color.clone().multiplyScalar(0.8));
      gates.forEach((m) => m.setColorAt(i, color));
      civicAnnex.setColorAt(i, new T.Color("#94a3b8"));
      civicRoof.setColorAt(i, new T.Color("#3b5b82"));
      civicBeacon.setColorAt(i, new T.Color("#2563eb"));
      ruleBadges.setColorAt(
        i,
        new T.Color(
          rule?.status === "error" ? palette.error : palette.warnBorder,
        ),
      );
      for (let j = 0; j < 5; j++)
        fins.setColorAt(i * 5 + j, color.clone().multiplyScalar(0.75));
    });
    panes.forEach((p, i) =>
      windows.setColorAt(
        i,
        new T.Color(
          selection && !neighbors.has(p.id) && p.id !== selection
            ? "#cbd5e1"
            : "#64748b",
        ),
      ),
    );
    for (const m of [
      mesh,
      podium,
      caps,
      fins,
      windows,
      roofUnits,
      ruleBadges,
      annex,
      gables,
      ...compound,
      ...features,
    ])
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }
  function place() {
    layout.buildings.forEach((b, i) => {
      const style = styleFor(b.id);
      const height = 1.4 + Math.log2(1 + (incoming.get(b.id) ?? 0)) * 1.5;
      positions.set(b.id, new T.Vector3(b.x, height + 0.4, b.z));
      const visible = showDisconnected || !isolated.has(b.id);
      const scale = visible ? 1 : 0;
      const width = b.width * style.width,
        depth = b.depth * style.depth;
      const matrix = (w: number, h: number, d: number, y: number) =>
        transform
          .makeScale(w * scale, h * scale, d * scale)
          .setPosition(b.x, y, b.z);
      mesh.setMatrixAt(
        i,
        matrix(style.variant < 3 ? width : 0, height, depth, height / 2 + 0.35),
      );
      compound.forEach((m, j) =>
        m.setMatrixAt(
          i,
          matrix(style.variant === j + 3 ? width : 0, height, depth, 0.35),
        ),
      );
      podium.setMatrixAt(i, matrix(b.width + 0.2, 0.35, b.depth + 0.2, 0.175));
      gates.forEach((gate, j) => {
        const m =
          style.variant === 6
            ? matrix(
                j === 2 ? width : width * 0.2,
                j === 2 ? height * 0.2 : height,
                depth,
                j === 2 ? height * 0.9 + 0.35 : height / 2 + 0.35,
              )
            : matrix(0, 0, 0, 0);
        if (j < 2)
          m.setPosition(
            b.x + (j ? 1 : -1) * width * 0.4,
            height / 2 + 0.35,
            b.z,
          );
        gate.setMatrixAt(i, m);
      });
      civicRoof.setMatrixAt(
        i,
        matrix(
          style.variant === 4 && style.civic ? width : 0,
          0.14,
          depth,
          height + 0.36,
        ),
      );
      const annexHeightCivic = Math.max(0.8, height * 0.38);
      civicAnnex.setMatrixAt(
        i,
        style.civicAnnex
          ? matrix(
              width * 0.34,
              annexHeightCivic,
              depth * 0.36,
              annexHeightCivic / 2 + 0.35,
            ).setPosition(
              b.x + width * 0.27,
              annexHeightCivic / 2 + 0.35,
              b.z + depth * 0.3,
            )
          : matrix(0, 0, 0, 0),
      );
      civicBeacon.setMatrixAt(
        i,
        style.civic
          ? matrix(0.22, 0.5, 0.22, height + 0.65).setPosition(
              b.x - width * 0.34,
              height + 0.65,
              b.z - depth * 0.35,
            )
          : matrix(0, 0, 0, 0),
      );
      caps.setMatrixAt(
        i,
        matrix(
          style.pitched || style.variant >= 3 ? 0 : width * 1.04,
          0.16,
          depth * 1.04,
          height + 0.43,
        ),
      );
      gables.setMatrixAt(
        i,
        matrix(
          style.pitched ? width * 1.05 : 0,
          0.65,
          depth * 1.06,
          height + 0.35,
        ),
      );
      const annexHeight = height * (style.variant === 1 ? 0.36 : 0.55);
      annex.setMatrixAt(
        i,
        style.pitched || style.variant >= 3
          ? matrix(0, 0, 0, 0)
          : style.variant === 1
            ? matrix(
                b.width * 0.9,
                annexHeight,
                b.depth * 0.9,
                annexHeight / 2 + 0.35,
              )
            : new T.Matrix4()
                .makeScale(
                  b.width * 0.4 * scale,
                  annexHeight * scale,
                  b.depth * 0.42 * scale,
                )
                .setPosition(
                  b.x - b.width * 0.24,
                  annexHeight / 2 + 0.35,
                  b.z + b.depth * 0.21,
                ),
      );
      roofUnits.setMatrixAt(
        i,
        matrix(
          style.variant >= 3 ? 0 : width * 0.2,
          style.pitched ? 0.65 : 0.23,
          depth * 0.24,
          height + 0.72,
        ),
      );
      for (let j = 0; j < 5; j++) {
        const visibleFin =
          !style.pitched &&
          style.variant < 3 &&
          j < Math.min(3, Math.floor(height / 2.2));
        fins.setMatrixAt(
          i * 5 + j,
          matrix(
            visibleFin ? width + 0.05 : 0,
            0.035,
            depth + 0.05,
            0.35 + (j + 1) * 2.05,
          ),
        );
      }
      const rule = ruleOverlay?.buildings.get(b.id);
      const badgeSize =
        rule?.status === "error"
          ? Math.max(0.55, Math.min(1.2, Math.min(width, depth) * 0.36))
          : 0;
      ruleBadges.setMatrixAt(
        i,
        matrix(badgeSize, badgeSize * 0.65, badgeSize, height + 0.92).setPosition(
          b.x + width * 0.28,
          height + 0.92,
          b.z - depth * 0.28,
        ),
      );
    });
    panes.forEach((p, i) =>
      windows.setMatrixAt(
        i,
        styleFor(p.id).variant < 3 && (showDisconnected || !isolated.has(p.id))
          ? p.matrix
          : new T.Matrix4().makeScale(0, 0, 0),
      ),
    );
    for (const m of [
      mesh,
      podium,
      caps,
      fins,
      windows,
      roofUnits,
      ruleBadges,
      annex,
      gables,
      ...compound,
      ...features,
    ]) {
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
    }
  }
  mesh.castShadow = true;
  podium.receiveShadow = true;
  mesh.receiveShadow = true;
  roofUnits.castShadow = true;
  annex.castShadow = gables.castShadow = true;
  annex.receiveShadow = true;
  group.add(
    mesh,
    podium,
    caps,
    fins,
    windows,
    roofUnits,
    ruleBadges,
    annex,
    gables,
    ...compound,
    ...features,
  );
  const ownedGeometries: T.BufferGeometry[] = [
    geometry,
    windowGeometry,
    gableGeometry,
    ruleBadgeGeometry,
    ...compound.map((m) => m.geometry),
  ];
  const ownedMaterials: T.Material[] = [
    material,
    capMaterial,
    windowMaterial,
    ruleBadgeMaterial,
  ];
  const labelAnchors = new Map<string, T.Vector3>();
  const anchorMaterial = new T.LineBasicMaterial({ color: "#64748b" });
  ownedMaterials.push(anchorMaterial);
  const neutralLandMaterial = new T.MeshStandardMaterial({
    color: "#e8edf2",
    map: paving,
    roughness: 1,
  });
  const errorLandMaterial = new T.MeshStandardMaterial({
    color: palette.errorPlate,
    map: paving,
    roughness: 1,
  });
  const warnLandMaterial = new T.MeshStandardMaterial({
    color: palette.warnPlate,
    map: paving,
    roughness: 1,
  });
  const neutralBorderMaterial = new T.LineBasicMaterial({
    color: "#94a3b8",
    transparent: true,
    opacity: 0.72,
  });
  const errorBorderMaterial = new T.LineBasicMaterial({
    color: palette.error,
    transparent: true,
    opacity: 0.95,
  });
  const warnBorderMaterial = new T.LineDashedMaterial({
    color: palette.warnBorder,
    dashSize: 1.4,
    gapSize: 0.9,
    transparent: true,
    opacity: 0.9,
  });
  ownedMaterials.push(
    neutralLandMaterial,
    errorLandMaterial,
    warnLandMaterial,
    neutralBorderMaterial,
    errorBorderMaterial,
    warnBorderMaterial,
  );
  const districtVisuals = new Map<
    string,
    { plate: T.Mesh; border: T.Line }
  >();
  for (const district of layout.districts) {
    const anchor = [...district.boundary].sort(
      (a, b) => a.z - b.z || a.x - b.x,
    )[0]!;
    const tip = new T.Vector3(anchor.x, 3, anchor.z);
    labelAnchors.set(district.id, tip);
    const stem = new T.BufferGeometry().setFromPoints([
      new T.Vector3(anchor.x, 0, anchor.z),
      tip,
    ]);
    group.add(new T.Line(stem, anchorMaterial));
    ownedGeometries.push(stem);
    const shape = new T.Shape(
      district.boundary.map((p) => new T.Vector2(p.x, -p.z)),
    );
    const land = new T.ExtrudeGeometry(shape, {
      depth: 0.22,
      bevelEnabled: true,
      bevelSize: 0.25,
      bevelThickness: 0.12,
      bevelSegments: 1,
      steps: 1,
    });
    planarUV(land, 8, "xy");
    const plate = new T.Mesh(land, neutralLandMaterial);
    plate.rotation.x = -Math.PI / 2;
    plate.position.y = -0.32;
    plate.receiveShadow = true;
    const borderGeo = new T.BufferGeometry().setFromPoints(
      [...district.boundary, district.boundary[0]!].map(
        (p) => new T.Vector3(p.x, -0.04, p.z),
      ),
    );
    const border = new T.Line(borderGeo, neutralBorderMaterial);
    border.computeLineDistances();
    group.add(plate, border);
    districtVisuals.set(district.id, { plate, border });
    ownedGeometries.push(land, borderGeo);
  }
  const routes = new T.Group();
  group.add(routes);
  const roadMaterial = new T.MeshStandardMaterial({
    color: "#94a3b8",
    map: asphalt,
    roughness: 1,
    side: T.DoubleSide,
  });
  const localMaterial = new T.MeshStandardMaterial({
    color: "#cbd5e1",
    map: paving,
    roughness: 1,
    side: T.DoubleSide,
  });
  const curbMaterial = new T.MeshStandardMaterial({
    color: "#f1f5f9",
    roughness: 1,
    side: T.DoubleSide,
  });
  const markingMaterial = new T.MeshBasicMaterial({
    color: "#ffffff",
    side: T.DoubleSide,
  });
  ownedMaterials.push(
    roadMaterial,
    localMaterial,
    curbMaterial,
    markingMaterial,
  );
  const ruleOverlayGroup = new T.Group();
  ruleOverlayGroup.name = "Rule violation outlines and cycle routes";
  group.add(ruleOverlayGroup);
  function clearRuleOverlayGroup() {
    ruleOverlayGroup.traverse((o) => {
      if (o instanceof T.Mesh || o instanceof T.Line) {
        o.geometry.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m) => m.dispose());
      }
    });
    ruleOverlayGroup.clear();
  }
  function ribbonGeometry(
    rows: ReadonlyArray<{ points: ReadonlyArray<{ x: number; z: number }> }>,
    width: number,
    elevation: number,
  ) {
    const vertices: number[] = [];
    for (const row of rows)
      for (let i = 1; i < row.points.length; i++) {
        const a = row.points[i - 1]!,
          b = row.points[i]!;
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        if (!len) continue;
        const dx = ((-(b.z - a.z) / len) * width) / 2,
          dz = (((b.x - a.x) / len) * width) / 2,
          y = elevation;
        vertices.push(
          a.x - dx,
          y,
          a.z - dz,
          a.x + dx,
          y,
          a.z + dz,
          b.x + dx,
          y,
          b.z + dz,
          a.x - dx,
          y,
          a.z - dz,
          b.x + dx,
          y,
          b.z + dz,
          b.x - dx,
          y,
          b.z - dz,
        );
      }
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(vertices, 3));
    g.computeVertexNormals();
    planarUV(g, 4);
    return g;
  }
  function rebuildRuleOverlayVisuals() {
    clearRuleOverlayGroup();
    for (const [id, vis] of districtVisuals) {
      const status = ruleOverlay?.districts.get(id)?.status;
      vis.plate.material =
        status === "error"
          ? errorLandMaterial
          : status === "warn"
            ? warnLandMaterial
            : neutralLandMaterial;
      vis.border.material =
        status === "error"
          ? errorBorderMaterial
          : status === "warn"
            ? warnBorderMaterial
            : neutralBorderMaterial;
    }
    if (!ruleOverlay) return;
    // Dashed dark slate outlines around warning buildings (errors use solid #B42318 tint + badge).
    const warnVerts: number[] = [];
    const errVerts: number[] = [];
    for (const b of layout.buildings) {
      if (!showDisconnected && isolated.has(b.id)) continue;
      const status = ruleOverlay.buildings.get(b.id)?.status;
      if (status !== "warn" && status !== "error") continue;
      const hx = b.width / 2 + 0.28,
        hz = b.depth / 2 + 0.28,
        y = 0.42;
      const corners = [
        [b.x - hx, y, b.z - hz],
        [b.x + hx, y, b.z - hz],
        [b.x + hx, y, b.z + hz],
        [b.x - hx, y, b.z + hz],
      ] as const;
      const target = status === "error" ? errVerts : warnVerts;
      for (let i = 0; i < 4; i++) {
        const p = corners[i]!;
        const q = corners[(i + 1) % 4]!;
        target.push(p[0], p[1], p[2], q[0], q[1], q[2]);
      }
    }
    if (warnVerts.length) {
      const g = new T.BufferGeometry();
      g.setAttribute("position", new T.Float32BufferAttribute(warnVerts, 3));
      const lines = new T.LineSegments(
        g,
        new T.LineDashedMaterial({
          color: palette.warnBorder,
          dashSize: 0.65,
          gapSize: 0.45,
          depthTest: false,
        }),
      );
      lines.computeLineDistances();
      ruleOverlayGroup.add(lines);
    }
    if (errVerts.length) {
      const g = new T.BufferGeometry();
      g.setAttribute("position", new T.Float32BufferAttribute(errVerts, 3));
      ruleOverlayGroup.add(
        new T.LineSegments(
          g,
          new T.LineBasicMaterial({ color: palette.error, depthTest: false }),
        ),
      );
    }
    const errRoads: Array<{ points: ReadonlyArray<{ x: number; z: number }> }> =
      [];
    const warnRoads: Array<{
      points: ReadonlyArray<{ x: number; z: number }>;
    }> = [];
    for (const [idx, sev] of ruleOverlay.cycleRoadIndices) {
      const road = layout.roads[idx];
      if (!road || road.points.length < 2) continue;
      (sev === "error" ? errRoads : warnRoads).push(road);
    }
    for (const [idx, sev] of ruleOverlay.cycleStreetIndices) {
      const street = layout.streets[idx];
      if (!street || street.points.length < 2) continue;
      (sev === "error" ? errRoads : warnRoads).push(street);
    }
    if (errRoads.length) {
      ruleOverlayGroup.add(
        new T.Mesh(
          ribbonGeometry(errRoads, 0.92, 0.075),
          new T.MeshBasicMaterial({
            color: palette.error,
            side: T.DoubleSide,
            transparent: true,
            opacity: 0.92,
          }),
        ),
      );
    }
    if (warnRoads.length) {
      ruleOverlayGroup.add(
        new T.Mesh(
          ribbonGeometry(warnRoads, 0.82, 0.07),
          new T.MeshBasicMaterial({
            color: palette.warnBorder,
            side: T.DoubleSide,
            transparent: true,
            opacity: 0.85,
          }),
        ),
      );
    }
  }
  const roadRows = layout.roads.filter((r) => r.points.length > 1);
  for (const [rows, mat, width, elevation] of [
    [layout.streets, curbMaterial, 0.48, 0.012],
    [roadRows, curbMaterial, 0.98, 0.012],
    [layout.streets, localMaterial, 0.28, 0.035],
    [roadRows, roadMaterial, 0.7, 0.035],
  ] as const) {
    const g = ribbonGeometry(rows, width, elevation);
    ownedGeometries.push(g);
    const surface = new T.Mesh(g, mat);
    surface.receiveShadow = true;
    routes.add(surface);
  }
  // Arrowheads preserve both directions on a shared artery.
  const arrows: number[] = [];
  for (const r of roadRows) {
    for (const [weight, t, reverse] of [
      [r.forwardWeight, 0.65, false],
      [r.reverseWeight, 0.35, true],
    ] as const) {
      if (!weight) continue;
      const i = Math.max(1, Math.floor((r.points.length - 1) * t));
      const p = r.points[i - 1]!,
        q = r.points[i]!;
      const dx = q.x - p.x,
        dz = q.z - p.z,
        len = Math.hypot(dx, dz) || 1,
        sign = reverse ? -1 : 1;
      const x = p.x + dx * t,
        z = p.z + dz * t,
        ux = (dx / len) * sign,
        uz = (dz / len) * sign;
      arrows.push(
        x + ux * 1.1,
        0.09,
        z + uz * 1.1,
        x - ux * 0.4 - uz * 0.28,
        0.09,
        z - uz * 0.4 + ux * 0.28,
        x - ux * 0.4 + uz * 0.28,
        0.09,
        z - uz * 0.4 - ux * 0.28,
      );
    }
  }
  const ag = new T.BufferGeometry();
  ag.setAttribute("position", new T.Float32BufferAttribute(arrows, 3));
  ownedGeometries.push(ag);
  routes.add(new T.Mesh(ag, markingMaterial));
  place();
  paint();
  return {
    group,
    mesh,
    pickable: [mesh, podium, caps, annex, gables, ...compound, ...features],
    nodeByInstance,
    layout,
    positions,
    labelAnchors,
    roadsShown: roadRows.length,
    environment,
    setEnvironment(visible: boolean) {
      environment.group.visible = visible;
    },
    setDisconnected(visible: boolean) {
      showDisconnected = visible;
      place();
      rebuildRuleOverlayVisuals();
    },
    setRuleOverlay(overlay: MappedRuleOverlay | null) {
      ruleOverlay = overlay;
      place();
      paint();
      rebuildRuleOverlayVisuals();
    },
    highlight(id?: string, related = new Set<string>()) {
      selection = id;
      neighbors = related;
      paint();
    },
    setRoutes(visible: boolean) {
      routes.visible = visible;
    },
    dispose() {
      clearRuleOverlayGroup();
      environment.dispose();
      for (const texture of [stone, paving, roof, asphalt]) texture.dispose();
      for (const g of ownedGeometries) g.dispose();
      for (const m of ownedMaterials) m.dispose();
      for (const m of [
        mesh,
        podium,
        caps,
        fins,
        windows,
        roofUnits,
        ruleBadges,
        annex,
        gables,
        ...compound,
        ...features,
      ])
        m.dispose();
    },
  };
}

export {
  createCityViewport,
  mapRuleOverlay,
  type CityCapture,
  type CityViewMode,
  type CityViewportViewOptions,
  type CityViewportOptions,
  type CityViewportController,
  type CityViewportSnapshot,
  type CityViewportWorkerResult,
  type CityDistrictSummary,
  type CityRelationSummary,
  type CitySearchResult,
  type CityBuildingSelection,
  type CityConnectionSelection,
  type RuleOverlay,
  type RuleViolationSummary,
  type RuleCycleEdge,
  type RuleStatus,
  type BuildingRuleStatus,
  type DistrictRuleStatus,
  type MappedRuleOverlay,
  type ResolvedCyclePair,
} from "./viewport.js";
