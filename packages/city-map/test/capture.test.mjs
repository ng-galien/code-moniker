import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureIndex, subscribeLiveCapture } from "../dist/node.js";
import { buildTopology } from "../dist/index.js";

const symbols = ["a", "b", "lonely"].map((id, i) => ({
  id: `symbol:0:${i}`,
  uri: id,
  root: "/project",
  file: "module.ts",
  name: id,
  kind: "function",
}));
const status = { phase: "ready", generation: 1, root: "/project" };
function legacyClient(changeGeneration = false) {
  return {
    workspace: { status: async () => status },
    symbols: {
      search: async (_, opts) => ({
        generation: 1,
        nextCursor: opts.cursor ? null : { offset: 2 },
        data: {
          total: 3,
          rows: opts.cursor ? symbols.slice(2) : symbols.slice(0, 2),
        },
      }),
      usages: async (id) => ({
        generation: changeGeneration ? 2 : 1,
        nextCursor: null,
        data: {
          rows:
            id === "symbol:0:1"
              ? [
                  {
                    reference: "ref:1",
                    context: "a",
                    root: "/project",
                    file: "module.ts",
                    kind: "calls",
                  },
                  {
                    reference: "ref:2",
                    context: "outside",
                    root: "/project",
                    file: "elsewhere.ts",
                    kind: "calls",
                  },
                  {
                    reference: "ref:3",
                    context: "a",
                    root: "/project",
                    file: "module.ts",
                    kind: "uses_type",
                    via: "alias",
                  },
                ]
              : [],
        },
      }),
    },
  };
}

test("legacy fallback pages inventory, retains isolated nodes and excludes indirect aliases", async () => {
  const result = await captureIndex(legacyClient());
  assert.equal(result.graph.nodes.length, 3);
  assert.equal(result.graph.edges.length, 1);
  assert.equal(result.provenance.outsideScope, 1);
  assert.equal(result.provenance.indirectReferencesExcluded, 1);
});

test("mixed generations and oversized scopes fail rather than emitting partial graphs", async () => {
  await assert.rejects(captureIndex(legacyClient(true)), /Index changed/);
  await assert.rejects(
    captureIndex(legacyClient(), { maxSymbols: 2 }),
    /budget exceeded/,
  );
});

test("bulk graph.snapshot captures entire graph in one call with raised default budget", async () => {
  let receivedOpts;
  let searchCalls = 0;
  let usagesCalls = 0;
  const snapshotClient = {
    supportsQuery: (name) => name === "graph.snapshot",
    capabilities: { queries: ["graph.snapshot"] },
    workspace: { status: async () => status },
    symbols: {
      search: async () => {
        searchCalls++;
        throw new Error("should not call symbols.search");
      },
      usages: async () => {
        usagesCalls++;
        throw new Error("should not call symbols.usages");
      },
    },
    graph: {
      snapshot: async (opts) => {
        receivedOpts = opts;
        return {
          generation: 7,
          nextCursor: null,
          data: {
            nodes: [
              {
                id: "s0",
                uri: "a",
                file: "a.ts",
                name: "a",
                kind: "function",
                shape: "callable",
                root: "/project",
                visibility: "public",
              },
              {
                id: "s1",
                uri: "b",
                file: "b.ts",
                name: "b",
                kind: "function",
                shape: "callable",
                root: "/project",
                visibility: "private",
              },
            ],
            edges: [{ source: 0, target: 1, kind: "calls", count: 4 }],
            provenance: {
              symbols: 2,
              resolved_references: 4,
              outside_scope: 2,
              indirect_references_excluded: 1,
              unmapped_sources: 0,
            },
          },
        };
      },
    },
  };
  const result = await captureIndex(snapshotClient, { path: ["src"] });
  assert.equal(searchCalls, 0);
  assert.equal(usagesCalls, 0);
  assert.equal(receivedOpts.maxSymbols, 150_000);
  assert.equal(receivedOpts.maxEdges, 1_000_000);
  assert.deepEqual(receivedOpts.path, ["src"]);
  assert.equal(result.graph.nodes.length, 2);
  assert.equal(result.graph.edges.length, 1);
  assert.equal(result.graph.edges[0].weight, 4);
  assert.equal(result.provenance.generation, 7);
  assert.equal(result.provenance.resolvedReferences, 4);
  assert.equal(result.provenance.outsideScope, 2);
  assert.equal(result.provenance.indirectReferencesExcluded, 1);
});

