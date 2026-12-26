# Workspace Daemon

The daemon is the resident host for one canonical workspace set. It owns the
live-indexed workspace and exposes a structured query DSL over **JSON-RPC**.
HTTP MCP, IDE and interactive CLI are thin clients of the same contract.
Stdio MCP is deliberately client-owned: a stable supervisor owns the client
pipe and delegates indexing to an in-process worker. Closing the stdio session
terminates both processes and cannot leave a detached daemon behind.
The stdio transport starts before its background preload, so MCP initialize is
never gated by a full workspace scan. Until the atomically built snapshot is
ready, `workspace.status` returns the typed `loading` phase and data tools
return `workspace_loading` immediately; the client can retry without restarting
the server. Initial failure is likewise observable as `failed` with its cause
while the endpoint stays available.
The first complete generation is published and transitions to `ready` before
recursive filesystem watching starts. Watcher registration runs outside the
workspace mutex, so a slow or blocked operating-system watcher cannot hide the
available snapshot or block status/data queries. Once watching is armed, a
rescan boundary marks the published generation stale without changing its
identity. The next freshness-enforcing read reconciles every filesystem
mutation that could have occurred during registration, while an in-flight
`stale-ok` cursor remains valid. Registration failure or panic transitions to
the typed `failed` lifecycle instead of leaving `loading` unresolved.
Stdio MCP projects that same lifecycle into both `workspace.status` and data
query errors; it does not maintain a separate preload verdict. Agent-oriented
MCP responses identify their execution source as `runtime: stdio-worker` or
`runtime: detached-daemon`. A `workspace_busy` response names the affected
runtime explicitly; the other runtime owns an independent snapshot and lock.

The supervisor fingerprints its executable path. After an atomic reinstall, it
waits for the JSON-RPC connection to be idle, starts the replacement worker,
replays `initialize` and `notifications/initialized`, then switches workers and
emits `notifications/tools/list_changed`. A replacement that cannot initialize
does not interrupt the current worker and is retried, so updating the CLI does
not require restarting the owning client session.

Once a generation has been published, the daemon keeps that immutable snapshot
separate from the mutable refresh runtime. `stale-ok` reads therefore continue
concurrently on the published generation while a refresh builds the next one.
Exclusive commands and freshness-enforcing reads queue behind the mutation;
ordinary lock contention is never reported as `workspace_loading`.
`workspace.status` reports the served generation as stale with
`workspace refresh in progress` during that window.

## Crate layout

| crate | role |
|---|---|
| `code-moniker-query` | pure DTOs + query DSL parse/format + daemon discovery; optional `rpc` feature exposes the jsonrpsee `#[rpc(server, client)]` contract |
| `code-moniker-daemon` | resident server: owns the workspace, implements the RPC server |
| `code-moniker-daemon-client` | reusable sync client (jsonrpsee WS client behind a dedicated runtime) |

jsonrpsee is the transport only and is feature-gated on `code-moniker-query`.
The query DSL (`QueryRequest`/`QueryResponse`) travels as opaque method
params/results.

## Commands

```
code-moniker daemon start  [roots...] [--project N] [--cache DIR] [--live-refresh on-demand|auto] [--supervisor-pid PID]
code-moniker daemon status [roots...]
code-moniker daemon status --daemon <ENDPOINT>
code-moniker daemon stop   [roots...]
code-moniker daemon stop   --daemon <ENDPOINT>
code-moniker daemon list
code-moniker query [-r root] "<DSL>" [--json]
code-moniker query --daemon <ENDPOINT> "<DSL>" [--json]
```

The complete request grammar, executable discovery path, index selection and
agent routing are documented in [Indexed Query DSL](cli/query.md). This page
owns daemon lifecycle and protocol behavior; the Query page is the entry point
for composing a request.

`daemon start` runs in the foreground, registers its serving endpoint, then
continues the initial index in the same process. Clients auto-spawn a background
daemon via `connect_or_start`; concurrent clients share its atomic registry
claim rather than creating competing processes. `query` field syntax is positional for the URI, e.g.
`code-moniker query "view.read workspace/views"`.

The execution source is explicit:

- `code-moniker check <path>` evaluates the current filesystem in one shot.
- `code-moniker query --daemon <ENDPOINT> "rules.check ..."` evaluates the
  indexed snapshot owned by that exact daemon. Obtain the endpoint from
  `code-moniker daemon list`.

`--daemon` is a direct process target, not a workspace lookup hint. It is
mutually exclusive with `--root`, `--project`, `--cache`, and
`--live-refresh`; it never starts another daemon and never falls back to a
filesystem check. The same endpoint directly targets `daemon status` and
`daemon stop`. An ambient `CODE_MONIKER_CACHE_DIR` only contributes to
workspace-identity selection and does not alter an explicit endpoint target.
The rules TOML is loaded for the current request while the source corpus and
linkage graph remain pinned to the response `generation`.

`--supervisor-pid` binds an explicitly owned daemon lifetime to another process.
An owned launcher may also pass a private inherited liveness channel: EOF stops
the daemon immediately, even if the operating system has already reused the
supervisor PID. The PID check remains a fallback for manual launchers. Both
mechanisms work during the initial index and remove the daemon's own registry
claim on exit. By contrast, Rust `connect_or_start` launches the shared daemon
without hidden supervision: the daemon keeps indexing after the initiating CLI
client exits. The desktop application uses the explicit owned-launch contract and requests a
guarded shutdown when it closes the workspace.

Registry claim maintenance distinguishes registry read errors, a missing or
replaced claim, and heartbeat write or ownership failures. An unexpected claim
loss exits non-zero with that cause on stderr. Detached Rust and Node launchers
preserve this existing daemon diagnostic stream: the short-lived Rust launcher
redirects it to `$TMPDIR/code-moniker-daemons/<workspace-hash>.log` so it does
not retain the client's output pipe, while the owned Node launcher inherits it.
No separate logging subsystem is involved in the lifecycle contract.

Initial indexing carries a cooperative cancellation token through source
walking, parallel extraction and snapshot build phases. Shutdown cancels that
token before stopping the runtime and never starts a live watcher after
cancellation. Process shutdown is also bounded, so even a source read blocked
inside the operating system cannot keep a supervised daemon or stdio MCP alive.
Filesystem watching uses one `notify` backend for all workspace roots. On
Linux, Windows, and the polling fallback, source discovery's
`ignore::WalkBuilder` first computes the project ignore-aware directory plan; only those
directories are then registered, non-recursively and in one batch. Ignored
trees are therefore excluded before operating-system watches are created, not
filtered only after they emit events. macOS FSEvents registers the workspace
roots recursively because that backend exposes a root event stream rather than
one physical watch per directory; events are classified with the matcher built
from the same `WalkBuilder` configuration. The opened project root is the ignore
boundary: `.gitignore` and `.ignore` files inside that project apply, while files
in parent directories are neither loaded nor watched. Both project-local names
share one hierarchy: the rule from the deepest directory wins.

Creating or moving an admissible directory, or changing `.gitignore` or
`.ignore`, requests a complete rescan and replaces the watcher with a newly
computed plan. Git metadata watching is restricted to the directories needed
for `HEAD`, `packed-refs`, and refs. Linked worktrees resolve both their private and common Git directories
through the bounded Git runtime and fail watcher startup if that coverage cannot
be established. Native backend initialization failures and native watch-limit failures
during registration fall back to one polling backend at a five-second interval;
the fallback cause is written to the daemon diagnostic log. Set
`CODE_MONIKER_WATCHER_BACKEND=auto|native|poll` before daemon startup to keep
automatic fallback, require the platform-native backend, or explicitly select
polling for filesystems such as NFS/WSL where native notifications are not
reliable.
Every path in the selected plan must register successfully. A child directory
that vanishes during batch registration may be omitted only while its immediate
parent remains in the same plan; unrelated path or permission failures fail
closed instead of silently reducing coverage. Watcher replacement releases the
previous backend before registering the new plan, avoiding a transient doubling
of Linux watch descriptors; the existing post-registration reconciliation scan
covers that bounded observation gap. A native runtime error requests one complete
rescan and switches `auto` to polling. A runtime error from polling, or from an
explicit `native` selection, fails the watcher lifecycle instead of creating a
rescan loop.
Linkage construction runs after the shared code index is ready. Git change
material is built only for the explicit change query currently being served;
it does not attach Git to later refreshes. Complete source refresh, status and
symbol queries do not discover a repository or start Git.
After the initial snapshot is published ready, a separate process-scoped Git
diagnostic resolves and probes the optional Git runtime outside the workspace
mutex. `workspace.status` reports both that dependency state and the resulting
effective capability state. Git-backed queries are gated by the bounded
diagnostic, while index readiness and Git-independent queries remain available.
The resolution, timeout, failure and capability contract is documented in
[`design/git-runtime-dependency.md`](design/git-runtime-dependency.md).
`workspace.status` exposes catalog, extraction, semantic-index, linkage and
total build timings; phase
durations may overlap and therefore need not sum to the total.

