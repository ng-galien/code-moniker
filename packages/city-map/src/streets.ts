import type { SimulationNodeDatum } from "d3-force";
import {
  forceSimulation,
  forceLink,
  forceCollide,
  forceX,
  forceY,
  forceRadial,
} from "d3-force";

export interface Building extends SimulationNodeDatum {
  id: string;
  x: number;
  z: number;
  width: number;
  depth: number;
  gateway: boolean;
}
export interface Point {
  x: number;
  z: number;
}
export interface Street {
  source: string;
  target: string;
  weight: number;
  points: Point[];
}
export interface Connection {
  source: string;
  target: string;
  weight: number;
}

/** Deterministic FNV-1a hash in [0, 2^32). */
export function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++)
    h = Math.imul(h ^ id.charCodeAt(i), 16777619) >>> 0;
  return h;
}

/** Stable initial coordinate derived solely from entity ID, independent of array index. */
export function seedOffset(id: string, radius: number): Point {
  const h1 = hashId(id);
  const h2 = hashId(`${id}#r`);
  const angle = (h1 / 4294967296) * Math.PI * 2;
  const dist = Math.sqrt((h2 + 0.5) / 4294967296) * radius;
  return { x: Math.cos(angle) * dist, z: Math.sin(angle) * dist };
}

/** Exact slab intersection test between segment ab and rectangular footprint expanded by pad. */
export function segmentIntersectsBuilding(
  a: Point,
  b: Point,
  box: Pick<Building, "x" | "z" | "width" | "depth">,
  pad = 0,
): boolean {
  let enter = 0,
    exit = 1;
  const minX = box.x - box.width / 2 - pad,
    maxX = box.x + box.width / 2 + pad;
  const minZ = box.z - box.depth / 2 - pad,
    maxZ = box.z + box.depth / 2 + pad;
  const dx = b.x - a.x,
    dz = b.z - a.z;
  for (const [start, delta, min, max] of [
    [a.x, dx, minX, maxX],
    [a.z, dz, minZ, maxZ],
  ] as const) {
    if (!delta) {
      if (start < min || start > max) return false;
    } else {
      const p = (min - start) / delta,
        q = (max - start) / delta;
      enter = Math.max(enter, Math.min(p, q));
      exit = Math.min(exit, Math.max(p, q));
      if (enter > exit) return false;
    }
  }
  return enter <= exit;
}

