import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import {
  createCirculation,
  directedRoutes,
  type CirculationTrack,
} from "./circulation.js";
import { nearestTraces, type ScreenTrace } from "./connection-picking.js";
import { layoutCity, type CityLayout } from "./layout.js";
import type { CityGraph, CityNode, CityPackage } from "./model.js";
import {
  configureMapGesture,
  createSelectionGesture,
  type MapGesture,
} from "./navigation.js";
import { representationLabel } from "./roles.js";
import { routeEvidence, type RouteEvidence } from "./route-evidence.js";
import {
  mapRuleOverlay,
  type BuildingRuleStatus,
  type DistrictRuleStatus,
  type MappedRuleOverlay,
  type RuleOverlay,
} from "./rule-overlay.js";
import { createCityScene } from "./three.js";
import {
  buildTopology,
  type Component,
  type Lens,
  type Topology,
} from "./topology.js";

export type {
  RuleCycleEdge,
  RuleOverlay,
  RuleStatus,
  RuleViolationSummary,
  BuildingRuleStatus,
  DistrictRuleStatus,
  MappedRuleOverlay,
  ResolvedCyclePair,
} from "./rule-overlay.js";
export { mapRuleOverlay } from "./rule-overlay.js";

export interface CityCapture {
  graph: CityGraph;
  provenance?: {
    root?: string;
    generation?: unknown;
    path?: string[];
    capturedAt?: string;
    symbols?: number;
    resolvedReferences?: number;
    outsideScope?: number;
    indirectReferencesExcluded?: number;
    unmappedSources?: number;
    semantics?: string;
  };
}

export type CityViewMode = "3d" | "plan";

export interface CityViewportViewOptions {
  lens: Lens;
  grouping: "packages" | "communities";
  resolution: number;
  showRoutes: boolean;
  showEnvironment: boolean;
  showDisconnected: boolean;
  gestureMode: MapGesture;
  viewMode: CityViewMode;
  circulation: boolean;
}

export interface CityDistrictSummary {
  id: string;
  name: string;
  directory?: string;
  members: string[];
  ruleStatus?: DistrictRuleStatus;
}

export interface CityRelationSummary {
  id: string;
  label: string;
  file?: string;
  incoming: number;
  outgoing: number;
  kinds: string[];
}

export interface CitySearchResult {
  id: string;
  label: string;
  file?: string;
  matchLabel: string;
  isMemberMatch: boolean;
}

export interface CityBuildingSelection {
  id: string;
  component: Component;
  package?: CityPackage;
  members: CityNode[];
  relations: CityRelationSummary[];
  inbound: number;
  outbound: number;
  externalNeighbors: number;
  publicSymbols: number;
  disconnected: boolean;
  filteredOnly: boolean;
  cycle?: string[];
  ruleStatus?: BuildingRuleStatus;
}

export interface CityConnectionSelection {
  routes: Array<{
    id: string;
    kind: RouteEvidence["kind"];
    source: string;
    target: string;
    sourceLabel: string;
    targetLabel: string;
    weight: number;
    edges: RouteEvidence["edges"];
  }>;
  totalOccurrences: number;
}

export interface CityViewportSnapshot {
  status: "idle" | "computing" | "ready" | "error";
  error?: string;
  options: CityViewportViewOptions;
  stats: {
    symbols: number;
    files: number;
    districts: number;
    disconnected: number;
    filteredOnly: number;
    cycles: number;
    retainedReferences: number;
    totalReferences: number;
    foldedSymbols: number;
    roadsShown: number;
    roadsTotal: number;
    streetsShown: number;
    unrouted: number;
    errorBuildings: number;
    warnBuildings: number;
    cycleOverlayEdges: number;
  };
  circulation: {
    active: boolean;
    available: number;
    shown: number;
    omitted: number;
  };
  provenance?: CityCapture["provenance"];
  packages: CityPackage[];
  selectedBuildingId?: string;
  selectedDistrictId?: string;
  elapsedMs?: number;
}

export interface CityViewportWorkerResult {
  topology: Topology;
  layout: CityLayout;
  elapsed: number;
}

export interface CityViewportOptions extends Partial<CityViewportViewOptions> {
  capture?: CityCapture | null;
  ruleOverlay?: RuleOverlay | null;
  workerFactory?: () => Worker;
  onStateChange?: (state: CityViewportSnapshot) => void;
  onSelectBuilding?: (selection: CityBuildingSelection | null) => void;
  onSelectConnection?: (selection: CityConnectionSelection | null) => void;
  onSelectDistrict?: (district: CityDistrictSummary | null) => void;
  onOpenSymbol?: (node: CityNode) => void;
  onOpenEgoGraph?: (target: {
    id: string;
    file?: string;
    uri?: string;
    label: string;
  }) => void;
  onError?: (error: Error) => void;
}

export interface CityViewportController {
  setCapture(capture: CityCapture | null): void;
  setRuleOverlay(overlay: RuleOverlay | null): void;
  setOptions(patch: Partial<CityViewportViewOptions>): void;
  setCirculation(active: boolean): void;
  search(query: string, limit?: number): CitySearchResult[];
  focusTarget(uriOrFile: string): boolean;
  focusIds(ids?: string[], animate?: boolean): void;
  selectBuilding(id: string | null, focus?: boolean): void;
  selectCycle(ids: string[]): void;
  selectDistrict(id: string | null, focus?: boolean): void;
  clearSelection(): void;
  zoomBy(factor: number): void;
  resetView(): void;
  getState(): CityViewportSnapshot;
  getIsolateInventory(): {
    disconnected: Component[];
    filteredOnly: Component[];
  };
  getDistricts(): CityDistrictSummary[];
  getCycles(): string[][];
  getComponent(id: string): Component | undefined;
  getMembers(id: string): CityNode[];
  getRelations(id: string): CityRelationSummary[];
  dispose(): void;
}

const STYLE_ID = "cm-city-viewport-styles";

const VIEWPORT_CSS = `
.cm-city-root {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  outline: none;
  touch-action: none;
  background: #f1f5f9;
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, sans-serif;
  color: #0f172a;
}
.cm-city-root canvas {
  display: block;
}
.cm-city-labels {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 2;
  overflow: hidden;
}
.cm-city-district-label {
  position: absolute;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid #94a3b8;
  border-radius: 3px;
  background: #ffffffeb;
  color: #0f172a;
  padding: 3px 7px;
  font-size: 11px;
  line-height: 1.2;
  white-space: nowrap;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  transform: translate(-50%, -100%);
  cursor: pointer;
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.08);
}
.cm-city-district-label:hover {
  background: #f8fafc;
  border-color: #2563eb;
}
.cm-city-district-label.is-error {
  border-color: #b42318;
  border-width: 1.5px;
}
.cm-city-district-label.is-warn {
  border-color: #1e293b;
  border-style: dashed;
}
.cm-city-rule-chip {
  font: 600 9px ui-monospace, SFMono-Regular, monospace;
  padding: 1px 4px;
  border-radius: 2px;
  flex: none;
}
.cm-city-rule-chip.is-error {
  background: #b42318;
  color: #ffffff;
}
.cm-city-rule-chip.is-warn {
  background: #f1f5f9;
  color: #0f172a;
  border: 1px dashed #334155;
}
.cm-city-endpoint {
  position: absolute;
  z-index: 4;
  pointer-events: none;
  max-width: 176px;
  padding: 4px 7px;
  background: #ffffffeb;
  border: 1px solid #cbd5e1;
  border-left: 3px solid #2563eb;
  border-radius: 3px;
  transform: translate(-50%, -100%);
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.1);
}
.cm-city-endpoint.is-source {
  border-left-color: #0f172a;
}
.cm-city-endpoint small {
  display: block;
  font: 600 9px ui-monospace, SFMono-Regular, monospace;
  letter-spacing: 0.04em;
  color: #64748b;
}
.cm-city-endpoint strong {
  display: block;
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: #0f172a;
}
.cm-city-endpoint.is-offscreen small::after {
  content: " · hors cadre";
}
.cm-city-tooltip {
  position: absolute;
  z-index: 8;
  pointer-events: none;
  max-width: min(290px, calc(100% - 16px));
  padding: 9px 11px;
  border: 1px solid #cbd5e1;
  background: #fffffff7;
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.12);
  border-radius: 4px;
}
.cm-city-tooltip span {
  display: block;
  font: 600 9px ui-monospace, SFMono-Regular, monospace;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #2563eb;
}
.cm-city-tooltip span.is-error {
  color: #b42318;
}
.cm-city-tooltip strong {
  display: block;
  margin: 3px 0;
  font-size: 12px;
  color: #0f172a;
  overflow-wrap: anywhere;
}
.cm-city-tooltip small {
  display: block;
  font-size: 10px;
  line-height: 1.45;
  color: #64748b;
  overflow-wrap: anywhere;
}
.cm-city-tooltip p {
  margin: 5px 0 3px;
  font-size: 11px;
  color: #334155;
}
`;

