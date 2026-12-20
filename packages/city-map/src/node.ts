import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { resolve } from "node:path";
import type {
  CodeMonikerClient,
  GraphSnapshotResult,
  QueryCursor,
  QueryPage,
  SymbolDto,
  WorkspaceEventDto,
} from "@code-moniker/client";
import { NodeDaemonRuntime } from "@code-moniker/client/node";
import type { CityGraph } from "./model.js";
import { annotateSources } from "./source-metadata.js";

export { annotateSources };

export interface CaptureOptions {
  path?: string[];
  maxSymbols?: number;
  maxReferences?: number;
  concurrency?: number;
  root?: string;
  annotate?: boolean;
  onProgress?: (done: number, total: number) => void;
  onInventory?: (done: number, total: number) => void;
}

export interface Capture {
  graph: CityGraph;
  provenance: {
    root: string;
    generation: unknown;
    path: string[];
    capturedAt: string;
    symbols: number;
    resolvedReferences: number;
    outsideScope: number;
    indirectReferencesExcluded: number;
    unmappedSources: number;
    semantics: string;
  };
}

export interface LiveCaptureOptions extends CaptureOptions {
  debounceMs?: number;
  root?: string;
  annotate?: boolean;
  initialCapture?: boolean;
  onError?: (error: Error) => void;
  onStatus?: (phase: string) => void;
}

export interface LiveCaptureSubscription {
  refresh(): void;
  dispose(): void;
}

const DEFAULT_SNAPSHOT_MAX_SYMBOLS = 150_000;
const DEFAULT_LEGACY_MAX_SYMBOLS = 20_000;
const DEFAULT_MAX_REFERENCES = 1_000_000;
const DEFAULT_CONCURRENCY = 24;
const SEMANTICS_NOTE =
  "Direct resolved incoming references among selected indexed symbols. Unresolved/external outgoing references are not represented. Isolation means no observed selected resolved edge, not dead code.";

type IdentityRecord = {
  id: string;
  uri: string;
  file: string;
  root: string;
  line_range?: [number, number] | null;
};

function buildStableIds(symbols: readonly IdentityRecord[]) {
  const byIdentity = new Map<string, IdentityRecord[]>();
  for (const s of symbols) {
    const key = JSON.stringify([s.root, s.file, s.uri]);
    const list = byIdentity.get(key) ?? [];
    list.push(s);
    byIdentity.set(key, list);
  }
  const stable = (s: IdentityRecord) => {
    const key = JSON.stringify([s.root, s.file, s.uri]);
    const group = byIdentity.get(key)!;
    return JSON.stringify([
      s.root,
      s.file,
      s.uri,
      ...(group.length > 1 ? [s.line_range, s.id] : []),
    ]);
  };
  return { byIdentity, stable };
}

function supportsGraphSnapshot(client: CodeMonikerClient): boolean {
  const hasCapability =
    (typeof client.supportsQuery === "function" &&
      client.supportsQuery("graph.snapshot")) ||
    (Array.isArray(client.capabilities?.queries) &&
      client.capabilities.queries.includes("graph.snapshot"));
  return (
    hasCapability && typeof client.graph?.snapshot === "function"
  );
}

function snapshotPageToCapture(
  page: QueryPage<GraphSnapshotResult>,
  fallbackRoot: string,
  fallbackGeneration: unknown,
  path: string[],
  options: CaptureOptions,
): Capture {
  const { nodes, edges, provenance } = page.data;
  const { stable } = buildStableIds(nodes);
  const stableIds = nodes.map((s) => stable(s));
  const graphEdges = edges.map((e) => {
    const source = stableIds[e.source];
    const target = stableIds[e.target];
    if (source === undefined || target === undefined) {
      throw new Error("Graph snapshot contains out-of-bounds edge index");
    }
    return { source, target, kind: e.kind, weight: e.count };
  });
  const graph: CityGraph = {
    nodes: nodes.map((s, i) => ({
      id: stableIds[i]!,
      uri: s.uri,
      file: s.file,
      label: s.name,
      kind: s.kind,
      root: s.root,
      visibility: s.visibility,
    })),
    edges: graphEdges,
  };
  options.onInventory?.(nodes.length, nodes.length);
  options.onProgress?.(nodes.length, nodes.length);
  return {
    graph,
    provenance: {
      root: fallbackRoot,
      generation: page.generation ?? fallbackGeneration,
      path,
      capturedAt: new Date().toISOString(),
      symbols: provenance.symbols,
      resolvedReferences: provenance.resolved_references,
      outsideScope: provenance.outside_scope,
      indirectReferencesExcluded: provenance.indirect_references_excluded,
      unmappedSources: provenance.unmapped_sources,
      semantics: SEMANTICS_NOTE,
    },
  };
}

/**
 * Captures a generation-bound CityGraph from a connected daemon client.
 * Prefers the single bulk `graph.snapshot` RPC when advertised; falls back to
 * concurrent batched `symbols.usages` queries for older daemons.
 */