/** Local relationships position buildings; external neighbors attract gateways. */
export function placeBuildings(
  members: string[],
  neighbors: Map<string, Set<string>>,
  edges: Connection[],
  gateways: Map<string, Point>,
  symbols = new Map<string, number>(),
  seeds?: Map<string, Point>,
): Building[] {
  const internalDegree = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (!internalDegree.has(edge.source))
      internalDegree.set(edge.source, new Set());
    if (!internalDegree.has(edge.target))
      internalDegree.set(edge.target, new Set());
    internalDegree.get(edge.source)!.add(edge.target);
    internalDegree.get(edge.target)!.add(edge.source);
  }
  const maxDegree = Math.max(
    1,
    ...[...internalDegree.values()].map((s) => s.size),
  );
  const centrality = (id: string) =>
    (internalDegree.get(id)?.size ?? 0) / maxDegree;
  const radius = Math.max(4, Math.sqrt(members.length) * 3);
  let seedHits = 0;
  const nodes: Building[] = [...members]
    .sort((a, b) => centrality(b) - centrality(a) || a.localeCompare(b))
    .map((id) => {
      const degree = neighbors.get(id)?.size ?? 0;
      const width =
        1.4 +
        Math.min(6, Math.sqrt(Math.log2(1 + (symbols.get(id) ?? 1))) * 1.1);
      const hint = seeds?.get(id);
      if (hint) seedHits++;
      const initial = hint ?? seedOffset(id, radius);
      return {
        id,
        x: initial.x,
        y: initial.z,
        z: initial.z,
        width,
        depth: width * (0.65 + Math.min(0.4, Math.log2(1 + degree) * 0.06)),
        gateway: gateways.has(id),
      };
    });
  const sim = forceSimulation(nodes)
    .stop()
    .force(
      "links",
      forceLink<Building, Connection>(edges.map((e) => ({ ...e })))
        .id((n) => n.id)
        .distance(6)
        .strength(0.12),
    )
    .force(
      "collision",
      forceCollide<Building>(
        (n) => Math.hypot(n.width, n.depth) / 2 + 1.2,
      ).iterations(4),
    )
    .force(
      "x",
      forceX<Building>((n) => (gateways.get(n.id)?.x ?? 0) * radius).strength(
        (n) => (n.gateway ? 0.08 : 0.03),
      ),
    )
    .force(
      "y",
      forceY<Building>((n) => (gateways.get(n.id)?.z ?? 0) * radius).strength(
        (n) => (n.gateway ? 0.08 : 0.03),
      ),
    )
    .force(
      "center",
      forceRadial<Building>(0).strength((n) => 0.02 + 0.25 * centrality(n.id)),
    );
  if (seedHits > 0) sim.alpha(0.35).tick(80);
  else sim.tick(140);
  sim.stop();
  // Resolve residual collisions deterministically and reserve space around each parcel.
  const placed: Building[] = [];
  for (const node of nodes) {
    const origin = { x: node.x, z: node.y ?? 0 };
    let attempt = 0;
    node.z = origin.z;
    while (
      placed.some(
        (b) =>
          Math.abs(b.x - node.x) < (b.width + node.width) / 2 + 2 &&
          Math.abs(b.z - node.z) < (b.depth + node.depth) / 2 + 2,
      )
    ) {
      attempt++;
      const angle = attempt * 2.399963229728653;
      node.x = origin.x + Math.sqrt(attempt) * Math.cos(angle) * 1.5;
      node.z = origin.z + Math.sqrt(attempt) * Math.sin(angle) * 1.5;
    }
    placed.push(node);
  }
  return nodes.map(({ id, x, z, width, depth, gateway }) => ({
    id,
    x,
    z,
    width,
    depth,
    gateway,
  }));
}

