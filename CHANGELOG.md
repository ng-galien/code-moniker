# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

The runtime workspace crates share a single version and are published to
crates.io in dependency order by the release workflow.
Breaking changes are allowed in minor releases as long as the project is
in `0.y.z`.

## [Unreleased]

### Added

- `graph.cycles` lists dependency cycles between files or symbols, with the line
  of every link, without declaring a `workspace.cycle` rule.

- `graph.path` accepts a relative file path for `from` and `to`. The file stands
  for every symbol it defines.

### Changed

- `identity.graph` text states its scope once, names rows relative to it and
  groups edges by source and ports by parent. A port group shows the union of
  its relation kinds. JSON is unchanged. `code_moniker_query` returns this text
  by default; `compact:false` returns the typed fields.
- `query.describe` without a verb lists each query on one line with its fields.
  With a verb, it gives the types, bounds and defaults of that query. JSON is
  unchanged, and `code_moniker_query` returns this text by default.
- `symbol.usages` says how many of its usages reach the target through another
  type, and names that type on each of those rows. JSON gains `indirect`.

### Fixed

- TypeScript generic uses of an imported type, such as `Option<string>`, link to
  its definition, as plain uses already did. Audits report fewer unresolved
  references, and rules can see links they missed.

### Performance

- Rule checks, identity graphs, resolution audits and cycle searches are faster
  with unchanged results; `docs/perf.md` gives the measurements. The binary
  fingerprint reported by `workspace.status` now starts with `fnv1a64x8:`.

## [0.15.0] - 2026-12-26

### Breaking changes

- TypeScript `namespace` blocks are now definitions of kind `namespace`, and
  their members are nested under them: `module:a/function:f()` becomes
  `module:a/namespace:A.B/function:f()`. Repeated `interface` declarations in
  one scope get distinct monikers (`Foo`, `Foo~2`). Rules and stored monikers
  that name these symbols need updating.
- TypeScript visibility is `public` only for declarations that are exported
  themselves. Definitions nested in an exported function are now `module`.
- Daemons run one per Git project root. Starting one on a directory that groups
  several Git repositories, without its own `.git`, project manifest or
  `.code-moniker.toml`, is now refused, as is the user's home directory. This
  covers `code-moniker daemon start` and every client that starts a daemon,
  such as `query`. The error names the repositories found and the command to
  run. Repositories with submodules are accepted from their own root.
  Indexing several projects together still works when it is declared, by
  passing every root or with `[[workspace.source_group]]`.
- The VS Code extension and its release workflow are removed from the
  repository. The unpublished `packages/desktop` application replaces it.

### Added

- Astro files (`.astro`) are a supported language with their own `astro.*`
  rule sections. Extraction covers the component module and its TypeScript
  frontmatter, with positions in the original file. Local imports join the
  TypeScript linkage ecosystem, and static tags that name an imported
  component reference that component. A component's module moniker keeps
  its `.astro` suffix, so it stays distinct from a TypeScript file with the
  same basename.
- The syntax tree read exposes the Astro template and its frontmatter as
  separate trees, and the Node.js client maps `.astro` paths to the `astro`
  language.
- CSS (`.css`) and HTML (`.html`, `.htm`) are indexed as structural formats:
  at-rules, rules and properties; elements and attributes. `.webmanifest`
  files are read as JSON.
- Optional built-in rule presets, off by default: `modern-web` (security,
  accessibility, forms, CSS, JavaScript, performance, with HTTP server, PWA
  and dark mode switches) and `functional` (strict functional TypeScript).
  Enable them with `presets` or `[preset.<name>]` in `.code-moniker.toml`, or
  `--preset` on `check`, `rules show` and `rules eval`. `rules presets` lists
  them.
- `[[workspace.cycle]]` rules detect dependency cycles between modules or
  symbols and report a shortest witness.
- `[[lang.where]]` applies one rule to several languages. AST rules can also
  test `operator`, `field`, `ancestors` and `children`.
- The daemon answers `graph.snapshot`, the whole resolved graph in one bounded
  response, and `rules.presets`. `rules.list` and `rules.check` accept
  `presets` and `default_rules`. The Node.js client exposes these queries.
- TypeScript and JavaScript definitions carry signatures with binding
  keywords, parameters and declared types.

### Changed

- The embedded default rules warn about empty CSS rules and repeated HTML
  attributes, and check Astro frontmatter function names. Existing scans that
  contain these files can report new findings.
- The daemon and its clients accept responses up to 512 MiB.

### Fixed

- TypeScript 5 `export type *` and trailing commas in JSON with comments no
  longer leave the file with a parse error.

### Release scope

- The seven Rust crates and five npm packages share version `0.15.0`. The
  daemon protocol remains at 24. The desktop application and City Map are
  private packages and are not published.
- Template expression semantics, namespace member tags, script bodies, CSS
  and Astro rendering are outside the Astro extraction model.

## [0.14.1] - 2026-11-22

### Fixed

- PostgreSQL extraction separates column attributes from constraints and
  preserves the content of literals in constraint signatures.

## [0.14.0] - 2026-11-22

### Added

- TypeScript and JavaScript dependency rules detect static module specifiers
  in dynamic imports, import types, CommonJS `require`, and recognized Node.js
  `createRequire` loaders. Scope information distinguishes real module
  loaders from shadowed bindings.