## Transport: JSON-RPC over loopback WebSocket

- The daemon binds `127.0.0.1:0` (kernel-assigned port) and serves jsonrpsee WS.
- Multiple clients connect concurrently to one daemon (MCP + IDE at once).
- Methods (namespace `moniker_`):
  - `handshake(client) -> HandshakeResponse` (protocol version + capabilities)
  - `query(QueryRequest) -> QueryResponse`
  - `command(CommandRequest) -> CommandResponse`
  - `shutdown()`
  - `subscribeEvents` / `events` / `unsubscribeEvents` — subscription stream of
    `WorkspaceEventDto` (stale / refreshed / failed / notes / git-base).

`protocol_version` guards the serialized request/response shape. CLI, MCP and
desktop connect-or-start clients require an exact protocol and
workspace-root match. A daemon with an older protocol is recycled once so the
current binary rebuilds the index. A daemon with a newer protocol is never
stopped by the older client; the client reports that it must be updated. If a
replacement still disagrees, the client stops instead of entering a restart
loop.
It never reuses a daemon that merely contains the requested roots as a subset.
The capability set remains the compatibility signal for individual query
verbs; the daemon package version string is informational.

### Query verbs (DSL)

Start with `code-moniker query 'query.describe'`; it reads the live capability
registry rather than a version-sensitive copied field list. See
[Indexed Query DSL](cli/query.md) for grammar, quoting, lists, projections,
pagination, consistency and exact-daemon examples.

`query.describe`, `workspace.status`, `tree.children`, `symbol.search`,
`symbol.insights`, `symbol.detail`, `syntax.tree`, `syntax.parse`, `symbol.usages`, `symbol.graph`,
`graph.path`, `graph.cycles`, `graph.corridor`, `identity.children`, `identity.graph`, `metrics.coupling`, `view.read`, `rules.list`,
`rules.check`, `rules.applicable`, `change.review`, `change.context`,
`resolution.audit`, `notes`. Command verbs: `workspace.refresh`,
`workspace.source_set.replace`, `workspace.source_set.remove`.

The command protocol also accepts ephemeral source sets owned by a client:

- Wire operation `workspace_source_set_replace` atomically replaces one named `srcset` with
  documents shaped as `{ uri, language, content }`; an optional `revision`
  participates in idempotence.
- Wire operation `workspace_source_set_remove` removes that source set.

These documents never touch the filesystem. They enter the same source
catalog, extraction, inventory, linkage and atomic workspace generation as
discovered files, and their supplied `srcset` uses the existing identity and
rule facet. Repeating the same logical source set (document order included only
as input, not identity) or removing an absent set is a no-op and keeps the
current generation. A later full `workspace.refresh` preserves active
in-memory sets. The Rust daemon client exposes the corresponding
`replace_source_set` and `remove_source_set` helpers. A changed set publishes a
`refreshed` event carrying the same generation returned by the command.

Virtual documents belong to the workspace-level logical root `memory`, not to
the first configured filesystem root. Unscoped queries and rule checks include
that root exactly once; selecting one physical workspace root excludes it.
This keeps identities and extraction context stable when a multi-root daemon is
started with its roots in a different order.