/** Monotone hull around parcels, not a circular community plate. */
export function parcelBoundary(buildings: Building[]): Point[] {
  const points = buildings
    .flatMap((b) =>
      [-1, 1].flatMap((sx) =>
        [-1, 1].map((sz) => ({
          x: b.x + sx * (b.width / 2 + 1),
          z: b.z + sz * (b.depth / 2 + 1),
        })),
      ),
    )
    .sort((a, b) => a.x - b.x || a.z - b.z);
  const cross = (a: Point, b: Point, c: Point) =>
    (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
  const half = (rows: Point[]) => {
    const hull: Point[] = [];
    for (const p of rows) {
      while (hull.length > 1 && cross(hull.at(-2)!, hull.at(-1)!, p) <= 0)
        hull.pop();
      hull.push(p);
    }
    hull.pop();
    return hull;
  };
  return [...half(points), ...half([...points].reverse())];
}

/** Maximum-weight spanning forest: every street is backed by a real relation. */
export function streetBackbone(edges: Connection[]): Connection[] {
  const parents = new Map<string, string>();
  const root = (id: string): string => {
    let current = id;
    while (parents.has(current)) current = parents.get(current)!;
    return current;
  };
  return [...edges]
    .sort(
      (a, b) =>
        b.weight - a.weight ||
        a.source.localeCompare(b.source) ||
        a.target.localeCompare(b.target),
    )
    .filter((e) => {
      const a = root(e.source),
        b = root(e.target);
      if (a === b) return false;
      parents.set(a, b);
      return true;
    });
}

/** Multi-scale orthogonal A* routing on typed clearance grids with exact slab visibility checks. */
export function streetRouter(buildings: Building[]) {
  const clearance = 0.35;
  if (!buildings.length) return () => [] as Point[];
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity,
    maxHalf = 1;
  for (const b of buildings) {
    minX = Math.min(minX, b.x - b.width / 2 - clearance);
    maxX = Math.max(maxX, b.x + b.width / 2 + clearance);
    minZ = Math.min(minZ, b.z - b.depth / 2 - clearance);
    maxZ = Math.max(maxZ, b.z + b.depth / 2 + clearance);
    maxHalf = Math.max(maxHalf, b.width / 2, b.depth / 2);
  }
  const spanX = Math.max(12, maxX - minX);
  const spanZ = Math.max(12, maxZ - minZ);
  const margin = Math.max(18, Math.min(40, maxHalf * 3 + 12));
  const worldMinX = minX - margin;
  const worldMaxX = maxX + margin;
  const worldMinZ = minZ - margin;
  const worldMaxZ = maxZ + margin;

  // Fine grid step stays 0.75 at normal repository scale, scaling gracefully if coordinates are huge.
  const fineAreaEstimate =
    ((worldMaxX - worldMinX) / 0.75) * ((worldMaxZ - worldMinZ) / 0.75);
  const step =
    fineAreaEstimate <= 2_500_000
      ? 0.75
      : Math.sqrt(((worldMaxX - worldMinX) * (worldMaxZ - worldMinZ)) / 2_000_000);

  const fineOriginX = Math.floor(worldMinX / step) - 1;
  const fineOriginZ = Math.floor(worldMinZ / step) - 1;
  const fineW = Math.ceil(worldMaxX / step) - fineOriginX + 2;
  const fineH = Math.ceil(worldMaxZ / step) - fineOriginZ + 2;
  const fineTotal = fineW * fineH;

  const blocked = new Uint8Array(fineTotal);
  const occupied = new Uint8Array(fineTotal);
  const roomState = new Uint8Array(fineTotal); // 0=unknown, 1=open, 2=trapped

  const toFineIndex = (x: number, z: number) =>
    x >= 0 && z >= 0 && x < fineW && z < fineH ? z * fineW + x : -1;
  const fineWorldX = (x: number) => (fineOriginX + x) * step;
  const fineWorldZ = (z: number) => (fineOriginZ + z) * step;

  for (const b of buildings) {
    const x0 = Math.max(
      0,
      Math.ceil((b.x - b.width / 2 - clearance) / step) - fineOriginX,
    );
    const x1 = Math.min(
      fineW - 1,
      Math.floor((b.x + b.width / 2 + clearance) / step) - fineOriginX,
    );
    const z0 = Math.max(
      0,
      Math.ceil((b.z - b.depth / 2 - clearance) / step) - fineOriginZ,
    );
    const z1 = Math.min(
      fineH - 1,
      Math.floor((b.z + b.depth / 2 + clearance) / step) - fineOriginZ,
    );
    for (let z = z0; z <= z1; z++) {
      const row = z * fineW;
      for (let x = x0; x <= x1; x++) blocked[row + x] = 1;
    }
  }

  // Spatial bucket index of buildings for fast exact continuous slab visibility checks.
  const bucketSize = 16;
  const bktOriginX = Math.floor((worldMinX - clearance) / bucketSize);
  const bktOriginZ = Math.floor((worldMinZ - clearance) / bucketSize);
  const bktW = Math.ceil((worldMaxX + clearance) / bucketSize) - bktOriginX + 1;
  const bktH = Math.ceil((worldMaxZ + clearance) / bucketSize) - bktOriginZ + 1;
  const buckets = Array.from(
    { length: Math.max(1, bktW * bktH) },
    () => [] as Building[],
  );
  for (const b of buildings) {
    const x0 = Math.max(
      0,
      Math.floor((b.x - b.width / 2 - clearance) / bucketSize) - bktOriginX,
    );
    const x1 = Math.min(
      bktW - 1,
      Math.floor((b.x + b.width / 2 + clearance) / bucketSize) - bktOriginX,
    );
    const z0 = Math.max(
      0,
      Math.floor((b.z - b.depth / 2 - clearance) / bucketSize) - bktOriginZ,
    );
    const z1 = Math.min(
      bktH - 1,
      Math.floor((b.z + b.depth / 2 + clearance) / bucketSize) - bktOriginZ,
    );
    for (let z = z0; z <= z1; z++)
      for (let x = x0; x <= x1; x++) buckets[z * bktW + x]!.push(b);
  }
  const visible = (a: Point, b: Point, pad = clearance * 0.98): boolean => {
    const x0 = Math.max(
      0,
      Math.floor((Math.min(a.x, b.x) - pad) / bucketSize) - bktOriginX,
    );
    const x1 = Math.min(
      bktW - 1,
      Math.floor((Math.max(a.x, b.x) + pad) / bucketSize) - bktOriginX,
    );
    const z0 = Math.max(
      0,
      Math.floor((Math.min(a.z, b.z) - pad) / bucketSize) - bktOriginZ,
    );
    const z1 = Math.min(
      bktH - 1,
      Math.floor((Math.max(a.z, b.z) + pad) / bucketSize) - bktOriginZ,
    );
    for (let z = z0; z <= z1; z++)
      for (let x = x0; x <= x1; x++) {
        const list = buckets[z * bktW + x]!;
        for (let i = 0; i < list.length; i++)
          if (segmentIntersectsBuilding(a, b, list[i]!, pad)) return false;
      }
    return true;
  };
  const simplify = (raw: Point[]): Point[] => {
    if (raw.length <= 2) return raw;
    const out: Point[] = [raw[0]!];
    let anchor = 0;
    while (anchor < raw.length - 1) {
      let next = anchor + 1;
      // Exponential probe + linear step keeps simplification fast on long arterial paths.
      let jump = 1;
      while (
        anchor + jump < raw.length &&
        visible(raw[anchor]!, raw[anchor + jump]!)
      ) {
        next = anchor + jump;
        jump *= 2;
      }
      let hi = Math.min(raw.length - 1, anchor + jump - 1);
      let lo = next + 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (visible(raw[anchor]!, raw[mid]!)) {
          next = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      out.push(raw[next]!);
      anchor = next;
    }
    return out;
  };

  const hasRoom = (sx: number, sz: number): boolean => {
    const startIdx = toFineIndex(sx, sz);
    if (startIdx < 0 || blocked[startIdx]) return false;
    if (roomState[startIdx] === 1) return true;
    if (roomState[startIdx] === 2) return false;
    const queue: number[] = [startIdx];
    const seen = new Set<number>([startIdx]);
    for (let i = 0; i < queue.length && seen.size < 128; i++) {
      const idx = queue[i]!;
      const x = idx % fineW;
      const z = (idx - x) / fineW;
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const ni = toFineIndex(x + dx, z + dz);
        if (ni >= 0 && !blocked[ni] && !seen.has(ni)) {
          seen.add(ni);
          queue.push(ni);
        }
      }
    }
    const label = seen.size >= 128 ? 1 : 2;
    for (const idx of seen) roomState[idx] = label;
    return label === 1;
  };

  const access = (
    b: Building,
    toward: Building,
    exclude = -1,
  ): [number, number] => {
    const cx = Math.round(b.x / step) - fineOriginX;
    const cz = Math.round(b.z / step) - fineOriginZ;
    const maxR = Math.max(fineW, fineH);
    for (let r = 1; r <= maxR; r++) {
      const candidates: Array<[number, number]> = [];
      for (let dx = -r; dx <= r; dx++)
        for (const dz of [-r, r]) candidates.push([cx + dx, cz + dz]);
      for (let dz = -r + 1; dz < r; dz++)
        for (const dx of [-r, r]) candidates.push([cx + dx, cz + dz]);
      let best: [number, number] | undefined;
      let bestDist = Infinity;
      for (const [x, z] of candidates) {
        const idx = toFineIndex(x, z);
        if (idx < 0 || idx === exclude || blocked[idx] || !hasRoom(x, z))
          continue;
        const d = Math.hypot(
          fineWorldX(x) - toward.x,
          fineWorldZ(z) - toward.z,
        );
        if (d < bestDist) {
          bestDist = d;
          best = [x, z];
        }
      }
      if (best) return best;
    }
    return [Math.max(0, Math.min(fineW - 1, cx)), Math.max(0, Math.min(fineH - 1, cz))];
  };

  // Lazy coarse corridor grid: each free coarse cell keeps its entire square strictly
  // clear of every building + clearance, with an unobstructed outer perimeter ring.
  type CoarseGrid = {
    step: number;
    ox: number;
    oz: number;
    w: number;
    h: number;
    blocked: Uint8Array;
    occupied: Uint8Array;
    outer: Uint8Array;
  };
  let coarseCache: CoarseGrid | undefined;
  const getCoarseGrid = (): CoarseGrid => {
    if (coarseCache) return coarseCache;
    const cStep = Math.max(2.5, Math.min(6, Math.max(spanX, spanZ) / 96));
    const ox = Math.floor((worldMinX - cStep * 2) / cStep);
    const oz = Math.floor((worldMinZ - cStep * 2) / cStep);
    const w = Math.ceil((worldMaxX + cStep * 2) / cStep) - ox + 1;
    const h = Math.ceil((worldMaxZ + cStep * 2) / cStep) - oz + 1;
    const cBlocked = new Uint8Array(w * h);
    const half = cStep / 2;
    for (const b of buildings) {
      const x0 = Math.max(
        1,
        Math.ceil((b.x - b.width / 2 - clearance - half) / cStep) - ox,
      );
      const x1 = Math.min(
        w - 2,
        Math.floor((b.x + b.width / 2 + clearance + half) / cStep) - ox,
      );
      const z0 = Math.max(
        1,
        Math.ceil((b.z - b.depth / 2 - clearance - half) / cStep) - oz,
      );
      const z1 = Math.min(
        h - 2,
        Math.floor((b.z + b.depth / 2 + clearance + half) / cStep) - oz,
      );
      for (let z = z0; z <= z1; z++) {
        const row = z * w;
        for (let x = x0; x <= x1; x++) cBlocked[row + x] = 1;
      }
    }
    // Flood-fill from the unobstructed perimeter ring so escape targets are mutually reachable.
    const outer = new Uint8Array(w * h);
    const q: number[] = [0];
    outer[0] = 1;
    for (let i = 0; i < q.length; i++) {
      const idx = q[i]!;
      const cx = idx % w;
      const cz = (idx - cx) / w;
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const nx = cx + dx,
          nz = cz + dz;
        if (nx < 0 || nz < 0 || nx >= w || nz >= h) continue;
        const ni = nz * w + nx;
        if (!cBlocked[ni] && !outer[ni]) {
          outer[ni] = 1;
          q.push(ni);
        }
      }
    }
    coarseCache = {
      step: cStep,
      ox,
      oz,
      w,
      h,
      blocked: cBlocked,
      occupied: new Uint8Array(w * h),
      outer,
    };
    return coarseCache;
  };

  const escapeToCoarse = (
    sx: number,
    sz: number,
    grid: CoarseGrid,
  ): { cx: number; cz: number; trail: Point[] } | undefined => {
    const startIdx = toFineIndex(sx, sz);
    if (startIdx < 0) return undefined;
    const swx = fineWorldX(sx),
      swz = fineWorldZ(sz);
    // Find nearest outer-reachable coarse cell to aim best-first escape straight out of dense districts.
    let targetX = grid.ox * grid.step,
      targetZ = grid.oz * grid.step,
      bestTargetD = Infinity;
    for (let cz = 0; cz < grid.h; cz++) {
      const row = cz * grid.w;
      const cwz = (grid.oz + cz) * grid.step;
      const dz = cwz - swz;
      for (let cx = 0; cx < grid.w; cx++) {
        if (!grid.outer[row + cx]) continue;
        const cwx = (grid.ox + cx) * grid.step;
        const d = Math.hypot(cwx - swx, dz);
        if (d < bestTargetD) {
          bestTargetD = d;
          targetX = cwx;
          targetZ = cwz;
        }
      }
    }
    const tfx = Math.round(targetX / step) - fineOriginX;
    const tfz = Math.round(targetZ / step) - fineOriginZ;
    const checkCoarse = (fx: number, fz: number): [number, number] | undefined => {
      const wx = fineWorldX(fx),
        wz = fineWorldZ(fz);
      const cx0 = Math.round(wx / grid.step) - grid.ox;
      const cz0 = Math.round(wz / grid.step) - grid.oz;
      for (const [dx, dz] of [
        [0, 0],
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const cx = cx0 + dx,
          cz = cz0 + dz;
        if (cx < 0 || cz < 0 || cx >= grid.w || cz >= grid.h) continue;
        if (!grid.outer[cz * grid.w + cx]) continue;
        const cwx = (grid.ox + cx) * grid.step;
        const cwz = (grid.oz + cz) * grid.step;
        if (visible({ x: wx, z: wz }, { x: cwx, z: cwz })) return [cx, cz];
      }
      return undefined;
    };
    const costs = new Map<number, number>([[startIdx, 0]]);
    const prev = new Map<number, number>();
    const heap: HeapEntry[] = [];
    heapPush(heap, {
      idx: startIdx,
      cost: 0,
      score: Math.abs(tfx - sx) + Math.abs(tfz - sz),
    });
    let visited = 0;
    const budget = Math.min(fineTotal, 80_000);
    while (heap.length && visited++ < budget) {
      const row = heapPop(heap);
      if (row.cost !== costs.get(row.idx)) continue;
      const x = row.idx % fineW;
      const z = (row.idx - x) / fineW;
      const hit = checkCoarse(x, z);
      if (hit) {
        const trail: Point[] = [];
        let cur: number | undefined = row.idx;
        while (cur !== undefined) {
          occupied[cur] = 1;
          const px = cur % fineW;
          const pz = (cur - px) / fineW;
          trail.push({ x: fineWorldX(px), z: fineWorldZ(pz) });
          cur = prev.get(cur);
        }
        trail.reverse();
        return { cx: hit[0], cz: hit[1], trail };
      }
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const nx = x + dx,
          nz = z + dz;
        const ni = toFineIndex(nx, nz);
        if (ni < 0 || blocked[ni]) continue;
        const cost = row.cost + 1;
        if (cost >= (costs.get(ni) ?? Infinity)) continue;
        costs.set(ni, cost);
        prev.set(ni, row.idx);
        heapPush(heap, {
          idx: ni,
          cost,
          score: cost + (Math.abs(tfx - nx) + Math.abs(tfz - nz)) * 1.15,
        });
      }
    }
    return undefined;
  };

  type HeapEntry = { idx: number; cost: number; score: number };
  const heapPush = (heap: HeapEntry[], e: HeapEntry) => {
    heap.push(e);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p]!.score <= e.score) break;
      heap[i] = heap[p]!;
      i = p;
    }
    heap[i] = e;
  };
  const heapPop = (heap: HeapEntry[]): HeapEntry => {
    const first = heap[0]!,
      last = heap.pop()!;
    if (heap.length) {
      let i = 0;
      while (i * 2 + 1 < heap.length) {
        let j = i * 2 + 1;
        if (j + 1 < heap.length && heap[j + 1]!.score < heap[j]!.score) j++;
        if (last.score <= heap[j]!.score) break;
        heap[i] = heap[j]!;
        i = j;
      }
      heap[i] = last;
    }
    return first;
  };

  const runGridAStar = (
    w: number,
    h: number,
    gridBlocked: Uint8Array,
    gridOccupied: Uint8Array,
    sx: number,
    sz: number,
    ex: number,
    ez: number,
    budget: number,
    reuseCost: number,
    heuristicWeight: number,
  ): number[] | undefined => {
    const startIdx = sz * w + sx;
    const endIdx = ez * w + ex;
    const costs = new Map<number, number>([[startIdx, 0]]);
    const previous = new Map<number, number>();
    const heap: HeapEntry[] = [];
    const dist = (x: number, z: number) => Math.abs(ex - x) + Math.abs(ez - z);
    heapPush(heap, {
      idx: startIdx,
      cost: 0,
      score: dist(sx, sz) * heuristicWeight,
    });
    let visited = 0;
    while (heap.length && visited++ < budget) {
      const row = heapPop(heap);
      if (row.cost !== costs.get(row.idx)) continue;
      if (row.idx === endIdx) {
        const indices: number[] = [];
        let cur: number | undefined = endIdx;
        while (cur !== undefined) {
          gridOccupied[cur] = 1;
          indices.push(cur);
          cur = previous.get(cur);
        }
        indices.reverse();
        return indices;
      }
      const rx = row.idx % w;
      const rz = (row.idx - rx) / w;
      for (const [dx, dz] of [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1],
      ] as const) {
        const nx = rx + dx,
          nz = rz + dz;
        if (nx < 0 || nz < 0 || nx >= w || nz >= h) continue;
        const ni = nz * w + nx;
        if (gridBlocked[ni]) continue;
        const cost = row.cost + (gridOccupied[ni] ? reuseCost : 1);
        if (cost >= (costs.get(ni) ?? Infinity)) continue;
        costs.set(ni, cost);
        previous.set(ni, row.idx);
        heapPush(heap, {
          idx: ni,
          cost,
          score: cost + dist(nx, nz) * heuristicWeight,
        });
      }
    }
    return undefined;
  };

  return (a: Building, b: Building): Point[] => {
    const start = access(a, b);
    const startIdx = toFineIndex(start[0], start[1]);
    const end = access(b, a, startIdx);
    const fineIndices = runGridAStar(
      fineW,
      fineH,
      blocked,
      occupied,
      start[0],
      start[1],
      end[0],
      end[1],
      24_000,
      0.45,
      0.45,
    );
    if (fineIndices) {
      const path = fineIndices.map((idx) => {
        const x = idx % fineW;
        const z = (idx - x) / fineW;
        return { x: fineWorldX(x), z: fineWorldZ(z) };
      });
      return simplify(path);
    }
    // Multi-scale fallback: escape each endpoint on the fine grid to the nearest
    // strictly clear coarse corridor cell, route on the coarse grid (which always
    // has a free outer ring), and simplify with exact slab visibility checks.
    const grid = getCoarseGrid();
    const escA = escapeToCoarse(start[0], start[1], grid);
    const escB = escapeToCoarse(end[0], end[1], grid);
    if (!escA || !escB) return [];
    const coarseIndices = runGridAStar(
      grid.w,
      grid.h,
      grid.blocked,
      grid.occupied,
      escA.cx,
      escA.cz,
      escB.cx,
      escB.cz,
      grid.w * grid.h,
      0.55,
      0.55,
    );
    if (!coarseIndices) return [];
    const coarsePoints = coarseIndices.map((idx) => {
      const x = idx % grid.w;
      const z = (idx - x) / grid.w;
      return { x: (grid.ox + x) * grid.step, z: (grid.oz + z) * grid.step };
    });
    const combined = [
      ...escA.trail,
      ...coarsePoints,
      ...[...escB.trail].reverse(),
    ];
    return simplify(combined);
  };
}