- C linkage resolves project headers under `include/` and connects visible
  prototypes to a unique compatible body with header provenance. Competing
  bodies and macros retain their existing resolution rules.

### Fixed

- `check` discovers project rules relative to the scan target, including
  when run from a parent directory. A missing explicit `--rules` file
  produces a warning.
- Moniker rule patterns support segment wildcards and backtick-quoted names
  such as scoped npm packages with a slash.
- TypeScript and JavaScript extraction recognizes assigned arrow functions
  and nested callbacks. Query parsing preserves escaped multiline syntax
  source, and MCP syntax tree reads in JSON honor the requested node limit.

### Performance

- C linkage shares include visibility across files and uses indexed candidate
  lookups. Workspace refresh and graph queries avoid unnecessary copies and
  temporary sets.

### Release scope

- The seven Rust crates and five npm packages share version `0.14.0`.
  The daemon protocol remains at 24. The VS Code extension follows its own
  release schedule.

## [0.13.0] - 2026-09-25

### Added

- PostgreSQL `COMMENT ON COLUMN` statements now attach a stable database
  annotation to the target column, so schema consumers can carry explicit
  rename metadata through catalog projections.
- Semantic `diff-impact` results expose symbol signatures and the old/new
  source identities of changed references, including compact forms.
- PostgreSQL extraction handles `ALTER TABLE ... ADD COLUMN`, exact-overload
  `DROP FUNCTION`/`DROP PROCEDURE`, and replacement of an existing callable
  in the same source file.

### Changed

- PostgreSQL `CHECK` constraint signatures now retain their normalized
  expression instead of collapsing every check to the same signature.
- Column nullability, defaults and generated expressions have stable
  column-scoped constraint identities; expression changes affect signatures.
- PostgreSQL type aliases are normalized for comparison with catalog types;
  unqualified custom types are qualified with the declaring schema.
- Daemon protocol advances to 24 for the extended `diff-impact` response.
  CLI and Node clients must use a matching daemon protocol. Separately
  distributed extension integrations must update their client before
  connecting to a protocol-24 daemon.

### Release scope

- This release covers the seven Rust crates, CLI/MCP binaries, Node client
  and four native npm runtimes. City Map remains private and unpublished;
  the VS Code extension is released separately.

## [0.12.0] - 2026-09-12

### Added

- **Markdown, JSON, and YAML are first-class indexed formats.** Their
  extractors publish stable nested identities for headings, code blocks, link
  definitions, object keys, documents, and sequence items across CLI, MCP,
  daemon, rules, and Node client surfaces.
- **PostgreSQL indexes are available to workspace rules.** Ordered index and
  foreign-key columns, semantic table ownership, and a reusable structural
  evaluator support index-prefix checks across split and reordered statements,
  with ambiguous or missing owners reported as inconclusive.
- **The urban-plan exploration is reproducible.** The isolated React Three
  Fiber prototype captures a real index, builds a renderer-independent scene,
  and exposes live controls for hierarchy, metrics, scale, coupling, and level
  of detail.

### Changed

- Document-format property coverage now runs independently for Markdown, JSON,
  and YAML so native-parser failures identify the responsible grammar.
- Daemon and Node rule calls accept inline TOML fragments for structural
  workspace checks.

### Fixed

- Markdown parsing no longer crashes on Linux x86_64 when a digit is followed
  by a Unicode code point above `U+00FF`; extracted names and byte positions
  still refer to the original source.

## [0.11.0] - 2026-09-09

### Added

- **AST rule domains** let project rules inspect syntax nodes alongside symbols,
  with an executable tutorial available through `code-moniker rules learn ast`.
- **Offline documentation** is bundled in the CLI. `code-moniker docs` lists
  the guides; `docs cli/query.md` and `docs cli/mcp.md` explain indexed queries
  and agent tools without requiring a checkout, network, or daemon.
- CLI help routes users to bundled guides and live capability discovery;
  documentation contract tests cover navigation, packaged content, and builds
  with MCP disabled.

### Changed

- AST evaluation avoids duplicate report evaluation and unnecessary per-node
  text allocation, with additional positioned language coverage.
- CLI argument types are consistently reexported, and moniker predicates have
  a shared owner independent of the extraction runtime.
- Project agent guidance clarifies task continuity, validation scope, and
  explicit Git/MCP architecture boundaries.

## [0.10.1] - 2026-09-02

### Changed

- **Live refresh now derives its watch plan from project-local ignore rules.**
  Linux, Windows, and polling register one backend against non-ignored
  directories only; macOS keeps one native FSEvents root stream. `.gitignore`
  and `.ignore` are interpreted only below each opened project root, with the
  deepest project rule taking precedence.

### Fixed

- **Multi-project daemons no longer recursively watch ignored build trees.**
  Watcher replacement avoids overlapping backends, native watch-limit failures
  fall back to five-second polling, and runtime failures cannot create an
  endless rescan loop or disappear from daemon status.
- **Linked worktrees and directory topology changes retain live coverage.** Git
  refs resolve through private and common metadata directories, while directory
  create, remove, and rename events rebuild the bounded watch plan.

## [0.10.0] - 2026-09-01

This release makes language-specific policy and progressive, executable
documentation first-class product contracts. The VS Code extension keeps its
separate version and release channel and is not published by the `v0.10.0` tag.

### Added