export async function captureIndex(
  client: CodeMonikerClient,
  options: CaptureOptions = {},
): Promise<Capture> {
  const useSnapshot = supportsGraphSnapshot(client);
  const maxSymbols =
    options.maxSymbols ??
    (useSnapshot ? DEFAULT_SNAPSHOT_MAX_SYMBOLS : DEFAULT_LEGACY_MAX_SYMBOLS);
  const maxReferences = options.maxReferences ?? DEFAULT_MAX_REFERENCES;
  const concurrency = Math.max(
    1,
    Math.min(64, Math.trunc(options.concurrency ?? DEFAULT_CONCURRENCY)),
  );
  if (
    !Number.isSafeInteger(maxSymbols) ||
    maxSymbols < 1 ||
    !Number.isSafeInteger(maxReferences) ||
    maxReferences < 1
  ) {
    throw new Error("Capture budgets must be positive integers");
  }
  const status = await client.workspace.status({ consistency: "stale_ok" });
  if (status.phase !== "ready" && status.phase !== "refreshing") {
    throw new Error(`Index is ${status.phase}`);
  }
  const generation = status.generation;
  if (generation == null) throw new Error("Index has no published generation");

  if (useSnapshot) {
    const page = await client.graph.snapshot(
      {
        path: options.path,
        maxSymbols,
        maxEdges: maxReferences,
        includeNonNavigable: true,
      },
      { consistency: "stale_ok" },
    );
    const capture = snapshotPageToCapture(
      page,
      options.root ?? status.root,
      generation,
      options.path ?? [],
      options,
    );
    const annotateRoot = options.root ?? status.root;
    if (options.annotate !== false && annotateRoot && existsSync(annotateRoot)) {
      capture.graph = await annotateSources(capture.graph, annotateRoot);
    }
    return capture;
  }

  const check = (g: unknown) => {
    if (JSON.stringify(g) !== JSON.stringify(generation))
      throw new Error("Index changed during capture; retry the capture");
  };
  const symbols: SymbolDto[] = [];
  let cursor: QueryCursor | null = null;
  do {
    const page = await client.symbols.search(
      { path: options.path, includeNonNavigable: true },
      { consistency: "stale_ok", limit: 5000, cursor },
    );
    check(page.generation);
    if (page.data.total > maxSymbols) {
      throw new Error(
        `Symbol budget exceeded (${page.data.total} > ${maxSymbols}); choose a smaller scope or increase maxSymbols`,
      );
    }
    symbols.push(...page.data.rows);
    options.onInventory?.(symbols.length, page.data.total);
    cursor = page.nextCursor;
    if (symbols.length > maxSymbols) throw new Error("Symbol budget exceeded");
  } while (cursor);

  const { byIdentity, stable } = buildStableIds(symbols);
  const stableIds = symbols.map((s) => stable(s));
  const graph: CityGraph = {
    nodes: symbols.map((s, i) => ({
      id: stableIds[i]!,
      uri: s.uri,
      file: s.file,
      label: s.name,
      kind: s.kind,
      root: s.root,
      visibility: s.visibility,
    })),
    edges: [],
  };

  let outsideScope = 0;
  let unmappedSources = 0;
  let indirectReferencesExcluded = 0;
  let rows = 0;
  let resolvedReferences = 0;
  let completed = 0;
  let nextIndex = 0;
  let firstError: unknown;
  const seen = new Set<string>();

  const worker = async () => {
    while (firstError === undefined) {
      const i = nextIndex++;
      if (i >= symbols.length) return;
      const target = symbols[i]!;
      const targetStable = stableIds[i]!;
      let pageCursor: QueryCursor | null = null;
      do {
        const page = await client.symbols.usages(
          target.id,
          { direction: "incoming", includeDescendants: false },
          { consistency: "stale_ok", limit: 500, cursor: pageCursor },
        );
        if (firstError !== undefined) return;
        check(page.generation);
        for (const row of page.data.rows) {
          if (++rows > maxReferences)
            throw new Error("Reference budget exceeded");
          if (row.via) {
            indirectReferencesExcluded++;
            continue;
          }
          const key = `${row.reference}\0${target.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const sources = byIdentity.get(
            JSON.stringify([row.root, row.file, row.context]),
          );
          if (!sources) {
            outsideScope++;
            continue;
          }
          if (sources.length !== 1) {
            unmappedSources++;
            continue;
          }
          graph.edges.push({
            source: stable(sources[0]!),
            target: targetStable,
            kind: row.kind,
            weight: 1,
          });
          resolvedReferences++;
        }
        pageCursor = page.nextCursor;
      } while (pageCursor);
      completed++;
      options.onProgress?.(completed, symbols.length);
    }
  };

  const workers = Array.from(
    { length: Math.min(concurrency, Math.max(1, symbols.length)) },
    () =>
      worker().catch((err) => {
        if (firstError === undefined) firstError = err;
      }),
  );
  await Promise.all(workers);
  if (firstError !== undefined) throw firstError;

  graph.edges.sort(
    (a, b) =>
      a.source.localeCompare(b.source) ||
      a.target.localeCompare(b.target) ||
      a.kind.localeCompare(b.kind),
  );
  check(
    (await client.workspace.status({ consistency: "stale_ok" })).generation,
  );
  const annotateRoot = options.root ?? status.root;
  const graphFinal =
    options.annotate !== false && annotateRoot && existsSync(annotateRoot)
      ? await annotateSources(graph, annotateRoot)
      : graph;
  return {
    graph: graphFinal,
    provenance: {
      root: annotateRoot,
      generation,
      path: options.path ?? [],
      capturedAt: new Date().toISOString(),
      symbols: symbols.length,
      resolvedReferences,
      outsideScope,
      indirectReferencesExcluded,
      unmappedSources,
      semantics: SEMANTICS_NOTE,
    },
  };
}

function isTransientCaptureError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return (
    /workspace_loading|Index is (loading|initializing|cold|refreshing|starting)|Index changed during capture|no published generation/i.test(
      msg,
    )
  );
}

type EventSubscriber = (
  onEvent: (event: WorkspaceEventDto) => void,
) => Promise<{ dispose(): void }>;

function findEventSubscriber(client: CodeMonikerClient): EventSubscriber {
  const ws = client.workspace as { subscribeEvents?: EventSubscriber };
  if (typeof ws?.subscribeEvents === "function")
    return ws.subscribeEvents.bind(ws);
  if (typeof client.events?.subscribe === "function")
    return client.events.subscribe.bind(client.events);
  if (typeof client.subscribeEvents === "function")
    return client.subscribeEvents.bind(client);
  throw new Error("Client does not support workspace event subscriptions");
}

/**
 * Subscribes to daemon workspace events and re-captures live snapshots whenever
 * the index refreshes, debouncing rapid bursts and tolerating `workspace_loading`.
 */
export async function subscribeLiveCapture(
  client: CodeMonikerClient,
  options: LiveCaptureOptions,
  onUpdate: (capture: Capture) => void,
): Promise<LiveCaptureSubscription> {
  const debounceMs = Math.max(0, options.debounceMs ?? 250);
  const subscribe = findEventSubscriber(client);
  let disposed = false;
  let inFlight = false;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastGenerationKey: string | undefined;

  const runCapture = async (force: boolean) => {
    if (disposed) return;
    if (inFlight) {
      pending = true;
      return;
    }
    inFlight = true;
    try {
      const status = await client.workspace.status({ consistency: "stale_ok" });
      if (disposed) return;
      if (status.phase !== "ready" && status.phase !== "refreshing") {
        options.onStatus?.(status.phase);
        return;
      }
      const genKey = JSON.stringify(status.generation);
      if (!force && genKey === lastGenerationKey) return;
      const capture = await captureIndex(client, {
        ...options,
        annotate: options.annotate,
      });
      if (disposed) return;
      lastGenerationKey = JSON.stringify(capture.provenance.generation);
      options.onStatus?.("ready");
      onUpdate(capture);
    } catch (error) {
      if (disposed) return;
      if (isTransientCaptureError(error)) {
        options.onStatus?.("loading");
        pending = true;
      } else {
        options.onError?.(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    } finally {
      inFlight = false;
      if (!disposed && pending) {
        pending = false;
        schedule(false);
      }
    }
  };

  const schedule = (force: boolean) => {
    if (disposed) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void runCapture(force);
    }, debounceMs);
  };

  const subscription = await subscribe((event) => {
    if (disposed) return;
    const raw = event as { kind?: string; phase?: string };
    if (raw.kind === "status_changed" && raw.phase) {
      options.onStatus?.(raw.phase);
      if (raw.phase !== "ready" && raw.phase !== "refreshing") return;
    }
    schedule(false);
  });

  if (options.initialCapture !== false) {
    void runCapture(true);
  }

  return {
    refresh() {
      schedule(true);
    },
    dispose() {
      disposed = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      subscription.dispose();
    },
  };
}

export async function captureProject(
  root: string,
  options: CaptureOptions & {
    binary?: string;
    registryDirectory?: string;
  } = {},
): Promise<Capture> {
  const roots: [string] = [resolve(root)];
  const runtime = new NodeDaemonRuntime({
    registryDirectory: options.registryDirectory,
    timeoutMs: 120_000,
  });
  const existing = runtime.findDaemon(roots);
  const owned = existing
    ? undefined
    : await runtime.launch({
        workspaceRoots: roots,
        binaryCandidates: options.binary
          ? [resolve(options.binary)]
          : undefined,
        supervisorPid: process.pid,
        registrationTimeoutMs: 15_000,
      });
  let client: CodeMonikerClient | undefined;
  try {
    client = await runtime.connect(existing ?? owned!.entry, {
      clientName: "city-map",
      expectedWorkspaceRoots: roots,
    });
    const deadline = Date.now() + 120_000;
    while (true) {
      const status = await client.workspace.status({ consistency: "stale_ok" });
      if (status.phase === "ready" || status.phase === "refreshing") break;
      if (status.failure || Date.now() > deadline)
        throw new Error(`Index unavailable: ${status.phase}`);
      await delay(250);
    }
    const capture = await captureIndex(client, {
      ...options,
      root: roots[0],
      annotate: options.annotate ?? true,
    });
    return capture;
  } finally {
    client?.close();
    if (owned) await runtime.stopOwned(owned);
  }
}