The document `uri` is its stable identity inside the source set and is forwarded
to the language extractor for module/path semantics; the daemon never opens it
as a filesystem path. `language` is one of the tags returned by `code-moniker
langs` (`rs`, `java`, `ts`, `python`, `go`, `c`, `cs`, `sql`). Source-set state
is intentionally process-local and disappears when its daemon stops.

The daemon rejects a publication with
`workspace_source_set_limit_exceeded` before changing active state when it
exceeds one of these bounds: 128 active source sets, 10,000 documents per set,
4 KiB per URI, 16 MiB per document, 64 MiB per set, or 256 MiB across all
active virtual sources. A failed extraction or refresh also restores the
previous publication, so retrying the same payload is never mistaken for a
successful no-op.

`query.describe [verb:"..."]` is generated from the canonical capability
registry. Without a verb, the text lists every query on one line with its field
names and its dedicated MCP tool. With a verb, it gives the type of each field,
whether it is required (`*`) or repeatable (`+`), its accepted range or enum
values and its default, then the pagination, the projectable result fields and
an example. JSON always carries all of this for every query. MCP agents normally reach this through the read-only
`code_moniker_query` escape hatch; direct daemon queries remain a developer and
protocol-diagnostic surface.

`graph.corridor from:"<symbol>" to:"<symbol>" relation:calls shape:callable`
returns the bounded directed subgraph that participates in connectivity between
two symbols. The agent must provide at least one relation and at least one
semantic symbol scope: `path`, `lang`, `kind`, `shape`, or `srcset`. Values are
ORed within one facet and facets are ANDed together. The two requested endpoints
are always admitted. A type or namespace endpoint resolves naturally to the
owner and its navigable descendants; an exact member endpoint remains exact.
Every intermediate symbol must belong to the resulting scope. The resulting
symbol bitmap, including expanded endpoints, must fit `max_symbols`; otherwise
the request fails with `graph_scope_too_large`. The diagnostic first proposes
the exact request budget needed (up to the protocol ceiling), then a semantic
facet or member endpoint to narrow. Two distinct endpoints impose a minimum
`max_symbols` of 2; this is rejected before facet bitmap construction with the
exact minimum to request. The zero-length `from == to` corridor is
the only exception because it needs no traversal. A member must
be reachable from `from`, able to reach `to`, and satisfy
`distance(from, member) + distance(member, to) <= max_depth`. An edge must
satisfy the corresponding total-route bound with its own hop. This preserves
parallel branches, reconvergences and participating cycles instead of choosing
one shortest witness. Relation and semantic scope bitmaps apply in both
traversal directions and during final edge projection.

`graph.path from:"<symbol or rel path>" to:"<symbol or rel path>"` returns one
shortest path. A file endpoint stands for every symbol the file defines, so
`from:"src/app.ts" to:"src/store.ts"` finds the calls that lead from one file to
the other. The path itself still goes from symbol to symbol. A relative path
present in several roots needs `workspace:`.

`graph.path` and `graph.corridor` traverse the same linkage read index. Symbol
frontiers and relation-specific reference postings are Roaring bitmaps; unions,
intersections and differences stay in bitmap form. The engine admits references
with an ordered merge capped by `max_edges`, so it does not materialize a large
adjacency before enforcing the request limits. Both DSL and direct protocol
requests enforce `max_depth <= 64`, `1 <= max_symbols <= 100000`,
`1 <= max_edges <= 500000`, and `min_coverage <= 100`.

`connected` is `true` once any corridor is established, `false` only after a
complete disconnected search, and `null` when linkage coverage or a traversal
limit prevents that conclusion. `result_complete` says whether the emitted
member/edge result is whole; `search_complete` separately says whether coverage
and traversal budgets support a conclusive search. Stable `reasons` explain an
incomplete search and identify the request field to adjust. Coverage and
explored-edge counts deduplicate a reference observed by both the forward and
reverse scans. When `from == to`, the result is the deterministic zero-length
corridor containing that symbol and no edges.