- **TypeScript-family policies are independently addressable.** TypeScript,
  TSX, JavaScript, and JSX keep distinct moniker languages and rule namespaces
  while sharing one parser, resolution, and workspace-linkage ecosystem.
- **PostgreSQL procedural bodies are parsed with public injection metadata.**
  SQL extraction recognizes PL/pgSQL functions, procedures, and `DO` bodies,
  including `LANGUAGE` clauses whose identifier or string literal appears
  before or after the body.
- **Learn is a progressive executable knowledge base.** `rules learn` renders
  Markdown indexes and focused topics for rules, languages, frameworks,
  architecture, quality, and workspace analysis. Forty catalog scenarios,
  thirteen focused Learn documents, aliases, JSON metadata, ordering, Cargo
  packaging, and recursive VS Code navigation share the same source material.
- **Major stacks have focused rule recipes.** The catalog now separates TS,
  TSX, JS, JSX, React client and server boundaries, Node stacks, Java, Spring
  layering, persistence, transactions, testing, C, SQL, and PL/pgSQL guidance.

### Changed

- **Java qualified-type analysis distinguishes legitimate nested types.**
  Fully qualified source references, explicit imports, dependency targets, and
  nested type paths are classified more precisely, with documented conservative
  fallbacks for unresolved workspace targets.
- **The packaged Code Moniker skill routes through live Learn topics.** Its
  smaller onboarding, development, guard, and review postures use the CLI
  knowledge base instead of carrying a parallel copy of language and rules
  documentation.

### Fixed

- **The Node toolchain no longer resolves the vulnerable js-yaml release.**
  The transitive dependency is updated to a patched version for
  `GHSA-5p4m-2wfm-xmqj`.

## [0.9.2] - 2026-08-27

### Added

- **Git runtime dependencies are bounded and observable.** Code Moniker now
  reports the selected Git executable, version, capabilities, and typed failure
  state without delaying workspace readiness. Git subprocesses use explicit
  deadlines, bounded output, and platform-specific process-tree cleanup, with
  Linux and Windows CI coverage for missing, incompatible, malformed, slow,
  hanging, and path-with-spaces runtimes.

### Fixed

- **Agent hook preflight preserves the canonical project context.** Hook
  installation now loads `.code-moniker.toml` with its project root, so a
  canonical `rules.taxonomy` is accepted while taxonomy declarations in
  external `--rules` files remain rejected. A red-first installation regression
  covers the complete preflight and hook-writing path.

## [0.9.1] - 2026-08-26

### Fixed

- **Every MCP tool honors one selected output representation.** Text remains
  the default and renders the budgeted Markdown template into `content`.
  `format: "json"` ignores the text budget, selects the full projection, and
  returns only `structuredContent`; syntax reads expose `SyntaxTreeResult`
  directly so machine consumers no longer parse presentation text.
- **Packaged agent skills install every canonical asset.** The embedded skill
  inventory now includes fragment guidance, rejects unresolved local Markdown
  references, and stays aligned with the canonical and packaged skill trees.
- **Project views accept canonical taxonomy configuration.** Rule evidence for
  `workspace/views/<id>` now propagates the daemon's resolved configuration
  root before loading `.code-moniker.toml`, so canonical taxonomies are not
  mistaken for external rules files in single-root or multi-root sessions.

## [0.9.0] - 2026-08-26

This release makes agent-facing architectural discovery a first-class rendering
contract. The VS Code extension keeps its separate version and release channel
and is not published by the `v0.9.0` tag.

### Fixed

- **Daemon readiness cannot be held hostage by live watcher startup.** The
  initial filesystem generation is published as `ready` before recursive
  watching starts, watcher startup runs without holding the workspace mutex,
  and watcher activation marks an explicit rescan boundary without invalidating
  cursors merely because registration completed. The next freshness-enforcing
  read reconciles every mutation from the registration gap.
  Watcher failures and panics transition to the typed `failed` lifecycle rather
  than leaving the workspace indefinitely in `loading`.
- **Live watching avoids blocking native registration.** Daemon processes use
  notify's polling backend consistently across operating
  systems. Registration fails closed when any configured root cannot be watched.
- **Windows runtime CI indexes a realistic non-empty corpus.** Both the owned
  executable and installed npm-tarball smokes index 512 files under paths with
  spaces, non-ASCII characters, and deep directories, then prove a post-ready
  mutation, generation advance, warm restart, clean stop and registry cleanup.

### Added

- **Shared agent presentation pipeline.** CLI and MCP text documents render
  typed DTOs through MiniJinja templates with a CommonMark hierarchy,
  contextual escaping, executable continuations, and reusable compact
  monikers.
- **Executable presentation architecture.** Project rules classify the shared,
  MCP-scoped, and CLI-scoped presentation components and enforce the renderer,
  output boundary, Markdown validation, and daemon independence.

### Changed

- **Volume profiles shape facts before rendering.** `small`, `medium`, and
  `full` bound pages, traversal, evidence, and optional detail without counting
  or truncating rendered characters; generated continuations preserve the
  active profile.
- **Architectural discovery is readable by default.** Rule, symbol, graph,
  usage, note, diff, query, source, syntax-tree, and project-view output now use
  consistent document titles, sections, metadata, and rationales.

## [0.8.0] - 2026-08-24

