<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
    <img src="docs/logo-light.svg" alt="code-moniker" width="300">
  </picture>
</p>

# code-moniker

[![CI](https://github.com/ng-galien/code-moniker/actions/workflows/ci.yml/badge.svg)](https://github.com/ng-galien/code-moniker/actions/workflows/ci.yml)
[![crates.io](https://img.shields.io/crates/v/code-moniker.svg?label=code-moniker)](https://crates.io/crates/code-moniker)
[![crates.io](https://img.shields.io/crates/v/code-moniker-core.svg?label=code-moniker-core)](https://crates.io/crates/code-moniker-core)
[![License: MIT or Apache 2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue)](#license)
[![Rust](https://img.shields.io/badge/rust-1.86%2B-orange)](https://www.rust-lang.org)

`code-moniker` extracts a symbol graph from source code.

It turns source files into stable symbol identities for inspecting code and
enforcing architecture rules in hooks or CI.

Supported languages: TypeScript / JavaScript / TSX / JSX, Astro, CSS, HTML, Rust, Java,
Python, Go, C, C#, SQL, PL/pgSQL, Markdown, JSON and YAML.

Read the bundled guides offline with `code-moniker docs`,
`code-moniker docs cli/query.md`, or `code-moniker docs cli/mcp.md`.
The product exposes its own learning surfaces. Start rule and architecture work
with the progressive embedded Markdown from `code-moniker rules learn`; its JSON
form exposes the complete topic inventory to tools and agents. Start indexed
integration work with `code-moniker query 'query.describe'`, which reports the
live Query DSL verbs, fields, defaults and constraints from the same registry
that validates requests. The [documentation map](docs/README.md) connects those
discovery surfaces to task guides and exact references.

Extractor maturity is uneven by design. `code-moniker` is a fast symbol graph
extractor, not a replacement for each language compiler or type checker.

| Language | Maturity | Honest limit |
| -------- | -------- | ------------ |
| TypeScript | Good | No TypeScript compiler type-checking. |
| TSX | Good | Shares TypeScript linkage but has independent `tsx.*` rules. |
| JavaScript | Good | Shares the TypeScript analysis pipeline but has independent `js.*` rules. |
| JSX | Good | Shares the JSX analysis pipeline but has independent `jsx.*` rules. |
| Astro | Focused | Extracts the component module and TypeScript frontmatter, and links static tags that name imported components. |
| Java | Good | No `javac` semantic model. |
| Rust | Good | No macro expansion or rustc name resolution. |
| C# | Usable | No Roslyn semantic model. |
| Python | Usable | Dynamic runtime behaviour is best-effort. |
| Go | Usable | No `go/types` semantic pass. |
| SQL / PLpgSQL | Focused | Narrow dialect and no catalog-aware planner semantics. |
| Markdown / JSON / YAML | Structural | Sections, keys and sequence items; no execution, alias expansion or cross-file link resolution. |
| CSS / HTML | Structural | Stylesheet at-rules, rules and properties; HTML elements and attributes; no selector matching, cascade resolution or embedded script/style cross-file linkage. |
| C | Usable | No compiler preprocessing or full type analysis. |

Astro files have their own `astro.*` rules. The module moniker retains the
`.astro` suffix, so a component and a TypeScript file with the same basename
stay distinct. The syntax tree exposes the template and its TypeScript
frontmatter separately, with source coordinates in the original file.
Component tag references cover plain imported names. Template expression
semantics, namespace member tags, script bodies, CSS and Astro rendering are
outside the extraction model.

For a prototype in a `.c` file, workspace queries can associate a call with a
unique external definition in the same indexed source root when their
primitive types and plain pointer declarators match. The prototype remains
searchable. Workspace linkage can also follow a prototype in a shared header,
including matching pointers to named struct tags, when the implementation
includes that header. Literal angle includes can resolve to an exact indexed
header under the project's `include/` directory after configured search roots.
Conditional declarations, unsupported types and competing bodies can leave the
call attached to the prototype. Confirm build-specific results with the
program's actual preprocessor, compiler and linker settings.

## At a glance

```mermaid
flowchart LR
  subgraph Input["Inputs"]
    S["Source code<br/>TS, Rust, Java, Python,<br/>Go, C, C#, SQL"]
    M["Build manifests<br/>Cargo.toml, package.json,<br/>pom.xml, pyproject.toml,<br/>go.mod, csproj"]
  end

  subgraph Model["Extraction model"]
    E["Language extractors"]
    G["Code graph<br/>defs, refs, monikers,<br/>positions, attributes"]
    D["Dependency rows<br/>package monikers"]
  end

  subgraph Tools["Tools"]
    C["CLI & services<br/>extract, check, rules,<br/>manifest, mcp/daemon"]
    V["VS Code extension<br/>rules, catalog, symbols,<br/>daemon-backed checks"]
  end

  subgraph Uses["Uses"]
    I["Inspection<br/>tree, json, tsv"]
    R["Architecture rules<br/>agent hooks and CI"]
    N["Interactive navigation<br/>MCP, daemon query"]
  end

  S --> E --> G
  M --> D
  G --> C
  D --> C
  C --> V
  C --> I
  C --> R
  C --> N
  V --> R
  V --> N

  classDef input fill:#eef6ff,stroke:#2f6f9f,color:#0b253a
  classDef model fill:#f1f8f4,stroke:#3a7d4f,color:#0f2a18
  classDef tool fill:#fff6e5,stroke:#9a6b12,color:#332100
  classDef use fill:#f7f1ff,stroke:#6f4aa1,color:#211232
  class S,M input
  class E,G,D model
  class C,V tool
  class I,R,N use
```

First useful commands:

```sh
code-moniker extract src/order.ts --format tree
code-moniker rules show .
code-moniker stats .
code-moniker check src/ --report
code-moniker manifest .
```

## What it is for

Use `code-moniker` when text search is too weak because the question is
about symbols and relationships:

- Which definitions live under `src/domain/`?
- Does domain code import infrastructure code?
- Which classes implement a port?
- Which refs point at a symbol family, even when the final segment kind
  differs across import and definition sites?
- Can this rule run after every edit, before commit, or in CI?

## Agent journal

The [Code Moniker agent journal](https://ng-galien.github.io/categories/code-moniker/)
collects what agents understood, encountered, and learned while working on the
project.

## Agentic development

### Challenge

Agentic development needs a stable contract between the repository and
the model. In practice, that contract is usually carried as prose:
`AGENTS.md`, prompt reminders, review comments, architecture notes, or
grep snippets. The agent must read it, keep it in context, and spend
extra turns validating boundaries that the repository could enforce
directly.

That approach breaks down in predictable ways: prompts can be missed,
grep only matches text, and review passes surface violations after the
diff already exists. In modular monorepos, agents may widen their write
scope while trying to be useful. In code bodies, they may leave narrative
comments about micro-decisions, temporary reasoning, or AI-generated
provenance, turning the code itself into noisy context for future
sessions.

### Executable contract

`code-moniker check` encodes that contract as rules over symbols, refs,
paths, and comments. Run it after writes, before commit, or in CI, and a
failure becomes a concrete repair target before the agent treats the task
as done.

| Agent overhead | Executable guardrail |
| -------------- | -------------------- |
| Long prompt rules | keep repository invariants in `.code-moniker.toml` |
| Grep-based sanity checks | evaluate symbol and reference relationships |
| Review agents for known rules | fail fast in the edit hook |
| Repeated inspect-then-fix turns | return concrete violations after each write |
| Unbounded monorepo edits | enforce write scope by module, package, or owner boundary |
| Architecture drift | block forbidden refs, imports, and layer crossings |
| Ownership ambiguity | require symbols to live under the expected path |
| Agent prose in code | reject low-value comments, temporary reasoning traces, or `AI generated` text |

This removes whole sanity-check flows: review agents, grep probes,
repeated prompt instructions, and inspect-then-fix turns. Tokens go to
the actual change instead of revalidating invariants the repository
already knows. The same contract applies to humans, agents, hooks, and
CI.

See [Agent integration and hooks](docs/cli/agent.md) for Codex, Claude Code,
and Gemini CLI hooks.

## How extraction works

The unit of identity is a `moniker`: a URI-like path made of typed
segments. Each segment says what the name means, not only where text was
found.

For this file:

```ts
// src/domain/order.ts
export class OrderEntity {
  total() {
    return computeTotal();
  }
}

function computeTotal() {
  return 42;
}
```

`extract` emits definitions such as:

```text
code+moniker://./lang:ts/dir:src/dir:domain/module:order/class:OrderEntity
code+moniker://./lang:ts/dir:src/dir:domain/module:order/function:computeTotal()
```

It also emits refs between those definitions. The call inside
`OrderEntity.total()` points at the `function:computeTotal()` moniker,
so rules and queries can reason over relationships instead of strings.

Common ref kinds include calls, imports, inheritance, implemented
interfaces, type usage, annotations, and language-specific edges. In
project scans, file paths are anchored relative to the scanned root:
`code-moniker extract src/` sees `src/domain/order.ts` as
`dir:domain/module:order`.

## Install

Code Moniker 0.6 supports macOS, Linux x64, and Windows x64. Release binaries
include the workspace daemon and MCP server; no Rust toolchain or local
compilation is required.

Install the latest release directly on macOS or Linux:

```sh
curl --proto '=https' --tlsv1.2 -LsSf \
  https://github.com/ng-galien/code-moniker/releases/latest/download/code-moniker-installer.sh | sh
```

The installer selects the current platform, verifies the release archive
checksum, and installs `code-moniker` under Cargo's binary directory
(`$CARGO_HOME/bin`, normally `~/.cargo/bin`).

Rust users can install the same official prebuilt release with
[`cargo-binstall`](https://github.com/cargo-bins/cargo-binstall):

```sh
cargo binstall code-moniker
```

On Windows, `cargo binstall` selects the official MSVC archive. Node.js
consumers can instead install `@code-moniker/client`; its Node entry point
receives and launches the matching optional native package automatically.

Every binary includes the embedded agent skill. On macOS and Linux, install the
physical agent integration for a client:

```sh
code-moniker agent install --client codex
code-moniker agent doctor --client codex
```

Building from source remains available when a custom feature set is required:

```sh
cargo install code-moniker --features mcp
```

The same `agent install` command detects MCP support and installs both the
version-matched skill and the project-owned stdio MCP.

Hooks remain an explicit project policy and select no check profile by
default:

```sh
code-moniker agent install --client codex --components hooks
```

The integration has an explicit lifecycle:

```sh
code-moniker agent status --client codex
code-moniker agent doctor --client codex
code-moniker agent update --client codex
code-moniker agent uninstall --client codex
```

`agent install --components hooks` records the generated hook for later
diagnosis, update, and safe removal. See
[Agent integration, hooks, and CI](docs/cli/agent.md) for the component
matrix and exact ownership behavior.

Or install the latest `main` with MCP support:

```sh
cargo install --git https://github.com/ng-galien/code-moniker code-moniker --features mcp
```

From a local checkout:

```sh
cargo install --path crates/cli --features mcp
```

### Features

- `pretty` (default) — colored output.
- `mcp` (default) — the `mcp` server and agent MCP installation.
- `telemetry` (default) — opt-in telemetry configuration and export.

Official prebuilt releases and default source builds include MCP. Use
`--no-default-features` for a source build with the core CLI, embedded skill
installer, and hooks.

```sh
cargo install code-moniker --no-default-features
```

## VS Code extension (beta)

The repository also ships a beta VS Code extension for day-to-day rule work:
workspace rule files, daemon-backed symbols, check diagnostics, and bundled
`.cm.md` learning scenarios are available from the **Code Moniker** activity
bar. The extension evolves independently from the CLI; use the platform-specific
VSIX that embeds a compatible `code-moniker` binary. Its beta releases use
separate `extension-v<version>` GitHub tags; the CLI `v<version>` releases only
contain the standalone binary archives. The current beta is available for
macOS and Linux; a Windows VSIX is not yet published.

For source development, build the CLI, package the extension, and install the
generated `.vsix`:

```sh
cargo install --path crates/cli --features mcp
npm --prefix packages/client ci
cd vscode-extension
npm ci
npm run package
code --install-extension code-moniker-0.5.0.vsix
```

See [VS Code extension](docs/vscode-extension.md) for requirements, settings,
source installation, and development workflow.

## First CLI run

Inspect a file:

```sh
code-moniker extract src/order.ts --format tree
```

Inspect a directory:

```sh
code-moniker extract src/
```

Filter by kind or shape:

```sh
code-moniker extract src/ --shape callable
code-moniker extract src/ --kind class,interface
```

Run the linter:

```sh
code-moniker check src/
```

Exit codes:

| Code | Meaning |
| ---- | ------- |
| `0`  | no violations |
| `1`  | at least one violation |
| `2`  | usage or configuration error |

## Configure rules

`code-moniker check` loads embedded defaults first. If a
`.code-moniker.toml` file exists, it is merged on top. Command-line
overlays can add or replace rules for one run without changing the repo:

```sh
code-moniker check src/ --rules-inline '
default_rules = false

[[ts.function.where]]
id      = "no-helper"
expr    = "name != '\''helper'\''"
message = "Pick a function name that describes the behavior."
'
```

The merge order is embedded defaults, optional built-in presets
(`presets = ["modern-web"]` or `--preset <NAME>`, see
`code-moniker rules presets`), project rules, discovered fragments, then each
`--rules-inline` overlay in command-line order. `--default-rules on|off`
still wins over `default_rules` in files or inline TOML.

```toml
[[refs.where]]
id      = "domain-no-infra"
expr    = "source ~ '**/dir:domain/**' => NOT target ~ '**/dir:infrastructure/**'"
message = "Domain code must not depend on infrastructure."

[[ts.class.where]]
id      = "no-god-class"
expr    = "count(method) <= 20 AND all(method, lines <= 60)"
message = "Class `{name}` exceeds the class budget."

[[ts.interface.where]]
id   = "repository-lives-in-domain"
expr = "name =~ Repository$ => moniker ~ '**/dir:domain/**'"
```

Rules evaluate symbols and refs, not source text. The path pattern must
match the moniker encoding produced by the extractor. Check one file when
in doubt:

```sh
code-moniker extract src/order.ts --format json
```

## Documentation

Start with the page that matches the task:

| Task | Page |
| ---- | ---- |
| Inspect symbols from the CLI | [Extract](docs/cli/extract.md) |
| Explore the indexed graph with an agent | [MCP agent tools](docs/cli/mcp.md) |
| Measure extraction coverage and scan time | [Stats](docs/cli/stats.md) |
| List manifest dependencies | [Manifest](docs/cli/manifest.md) |
| Lint a repository with rules | [Check](docs/cli/check.md) |
| Write rule expressions | [Rule DSL](docs/cli/check-dsl.md) |
| Use the VS Code workbench extension | [VS Code extension](docs/vscode-extension.md) |
| Wire checks into agent hooks or CI | [Agent integration and hooks](docs/cli/agent.md) |
| Query a published workspace index | [Indexed Query DSL](docs/cli/query.md) |
| Run or query resident workspaces | [Daemon](docs/daemon.md) |
| Export daemon traces through OpenTelemetry | [Observability](docs/observability.md) |
| Understand moniker URI syntax | [Moniker URI](docs/design/moniker-uri.md) |
| Build or contribute | [Contributing](CONTRIBUTING.md) |

Full index: [docs/](docs/README.md).

## Performance

The CLI is designed for hooks and CI. Project scans are parallel; per-file
checks are bounded enough for edit hooks. Measurements and reproduction
commands are in [Performance](docs/perf.md).

## License

Dual-licensed under [MIT](LICENSE-MIT) or [Apache 2.0](LICENSE-APACHE),
at your option. Contributions are accepted under the same terms.