Corridor output is stateless and not paginated. One request returns the entire
result admitted by its semantic scope and explicit traversal bounds; it never
returns a cursor. `member_count` and `edge_count` therefore match the returned
`members` and `edges`. When `search_complete:false`, the agent can use the
reported reason to adjust the relevant request budget, lower `min_coverage`
when the emitted corridor is sufficient, or narrow the semantic scope, then
submit a new independent request. Search stats
report explored/maximum symbols, admitted/maximum references, and resolved edge
counts separately. Each limit reason names the reached limit, its exact
used/max values, and a concrete next action valid for `graph.path` or
`graph.corridor` respectively.

`graph.cycles path:"<glob>" scope:module|symbol relation:<kind> max_cycles:<N>`
lists dependency cycles without declaring a rule. `scope:module`, the default,
follows imports and reexports between files; `scope:symbol` follows calls
between symbols, and a recursive symbol counts as a cycle. `relation:` replaces
these defaults. Nodes that can all reach each other form one group; the result
gives the size of each group and one shortest cycle inside it, with the line of
every link. `path:` keeps only the cycles whose every file matches.
`max_cycles` accepts `1..500` (default 32), and `total` counts every group. The
search is the one of [`workspace.cycle` rules](cli/check-dsl.md), which turn a
cycle into a violation.

`syntax.tree focus:"<relative or absolute source path or symbol URI>"` asks the
registered language SDK for its parsed document on demand. Semantic extraction
and AST rendering consume this same contract; the daemon does not maintain a
parallel parser. It does not persist syntax trees in the workspace snapshot.
In a multi-root workspace, `workspace:` scopes a relative path and an absolute
path or symbol URI disambiguates duplicate relative paths.
The default projection keeps only named Tree-sitter nodes, six levels and at
most 100 nodes; `named_only:false` exposes the concrete tree, including
punctuation. Leaf source text is opt-in with `include_text:true` and is bounded
independently. See [On-demand syntax tree](cli/mcp-syntax-tree.md) for the MCP
and TypeScript client contracts. Embedded-language regions supported by the
SDK, currently PostgreSQL `LANGUAGE plpgsql` and `LANGUAGE sql` bodies, are
returned as language-marked child trees with source-file-relative positions.

`syntax.parse language:"<tag>" source:"<text>"` is the stateless counterpart.
It is dispatched before taking the workspace mutation lock or loading a
snapshot, does not read or mutate the index, and returns the same bounded
`SyntaxTreeResult`. It therefore remains available while an index or refresh
is running. `uri:` is an optional parser filename hint. In addition to
registered language tags, it accepts standalone `plpgsql`; direct source is
limited to 1 MiB.

`change.context focus:"<symbol URI or rel path>" max_items:20` returns a
bounded pre-change view: graph neighborhood and resolution coverage, active
notes, applicable rules, existing worktree changes and canonical suggested
checks. The specialized MCP entry is `code_moniker_context`.

`rules.applicable focus:"..."` explains whether a compiled rule is
applicable, ignored or only potential for the selected symbol/file scope.

`symbol.graph focus:"<symbol URI or rel path>"` returns the ego-centric
neighborhood of a unit: the focus defines a boundary on the identity tree,
and resolved references partition into internal edges, callers (outside-in)
and callees (inside-out), aggregated per neighbor with relation kinds and
call counts. References without an in-workspace target are decomposed in
`unlinked` (`external`, `manifest_blocked`, `unresolved` with a by-reason
ventilation) so external-by-design links never read as resolution gaps. This
feeds the IDE Graph Explorer and the `code_moniker_graph` MCP tool.
`direction:incoming|outgoing|both`, repeatable `relation:`, `min_count:` and
`include_internal:` apply the same bounded relational filters in the DSL and
MCP surface. Coverage reports total neighbors before filters, matching
neighbors after `relation`/`min_count`, and rows returned after direction or
internal-edge selection, so a filtered zero never reads as an absent relation.
`limit:` and its natural `max_items:` alias both accept `1..500` (default 40);
supplying both is rejected as an ambiguous pair of competing budgets.

`symbol.usages` keeps exact-symbol semantics by default. With
`include_descendants:true`, a symbol owner such as a type includes navigable
member targets, removes relations internal to that owner boundary, deduplicates
reference facts, and labels the result as a descendant roll-up. Pagination
preserves that scope.
Incoming usages also follow the `type` declarations that use the target, up to
four levels: a function taking `Rooms` counts as a usage of `House` when
`type Rooms = House[]`. These usages are part of the total. The header gives the
direct and indirect counts, and each indirect row names its type in `via`.