This release turns project rules into queryable architectural memory for agents
and maintainers. The VS Code extension keeps its separate version and release
channel and is not published by the `v0.8.0` tag.

### Added

- **Project rule taxonomy and corpus mapping.** Canonical project rules can
  declare closed pattern and component vocabularies, including scoped
  components such as `index@workspace`. Static analysis classifies rule IDs,
  maps aliases, reports migration diagnostics, and produces pattern-by-component
  summaries without requiring a running daemon.
- **Focused rule discovery.** `rules show` supports pattern, component, origin,
  exact-rule and paginated detail filters in text or JSON, while preserving raw
  aliases, expanded expressions, rationales and rule provenance.
- **Agent guidance for architectural testimony.** The packaged Code Moniker
  skill explains how to write rules as durable project decisions and how later
  agents can use the corpus, indexed evidence and optional Git history to regain
  project-specific context.

### Changed

- **Views validate their rule references against the project corpus.** Unknown
  or ambiguous references fail configuration loading, while execution profiles
  can select a narrower active rule set without invalidating the static project
  map.
- **Explicit-file checks load only required language context.** Rust-only and
  other non-TypeScript file checks no longer inspect TypeScript configuration;
  mixed file selections load the union of their language requirements.

### Fixed

- **Windows supervisor tests compile against the runtime owner.** The
  process-handle test uses the crate-visible Windows runtime helper, and
  platform-specific imports no longer produce a Windows warning.

## [0.7.1] - 2026-08-18

This patch release improves memory-backed source ingestion for reusable clients
such as PostgreSQL Workbench. The VS Code extension keeps its separate version
and release channel and is not published by the `v0.7.1` tag.

### Changed

- **Memory SourceSet refresh is delta-based and parallel.** Replacements retain
  an exact URI/language/content delta, extract only added or modified documents
  through the shared deterministic Rayon pipeline, publish one aggregate
  linkage result, and expose generation-scoped refresh counters.
- **Memory SourceSet rollback remains atomic.** Failed publication restores the
  complete resource cache checkpoint while identical replacement preserves its
  generation.

## [0.7.0] - 2026-08-16

This release publishes the seven Rust workspace crates, the CLI, daemon and MCP
surfaces, and the reusable Node.js client with its four native packages. The VS
Code extension keeps its separate version and release channel and is not
published by the `v0.7.0` tag.

### Added

- **Remote Git diff-impact analysis.** The Node.js client can compare two Git
  revisions without a checkout or resident index. It fetches changed blobs into
  isolated virtual source sets, asks protocol 17 for structural file, symbol,
  reference, test-artifact, and residual-hunk evidence, and returns canonical
  deterministic JSON plus a compact text projection. Binary or unsupported
  files remain visible with an explicit omission reason.
- **Typed syntax helpers for Node.js consumers.** `client.syntax.tree()` reads an
  indexed source and `client.syntax.parse()` analyzes direct source text while
  preserving the daemon's truncation and embedded-language metadata.

### Changed

- **Syntax-tree budgets belong to the caller.** Explicit `maxDepth` and
  `maxNodes` values are forwarded without fixed server-side ceilings, so clients
  can inspect realistic deep trees such as PostgreSQL queries. Omitted values
  still use the interactive defaults of depth 6 and 100 nodes, and a zero node
  budget remains invalid.

## [0.6.1] - 2026-08-08

### Fixed

- **MCP stays enabled without making agent sessions fragile.** Agent installation
  still configures Code Moniker MCP by default, while Codex receives a
  non-required entry and other clients receive no Codex-specific fatal-startup
  flag. A transient startup or handshake failure therefore does not prevent the
  owning session from opening.
- **Daemon registry claims are published atomically.** Concurrent daemon starts
  can no longer expose an empty or partially written registry entry; exactly one
  complete owner is published on Unix and Windows.

## [0.6.0] - 2026-08-07

First stable cross-platform release of the CLI, autonomous workspace daemon,
MCP server, agent integration, and reusable Node.js client. One release tag now
publishes the Rust crates, five-platform GitHub binaries, and platform-specific
npm packages from the same source revision.

### Added

- **Five-platform CLI distribution.** cargo-dist builds Apple Silicon and Intel
  macOS, Windows MSVC x64, Linux GNU x64, and static Linux musl x64 archives
  with MCP support, checksums, attestations, a shell installer, and bundled
  third-party notices.
- **Autonomous Node.js distribution.** `@code-moniker/client` provides typed ESM
  and CommonJS entry points plus an opt-in Node daemon runtime. Four exact-version
  optional native packages provide the matching CLI for macOS, Linux, and
  Windows without requiring Rust or a separate PATH installation.
- **Workspace architecture and rule queries.** Typed graph coverage, bounded
  paths, owner-level usage roll-ups, indexed workspace checks, in-memory source
  sets, and compact MCP follow-ups expose trustworthy scope and pagination
  information to reusable clients and agents.
- **Architecture review workflow for agents.** The bundled skill separates
  indexed facts, architectural interpretation, and optional heuristics while
  documenting graph coverage, scoped identity maps, and exact-versus-descendant
  usage analysis.

### Changed

- **Daemon protocol 16.** Rust, Node.js, MCP, and VS Code clients share the same
  generated protocol contract and reject incompatible resident daemons. Typed
  workspace status covers loading, ready, refreshing, and failed states with
  build timings while preserving the last published snapshot during refresh.