function ensureStyles() {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = VIEWPORT_CSS;
  document.head.append(style);
}

const shortLabel = (s: string) =>
  s.replace(/\(.*$/, "").replace(/^__cb_/, "callback ");

const makeEl = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  value: string,
  className = "",
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  return node;
};

const normalizePath = (p: string) =>
  p.replaceAll("\\", "/").replace(/^\.\//, "");

const emptyStats = (): CityViewportSnapshot["stats"] => ({
  symbols: 0,
  files: 0,
  districts: 0,
  disconnected: 0,
  filteredOnly: 0,
  cycles: 0,
  retainedReferences: 0,
  totalReferences: 0,
  foldedSymbols: 0,
  roadsShown: 0,
  roadsTotal: 0,
  streetsShown: 0,
  unrouted: 0,
  errorBuildings: 0,
  warnBuildings: 0,
  cycleOverlayEdges: 0,
});

/** Mountable live 3D + 2D Plan City Map viewport with rule/cycle overlays. */
export function createCityViewport(
  container: HTMLElement,
  initialOptions: CityViewportOptions = {},
): CityViewportController {
  ensureStyles();
  const root = document.createElement("div");
  root.className = "cm-city-root";
  root.tabIndex = 0;
  root.setAttribute("role", "region");
  root.setAttribute(
    "aria-label",
    "Carte 3D. Glisser pour déplacer, molette pour zoomer.",
  );
  const labelLayer = document.createElement("div");
  labelLayer.className = "cm-city-labels";
  const tooltip = makeEl("div", "", "cm-city-tooltip");
  tooltip.hidden = true;
  tooltip.setAttribute("role", "tooltip");
  root.append(labelLayer, tooltip);
  container.append(root);

  const reduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const renderer = new T.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.96;
  root.prepend(renderer.domElement);

  const scene = new T.Scene();
  scene.background = new T.Color("#f1f5f9");
  scene.add(new T.HemisphereLight(0xf8fafc, 0x94a3b8, 1.55));
  const sun = new T.DirectionalLight(0xffffff, 2.3);
  sun.position.set(-90, 160, 90);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0008;
  sun.shadow.normalBias = 0.08;
  scene.add(sun, sun.target);

  const floor = new T.Mesh(
    new T.PlaneGeometry(10000, 10000),
    new T.ShadowMaterial({ opacity: 0.1 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.65;
  floor.receiveShadow = true;
  scene.add(floor);

  const camera = new T.OrthographicCamera(-100, 100, 100, -100, 0.1, 5000);
  const controls = new OrbitControls(camera, root);
  controls.enableDamping = !reduced;
  controls.dampingFactor = 0.12;
  controls.maxPolarAngle = Math.PI / 2.05;
  controls.minZoom = 0.3;
  controls.maxZoom = 25;
  controls.listenToKeyEvents(root);

  const gesture = createSelectionGesture();
  const viewOpts: CityViewportViewOptions = {
    lens: initialOptions.lens ?? "all",
    grouping: initialOptions.grouping ?? "packages",
    resolution: initialOptions.resolution ?? 1,
    showRoutes: initialOptions.showRoutes ?? true,
    showEnvironment: initialOptions.showEnvironment ?? true,
    showDisconnected: initialOptions.showDisconnected ?? false,
    gestureMode: initialOptions.gestureMode ?? "pan",
    viewMode: initialOptions.viewMode ?? "3d",
    circulation: initialOptions.circulation ?? false,
  };

  configureMapGesture(controls, viewOpts.gestureMode);
  root.style.cursor = viewOpts.gestureMode === "pan" ? "grab" : "move";

  let capture: CityCapture | null = initialOptions.capture ?? null;
  let ruleOverlay: RuleOverlay | null = initialOptions.ruleOverlay ?? null;
  let mappedOverlay: MappedRuleOverlay | null = null;
  let rawNodes = new Map<string, CityNode>();
  let packages = new Map<string, CityPackage>();
  let topology: Topology | undefined;
  let city: ReturnType<typeof createCityScene> | undefined;
  let units = new Map<string, Component>();
  let routeRows: RouteEvidence[] = [];
  let inspectedRoutes: RouteEvidence[] = [];
  let displayedFlows: CirculationTrack[] = [];
  let arcEvidence: RouteEvidence[] = [];
  let screenArcs: ScreenTrace<RouteEvidence>[] = [];
  let screenRoads: ScreenTrace<RouteEvidence>[] = [];
  let routeFeedback: T.Group | undefined;
  let feedbackKey = "";
  let endpoints: Array<{ element: HTMLElement; point: T.Vector3 }> = [];
  let labelEntries: Array<{
    element: HTMLButtonElement;
    point: T.Vector3;
    district: string;
    members: string[];
  }> = [];
  let links: T.Group | undefined;
  let cycleArcs: T.Group | undefined;
  let circulation: ReturnType<typeof createCirculation> | undefined;
  let circulationStart = 0;
  let selectedId: string | undefined;
  let selectedCycle: string[] | undefined;
  let selectedDistrictId: string | undefined;
  let previousLayouts = new Map<string, CityLayout>();
  let status: CityViewportSnapshot["status"] = "idle";
  let lastError: string | undefined;
  let lastElapsedMs: number | undefined;
  let activeWorker: Worker | undefined;
  let computeToken = 0;
  let computeTimer: ReturnType<typeof setTimeout> | undefined;
  let needsRender = true;
  let disposed = false;
  let dragging = false;
  let tween:
    | {
        from: T.Vector3;
        to: T.Vector3;
        fromTarget: T.Vector3;
        target: T.Vector3;
        fromZoom: number;
        zoom: number;
        start: number;
      }
    | undefined;

  const districtName = (d: CityLayout["districts"][number]) => {
    if (topology?.grouping === "packages") {
      const p = packages.get(d.id);
      if (!p) return "Sans manifeste identifié";
      const duplicate = [...packages.values()].some(
        (other) => other.id !== p.id && other.name === p.name,
      );
      return `${p.name}${duplicate ? ` · ${p.directory}` : ""}${p.directory.includes("/tests/fixtures/") ? " · fixture" : ""}`;
    }
    const counts = new Map<string, number>();
    for (const id of d.members) {
      const name =
        packages.get(units.get(id)?.package ?? "")?.name ?? "Hors package";
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const ranked = [...counts].sort(
      ([a, na], [b, nb]) => nb - na || a.localeCompare(b),
    );
    const shown = ranked
      .slice(0, 2)
      .map(([name, n]) => `${name} · ${n}`)
      .join(" / ");
    return ranked.length > 2 ? `${shown} +${ranked.length - 2}` : shown;
  };

  const routeEndpointName = (r: RouteEvidence, id: string, compact = false) =>
    r.kind === "artery"
      ? (city?.layout.districts
          .filter((d) => d.id === id)
          .map(districtName)[0] ??
        packages.get(id)?.name ??
        id)
      : ((compact ? units.get(id)?.label : units.get(id)?.file) ??
        units.get(id)?.label ??
        id);

  const routeName = (r: RouteEvidence) =>
    `${routeEndpointName(r, r.source)} ${r.kind === "selection" ? "→" : "—"} ${routeEndpointName(r, r.target)}`;

  const routeWeight = (r: RouteEvidence) =>
    r.edges.reduce((sum, e) => sum + e.weight, 0);

  function computeRelations(id: string): CityRelationSummary[] {
    if (!topology) return [];
    const map = new Map<
      string,
      { id: string; incoming: number; outgoing: number; kinds: Set<string> }
    >();
    for (const e of topology.analysis.graph.edges) {
      if (e.source === e.target) continue;
      if (e.source !== id && e.target !== id) continue;
      const other = e.source === id ? e.target : e.source;
      const row = map.get(other) ?? {
        id: other,
        incoming: 0,
        outgoing: 0,
        kinds: new Set<string>(),
      };
      if (e.source === id) row.outgoing += e.weight;
      else row.incoming += e.weight;
      row.kinds.add(e.kind);
      map.set(other, row);
    }
    return [...map.values()]
      .map((r) => {
        const u = units.get(r.id);
        return {
          id: r.id,
          label: shortLabel(u?.label ?? r.id),
          file: u?.file,
          incoming: r.incoming,
          outgoing: r.outgoing,
          kinds: [...r.kinds].sort(),
        };
      })
      .sort(
        (a, b) =>
          b.incoming + b.outgoing - (a.incoming + a.outgoing) ||
          a.id.localeCompare(b.id),
      );
  }

  function circulationTracks(): CirculationTrack[] {
    if (!city) return [];
    if (!inspectedRoutes.length) return displayedFlows;
    return [
      ...displayedFlows.filter((track) =>
        inspectedRoutes.some(
          (r) => r.kind === "selection" && r.id === track.id,
        ),
      ),
      ...directedRoutes(inspectedRoutes, city.layout)
        .map((r) => {
          const isCycle = mappedOverlay?.cyclePairs.some(
            (c) =>
              (r.kind === "selection" &&
                c.source === r.source &&
                c.target === r.target) ||
              (r.kind === "street" &&
                ((c.source === r.source && c.target === r.target) ||
                  (c.source === r.target && c.target === r.source))),
          );
          return {
            id: `${r.id}:${r.source}`,
            curve: new T.CurvePath<T.Vector3>(),
            color: isCycle ? "#b42318" : "#2563eb",
            points: r.points,
          };
        })
        .map(({ points, ...track }) => {
          for (let i = 1; i < points.length; i++) {
            const a = points[i - 1]!,
              b = points[i]!;
            if (a.x !== b.x || a.z !== b.z)
              track.curve.add(
                new T.LineCurve3(
                  new T.Vector3(a.x, 0.45, a.z),
                  new T.Vector3(b.x, 0.45, b.z),
                ),
              );
          }
          return track;
        })
        .filter((t) => t.curve.curves.length),
    ];
  }

  function getSnapshot(): CityViewportSnapshot {
    return {
      status,
      error: lastError,
      options: { ...viewOpts },
      stats:
        topology && city && capture
          ? {
              symbols: capture.graph.nodes.length,
              files: units.size,
              districts: city.layout.districts.length,
              disconnected: topology.disconnected.length,
              filteredOnly: topology.filteredOnly.length,
              cycles: topology.cycles.length,
              retainedReferences: topology.retainedReferences,
              totalReferences: topology.totalReferences,
              foldedSymbols: topology.foldedSymbols,
              roadsShown: city.roadsShown,
              roadsTotal: city.layout.roads.length,
              streetsShown: city.layout.streets.filter(
                (s) => s.points.length > 1,
              ).length,
              unrouted: city.layout.unrouted,
              errorBuildings: mappedOverlay?.totals.errorBuildings ?? 0,
              warnBuildings: mappedOverlay?.totals.warnBuildings ?? 0,
              cycleOverlayEdges: mappedOverlay?.totals.cycleEdges ?? 0,
            }
          : emptyStats(),
      circulation: {
        active: Boolean(circulation),
        available: circulationTracks().length,
        shown: circulation?.shown ?? 0,
        omitted: circulation?.omitted ?? 0,
      },
      provenance: capture?.provenance,
      packages: [...packages.values()],
      selectedBuildingId: selectedId,
      selectedDistrictId,
      elapsedMs: lastElapsedMs,
    };
  }

  function emitState() {
    initialOptions.onStateChange?.(getSnapshot());
  }

  function stopCirculation(silent = false) {
    if (circulation) {
      scene.remove(circulation.mesh);
      circulation.dispose();
      circulation = undefined;
    }
    viewOpts.circulation = false;
    needsRender = true;
    if (!silent) emitState();
  }

  function startCirculation() {
    stopCirculation(true);
    const tracks = circulationTracks();
    if (!tracks.length) {
      emitState();
      return;
    }
    circulation = createCirculation(tracks);
    scene.add(circulation.mesh);
    circulationStart = performance.now();
    viewOpts.circulation = true;
    needsRender = true;
    emitState();
  }

  function disposeGroup(group: T.Group | undefined) {
    if (!group) return;
    scene.remove(group);
    group.traverse((o) => {
      if (o instanceof T.Mesh || o instanceof T.Line) {
        o.geometry.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach((m) => m.dispose());
      }
    });
  }

  function clearLinks() {
    showRouteFeedback([]);
    stopCirculation(true);
    displayedFlows = [];
    arcEvidence = [];
    screenArcs = [];
    disposeGroup(links);
    links = undefined;
  }

  function wideLine(
    points: T.Vector3[],
    color: string,
    width: number,
    opacity = 0.95,
  ) {
    const geometry = new LineGeometry();
    geometry.setPositions(points.flatMap((p) => [p.x, p.y, p.z]));
    return new Line2(
      geometry,
      new LineMaterial({
        color,
        linewidth: width,
        transparent: true,
        opacity,
        depthWrite: false,
        depthTest: false,
      }),
    );
  }

  function rebuildCycleArcs() {
    disposeGroup(cycleArcs);
    cycleArcs = undefined;
    if (!city || !mappedOverlay || !mappedOverlay.cyclePairs.length) {
      needsRender = true;
      return;
    }
    cycleArcs = new T.Group();
    cycleArcs.name = "Directed rule cycle arcs";
    for (const pair of mappedOverlay.cyclePairs.slice(0, 120)) {
      const a = city.positions.get(pair.source);
      const b = city.positions.get(pair.target);
      if (!a || !b) continue;
      const dist = a.distanceTo(b);
      const mid = a.clone().lerp(b, 0.5);
      mid.y += Math.min(22, dist * 0.24) + 3.5;
      mid.x -= ((b.z - a.z) / Math.max(1, dist)) * 1.1;
      mid.z += ((b.x - a.x) / Math.max(1, dist)) * 1.1;
      const curve = new T.QuadraticBezierCurve3(a, mid, b);
      const color = pair.severity === "error" ? "#b42318" : "#1e293b";
      cycleArcs.add(wideLine(curve.getPoints(48), color, 2.2, 0.88));
      const arrow = new T.Mesh(
        new T.ConeGeometry(0.45, 1.4, 5),
        new T.MeshBasicMaterial({ color, transparent: true, opacity: 0.92 }),
      );
      arrow.position.copy(curve.getPoint(0.76));
      arrow.userData.directionArrow = true;
      arrow.quaternion.setFromUnitVectors(
        new T.Vector3(0, 1, 0),
        curve.getTangent(0.76).normalize(),
      );
      cycleArcs.add(arrow);
    }
    scene.add(cycleArcs);
    needsRender = true;
  }

  function applyRuleOverlay() {
    if (!topology || !city || !capture) {
      mappedOverlay = null;
      return;
    }
    mappedOverlay = mapRuleOverlay(
      ruleOverlay,
      topology,
      city.layout,
      capture.graph.nodes,
    );
    city.setRuleOverlay(mappedOverlay);
    rebuildCycleArcs();
    renderLabels();
  }

  function routePoints(r: RouteEvidence) {
    return r.kind === "selection"
      ? (displayedFlows.find((t) => t.id === r.id)?.curve.getPoints(64) ?? [])
      : r.points.map((p) => new T.Vector3(p.x, 0.42, p.z));
  }

  function showRouteFeedback(rows: RouteEvidence[]) {
    const key = rows.map((r) => r.id).join("|");
    if (key === feedbackKey) return;
    feedbackKey = key;
    endpoints.forEach((e) => e.element.remove());
    endpoints = [];
    disposeGroup(routeFeedback);
    routeFeedback = undefined;
    if (!rows.length || !city) {
      needsRender = true;
      return;
    }
    routeFeedback = new T.Group();
    scene.add(routeFeedback);
    const seen = new Set<string>();
    for (const r of rows.slice(0, 6)) {
      const points = routePoints(r);
      if (points.length < 2) continue;
      routeFeedback.add(wideLine(points, "#2563eb", 3.5));
      const directions =
        r.kind === "selection" ? [r] : directedRoutes([r], city.layout);
      for (const [id, point] of [
        [r.source, points[0]!],
        [r.target, points.at(-1)!],
      ] as const) {
        const isSource = directions.some((d) => d.source === id);
        const isTarget = directions.some((d) => d.target === id);
        const role =
          isSource && isTarget
            ? "SOURCE / CIBLE"
            : isSource
              ? "SOURCE →"
              : "→ CIBLE";
        const endpointKey = `${id}:${role}`;
        if (seen.has(endpointKey)) continue;
        seen.add(endpointKey);
        const label = makeEl(
          "div",
          "",
          `cm-city-endpoint ${isSource && !isTarget ? "is-source" : ""}`,
        );
        label.append(
          makeEl("small", role),
          makeEl("strong", routeEndpointName(r, id, true)),
        );
        label.title =
          r.kind === "artery"
            ? "Point de passage du quartier, pas une API unique"
            : (units.get(id)?.file ?? id);
        root.append(label);
        endpoints.push({ element: label, point: point.clone() });
        const ring = new T.Mesh(
          new T.RingGeometry(0.7, 1, 24),
          new T.MeshBasicMaterial({
            color: isSource && !isTarget ? "#0f172a" : "#2563eb",
            side: T.DoubleSide,
            depthTest: false,
            transparent: true,
            opacity: 0.95,
          }),
        );
        ring.userData.endpoint = true;
        ring.position.copy(point);
        routeFeedback.add(ring);
      }
    }
    needsRender = true;
  }

  function moveTo(target: T.Vector3, zoom: number, animate = true) {
    const distance = 250;
    const direction =
      viewOpts.viewMode === "plan"
        ? new T.Vector3(0.001, 1, 0.001)
        : new T.Vector3(0.75, 1.4, 1).normalize();
    const position = target.clone().addScaledVector(direction, distance);
    if (animate && !reduced) {
      tween = {
        from: camera.position.clone(),
        to: position,
        fromTarget: controls.target.clone(),
        target,
        fromZoom: camera.zoom,
        zoom,
        start: performance.now(),
      };
    } else {
      tween = undefined;
      camera.position.copy(position);
      controls.target.copy(target);
      camera.zoom = zoom;
      camera.lookAt(target);
      camera.updateProjectionMatrix();
      controls.update();
    }
    needsRender = true;
  }

  function boundsFor(ids?: string[]) {
    const set = ids ? new Set(ids) : undefined;
    const box = new T.Box3();
    if (city) {
      for (const b of city.layout.buildings) {
        if (set && !set.has(b.id)) continue;
        if (
          !set &&
          !viewOpts.showDisconnected &&
          city.layout.isolated.includes(b.id)
        )
          continue;
        const height = city.positions.get(b.id)?.y ?? 3;
        box.expandByPoint(new T.Vector3(b.x - b.width, 0, b.z - b.depth));
        box.expandByPoint(
          new T.Vector3(b.x + b.width, height, b.z + b.depth),
        );
      }
    }
    if (box.isEmpty())
      box.set(new T.Vector3(-10, 0, -10), new T.Vector3(10, 8, 10));
    return box;
  }

  function focusIds(ids?: string[], animate = true) {
    needsRender = true;
    if (!city || !root.clientWidth || !root.clientHeight) return;
    const box = boundsFor(ids);
    const center = box.getCenter(new T.Vector3());
    const aspect = root.clientWidth / root.clientHeight;
    camera.left = -100 * aspect;
    camera.right = 100 * aspect;
    camera.top = 100;
    camera.bottom = -100;
    const virtual = camera.clone();
    virtual.position
      .copy(center)
      .add(
        viewOpts.viewMode === "plan"
          ? new T.Vector3(0.001, 250, 0.001)
          : new T.Vector3(150, 280, 200),
      );
    virtual.lookAt(center);
    virtual.updateMatrixWorld();
    const set = ids ? new Set(ids) : undefined;
    const projected = new T.Box2();
    for (const b of city.layout.buildings) {
      if (
        set
          ? !set.has(b.id)
          : !viewOpts.showDisconnected && city.layout.isolated.includes(b.id)
      )
        continue;
      for (const x of [b.x - b.width, b.x + b.width])
        for (const y of [0, city.positions.get(b.id)?.y ?? 3])
          for (const z of [b.z - b.depth, b.z + b.depth]) {
            const p = new T.Vector3(x, y, z).applyMatrix4(
              virtual.matrixWorldInverse,
            );
            projected.expandByPoint(new T.Vector2(p.x, p.y));
          }
    }
    if (projected.isEmpty())
      projected.set(new T.Vector2(-10, -10), new T.Vector2(10, 10));
    const size = projected.getSize(new T.Vector2());
    const offset = projected.getCenter(new T.Vector2());
    const padX = 64;
    const padY = 96;
    const zoom = Math.min(
      10,
      (Math.min(
        Math.max(40, root.clientWidth - padX) / Math.max(1, size.x),
        Math.max(40, root.clientHeight - padY) / Math.max(1, size.y),
      ) *
        200) /
        root.clientHeight,
    );
    center.addScaledVector(
      new T.Vector3().setFromMatrixColumn(virtual.matrixWorld, 0),
      offset.x,
    );
    center.addScaledVector(
      new T.Vector3().setFromMatrixColumn(virtual.matrixWorld, 1),
      offset.y,
    );
    moveTo(center, Math.max(0.3, Math.min(10, zoom)), animate);
    sun.position.copy(center).add(new T.Vector3(-90, 160, 90));
    sun.target.position.copy(center);
    Object.assign(sun.shadow.camera, {
      left: -220,
      right: 220,
      top: 220,
      bottom: -220,
      far: 600,
    });
    sun.shadow.camera.updateProjectionMatrix();
  }

  function drawConnections(id: string) {
    clearLinks();
    if (!city || !topology) return;
    links = new T.Group();
    scene.add(links);
    const neighbors = computeRelations(id);
    for (const r of neighbors.slice(0, 80)) {
      for (const [source, target, weight] of [
        [id, r.id, r.outgoing],
        [r.id, id, r.incoming],
      ] as const) {
        if (!weight) continue;
        const a = city.positions.get(source);
        const b = city.positions.get(target);
        if (!a || !b) continue;
        const distance = a.distanceTo(b);
        const mid = a.clone().lerp(b, 0.5);
        mid.y += Math.min(16, distance * 0.2) + 2;
        mid.x -= ((b.z - a.z) / Math.max(1, distance)) * 0.8;
        mid.z += ((b.x - a.x) / Math.max(1, distance)) * 0.8;
        const curve = new T.QuadraticBezierCurve3(a, mid, b);
        const color = source === id ? "#2563eb" : "#475569";
        const tube = wideLine(curve.getPoints(64), color, 1.7, 0.86);
        const evidence: RouteEvidence = {
          id: JSON.stringify([source, target]),
          kind: "selection",
          source,
          target,
          points: [],
          edges: topology.analysis.graph.edges.filter(
            (e) => e.source === source && e.target === target,
          ),
        };
        displayedFlows.push({
          id: evidence.id,
          curve,
          color,
        });
        arcEvidence.push(evidence);
        tube.userData.route = evidence;
        links.add(tube);
        const arrow = new T.Mesh(
          new T.ConeGeometry(0.45, 1.4, 5),
          new T.MeshBasicMaterial({ color, transparent: true, opacity: 0.9 }),
        );
        arrow.position.copy(curve.getPoint(0.83));
        arrow.userData.route = evidence;
        arrow.userData.directionArrow = true;
        arrow.quaternion.setFromUnitVectors(
          new T.Vector3(0, 1, 0),
          curve.getTangent(0.83).normalize(),
        );
        links.add(arrow);
      }
    }
  }

  function renderLabels() {
    labelLayer.replaceChildren();
    labelEntries = [];
    if (!city) return;
    const districts = [...city.layout.districts].sort(
      (a, b) => b.members.length - a.members.length,
    );
    districts.slice(0, 20).forEach((d) => {
      const rule = mappedOverlay?.districts.get(d.id);
      const button = document.createElement("button");
      button.className = "cm-city-district-label";
      if (rule?.status === "error") button.classList.add("is-error");
      else if (rule?.status === "warn") button.classList.add("is-warn");
      const name = districtName(d);
      button.append(document.createTextNode(name));
      if (rule?.errors) {
        button.append(
          makeEl("span", `${rule.errors}`, "cm-city-rule-chip is-error"),
        );
      } else if (rule?.warnings) {
        button.append(
          makeEl("span", `${rule.warnings}`, "cm-city-rule-chip is-warn"),
        );
      }
      button.title = `${name} · ${d.members.length} fichiers${rule ? ` · ${rule.errors} err., ${rule.warnings} avert.` : ""}`;
      button.onclick = (event) => {
        if (event.detail && !gesture.canSelect()) return;
        selectDistrict(d.id, true);
      };
      labelLayer.append(button);
      const anchor = city!.labelAnchors.get(d.id);
      if (anchor) {
        labelEntries.push({
          element: button,
          point: anchor,
          district: d.id,
          members: d.members,
        });
      }
    });
    needsRender = true;
  }

  function buildBuildingSelection(
    id: string,
    cycle?: string[],
  ): CityBuildingSelection | null {
    if (!topology || !city) return null;
    const component = units.get(id);
    if (!component) return null;
    const rels = computeRelations(id);
    const members = component.members
      .map((m) => rawNodes.get(m))
      .filter((n): n is CityNode => Boolean(n));
    return {
      id,
      component,
      package: component.package ? packages.get(component.package) : undefined,
      members,
      relations: rels,
      inbound: rels.reduce((s, r) => s + r.incoming, 0),
      outbound: rels.reduce((s, r) => s + r.outgoing, 0),
      externalNeighbors: rels.filter(
        (r) => units.get(r.id)?.package !== component.package,
      ).length,
      publicSymbols: members.filter((m) => m.visibility === "public").length,
      disconnected: topology.disconnected.includes(id),
      filteredOnly: topology.filteredOnly.includes(id),
      cycle,
      ruleStatus: mappedOverlay?.buildings.get(id),
    };
  }

  function selectBuilding(id: string | null, focus = false) {
    if (!id) {
      clearSelection();
      return;
    }
    if (!units.has(id) || !city || !topology) return;
    inspectedRoutes = [];
    selectedDistrictId = undefined;
    selectedId = id;
    selectedCycle = undefined;
    if (city.layout.isolated.includes(id)) {
      viewOpts.showDisconnected = true;
      city.setDisconnected(true);
      focus = true;
    }
    const relIds = new Set(computeRelations(id).map((r) => r.id));
    city.highlight(id, relIds);
    drawConnections(id);
    tooltip.hidden = true;
    needsRender = true;
    if (focus) focusIds([id]);
    const sel = buildBuildingSelection(id);
    initialOptions.onSelectConnection?.(null);
    initialOptions.onSelectDistrict?.(null);
    initialOptions.onSelectBuilding?.(sel);
    emitState();
  }

  function selectCycle(ids: string[]) {
    if (!ids.length || !city || !topology) return;
    const first = ids.find((id) => units.has(id));
    if (!first) return;
    selectBuilding(first, false);
    selectedCycle = ids.filter((id) => units.has(id));
    city.highlight(first, new Set(selectedCycle));
    focusIds(selectedCycle);
    initialOptions.onSelectBuilding?.(
      buildBuildingSelection(first, selectedCycle),
    );
    emitState();
  }

  function selectDistrict(id: string | null, focus = false) {
    if (!id || !city) {
      selectedDistrictId = undefined;
      initialOptions.onSelectDistrict?.(null);
      emitState();
      return;
    }
    const d = city.layout.districts.find((row) => row.id === id);
    if (!d) return;
    clearSelection();
    selectedDistrictId = d.id;
    if (focus) focusIds(d.members);
    const summary: CityDistrictSummary = {
      id: d.id,
      name: districtName(d),
      directory: packages.get(d.id)?.directory,
      members: [...d.members],
      ruleStatus: mappedOverlay?.districts.get(d.id),
    };
    initialOptions.onSelectDistrict?.(summary);
    emitState();
  }

  function inspectRoutes(rows: RouteEvidence[]) {
    stopCirculation(true);
    inspectedRoutes = rows;
    showRouteFeedback(rows);
    tooltip.hidden = true;
    const payload: CityConnectionSelection = {
      routes: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        source: r.source,
        target: r.target,
        sourceLabel: routeEndpointName(r, r.source, true),
        targetLabel: routeEndpointName(r, r.target, true),
        weight: routeWeight(r),
        edges: r.edges,
      })),
      totalOccurrences: rows.reduce((s, r) => s + routeWeight(r), 0),
    };
    initialOptions.onSelectBuilding?.(null);
    initialOptions.onSelectConnection?.(payload);
    emitState();
  }

  function clearSelection() {
    inspectedRoutes = [];
    selectedId = undefined;
    selectedCycle = undefined;
    selectedDistrictId = undefined;
    city?.highlight();
    clearLinks();
    tooltip.hidden = true;
    needsRender = true;
    initialOptions.onSelectBuilding?.(null);
    initialOptions.onSelectConnection?.(null);
    initialOptions.onSelectDistrict?.(null);
    emitState();
  }

  function installComputed(result: CityViewportWorkerResult) {
    const prevSelected = selectedId;
    const prevGrouping = topology?.grouping;
    clearLinks();
    disposeGroup(cycleArcs);
    cycleArcs = undefined;
    if (city) {
      scene.remove(city.group);
      city.dispose();
    }
    topology = result.topology;
    const algorithm =
      topology.grouping === "packages" ? "packages" : "louvain";
    previousLayouts.set(algorithm, result.layout);
    units = new Map(topology.components.map((u) => [u.id, u]));
    city = createCityScene(topology.analysis, algorithm, result.layout);
    routeRows = routeEvidence(topology.analysis.graph, city.layout);
    scene.add(city.group);
    if (prevGrouping !== topology.grouping) {
      viewOpts.showDisconnected = topology.grouping === "packages";
    }
    city.setDisconnected(viewOpts.showDisconnected);
    city.setRoutes(viewOpts.showRoutes);
    city.setEnvironment(viewOpts.showEnvironment);
    lastElapsedMs = result.elapsed;
    lastError = undefined;
    status = "ready";
    applyRuleOverlay();
    if (prevSelected && units.has(prevSelected)) {
      selectBuilding(prevSelected, false);
    } else {
      selectedId = undefined;
      focusIds(undefined, false);
      emitState();
    }
  }

  function cancelPendingCompute() {
    if (computeTimer !== undefined) {
      clearTimeout(computeTimer);
      computeTimer = undefined;
    }
    if (activeWorker) {
      activeWorker.terminate();
      activeWorker = undefined;
    }
  }

  function rebuild() {
    computeToken++;
    const token = computeToken;
    cancelPendingCompute();
    tooltip.hidden = true;
    if (!capture) {
      clearLinks();
      disposeGroup(cycleArcs);
      cycleArcs = undefined;
      if (city) {
        scene.remove(city.group);
        city.dispose();
        city = undefined;
      }
      topology = undefined;
      units = new Map();
      routeRows = [];
      mappedOverlay = null;
      labelLayer.replaceChildren();
      labelEntries = [];
      status = "idle";
      lastError = undefined;
      emitState();
      return;
    }
    const graph = capture.graph;
    const algorithm =
      viewOpts.grouping === "packages" ? "packages" : "louvain";
    const prior = previousLayouts.get(algorithm);
    status = "computing";
    lastError = undefined;
    emitState();

    const handleFailure = (error: unknown) => {
      if (disposed || token !== computeToken) return;
      const err = error instanceof Error ? error : new Error(String(error));
      status = "error";
      lastError = err.message;
      initialOptions.onError?.(err);
      emitState();
    };

    if (initialOptions.workerFactory) {
      try {
        const worker = initialOptions.workerFactory();
        activeWorker = worker;
        worker.onerror = (event) => {
          worker.terminate();
          if (activeWorker === worker) activeWorker = undefined;
          handleFailure(event.message || "Calcul topologique impossible.");
        };
        worker.onmessage = ({ data }) => {
          worker.terminate();
          if (activeWorker === worker) activeWorker = undefined;
          if (disposed || token !== computeToken) return;
          if (data?.error) {
            handleFailure(data.error);
            return;
          }
          installComputed(data as CityViewportWorkerResult);
        };
        worker.postMessage({
          graph,
          lens: viewOpts.lens,
          resolution: viewOpts.resolution,
          grouping: viewOpts.grouping,
          previousLayout: prior,
        });
        return;
      } catch (err) {
        handleFailure(err);
        return;
      }
    }

    computeTimer = setTimeout(() => {
      computeTimer = undefined;
      if (disposed || token !== computeToken) return;
      try {
        const start = performance.now();
        const nextTopology = buildTopology(
          graph,
          viewOpts.lens,
          viewOpts.resolution,
          { level: "files", grouping: viewOpts.grouping },
        );
        const layout = layoutCity(nextTopology.analysis, algorithm, {
          previousLayout: prior,
        });
        installComputed({
          topology: nextTopology,
          layout,
          elapsed: performance.now() - start,
        });
      } catch (err) {
        handleFailure(err);
      }
    }, 0);
  }

  const ray = new T.Raycaster();
  const pointer = new T.Vector2();

  function pick(x: number, y: number): string | undefined {
    if (!city) return undefined;
    const rect = renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return undefined;
    pointer.set(
      ((x - rect.left) / rect.width) * 2 - 1,
      (-(y - rect.top) / rect.height) * 2 + 1,
    );
    ray.setFromCamera(pointer, camera);
    const hit = ray.intersectObjects(city.pickable)[0];
    return hit?.instanceId === undefined
      ? undefined
      : city.nodeByInstance[hit.instanceId];
  }

  function pickRoutes(x: number, y: number): RouteEvidence[] {
    if (!city) return [];
    const rect = renderer.domElement.getBoundingClientRect();
    const p = { x: x - rect.left, y: y - rect.top };
    const arcs = nearestTraces(screenArcs, p);
    if (arcs.length) return arcs;
    if (!viewOpts.showRoutes) return [];
    return nearestTraces(screenRoads, p, 7);
  }

  function pickTarget(x: number, y: number) {
    const id = pick(x, y);
    const routes = pickRoutes(x, y);
    const rect = renderer.domElement.getBoundingClientRect();
    const atEndpoint =
      id &&
      screenArcs.some(
        (t) =>
          (t.value.source === id || t.value.target === id) &&
          [t.points[0], t.points.at(-1)].some(
            (p) =>
              p && Math.hypot(p.x - x + rect.left, p.y - y + rect.top) < 18,
          ),
      );
    if (routes[0]?.kind === "selection" && !atEndpoint)
      return { routes, id: undefined };
    return { id, routes: id ? [] : routes };
  }

  const onPointerDown = (e: PointerEvent) => {
    gesture.begin(e.pointerId, e.clientX, e.clientY, e.button);
    root.focus({ preventScroll: true });
    dragging = true;
    tooltip.hidden = true;
    tween = undefined;
  };
  const onPointerUp = (e: PointerEvent) => {
    gesture.end(e.pointerId);
    dragging = gesture.active();
  };
  const onPointerCancel = () => {
    gesture.cancel();
    dragging = false;
  };
  const onPointerLeave = () => {
    tooltip.hidden = true;
    showRouteFeedback(inspectedRoutes);
    dragging = false;
  };
  const onClick = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest(".cm-city-district-label")) return;
    if (!gesture.canSelect()) return;
    const { id, routes } = pickTarget(e.clientX, e.clientY);
    if (id) selectBuilding(id);
    else if (routes.length) inspectRoutes(routes);
    else clearSelection();
  };
  const onDblClick = (e: MouseEvent) => {
    if (
      !gesture.canSelect() ||
      (e.target as HTMLElement).closest(".cm-city-district-label")
    )
      return;
    const id = pick(e.clientX, e.clientY);
    if (id) selectBuilding(id, true);
  };
  const onPointerMove = (e: PointerEvent) => {
    gesture.move(e.clientX, e.clientY);
    if (dragging || e.buttons) return;
    const { id, routes } = pickTarget(e.clientX, e.clientY);
    showRouteFeedback(routes.length ? routes : inspectedRoutes);
    renderer.domElement.style.cursor =
      id || routes.length
        ? "pointer"
        : viewOpts.gestureMode === "pan"
          ? "grab"
          : "move";
    if (!id && !routes.length) {
      tooltip.hidden = true;
      return;
    }
    if (id) {
      const u = units.get(id);
      if (!u) return;
      const r = computeRelations(id);
      const rule = mappedOverlay?.buildings.get(id);
      const badge = makeEl(
        "span",
        `${u.generated ? "Fichier généré" : "Fichier"} · ${packages.get(u.package ?? "")?.name ?? "Sans package identifié"}`,
        rule?.status === "error" ? "is-error" : "",
      );
      const rows = [
        badge,
        makeEl("strong", shortLabel(u.label)),
        makeEl("small", representationLabel(u.representation)),
        makeEl(
          "p",
          `${u.members.length} symboles · ${r.length} voisins · ${r.reduce((s, row) => s + row.incoming, 0)} entrantes`,
        ),
      ];
      if (rule && (rule.errors || rule.warnings)) {
        rows.push(
          makeEl(
            "small",
            `Règles : ${rule.errors} erreur(s), ${rule.warnings} avertissement(s)`,
          ),
        );
      }
      if (u.file) rows.push(makeEl("small", u.file));
      rows.push(makeEl("small", "Clic : connexions · double-clic : centrer"));
      tooltip.replaceChildren(...rows);
    } else {
      tooltip.replaceChildren(
        makeEl(
          "span",
          routes.length > 1
            ? `${routes.length} tracés sous le pointeur`
            : routes[0]!.kind === "artery"
              ? "Artère agrégée"
              : routes[0]!.kind === "street"
                ? "Voie d’ossature"
                : "Lien dirigé de sélection",
        ),
        ...routes
          .slice(0, 3)
          .flatMap((r) => [
            makeEl("strong", routeName(r)),
            makeEl(
              "small",
              `${routeWeight(r)} occurrences · ${[...new Set(r.edges.map((edge) => edge.kind))].join(", ")}`,
            ),
          ]),
        makeEl(
          "p",
          "Clic : sens, extrémités et types. Superposition ≠ connexion.",
        ),
      );
    }
    tooltip.hidden = false;
    const rect = root.getBoundingClientRect();
    tooltip.style.left = `${Math.max(8, Math.min(e.clientX - rect.left + 14, rect.width - tooltip.offsetWidth - 8))}px`;
    tooltip.style.top = `${Math.max(8, Math.min(e.clientY - rect.top + 14, rect.height - tooltip.offsetHeight - 8))}px`;
  };
  const onControlStart = () => {
    tooltip.hidden = true;
    tween = undefined;
  };
  const onControlChange = () => {
    needsRender = true;
  };

  root.addEventListener("pointerdown", onPointerDown);
  root.addEventListener("pointerup", onPointerUp);
  root.addEventListener("pointercancel", onPointerCancel);
  root.addEventListener("pointerleave", onPointerLeave);
  root.addEventListener("click", onClick);
  root.addEventListener("dblclick", onDblClick);
  root.addEventListener("pointermove", onPointerMove);
  controls.addEventListener("start", onControlStart);
  controls.addEventListener("change", onControlChange);

  const resizeObserver = new ResizeObserver(() => {
    const w = Math.max(1, root.clientWidth);
    const h = Math.max(1, root.clientHeight);
    renderer.setSize(w, h);
    const aspect = w / h;
    camera.left = -100 * aspect;
    camera.right = 100 * aspect;
    camera.updateProjectionMatrix();
    needsRender = true;
  });
  resizeObserver.observe(root);

  renderer.setAnimationLoop(() => {
    if (disposed) return;
    if (circulation) {
      circulation.update((performance.now() - circulationStart) / 1000);
      needsRender = true;
    }
    if (tween) {
      needsRender = true;
      const progress = Math.min(1, (performance.now() - tween.start) / 650);
      const t = 1 - (1 - progress) ** 3;
      camera.position.lerpVectors(tween.from, tween.to, t);
      controls.target.lerpVectors(tween.fromTarget, tween.target, t);
      camera.zoom = T.MathUtils.lerp(tween.fromZoom, tween.zoom, t);
      camera.updateProjectionMatrix();
      if (progress === 1) tween = undefined;
    }
    controls.update();
    if (!needsRender) return;
    needsRender = false;
    const width = Math.max(1, root.clientWidth);
    const height = Math.max(1, root.clientHeight);
    const project = (p: T.Vector3) => {
      const q = p.clone().project(camera);
      return {
        x: ((q.x + 1) * width) / 2,
        y: ((1 - q.y) * height) / 2,
        z: q.z,
      };
    };
    screenArcs = arcEvidence.map((value) => ({
      value,
      points: routePoints(value).map(project),
    }));
    screenRoads = routeRows.map((value) => ({
      value,
      points: routePoints(value).map(project),
    }));
    const pixelUnit = (camera.top - camera.bottom) / camera.zoom / height;
    links?.children.forEach((o) => {
      if (o.userData.directionArrow) o.scale.setScalar(pixelUnit * 7);
    });
    cycleArcs?.children.forEach((o) => {
      if (o.userData.directionArrow) o.scale.setScalar(pixelUnit * 7);
    });
    routeFeedback?.children.forEach((o) => {
      if (o.userData.endpoint) {
        o.quaternion.copy(camera.quaternion);
        o.scale.setScalar(pixelUnit * 8);
      }
    });
    const placed: Array<{ x: number; y: number }> = [];
    for (const { element, point } of endpoints) {
      const p = project(point);
      const x = Math.max(90, Math.min(width - 90, p.x));
      let y = Math.max(48, Math.min(height - 64, p.y - 28));
      while (
        placed.some((o) => Math.abs(o.x - x) < 165 && Math.abs(o.y - y) < 40)
      )
        y += 42;
      element.style.left = `${x}px`;
      element.style.top = `${y}px`;
      element.classList.toggle(
        "is-offscreen",
        p.x < 0 || p.x > width || p.y < 0 || p.y > height,
      );
      placed.push({ x, y });
    }
    const occupied: Array<{ x: number; y: number; w: number }> = [];
    for (const label of labelEntries) {
      const p = label.point.clone().project(camera);
      const x = ((p.x + 1) * width) / 2;
      const y = ((1 - p.y) * height) / 2;
      const w = label.element.offsetWidth || 140;
      const hide =
        p.z < -1 ||
        p.z > 1 ||
        x < w / 2 ||
        x > width - w / 2 ||
        y < 42 ||
        y > height - 34 ||
        occupied.some(
          (o) =>
            Math.abs(x - o.x) < (w + o.w) / 2 + 8 && Math.abs(y - o.y) < 28,
        );
      label.element.style.visibility = hide ? "hidden" : "visible";
      label.element.style.left = `${x}px`;
      label.element.style.top = `${y}px`;
      label.element.style.opacity =
        selectedId && !label.members.includes(selectedId) ? "0.28" : "1";
      if (!hide) occupied.push({ x, y, w });
    }
    renderer.render(scene, camera);
  });

  if (capture) {
    rawNodes = new Map(capture.graph.nodes.map((n) => [n.id, n]));
    packages = new Map((capture.graph.packages ?? []).map((p) => [p.id, p]));
    if (!packages.size && initialOptions.grouping === undefined) {
      viewOpts.grouping = "communities";
    }
    rebuild();
  }

  return {
    setCapture(nextCapture) {
      capture = nextCapture;
      if (capture) {
        rawNodes = new Map(capture.graph.nodes.map((n) => [n.id, n]));
        packages = new Map(
          (capture.graph.packages ?? []).map((p) => [p.id, p]),
        );
        if (!packages.size && viewOpts.grouping === "packages") {
          viewOpts.grouping = "communities";
        }
      } else {
        rawNodes = new Map();
        packages = new Map();
        previousLayouts.clear();
      }
      rebuild();
    },
    setRuleOverlay(nextOverlay) {
      ruleOverlay = nextOverlay;
      applyRuleOverlay();
      emitState();
    },
    setOptions(patch) {
      let needsRebuild = false;
      if (patch.lens !== undefined && patch.lens !== viewOpts.lens) {
        viewOpts.lens = patch.lens;
        needsRebuild = true;
      }
      if (
        patch.grouping !== undefined &&
        patch.grouping !== viewOpts.grouping
      ) {
        viewOpts.grouping = patch.grouping;
        needsRebuild = true;
      }
      if (
        patch.resolution !== undefined &&
        patch.resolution !== viewOpts.resolution
      ) {
        viewOpts.resolution = patch.resolution;
        needsRebuild = true;
      }
      if (patch.showRoutes !== undefined) {
        viewOpts.showRoutes = patch.showRoutes;
        city?.setRoutes(patch.showRoutes);
        if (
          !patch.showRoutes &&
          inspectedRoutes.some((r) => r.kind !== "selection")
        ) {
          clearSelection();
        }
        needsRender = true;
      }
      if (patch.showEnvironment !== undefined) {
        viewOpts.showEnvironment = patch.showEnvironment;
        city?.setEnvironment(patch.showEnvironment);
        needsRender = true;
      }
      if (patch.showDisconnected !== undefined) {
        viewOpts.showDisconnected = patch.showDisconnected;
        city?.setDisconnected(patch.showDisconnected);
        needsRender = true;
      }
      if (patch.gestureMode !== undefined) {
        viewOpts.gestureMode = patch.gestureMode;
        configureMapGesture(controls, patch.gestureMode);
        root.style.cursor = patch.gestureMode === "pan" ? "grab" : "move";
      }
      if (
        patch.viewMode !== undefined &&
        patch.viewMode !== viewOpts.viewMode
      ) {
        viewOpts.viewMode = patch.viewMode;
        focusIds(
          selectedId
            ? [selectedId, ...computeRelations(selectedId).map((r) => r.id)]
            : undefined,
        );
      }
      if (patch.circulation !== undefined) {
        if (patch.circulation) startCirculation();
        else stopCirculation(true);
      }
      if (needsRebuild) rebuild();
      else emitState();
    },
    setCirculation(active) {
      if (active) startCirculation();
      else stopCirculation();
    },
    search(query, limit = 30) {
      const q = query.trim().toLocaleLowerCase();
      if (!q || !capture || !topology) return [];
      const matches = new Map<string, CitySearchResult>();
      for (const n of capture.graph.nodes) {
        const hay = `${n.label} ${n.file ?? ""} ${n.uri ?? ""}`.toLocaleLowerCase();
        if (!hay.includes(q)) continue;
        const id = topology.owner[n.id];
        if (!id || matches.has(id)) continue;
        const u = units.get(id);
        if (!u) continue;
        matches.set(id, {
          id,
          label: shortLabel(u.label),
          file: u.file,
          matchLabel: n.label,
          isMemberMatch: n.label !== u.label,
        });
      }
      const score = (item: CitySearchResult) => {
        const l = item.label.toLocaleLowerCase();
        return l === q ? 0 : l.startsWith(q) ? 1 : l.includes(q) ? 2 : 3;
      };
      return [...matches.values()]
        .sort((a, b) => score(a) - score(b) || a.id.localeCompare(b.id))
        .slice(0, limit);
    },
    focusTarget(uriOrFile) {
      if (!capture || !topology) return false;
      const needle = normalizePath(uriOrFile.trim());
      if (!needle) return false;
      // 1. Direct component ID or raw node URI/ID match.
      if (units.has(uriOrFile)) {
        selectBuilding(uriOrFile, true);
        return true;
      }
      for (const n of capture.graph.nodes) {
        if (n.uri === uriOrFile || n.id === uriOrFile) {
          const ownerId = topology.owner[n.id];
          if (ownerId && units.has(ownerId)) {
            selectBuilding(ownerId, true);
            return true;
          }
        }
      }
      // 2. Normalized file path exact or suffix match.
      for (const u of units.values()) {
        if (!u.file) continue;
        const f = normalizePath(u.file);
        if (f === needle || f.endsWith(`/${needle}`) || needle.endsWith(`/${f}`)) {
          selectBuilding(u.id, true);
          return true;
        }
      }
      return false;
    },
    focusIds,
    selectBuilding,
    selectCycle,
    selectDistrict,
    clearSelection,
    zoomBy(factor) {
      tween = undefined;
      camera.zoom = T.MathUtils.clamp(
        camera.zoom * factor,
        controls.minZoom,
        controls.maxZoom,
      );
      camera.updateProjectionMatrix();
      needsRender = true;
    },
    resetView() {
      if (topology) {
        viewOpts.showDisconnected = topology.grouping === "packages";
        city?.setDisconnected(viewOpts.showDisconnected);
      }
      clearSelection();
      focusIds(undefined, true);
    },
    getState: getSnapshot,
    getIsolateInventory() {
      if (!topology) return { disconnected: [], filteredOnly: [] };
      return {
        disconnected: topology.disconnected
          .map((id) => units.get(id))
          .filter((u): u is Component => Boolean(u)),
        filteredOnly: topology.filteredOnly
          .map((id) => units.get(id))
          .filter((u): u is Component => Boolean(u)),
      };
    },
    getDistricts() {
      if (!city) return [];
      return [...city.layout.districts]
        .sort((a, b) => b.members.length - a.members.length)
        .map((d) => ({
          id: d.id,
          name: districtName(d),
          directory: packages.get(d.id)?.directory,
          members: [...d.members],
          ruleStatus: mappedOverlay?.districts.get(d.id),
        }));
    },
    getCycles() {
      return topology ? topology.cycles.map((c) => [...c]) : [];
    },
    getComponent(id) {
      return units.get(id);
    },
    getMembers(id) {
      const u = units.get(id);
      if (!u) return [];
      return u.members
        .map((m) => rawNodes.get(m))
        .filter((n): n is CityNode => Boolean(n));
    },
    getRelations: computeRelations,
    dispose() {
      disposed = true;
      computeToken++;
      cancelPendingCompute();
      resizeObserver.disconnect();
      root.removeEventListener("pointerdown", onPointerDown);
      root.removeEventListener("pointerup", onPointerUp);
      root.removeEventListener("pointercancel", onPointerCancel);
      root.removeEventListener("pointerleave", onPointerLeave);
      root.removeEventListener("click", onClick);
      root.removeEventListener("dblclick", onDblClick);
      root.removeEventListener("pointermove", onPointerMove);
      controls.removeEventListener("start", onControlStart);
      controls.removeEventListener("change", onControlChange);
      renderer.setAnimationLoop(null);
      clearLinks();
      disposeGroup(cycleArcs);
      cycleArcs = undefined;
      city?.dispose();
      controls.dispose();
      floor.geometry.dispose();
      (floor.material as T.Material).dispose();
      renderer.dispose();
      root.remove();
    },
  };
}