`identity.children prefix:"<identity prefix>"` returns one level of the
identity tree - the purely symbolic navigation surface, no filesystem. Each
child segment carries its kind/name (`package:acme`, `module:pairing`,
`fn:pair_file(...)`), aggregate def counts, and the full `SymbolDto` when the
segment itself is a navigable definition. An empty prefix lists the roots
(`srcset:*`, `lang:*`); full moniker URIs are accepted and normalized.
Its bounded result accepts `limit:` or `max_items:` in `1..500` (default 80),
with the same conflict rule when both aliases are supplied.

`identity.graph prefix:"<identity prefix>" path:"<glob>" min_count:<N>`
projects that level as a graph:
nodes are the prefix's children, edges are resolved references rolled up to
the pair of child segments they connect (kinds + counts), and boundary
crossings aggregate into `ports_in`/`ports_out` at the scope's own depth.
References from inside the scope without an in-workspace target are
decomposed in `unlinked` (external / manifest_blocked / unresolved by
reason). This feeds the scoped exploration canvas of the IDE Graph Explorer.
The optional path selection is applied before identity aggregation, so source
and test files sharing the same logical package can be inspected separately.
Edges and ports below `min_count` remain represented in pre-filter coverage.
Nodes, matching edges, incoming ports and outgoing ports form one deterministic
generation-aware paginated row sequence controlled by `limit` and `cursor`.
The text rendering states the scope once, names nodes and edge endpoints
relative to it, groups edges by source and ports by parent, and merges the
relation kinds of a port group. The JSON rendering keeps every full identity and
the kinds of each port.

`metrics.coupling from:"<identity prefix>" to:"<identity prefix>"`
measures directed coupling between two declared identity scopes. Both prefixes
include all descendant symbols; using the same prefix for `from` and `to`
measures coupling inside that scope. `relation:` is repeatable and limits the
measurement to selected reference kinds; without it, every resolved reference
kind participates. The result reports reference occurrences, distinct
source-target connections, participating source and target symbols, and counts
by relation kind. When `from` and `to` are different, it also groups
occurrences by target moniker so a boundary review can distinguish repeated
use of an existing public symbol from use of a different symbol on the target
surface. Same-scope measurements deliberately omit this drill-down. References
whose source and target roll up to the same navigable symbol are reported
separately and excluded from coupling so local implementation activity does
not inflate a package metric. Coverage includes all considered outgoing
references from the source scope, their resolved subset, and the existing
external/candidate/dynamic/unresolved classification.
The verb is available through the CLI `query` command and the generic
`code_moniker_query` MCP tool; it is the dynamic contract that declarative
project metric entries can reuse without a second graph evaluator.

Adding `export:true` records the result in the process's OpenTelemetry meter.
This is deliberately a second opt-in: `[telemetry].enabled` (or its environment
override) must also have enabled the process exporter. The response exposes
`export_requested` and `export_recorded`; the latter means that the active OTel
SDK accepted the measurements, not that a remote collector acknowledged
delivery. Without `export:true`, the query only returns its result and emits no
analysis metric. `snapshot:` supplies the comparison label (for example
`branch_start` or `current`). Every exported series also carries the current Git
branch, commit, and dirty state discovered from the selected workspace; the
same metadata is returned by the query so a measurement is never detached from
the source state that produced it.

## Discovery

A registry directory under `$TMPDIR/code-moniker-daemons/` holds one `<hash>.json`
per workspace identity (roots/project/cache; refresh policy does not create a
second daemon). Each entry records process-discovery data only: `endpoint`
(`127.0.0.1:port`), `token`, `pid`, heartbeat, and roots. Index lifecycle is
owned exclusively by `workspace.status`, not duplicated in the registry.
Entries are written atomically; on exit the daemon removes only its own entry.