- **Resolution accuracy.** Rust module anchors, façade aliases, TypeScript
  barrels, runtime import declarations, missing bindings, identity graph scope,
  and source-set linkage now produce explicit coverage instead of silent or
  misleading empty results.
- **Installed agent skills distinguish updates from drift.** `agent status`
  reports a newer embedded managed skill as `outdated` and reserves `stale` for
  local content drift.
- **Terminal UI removed.** The release focuses on the CLI, daemon, MCP, agent,
  reusable Node.js client, and VS Code surfaces.

### Fixed

- **Portable daemon lifecycle.** Windows now has real process supervision, PID
  liveness, registry locking, path normalization, and packaged-client smoke
  coverage; Unix lifecycle and registry failures remain explicit and observable.
- **Concurrent daemon reads remain usable during refresh.** Stateless parsing
  bypasses the workspace lock, stale-ok queries use the last immutable snapshot,
  and exclusive operations queue instead of returning false loading states.
- **Agent and MCP surfaces fail loudly and replay safely.** Compact follow-ups
  retain filters and generation-aware cursors, partial query results preserve
  inline errors, and zero-result diagnostics provide routing guidance.
- **Source-group configuration has one structural owner.** Only the canonical
  project `.code-moniker.toml` may define workspace source groups.
- **PL/pgSQL extraction.** Quoted identifiers and routine bodies are parsed by
  the maintained grammar embedded directly in `code-moniker-core`.

## [0.5.0] - 2026-07-25

### Added

- **Semantic diff (`code-moniker diff`)** — git changes reported as
  symbol-level facts instead of line hunks: added/removed symbols,
  modified bodies (whitespace-insensitive, own-name-masked
  fingerprints), signature changes, renames and file/container moves
  paired with certain confidence only, retargeted imports and call
  sites, per-file dispositions and hunk coverage with residual
  (unattributed) spans. Scopes: `HEAD..worktree` (default),
  `--base <REV>`, `<A>..<B>` and merge-base `<A>...<B>`; text and
  versioned JSON (`code-moniker.diff/1`) outputs. The live snapshot
  overlay carries the same facts (`ChangeOverlay.semantic`), served by
  the daemon query `change.review` and the MCP tool
  `code_moniker_diff`. Fixed in passing: git rename rows previously
  lost their base blob and reported moved files as fully added. The
  business exploitation (importance filtering, review auto-accept) is
  specified as a rules-engine evolution in
  `evolutions/rules-on-change.md`.

## [0.4.0] - 2026-07-14

Indexing-core overhaul: the incremental refresh is now proportional to
the change, file creations index without a rescan, and read-model
queries stop scanning the workspace. Measured on this repository:
single-file refresh 11.8 ms -> 1.4 ms, file creation or removal
visible in ~0.2 s end-to-end (was 3.4 s), usages query 176 us -> 16 us,
`symbols` listing 6.3 ms -> 0.15 ms, estimated snapshot memory -17%.

### Added

- **Incremental file creation and removal** — created source files
  (including editor atomic-save renames) extend the catalog and index
  in place via new `SourceCatalogPort::extend_catalog` /
  `CodeIndexPort::refresh_catalog_paths` port methods; removed files
  retire their slot to an empty tombstone shard and recreations reuse
  it. The create+remove benchmark drops from 93 ms to 1.4 ms.
- **camelCase-aware search** — query terms split on case boundaries, so
  `BindingStore` matches `binding_store`-style symbols and vice versa.
- **Linkage read index** — `LinkageSnapshot.read_index` exposes
  incoming-references-per-target and resolved-target-per-reference maps
  (Arc-shared, equality-neutral) that back O(result) usages queries.
- **Criterion benchmark suite** (`crates/workspace/benches`) over a
  deterministic synthetic workspace, plus an incremental-vs-full
  equivalence oracle and view golden contracts in the test suite.

### Changed (breaking)

- `SymbolId`, `ReferenceId` and `SourceId` are compact `Copy` structs
  (`at(...)`, `parse(...)`, accessors, `Display`) instead of `String`
  newtypes; `SourceId` strings no longer embed the relative path.
- `CodeIndex.symbols` / `CodeIndex.references` are slot-aligned
  `RecordTable<T>` shard tables instead of flat `Vec<T>`.
- `WorkspaceRegistry` / `WorkspacePorts` are no longer generic; ports
  are boxed trait objects and `LocalWorkspaceRegistry` stays as alias.
- `SymbolRecord::new` / `ReferenceRecord::new` / `SourceUnit` builders
  take typed ids; `SymbolRecord.identity` is `Arc<str>`.
- The `*Fields`/`LinkageSnapshotReport` twin constructor structs are
  gone; records are built with struct literals.

### Fixed

- Ghost resolved edges after removing a reference whose positional id
  aliased a surviving neighbour.
- The incremental refresh honours the on-disk graph cache (`cache_dir`).
- Auto live-refresh: created files were silently dropped when watcher
  paths and daemon roots differed in symlink form (macOS `/var` vs
  `/private/var`); a failed live apply now retries instead of leaving
  the workspace stale; duplicate daemons on one root are rejected and
  dead registry entries purged; client discovery falls back to
  root-based lookup.


### Added