test("subscribeLiveCapture debounces events, tolerates loading phase, and stops on dispose", async () => {
  let listener;
  let disposed = false;
  let phase = "loading";
  let generation = 1;
  const updates = [];
  const statuses = [];
  const errors = [];
  const liveClient = {
    supportsQuery: (name) => name === "graph.snapshot",
    workspace: {
      status: async () => ({ phase, generation, root: "/project" }),
    },
    events: {
      subscribe: async (cb) => {
        listener = cb;
        return {
          dispose() {
            disposed = true;
          },
        };
      },
    },
    graph: {
      snapshot: async () => ({
        generation,
        nextCursor: null,
        data: {
          nodes: [
            {
              id: `s-${generation}`,
              uri: "a",
              file: "a.ts",
              name: "a",
              kind: "function",
              shape: "callable",
              root: "/project",
              visibility: "public",
            },
          ],
          edges: [],
          provenance: {
            symbols: 1,
            resolved_references: 0,
            outside_scope: 0,
            indirect_references_excluded: 0,
            unmapped_sources: 0,
          },
        },
      }),
    },
  };

  const sub = await subscribeLiveCapture(
    liveClient,
    {
      debounceMs: 25,
      annotate: false,
      initialCapture: true,
      onStatus: (s) => statuses.push(s),
      onError: (e) => errors.push(e),
    },
    (cap) => updates.push(cap.provenance.generation),
  );
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(updates.length, 0);
  assert.ok(statuses.includes("loading"));
  assert.equal(errors.length, 0);

  // Rapid burst while ready coalesces to one capture for generation 2.
  phase = "ready";
  generation = 2;
  listener({ kind: "status_changed", phase: "ready" });
  listener({ kind: "generation_published" });
  listener({ kind: "generation_published" });
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(updates, [2]);
  assert.equal(errors.length, 0);

  sub.dispose();
  assert.equal(disposed, true);
  generation = 3;
  listener({ kind: "generation_published" });
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(updates, [2]);
});

test("captureIndex resolves Cargo and npm manifest names on graph.snapshot including logical roots", async () => {
  const root = await mkdtemp(join(tmpdir(), "city-map-snapshot-pkgs-"));
  try {
    await mkdir(join(root, "crates/core/src"), { recursive: true });
    await mkdir(join(root, "packages/ui/src"), { recursive: true });
    await writeFile(
      join(root, "crates/core/Cargo.toml"),
      '[package]\nname = "demo-core"\nversion = "0.1.0"\n',
    );
    await writeFile(
      join(root, "crates/core/src/lib.rs"),
      "pub fn compute() {}\n",
    );
    await writeFile(
      join(root, "packages/ui/package.json"),
      JSON.stringify({ name: "@demo/ui" }),
    );
    await writeFile(
      join(root, "packages/ui/src/index.ts"),
      "export const view = () => null;\n",
    );
    const snapshotClient = {
      supportsQuery: (name) => name === "graph.snapshot",
      workspace: { status: async () => ({ phase: "ready", generation: 9, root }) },
      graph: {
        snapshot: async () => ({
          generation: 9,
          nextCursor: null,
          data: {
            nodes: [
              {
                id: "rs0",
                uri: "crate::compute",
                file: "crates/core/src/lib.rs",
                name: "compute",
                kind: "fn",
                shape: "callable",
                root: "logical-root-name",
                visibility: "public",
              },
              {
                id: "ts0",
                uri: "ui::view",
                file: "./packages\\ui\\src\\index.ts",
                name: "view",
                kind: "function",
                shape: "callable",
                root: "logical-root-name",
                visibility: "public",
              },
            ],
            edges: [{ source: 1, target: 0, kind: "calls", count: 2 }],
            provenance: {
              symbols: 2,
              resolved_references: 2,
              outside_scope: 0,
              indirect_references_excluded: 0,
              unmapped_sources: 0,
            },
          },
        }),
      },
    };
    const cap = await captureIndex(snapshotClient);
    assert.deepEqual(
      cap.graph.packages?.map((p) => [p.id, p.name, p.kind]),
      [
        ["crates/core/Cargo.toml", "demo-core", "cargo"],
        ["packages/ui/package.json", "@demo/ui", "npm"],
      ],
    );
    assert.equal(cap.graph.nodes[0].package, "crates/core/Cargo.toml");
    assert.equal(cap.graph.nodes[1].package, "packages/ui/package.json");
    const topo = buildTopology(cap.graph, "all", 1, {
      level: "files",
      grouping: "packages",
    });
    assert.deepEqual(
      topo.analysis.partitions[0].communities.map((c) => c.id).sort(),
      ["crates/core/Cargo.toml", "packages/ui/package.json"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