Connect-or-start clients purge dead-PID entries, require an exact workspace
identity, and validate the daemon handshake roots as soon as the endpoint is
serving. The bounded startup wait covers process registration and transport
only; it is independent of index duration. A serving endpoint answers
`workspace.status` during the initial build. A fresh live claim whose endpoint
or handshake is unusable is reported instead of being unlinked and replaced by
a competing process.

A live PID with an unavailable endpoint keeps a fresh registry claim and is
reported as an error; clients never unlink it and start a competitor. The
daemon refreshes a registry heartbeat every two seconds and exits if its own
`(pid, token)` claim disappears. A claim with no heartbeat (legacy) or one
older than 15 seconds is expired when its endpoint is unreachable, which also
covers stale JSON whose PID has since been reused by an unrelated process.
Heartbeat replacement and ownership-checked removal share an inter-process
file lock, so a heartbeat cannot recreate a claim concurrently being removed.

The desktop application records the exact `(pid, registry token)` claim it
created. Only that owner shuts the daemon down; PID equality alone is never
treated as ownership. A killed owner closes the inherited
supervision channel, so its daemon exits without relying on PID polling or PID
identity. `--supervisor-pid` remains the compatibility fallback.

Index-creating commands refuse a filesystem root as their workspace. This
prevents a misresolved MCP `cwd` or relative `.` argument from indexing the
whole machine; pass the canonical absolute project directory instead. Identity
resolution remains available to `daemon status` and `daemon stop`, so an old
root daemon can still be diagnosed and removed safely.

### Limitation: one daemon per Git project root

A daemon cannot be started on the user's home directory, nor on a directory
that groups several Git repositories without being a project root itself. This
prevents a daemon launched from a parent folder from indexing every project
under it. `daemon start` exits with code 2; `query` and the other clients that
start a daemon report the same error before launching a process. The error shows
the configuration to write for the repositories found.

- Start the daemon on the repository: `code-moniker daemon start <repository>`.
- To work on independent projects, start one daemon per repository. They run
  side by side, and `code-moniker daemon list` shows their endpoints.
- To index several projects together, for example a Java library and the
  applications that use it, declare them. One index then links references
  across the projects. Either pass every root:

  ```sh
  code-moniker daemon start library application
  code-moniker query -r library -r application 'workspace.status'
  ```

  or put a `.code-moniker.toml` in their parent directory and start there:

  ```toml
  [[workspace.source_group]]
  roots = ["library", "application"]
  ```

  Searches, usages and `graph.path` then cross the projects. The source group
  sets which projects can be linked; it does not exclude the other directories
  of the parent from the index. List those in `.gitignore` or `.ignore`, or
  pass explicit roots to index only the projects you name. See
  [Source groups](source-groups.md).
- A repository with submodules is accepted from its own root, and each
  submodule is also a valid root.
- A directory counts as a project root when it contains `.git`,
  `.code-moniker.toml`, or a manifest such as `Cargo.toml`, `package.json`,
  `pyproject.toml`, `go.mod` or `pom.xml`.

`check`, `extract` and the stdio MCP server do not start a daemon, so this
limitation does not apply to them.

`daemon status` distinguishes process availability from the typed workspace
phase (`loading`, `ready`, `refreshing`, or `failed`), a live PID with an
unreachable endpoint (`stale registry`), and a dead PID (whose registry entry is
removed). `daemon list` reports process-discovery entries and also purges dead
PIDs. A status for a ready workspace reports its current indexed `generation` and any
concurrent daemon rooted at an ancestor or child directory, such as `/trust`
and `/trust/apps/trust`. The endpoint printed by `daemon list` is the canonical
selector accepted by `query --daemon`.

## Live refresh

`--live-refresh` sets how the daemon reacts to file changes detected by the
platform-native watcher (`notify::RecommendedWatcher`) or its polling fallback:

- `on-demand` (default): mark the workspace stale; re-extract lazily on the next
  query.
- `auto`: apply the refresh immediately in the background.

Either way the daemon broadcasts a `WorkspaceEventDto` to subscribed clients.

## Security

The daemon listens on loopback only. A per-daemon `token` is generated and stored
in the registry entry; clients read it from the registry. Token enforcement on the
WS handshake is the remaining hardening step (the token is plumbed end-to-end but
not yet validated server-side).