- **`code-moniker ui`** — adds a read-only terminal architecture explorer
  with navigator/search, snippets, refs, checks, Git change mode,
  panel snapshots, clipboard support, and live source/Git refresh.
- **`code-moniker extract --format text`** — extract now defaults to a
  moniker-only text output (`txt` alias supported). `--format tsv`
  remains available for metadata columns. Compact monikers use a concise
  form such as `java:app.user/UserService.class:UserService`, text output
  colorizes automatically on TTYs, `-c` forces color, and
  `--moniker-format uri` restores full `code+moniker://` URIs.
- **`code-moniker extract --name <regex>`** — filters defs by their
  last moniker segment name, and refs by target name, before rendering.
  This keeps `--format tree` usable for queries such as Java interfaces
  ending with `Resolver`.
- **`code-moniker stats`** — reports extraction-only metrics for a file
  or directory: supported file counts by language, def/ref totals,
  shape and kind distributions, plus scan/extract/total wall-clock
  timings in milliseconds. Formats: `tsv`, `json`, and colored `tree`.
- **Multi-source inspection** — `code-moniker stats` and
  `code-moniker ui` now accept several source roots in one command
  (for example `code-moniker stats service-a service-b`). Each root is
  labelled and prefixed in the session graph so same-path files from
  different repositories remain distinguishable.
- **`code-moniker manifest` / Cargo** — Cargo workspace manifests now
  expose `workspace_member` rows, workspace dependency rows, and
  path-backed dependency metadata in JSON output, giving ESAC-style
  consumers enough structure to reconstruct workspace modules and path
  edges.
- **`code-moniker harness codex`** — installs a project-local Codex
  `PostToolUse` live architecture harness from a named profile, writing
  `.codex/hooks.json`, a direct `code-moniker check` hook script, and
  a small hook-overhead report template.
- **`code-moniker check --format codex-hook`** — emits Codex
  `PostToolUse` `decision: "block"` JSON for architecture violations,
  carrying the failing rule id and diagnostic instead of a generic hook
  exit-code failure. The Codex harness now uses this format directly.
- **`code-moniker harness claude`** — installs the same live
  architecture harness under project-local `.claude/` files only, with
  Claude Code's `exit 2` mapping for `PostToolUse` repair feedback.
- **`code-moniker-core` (rs extractor)** — Rust test declarations now
  emit `test` defs with stable monikers, source positions, framework
  metadata (`rust-test` / `proptest`), display names, disabled state
  from `#[ignore]`, and inline module hierarchy for ESAC-style test
  taxonomy consumers.
- **`code-moniker-core` fixture contracts** — extractor fixtures now
  carry adjacent `.expect.toml` contracts and inline `cm:` markers for
  expected defs/refs across C#, Go, Java, Python, Rust, SQL, and
  TypeScript. Missing contracts and unknown expectation fields now fail
  the fixture test suite.

### Changed

- **MSRV** — minimum supported Rust version is now 1.86, matching the
  `ratatui 0.30` requirement used by the new terminal UI.
- **CLI color handling** — `extract --format text`, `extract --format
  tree`, and `stats --format tree` now share one `--color` decision:
  explicit `always` / `never` wins, while `auto` honors terminal
  environment variables.
- **Release versioning** — `main` now tracks the next planned Cargo
  release version (`0.3.0`) instead of retaining the already-tagged
  version. Crates inherit `version.workspace = true`, the internal
  `code-moniker-core` dependency is bumped once in workspace
  dependencies, `code-moniker-pg` is marked `publish = false`, and
  release CI verifies crates.io packages share the tag version.
- **`code-moniker extract --format tree`** — tree output now collapses
  linear filesystem and namespace branches inline, so paths such as
  `src/main/java` and package chains such as `org.apache.bookkeeper`
  render as one IDE-style branch instead of one row per segment.
- **`code-moniker ui`** — the explorer moved to a compact
  contract-driven shell: collapsible navigator, in-place filters,
  stable component markers, themed panels, semantic refs/impact views,
  reactive app/workspace stores, async background tasks, phased startup,
  and live source/Git refresh.
- **`code-moniker workspace store`** — UI graph access now goes through
  `workspace::WorkspaceStore` read models over a `WorkspaceSnapshot`
  with Git, coverage, plan, search, change, snippet, and refs views.
- **`code-moniker-core`** — `CodeGraph` internal lookup and moniker
  caches now use thread-safe locks instead of `RefCell`, allowing
  session indexes to be moved through the UI task runtime.
- **`code-moniker-core`** — each language extractor now exposes a
  semantic definition-kind contract (`KindSpec`) with shape, display
  label, and ordering metadata. The UI consumes this contract for
  navigability, kind ordering, and color grouping instead of hard-coding
  language-specific kind lists.
- **`code-moniker-core` (rs extractor)** — free function calls now
  resolve against their enclosing Rust module, including explicit nested
  module paths such as `tests::mk_under()` and repeated
  `super::super::...` paths. This resolves local test factories/helpers
  without masking genuinely unresolved project calls.
- **`code-moniker-core` (rs extractor)** — common Rust iterator-chain
  methods on call receivers and built-in macros now carry `external`
  confidence and `external_pkg:std` targets, reducing noisy unresolved
  ESAC gaps while leaving identifier-receiver project calls actionable.

### Fixed

- **`code-moniker ui`** — fixes navigator compaction/sorting, modal
  filter and back behavior, compact panel monikers, source snippet
  rendering, Rust function navigation, change-mode caching, and
  multi-source usage navigation.
- **`code-moniker-core` (rs extractor)** — Rust `const` and `static`
  items now emit defs matching the language kind contract.
- **`code-moniker-core` (java extractor)** — Java record components now
  emit private field defs, public accessor method defs, and `uses_type`
  refs for their component types. Explicit record accessors are not
  duplicated.
- **`code-moniker-core` (java extractor)** — `this`/`super` method calls
  no longer resolve to a same-name Java overload when the argument arity
  does not match.
- **Cache correctness** — graph cache entries are invalidated for this
  release so Java record component fields/accessors are not hidden by
  stale graphs from older extractor semantics.
- **Cache correctness** — cache keys now include the extraction context
  (`--project` and TS path aliases), so changing context cannot reuse a
  graph extracted with stale monikers.
- **Multi-source TS aliases** — TypeScript path aliases are rebased into
  their labelled source root, keeping `@/*` imports connected to the
  correct service when inspecting several roots together.

## [0.2.0] — 2026-05-13

### Added

- **`code-moniker check`** — `--report` appends per-rule observability
  counts in text and JSON output. Implication rules include
  `antecedent_matches` and warn when the left-hand side never matched
  the scanned graph, making scan-root-relative architecture aliases
  easier to diagnose.
- **CLI** — `extract --project <NAME>` sets the project component of
  the anchor moniker (default `.`); composes with `--scheme`. Cache
  keyed on the anchor hash, so different projects coexist on disk
  without collision.
- **`code-moniker-core` tests** — snapshot + conformance harness
  (`crates/core/tests/extractor_{snapshots,conformance}.rs`, insta-driven)
  over real-code fixtures in `crates/core/tests/fixtures/<lang>/`. The
  full def/ref graph (every attr, every confidence) is the
  anti-regression surface. Replaces the bulk of inline micro-tests.
- **`code-moniker-core`** — `CanonicalWalker` collapses adjacent
  same-kind comment nodes into a single `comment` def spanning the
  block; `lines = N` now reflects the block, not 1 per line.
- **CLI rule pack** — `rust.comment.comment-max-lines` caps `///` /
  `//` blocks at 4 lines; module-level `//!` and `SAFETY:` narratives
  exempt.
- **`code-moniker check`** — `// code-moniker: ignore[<id>]` now also
  suppresses violations on the comment def carrying the directive.
- **CLI** — `code-moniker manifest <PATH>` extracts declared deps from
  `Cargo.toml`, `package.json`, `pom.xml`, `pyproject.toml`, `go.mod`,
  `*.csproj` (auto-detected, or walk a directory). Emits one row per
  dep with `package_moniker` byte-identical to extractor `external_pkg:`
  heads, so consumers `@>`-join. Formats: tsv (default), json, tree.
- **`code-moniker-core`** — `lang::build_manifest` unifies the six
  per-lang manifest parsers behind a `Manifest` enum + filename
  dispatcher; preserves per-lang splitting (TS scopes, Go slashes,
  C# dots). Each `lang::*::build` exposes `package_moniker(project,
  import_root)`.
- **PG** — `package_moniker moniker` column on `extract_cargo`,
  `extract_package_json`, `extract_pom_xml`, `extract_pyproject`,
  `extract_go_mod`, `extract_csproj`. Signature now
  `(anchor moniker, content text)`.
- **CLI** — subcommand-first surface: `extract`, `check`, `langs
  [TAG]`, `shapes`. Every operation is an explicit verb.
- **CLI** — `extract --shape <SHAPE>` (`namespace`, `type`,
  `callable`, `value`, `annotation`, `ref`); repeatable or
  comma-separated; ANDs with `--kind`. `--kind` / `--shape` also
  accept comma-separated lists.
- **CLI** — `extract --format tree` renders a moniker-segment outline
  with refs nested under their source def. `--color auto|always|never`
  honors `NO_COLOR` / `CLICOLOR` / `TERM=dumb`; `--charset utf8|ascii`.
  Default filter drops `local`/`param`/`comment` and hides refs; any
  `--kind` re-enables full output. Behind the `pretty` cargo feature
  (default on).
- **`code-moniker-core`** — `Shape::Ref` variant, `Shape::ALL`,
  `Shape::for_kind`, `Shape: FromStr`.

### Changed

- **`code-moniker-core` (sql/rs/cs strategies)** — internal perf/clean
  pass: SQL `Strategy.callable_table` borrowed (no clone per
  plpgsql re-parse); Rust `receiver_hint` returns `&[u8]` (was `Vec<u8>`,
  matches other langs); C# `clr_system_path` returns `Option<&'static
  [&'static str]>` (no per-call alloc).
- **`code-moniker-core` (test helpers)** — `assert_conformance` /
  `assert_local_refs_closed` exposed `pub` for integration tests, marked
  `#[doc(hidden)]`.
- **CLI** — `--format tree` no longer truncates signatures (was a
  32-char ellipsis).
- **CLI library** — `ExtractArgs` / `CheckArgs` rename `file` →
  `path` (the arg accepts directories too).
- **Scripts** — cleanup pass.
- **Docs** — refresh across `docs/cli/*`, `README.md`,
  `CONTRIBUTING.md`, `docs/perf.md`. Agent-harness guide ships
  end-to-end recipes for six scenarios. `~600-line file cap` relaxed
  to a preference.

### Removed

- **`code-moniker-core` tests** — 128 shape-probe micro-tests across
  the seven per-lang `mod tests` blocks (629 → 501 lib tests).
  Subsumed by the new snapshot + conformance fixtures. Kept tests
  target error paths, Presets, `deep=true`, syntax absent from
  fixtures, tree-sitter gotchas, and documented regressions.
- **CLI** — root-level `code-moniker <PATH>` form. Use
  `code-moniker extract <PATH>`; filters moved under the verb.

### Fixed

- **`code-moniker-core` (rs extractor)** — `pub`/`pub(crate)` now emit
  `visibility = public/module`; methods inside `impl Trait for T` inherit
  public via the trait. `impl X for Enum` no longer shadows with a phantom
  `struct:Enum`. `write!()`/`format!()` target `macro:` (was `fn:`).
  `Self {...}` / `Self::new()` resolve to the impl type. `method_call`
  populates `receiver_hint` (self / call / member / identifier text).
- **`code-moniker-core` (ts/python/java extractors)** — `import_targets`
  map routes `uses_type` / `method_call` / `calls` / `instantiates`
  through imported symbols: `z.object()` →
  `external_pkg:zod/path:z/method:object`, `Protocol` →
  `external_pkg:typing/function:Protocol`, `List<T>` →
  `external_pkg:java/path:util/path:List`. (TS) `helper()` and `new
  Widget()` on a `import { … } from "./y"` name now target
  `module:y/function:helper` / `module:y/class:Widget` (was the local
  module); bare re-export `export { X };` after such an import emits
  a `reexports` ref to the import target.
- **`code-moniker-core` (java extractor)** — `java.lang.*` classes
  (`String`, `Exception`, `RuntimeException`, …) resolve implicitly to
  `external_pkg:java/path:lang/path:X`. Primitives skipped from refs.
- **`code-moniker-core` (cs extractor)** — well-known CLR types
  (`Task`, `IAsyncEnumerable`, `ConcurrentDictionary`, `Exception`, …)
  resolve to `external_pkg:System/path:.../path:X` even without an
  explicit `using`.
- **`code-moniker-core` (go extractor)** — `var ErrFoo = …` emits
  visibility (capitalized → public). Built-in primitives
  (`string`/`int`/`error`/…) skipped from `uses_type`.
- **`code-moniker-core` (sql extractor)** — same-file qualified calls
  (`app.make_id(...)`) resolve to the defined `function:make_id(p:text)`
  signature; `callable_table` propagates into `walk_plpgsql_body` so
  plpgsql bodies see outer-file definitions.
- **`code-moniker check`** — `target_lines_for` dropped the directive's
  line range when the next def had no position; now falls back to the
  directive's own lines.
- **pgTAP** — `00_smoke.sql` aligned to `pcm_version() = '0.2.0'`.
- **`code-moniker-core` (sql extractor)** — PL/pgSQL body re-parse
  leaked phantom `comment` defs with synthetic-buffer byte offsets onto
  the outer file; the inner `SELECT <expr>` walker now skips comments.
- **`code-moniker-core` (rs extractor)** — `use std::io::{self, Read,
  Write};` emitted N duplicate `imports_module → std::io` refs; dedup
  the parent-module ref per `use`. Per-leaf `imports_symbol` unaffected.
- **`code-moniker-core` (rs extractor)** — free-fn `calls` and self
  `method_call` to same-file callees now emit `confidence = resolved`
  (was `unresolved`); converges with Go / Python / C#.
- **`code-moniker-core` (ts extractor)** — same-file free-fn `calls`
  now emit `confidence = resolved` (was `name_match`). Covers three
  paths: top-level `function`, top-level `const X = anyExpr` (indexed
  with kind `const`), and nested `function` declarations (hoisted into
  the enclosing scope, matching JS semantics).
- **`code-moniker-core` (ts extractor)** — `reads`, `calls`,
  `uses_type`, and `instantiates` to a binding captured from an outer
  frame target the defining frame's def (e.g. `outer({x})/param:x`,
  `outer()/type:Local`, `outer()/class:Local`), not a synthetic
  segment appended to the inner frame's scope or to the module root.
  Scope frames now carry the exact def moniker per binding; type
  aliases, interfaces, enums, and classes declared inside a callable
  register in the same scope.
- **Docs** — `docs/cli/check.md` path encoding table: Go and C# use
  `package:<segment>/module:<stem>` (not `dir:`); SQL nests
  `schema:<name>` under `module:` (was reversed).
- **Docs** — `docs/cli/extract.md`: `--format json` is no longer
  equated to `code_graph_to_spec(graph)` — it's a distinct `{uri,
  lang, matches: {defs, refs}}` shape. Ref JSON example lists
  `binding`. Synopsis lists `--color` and `--charset`.
- **CI** — release workflow split for the workspace: publishes
  `code-moniker-core` then `code-moniker` in order, verifies git tag
  against the core crate. `code-moniker-pg` excluded from auto-publish.

## [0.1.0] — 2026-05-13

Initial public release of the three crates: `code-moniker-core` (pure
Rust foundation), `code-moniker` (standalone CLI + linter), and
`code-moniker-pg` (PostgreSQL extension via pgrx).
