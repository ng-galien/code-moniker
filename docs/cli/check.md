# `code-moniker check`

`check` evaluates a TOML rule pack against the symbol graph of one file or
one directory.

```sh
code-moniker check <PATH> [--file <PATH>]... [--rules <PATH>] [--rules-inline <TOML>]... [--preset <NAME>]... [--default-rules on|off] [--format text|json|codex-hook] [--profile <NAME>] [--report] [--max-violations <N>]
code-moniker rules init [ROOT] [--rules <PATH>]
code-moniker rules disable [ROOT] [--rules <PATH>]
code-moniker rules enable [ROOT] [--rules <PATH>]
code-moniker rules show [ROOT] [--rules <PATH>] [--rules-inline <TOML>]... [--preset <NAME>]... [--profile <NAME>] [--default-rules on|off] [--pattern <PATTERN>]... [--component <COMPONENT>]... [--origin <ORIGIN>]... [--rule <ID>] [--details [--by-language] [--limit <N>] [--offset <N>]] [--format text|json]
code-moniker rules presets [NAME] [--format text|json]
code-moniker rules learn [TOPIC] [--format text|json]
code-moniker rules eval [--rules <PATH>] [--preset <NAME>]... --lang <TAG> [--profile <NAME>] [--default-rules on|off] [--format text|json] [FILE]
code-moniker agent install --client <codex|claude|gemini> [ROOT] --components hooks [--profile <NAME>] [--check-scope <PATH>] [--max-violations <N>]
```

Use it for local architecture checks, pre-commit hooks, CI jobs, or
per-file edit hooks. Use [`extract`](extract.md) when you only want to
inspect the graph.

Use `code-moniker agent install --client <client> --components hooks` to
generate project-local hooks that run `code-moniker check` after local write
tools and record them in the managed agent integration. No rules profile is
selected unless `--profile` is passed explicitly. By default, hooks check `.`
with the root `.code-moniker.toml`; use `--profile` and `--check-scope` for a
narrower edit-time rule set.

See [Agent integration, hooks, and CI](agent.md) for the complete installation
lifecycle.

## Rule taxonomy and corpus map

A project can declare the closed vocabulary used by its architectural rule ids
in the canonical root `.code-moniker.toml`:

```toml
[rules.taxonomy]
patterns = ["ownership", "dependency", "call-flow", "hygiene"]
components = ["workspace", "daemon", "query", "check", "code", "mcp", "index@workspace"]

[[refs.where]]
id = "dependency-query-use-contract-only"
expr = "$query_source => NOT $workspace_target"
```

Patterns and components are semantic anchors in a natural rule id. A classified
id contains exactly one declared pattern and at least one declared component,
at any positions and without requiring adjacent components. Patterns use
lowercase kebab-case. Components use either lowercase kebab-case or one explicit
`component@scope` pair. For example, `index@workspace` names the Workspace Index
as one atomic component: direct filters and metrics do not also count it as the
independent `index` or `workspace` components. A future parent roll-up would be
a separate, explicit operation.

A term such as `dependency-injection` or `roaring-bitmap` can span several id
words. The most specific nested term wins at one occurrence, so
`dependency-injection` does not also count as `dependency`, and `source-index`
does not also count as `index`. For example,
`mcp-runtime-ownership-is-on-server` is classified with pattern `ownership` and
component `mcp`. The taxonomy is structural project vocabulary: fragments and
inline overlays inherit it but cannot redefine it. Standalone external
`--rules` files cannot declare or inherit the project taxonomy and therefore
cannot use scoped `@` components.

The static corpus also analyzes alias names directly referenced by each raw rule
expression, before alias expansion. Taxonomy terms are normalized from
kebab-case to snake_case for this comparison, while a scoped component uses
`_at_`: `roaring-bitmap` matches `$roaring_bitmap_index` and `index@workspace`
matches `$index_at_workspace_target`. The taxonomy rejects terms that would
normalize to the same alias anchor. Matching uses complete name segments: `mcp`
matches `$mcp_server`, but not `$xmcp_server`. Fragment-local aliases are
reported under their declared name while their namespaced effective name
remains available in JSON.

The report separates id classification from alias alignment and migration
suggestions. It uses these stable diagnostic codes:

- `missing-pattern-anchor`, `ambiguous-pattern-anchors` and
  `missing-component-anchor` describe structural id conformance;
- `rule-uses-no-alias`, `alias-has-no-taxonomy-anchor`,
  `alias-anchor-missing-from-rule-id` and
  `rule-component-not-represented-by-used-alias` identify alignment work;
- `inline-project-selector-candidate` highlights raw moniker, URI or path
  selectors, including source/target path matches, that may deserve a named
  alias. Alias references, string literals and generic field predicates such as
  `source.kind` are excluded.

Alias-alignment and selector diagnostics have `needs_review` level. They never
make the rule configuration invalid and do not prevent rule execution. The
reported migration actions state what should be reviewed or extracted, but do
not generate a replacement id or rewrite the corpus. Text output presents them
as advisory `review hints`: reaching zero is not a conformance target.

`rules show` reports a compact summary of the effective corpus after defaults,
root configuration, fragments, inline overrides and profile filtering. Counts
are deduplicated by effective rule declaration rather than by compiled language
projection. Pattern/component counts, unused terms and the cross-tab include
only conforming `classified` rules. Terms merely detected in historical ids are
reported separately as migration candidates. Summary id samples are bounded;
their `*_truncated` counters state how many ids were omitted. The compact
`diagnostics` map reports affected rule and occurrence counts for every stable
code, plus bounded examples. Detailed pages include aliases, the anchors found
in each name, diagnostics and migration actions.

Filter or inspect the static corpus without starting a daemon:

```sh
code-moniker rules show . --pattern ownership
code-moniker rules show . --component query --component daemon
code-moniker rules show . --origin fragment
code-moniker rules show . --rule dependency-query-use-contract-only --format json
code-moniker rules show . --details --limit 50 --offset 0
code-moniker rules show . --details --by-language --limit 20
```

Repeated component filters are AND-combined. Pattern filters accept any of the
selected patterns. `--rule` accepts either the declared id or the full compiled
id such as `refs.dependency-query-use-contract-only` and includes its detail.
`--details` returns a bounded page of distinct rules (50 by default, 200
maximum); `--by-language` explicitly adds the compiled projections for that
page. Static classification is configuration evidence; it does not claim that
a selector evaluated symbols or that a zone has indexed coverage. Loading also
rejects unknown or ambiguous rule references from view `rules` and
`forbid_rules` lists.

## Mental model

`check` builds the same symbol graph as `extract`, loads the rule config,
and evaluates each rule on its declared root. Local roots inspect one def,
one ref, or one direct child collection. Workspace roots inspect the complete
symbol inventory, linked references, or bounded paths across the current
index generation. By default, the rule config is the embedded defaults merged
with your TOML overlay; `--default-rules off` makes the TOML file the complete
config. Without `--rules`, `check` looks for the nearest `.code-moniker.toml`
starting at the target directory (or the target file's parent), stopping at
the first Git root. The config's own root governs taxonomy and fragments.
The target still governs the scan and its moniker anchors.

A relative `--rules` path is resolved from the working directory. It replaces
automatic rule-file selection. If the exact file is missing, `check` warns on
stderr and continues with the other rule sources.

A `where` expression is an assertion. When it evaluates to `false`,
`check` emits a violation. Most architecture rules should therefore use
implication: `A => B` means "when A is true, B must also be true". Without
the implication, a rule that starts with `A AND ...` will also fail every
symbol where `A` is false.

## Run

Check one file:

```sh
code-moniker check src/order.ts
```

Check a project:

```sh
code-moniker check src/
```

Check only files touched by an edit hook, while keeping project-mode
moniker anchors and rule behavior:

```sh
code-moniker check . --file src/order.ts --file src/invoice.ts
```

`--file` is a directory-scan filter, not a replacement for `<PATH>`.
This is the mode generated agent hooks use after Codex, Claude Code, or Gemini
write tools. The command loads rules exactly like a normal project
check on `<PATH>`, including profile handling and project/source-set
heuristics, but it only extracts and evaluates supported source files named
by `--file` that still exist under the checked directory. Multiple touched
files become multiple `--file` flags. Unsupported, missing, or out-of-scope
touched files produce no output and exit `0`, matching edit-hook behavior.
Rules that use `require(...)` may lazily inspect the concrete target file
derived from the current symbol, but `--file` does not become a full
workspace scan.

For example, a hook installed with
`--check-scope src --profile architecture` runs the equivalent of:

```sh
code-moniker check --profile architecture src --file src/order.ts
```

That keeps the `src` project scope and rule behavior, while filtering the
hook invocation to `src/order.ts`.

Use a rule file other than `.code-moniker.toml`:

```sh
code-moniker check src/ --rules arch.toml
```

Run only the rules from your project file:

```sh
code-moniker check src/ --rules arch.toml --default-rules off
```

Run an ad-hoc TOML overlay without writing it to disk:

```sh
code-moniker check src/ --rules-inline '
default_rules = false

[[ts.function.where]]
id      = "no-helper"
expr    = "name != '\''helper'\''"
message = "Pick a function name that describes the behavior."
'
```

TypeScript-family files share extraction and linkage, but not language rule
sections: use `ts.*`, `tsx.*`, `js.*`, or `jsx.*` for variant-specific policy.
A `ts.*` rule therefore does not apply to JavaScript. Put genuinely shared
policy under `default.*` or a top-level `shape.*` section.

Machine-readable output:

```sh
code-moniker check src/ --format json
```

Rule observability:

```sh
code-moniker check src/ --profile architecture --report
```

`--report` appends per-rule counts. For implication rules (`A => B`), it
also prints `antecedent_matches`; `0` means the left-hand side never
matched any scanned def or ref. Linked workspace reports additionally expose
`pass`, `fail`, or `inconclusive`, resolution coverage, and bounded traversal
statistics. Path reports include the concrete witness when one exists.
When violations carry source-set identity, text output also prints a
`Violations by srcset` breakdown. This makes production/test skew visible
without a separate JSON post-processing step.

Debug a rule that does not fire in this order:

```sh
code-moniker check src/ --profile architecture --report
code-moniker extract src/domain/order.ts --format tree
code-moniker langs ts
```

Use `--report` to see whether the rule was evaluated, `extract` to verify
the real moniker/kind names, and `langs` to confirm the kinds emitted by a
language.

Limit text feedback when a repository has many violations:

```sh
code-moniker check src/ --profile architecture --max-violations 10
```

`--max-violations` keeps the summary and failed-rule counts complete, but
prints only violations from the largest failed rule group. Within that
group, entries are ordered by path and line, then the first `N` are shown.
Generated agent hooks pass `--max-violations 10` by default so edit
feedback stays small enough for an agent prompt.

Exit codes:

| Code | Meaning |
| ---- | ------- |
| `0`  | no error-severity violations; warning-severity violations may be present |
| `1`  | at least one error-severity violation, or a per-file read error during project scan |
| `2`  | usage error: bad path, invalid TOML, bad expression, unknown profile |

`--format codex-hook` is the exception: rule failures are emitted as a
Codex block payload on stdout and the process exits `0`; usage errors still
exit `2`.

In single-file mode, unsupported extensions return `0` and produce no
output. This keeps edit hooks quiet for docs, configs, and generated files.

## Workspace rules

The `workspace` TOML root reuses the existing rule engine on the full index:

| Root | Subject | Inferred plan |
| ---- | ------- | ------------- |
| `[[workspace.symbol.where]]` | one active symbol | inventory or linkage |
| `[[workspace.group.where]]` | a stable symbol bucket, including member-line distributions | inventory |
| `[[workspace.path]]` | paths between two selected symbol sets | linkage |

The author does not choose a plan. The compiler reports `t1_inventory` for
facets that can be answered from Roaring bitmap posting lists and
`t2_linkage` for linked-reference or path capabilities.

```toml
default_rules = false

[[workspace.path]]
id = "domain-must-not-reach-infrastructure"
severity = "error"
from = "uri ~ '**/dir:domain/**' AND shape = 'callable'"
to = "uri ~ '**/dir:infrastructure/**'"
expect = "no_path"
relation = ["calls", "method_call"]
max_depth = 12
max_symbols = 10000
max_edges = 50000
max_pairs = 10000
min_coverage = 99
message = "Domain reaches infrastructure through {path}."
```

`expect` accepts `reachable`, `no_path`, or `all_paths_via`. `from` and `to`
are ordinary workspace-symbol expressions and support aliases.
`all_paths_via` additionally requires `via`; it proves connectivity and then
fails with any source-to-target path that remains after the selected boundary
symbols are removed. The search is bounded by depth, explored symbols,
explored edges, and search pairs. A found path is conclusive. A missing path
only passes `no_path` when all searches completed and linkage coverage met the
threshold; incomplete connectivity or bypass searches are `inconclusive`.

Group predicates support guarded descriptive statistics directly on the hot
inventory:

```toml
[[workspace.group.where]]
id = "balanced-type-sizes-per-package"
severity = "warn"
members = "shape = 'type'"
group_by = ["lang", "segment('package')"]
expr = "count(member) >= 8 => percentile(member, lines, 90) <= 400 \
        AND gini(member, lines) <= 0.65"
message = "Uneven type sizes in {group}: {observations}"
```

The supported functions are `sum`, `max`, `min`, `avg`, `median`,
`percentile`, `stddev`, `var`, `cv`, and `gini` over `(member, lines)`.
Line spans are inclusive and come from the inventory record. Missing spans
fail the group with explicit coverage instead of silently dropping members;
sample-size implications short-circuit before the statistic. `AND` and `OR`
resolve a known decisive operand regardless of operand order; otherwise an
unavailable statistic remains fail-closed. Treat distribution thresholds as
warning-level review heuristics unless the repository has validated a hard
architectural budget.

The performance objective for this T1 plan is under 100 ms for one full
statistical rule over 250,000 selected symbols in one group and under 10 ms for
incremental rule evaluation after a one-file refresh whose affected group
contains 40 selected symbols, on reference developer hardware. The evaluator
keeps no duplicate statistical index: full cost is linear in selected members,
while incremental cost is linear in the members of affected groups. The
`workspace_rules` Criterion benchmark measures these contracts as
`workspace_statistics_target_250k/full_single_group_bitmap_fold` and
`workspace_rules_incremental/one_file_incremental_statistics`; the incremental
benchmark refreshes the snapshot outside the timed section and asserts that at
least one statistics group was actually invalidated.

A full one-shot `code-moniker check <directory>` constructs an ephemeral
linked snapshot when required. Daemon and MCP checks use the same contract.
`--file` deliberately does not run workspace rules because a touched-file
subset is not a complete inventory; the result reports that omission instead
of silently passing. Excluded files are removed from the active workspace
bitmap and cannot be subjects or intermediate path vertices.

See [`check-dsl`](check-dsl.md#workspace-roots) for group syntax, defaults,
coverage semantics, and report fields. The executable catalog demonstrates
all three workspace roots:

- [workspace-symbol.cm.md](../../samples/catalog/workspace-symbol.cm.md) for
  inventory-wide placement;
- [workspace-group.cm.md](../../samples/catalog/workspace-group.cm.md) for
  stable uniqueness buckets and guarded member-line distributions;
- [workspace-path.cm.md](../../samples/catalog/workspace-path.cm.md) for
  bounded transitive architecture paths, witnesses, safe absence, and an
  intentionally inconclusive budget.

### Why run workspace rules on a hot index

An ad-hoc rules file can be evaluated against the daemon's current
`daemon_index` generation without rebuilding or replacing that corpus. This
turns the live index into an architecture-rule workbench:

- prohibit a transitive dependency and inspect its minimal witness;
- require an entry point to reach a use case or domain policy;
- prove the absence of a path only when traversal and linkage coverage are
  complete;
- test inventory placement, uniqueness groups, and linked fan-in/fan-out
  budgets on the same generation.

Use MCP `code_moniker_rules` with `action:"run"` and `rules:"<path>"`, or
target the exact endpoint returned by `code-moniker daemon list` with
`rules.check`. The result identifies `corpus: daemon_index`, the selected
generation, and the rule verdicts. The rules file is reloaded for each
request; the indexed sources and linkage remain pinned to that generation.

## Configuration

By default, `check` starts with the embedded default rule pack. If the
rules file exists, it is merged on top. The default path is
`.code-moniker.toml`. Repeated `--rules-inline <TOML>` arguments are parsed
as ordinary rule TOML overlays and merged after the project file and any
discovered fragments, in command-line order.

Use `code-moniker rules init` to create `.code-moniker.toml` at the project
root. It detects common project manifests such as `pom.xml`, `Cargo.toml`,
`package.json`, `pyproject.toml`, `go.mod`, and `*.csproj`, then seeds a
small `[aliases]` block for path-oriented project rules.

### Embedded defaults

`default_rules` controls only the embedded default rule pack shipped in the
binary. It does not enable or disable rules written in your
`.code-moniker.toml`.

| Setting | Effect |
| ------- | ------ |
| missing / `true` | run embedded defaults, then merge project rules on top |
| `false` | run only rules from `.code-moniker.toml` |
| `--default-rules on` | force embedded defaults for this invocation |
| `--default-rules off` | force project-only rules for this invocation |

Use `--default-rules off` when the TOML file should be the complete rule
set. The embedded aliases are part of that pack and are not loaded either;
project rules must define every alias they reference. If the rules file is
missing in that mode, no rules run.

Inline overlays can also set `default_rules = false` for that invocation.
When several sources set it, the last inline overlay wins over the project
file. An explicit `--default-rules on` or `--default-rules off` still wins
over both project and inline TOML.

The same behavior can be stored in the rules file:

```toml
default_rules = false
```

`code-moniker rules disable` writes `default_rules = false`.
`code-moniker rules enable` writes `default_rules = true`.

```sh
code-moniker rules disable .
code-moniker check .
# project rules only

code-moniker rules enable .
code-moniker check .
# embedded defaults + project rules

code-moniker check . --default-rules off
# project rules only, even if the file says default_rules = true
```

An explicit command-line `--default-rules on` or `--default-rules off` wins
for that invocation. The `rules enable` / `rules disable` commands do not
touch `[profiles.*]`; they only update the top-level `default_rules` flag.

### Optional built-in presets and feature switches

The binary ships optional reference rule libraries organized into composable
**feature switches** (universal default features + conditional switches for
specific app architectures like HTTP servers, PWAs, or dark mode). Everything
stays **off by default** until opted into. List or inspect them with:

```sh
code-moniker rules presets
code-moniker rules presets modern-web
code-moniker rules presets modern-web:http-server
code-moniker rules presets modern-web:all --format json
```

Enable one or more presets and feature switches persistently in
`.code-moniker.toml` — either with compact selectors or a declarative
`[preset.<name>]` table:

```toml
# Compact selector form:
presets = ["modern-web:+http-server,+pwa"]
# Or every switch:
# presets = ["modern-web:all"]

# Or declarative feature-switch table:
[preset.modern-web]
default_features = true
enable = ["http-server", "pwa", "dark-mode"]
disable = []
```

Or ad hoc for a single command invocation (repeatable on `check`, `rules show`,
and `rules eval`):

```sh
code-moniker check src/ --preset modern-web
code-moniker check . --preset modern-web:all
code-moniker check . --preset modern-web:+http-server,-perf
code-moniker rules show . --preset modern-web:all --origin embedded_preset --details
code-moniker rules eval --lang css --preset modern-web:css --default-rules off src/index.css
```

Selector syntax:
- `<preset>` — default features (`default_enabled = true`)
- `<preset>:all` — every feature switch in the preset
- `<preset>:<feature>` — only that specific feature switch
- `<preset>:+<feature>` / `<preset>:-<feature>` — add or remove switches from defaults (comma-separated, e.g. `modern-web:+http-server,+pwa,-perf`)

Presets merge right after embedded defaults and **before** project rules,
fragments, and `--rules-inline` overlays, so a project can override any preset
rule by redefining its `id` in `.code-moniker.toml` or disable it through a
named `[profiles.<name>]`. Rules contributed by a preset carry origin
`embedded_preset` (source `preset:<name>:<feature>`).

Available built-in presets:

- `modern-web`: Modern Web Guidance guardrails across HTML, CSS, JSON/PWA,
  JS/TS/JSX/TSX, HTTP servers, and legacy browser packages:
  - Default features: `security`, `a11y`, `forms`, `css`, `js`, `perf`
  - Optional switches: `http-server`, `pwa`, `dark-mode`
- `functional`: strict functional programming guardrails across TypeScript, TSX,
  and `tsconfig*.json` (immutability, expressions, no-OOP, purity, type
  soundness, totality, ADTs, function discipline, FCIS boundaries, and
  full-DAG cycle detection):
  - Default features: `immutability`, `expressions`, `no-oop`, `purity`,
    `type-soundness`, `totality`, `adt`, `functions`, `tsconfig`, `fcis`
  - Optional switch: `ultra-strict`

### Global exclusions

Use `[exclude].uris` to keep files outside a rule pack's review surface.
In CLI project checks, excluded files are skipped before extraction and
rule evaluation. Patterns are slash-normalized URI globs matched against
the file URI and normalized filesystem path. `*` matches one path segment,
`?` matches one character inside a segment, and `**` matches across path
segments.

```toml
[exclude]
uris = [
  "**/crates/core/tests/fixtures/**",
]
```

Excluded files are not counted in `summary.files_scanned`, do not appear in
the JSON `files` array, and do not produce read errors during CLI checks. This
is intended for generated sources, vendored trees, fixtures, and other files
that should be outside a rule pack's review surface.

Use `rules show` when you need to see what `check` will actually run after
loading embedded defaults, merging the project file, applying the optional
profile, resolving aliases, and compiling expressions:

```sh
code-moniker rules show .
code-moniker rules show . --profile agent-edit
code-moniker rules show . --default-rules off --format json
```

Text output groups compiled rules by language. JSON output includes
`declared_expr`, `effective_expr`, `expanded_expr`, and optional `rationale`,
so local fragment vocabulary, the expression after merge, alias expansion, and
rule intent are visible without running a check. The existing `expr` field
remains a compatibility alias for `effective_expr`.

### Rule fragments

Large projects can split local rule policy into colocated fragments. The
root `.code-moniker.toml` stays the global entrypoint; when it exists,
`check` also discovers every `code-moniker.fragment.toml` below the same
directory and merges enabled fragments after the root file. A differently
named file passed with `--rules` is standalone and never turns its parent
directory into an implicit fragment root.
Structural `workspace.source_group` declarations are valid only in the root
`.code-moniker.toml`; fragments, standalone rules, and inline overlays reject
them because source discovery cannot consume rule-local configuration.

Each fragment must declare a stable id:

```toml
fragment = "check"
enabled = true # optional; defaults to true

[aliases]
expr_parse = "moniker ~ '**/dir:check/dir:expr/module:parse/**'"

[[refs.where]]
id      = "parse-no-eval"
expr    = "$expr_parse => NOT target ~ '**/module:eval/**'"
message = "`check::expr::parse` must stay parser-only."
```

Fragment rule ids are local in the file and must be explicit. At merge
time, the fragment id is injected into the effective rule id. The example
above becomes `refs.check.parse-no-eval`. Fragments cannot override root
rules or each other; a duplicate effective rule id is a config error.

Fragment aliases are local for readability. `$expr_parse` inside fragment
`check` is stored as the effective alias `check_expr_parse`; local aliases
can reference global aliases and other local aliases, but a fragment alias
cannot shadow an existing alias or collide with an effective alias name.
Aliases shared by more than one fragment belong in the root file. Alias
names in fragments use ASCII letters, digits, and `_`.

`enabled = false` keeps the fragment discoverable but does not merge its
rules or aliases. `rules show` lists every declared fragment and reports
`active_rules` separately from `declared_rules`, so disabled fragments and
profile-filtered rules do not disappear silently.

Use `rules learn` as the CLI knowledge base. With no topic, it renders a short
Markdown summary with four entry points: general rules, languages and
frameworks, architecture, and workspace-wide analysis. Each focused page
reveals only its immediate children. For example, `languages` reveals Java,
while `java` reveals Spring, qualified types, and Java layer boundaries. Selecting an
executable recipe prints its complete canonical scenario, including source
files and expected findings.

```sh
code-moniker rules learn
code-moniker rules learn --format json
code-moniker rules learn rules
code-moniker rules learn languages
code-moniker rules learn architecture
code-moniker rules learn workspace
code-moniker rules learn refs
code-moniker rules learn java-qualified-types
code-moniker rules learn spring
code-moniker rules learn tsx
code-moniker rules learn react
code-moniker rules learn plpgsql
code-moniker rules learn --format json
```

The general-rule topics are `basics`, `taxonomy`, `paths`, `fragments`,
`refs`, `collections`, `domains`, `metrics`, `aggregates`, `relations`,
`directives`, and `profiles`. Catalog names and documented aliases are also
valid selectors: `rules` opens the general-rule section, `workspace` opens
workspace symbol rules, `spring` opens the Spring child under Java, `fqn` opens
the Java qualified-types matrix, `tsx` opens the framework-neutral TSX page,
and `plpgsql` opens the injected-syntax child under SQL.
Unknown topics point back to the general summary instead of dumping a stale
hard-coded list.

`learn_path` metadata provides the progressive hierarchy without moving the
canonical scenario files. A topic such as `languages/java/qualified-types`
appears under Java even though its executable document remains
`samples/catalog/java-qualified-types.cm.md`.

### Evaluate a rules fragment against a snippet

Use `rules eval` to try a real `.code-moniker.toml` fragment against one sample,
without checking out a whole project. It is `check` applied to an in-memory
source: it loads the rules the same way (defaults, overlay, profiles), compiles
them for `--lang`, and evaluates them against the sample.

The `--rules` file is an ordinary rules TOML — the same syntax you write in
`.code-moniker.toml`, with `[[<lang>.<kind>.where]]` / `[[<lang>.shape.<shape>.where]]`
/ `[[refs.where]]` blocks, `[aliases]`, `[profiles]`, and per-rule `id`, `expr`,
`severity`, `message`, and `rationale`. The sample is read from `FILE`, or from
stdin when `FILE` is omitted.

```sh
echo 'fn DoThing() {}' | code-moniker rules eval --rules naming.toml --lang rs
code-moniker rules eval --rules policy.toml --lang ts --profile agent --format json sample.ts
```

- `--rules <PATH>` is the rules TOML fragment to evaluate.
- `--lang <TAG>` is the sample's language tag (`rs`, `ts`, `python`, `go`,
  `java`, `cs`, `sql`).
- `--profile <NAME>` filters the fragment's rules through a named profile.
- `--default-rules on|off` overrides whether embedded defaults are loaded first.
- `--format json` prints `{ lang, rules_file, total_rules, total_violations,
  rules, violations }`. `rules[]` are the compiled rules (id, severity, domain,
  expr, message, rationale); each violation has the same shape as `check` JSON.

A symbol *violates* a rule when its `expr` evaluates to `false` for that symbol.
The command exits non-zero only on bad input (unknown language or malformed
rules TOML); finding violations is a normal, successful result.

The embedded defaults cover conservative naming rules. Project policies
such as layer boundaries, maximum class size, or mandatory doc comments
belong in your overlay.

Minimal overlay:

```toml
[[refs.where]]
id      = "domain-no-infra"
expr    = "source ~ '**/dir:domain/**' => NOT target ~ '**/dir:infrastructure/**'"
message = "Domain code must not depend on infrastructure."
rationale = """
ADR-003: domain code is the stable core of the application.
Infrastructure changes must not force domain changes.
"""

[[ts.class.where]]
id      = "no-god-class"
expr    = "count(method) <= 20 AND all(method, lines <= 60)"
message = "Class `{name}` exceeds the class budget."

[[ts.interface.where]]
id   = "repository-lives-in-domain"
severity = "warn"
expr = "name =~ Repository$ => moniker ~ '**/dir:domain/**'"
```

Rule ids are built from the TOML path: `ts.class.no-god-class`,
`refs.domain-no-infra`, and so on.

`message` is the short diagnostic shown with a violation. `severity` is
optional and accepts `"error"` or `"warn"`; omitted rules default to
`"error"`. Warning rules are reported in text and JSON output but do not
make `check` exit `1` by themselves. `rationale` is optional rule metadata
for the architectural decision behind the rule; it is shown by `rules show`
but not by `check` violation output.

The three examples above cover the common rule shapes:

| Rule | What it checks |
| ---- | -------------- |
| `refs.domain-no-infra` | a direct dependency from one layer to another |
| `ts.class.no-god-class` | a class budget using direct child methods |
| `ts.interface.repository-lives-in-domain` | a naming convention tied to location |

## Scopes

Each rule belongs to one scope:

| TOML path | Evaluated against |
| --------- | ----------------- |
| `[[<lang>.<kind>.where]]` | defs of one language and kind |
| `[[<lang>.shape.<shape>.where]]` | defs of one language and canonical shape |
| `[[shape.<shape>.where]]` | defs of one canonical shape in any language |
| `[[default.<kind>.where]]` | defs of one kind in any language, unless that language has its own kind block |
| `[[refs.where]]` | every ref in every supported language |
| `[[<lang>.refs.where]]` | refs emitted by one language |

Rust uses the TOML section `rust`, even though the language tag in
monikers and `code-moniker langs` is `rs`.

## Expressions

A rule expression is an assertion. If the assertion is false for the
current def or ref, `check` reports a violation.

Common def projections:

| Projection | Meaning |
| ---------- | ------- |
| `name` | bare name of the current def |
| `kind` | def kind such as `class`, `function`, `fn` |
| `shape` | cross-language group: `namespace`, `type`, `callable`, `value`, `annotation` |
| `visibility` | language visibility, when the extractor supports it |
| `lines` | line count for the def body |
| `uri` | full moniker URI; prefer this spelling in new rules |
| `moniker` | compatibility alias for `uri` |
| `parent.name` | bare name of the parent segment |

Common ref projections:

| Projection | Meaning |
| ---------- | ------- |
| `kind` | ref kind such as `calls`, `imports_symbol`, `implements` |
| `source.name` / `target.name` | bare source or target name |
| `source.shape` / `target.shape` | source or target shape |
| `source ~ '...'` / `target ~ '...'` | path match against source or target moniker |

Operators:

| Operator | Meaning |
| -------- | ------- |
| `=` `!=` | equality |
| `<` `<=` `>` `>=` | numeric comparison |
| `=~` `!~` | regex match / no match |
| `~` | moniker path pattern match |
| `<@` `@>` | descendant / ancestor |
| `?=` | `bind_match`, used for cross-file symbol resolution |
| `subset` | multiset containment |
| `AND` `OR` `NOT` `=>` | boolean logic; `A => B` means "when A, require B" |
| `disjoint` | mutual exclusion; `A disjoint B` means `NOT (A AND B)` |

Path patterns used by `~` are segment-aware. `kind:name` matches one exact
segment, `kind:*` matches any name of that kind, `*:name` matches any kind
with that name, and `*:/regex/` matches any segment kind whose name matches
the regex. Prefer a segment regex such as `target ~ '**/*:/^(api|web)$/**'`
over long repeated `OR target ~ ...` chains when the alternatives are the
same structural path with only the segment name changing.

Quantifiers:

```toml
count(method) <= 20
all(method, lines <= 60)
any(out_refs, kind = 'implements' AND target.name =~ Port$)
count(shape:callable) <= 20
count(pairs(method), a.name = b.name) = 0
none(field, visibility = 'public')
```

Domains are direct child defs (`method`, `field`, `class`, etc.),
direct child defs by shape (`shape:callable`, `shape:value`, etc.),
`segment`, `out_refs`, `in_refs`, and `ast`. `pairs(D)` is supported by
`count`, `any`, `all`, and `none`.

`ast` iterates the named syntax nodes inside the current definition using the
selected language grammar. It keeps the normal quantifier syntax and scalar
projections instead of introducing a second matcher language:

```toml
[[ts.module.where]]
id = "no-switch"
expr = "none(ast, kind = 'switch_statement')"

[[tsx.module.where]]
id = "no-dangerous-inner-html"
expr = "none(ast, kind = 'property_identifier' AND parent.kind = 'jsx_attribute' AND text = 'dangerouslySetInnerHTML')"
```

Exact AST kinds are validated for each language when rules compile. A parse
error, unsupported syntax injection, or missing subject range is reported
explicitly rather than becoming a vacuous pass. With `--report`, an empty
population of rule subjects is also reported explicitly. See
[`rules learn ast`](../../samples/catalog/ast.cm.md) for executable TypeScript,
TSX, and Rust recipes, and the [Rule DSL](check-dsl.md#quantifiers) for the
projection and availability contracts.

The rule language also supports local numeric analytics:

```toml
cv(method, fan_out(each)) <= 0.6
size(unique(method.name)) = size(method.name)
field.name subset method.name
lcom4(self) <= 1
cbo(self) <= 14 AND rfc(self) <= 50 AND wmc(self) <= 47
```

Full grammar: [Rule DSL](check-dsl.md).

## Path patterns

Path patterns match moniker segments, not filesystem strings.

```toml
uri     ~ '**/dir:domain/**'
source  ~ '**/dir:application/**'
target  ~ '**/interface:/Port$/'
```

Use `require("<uri-pattern>")` when the current symbol implies that another
symbol or resource must exist. The pattern can use `{name}` and
`{name.snake}` placeholders from the current def:

```toml
uri ~ '**/module:args/enum:Command' => all(enum_constant,
  require("**/dir:crates/dir:cli/dir:src/dir:{name.snake}/module:mod")
)
```

This example says that each `args::Command` enum constant must have a
matching command module directory. In file-scoped hook checks, `require`
resolves only the derived target file when possible; repo-scoped checks
remain the broader safety net.

Project scans anchor each file at its path relative to the scanned root.
For example, `code-moniker check src/` sees `src/core/order.ts` as
`dir:core/module:order`, not `dir:src/dir:core/module:order`. If a layer
rule unexpectedly passes, run `check --report` and inspect the graph with
`extract --format tree`.

Language path encoding differs:

| Language | Path segments |
| -------- | ------------- |
| TS / JS / TSX / JSX | `dir:<segment>/module:<stem>` |
| Rust | `dir:<segment>/module:<stem>` |
| Go | `package:<segment>/module:<stem>` |
| C# | `package:<segment>/module:<stem>` |
| Java | `package:<segment>/module:<stem>` |
| Python | `package:<segment>/module:<stem>` |
| SQL / PL/pgSQL | `dir:<segment>/module:<stem>`, then `schema:<name>` nested under module for schema-scoped objects |

When a rule does not match what you expect, inspect the graph first:

```sh
code-moniker extract src/order.ts --format json
code-moniker extract src/order.ts --format tree
```

## Recipes

The recipes cover direct and bounded transitive dependency boundaries,
external framework imports, class-size budgets, naming/location contracts,
implementation contracts, test-only fixtures, doc comments, profiles, and
suppressions. `workspace.path` computes confidence-aware bounded paths over
the linked index. SCC/cycle rules, unbounded closure, dataflow and historical
analysis still require another analysis surface.

Every copyable starting point below is available both as its canonical scenario
and through `code-moniker rules learn <topic>`:

| Area | Learn command | Canonical scenario |
| ---- | ------------- | ------------------ |
| Architecture index | `rules learn architecture` | [architecture.cm.md](../../samples/catalog/architecture.cm.md) |
| Executable architecture patterns | `rules learn architecture-patterns` | [architecture-patterns.cm.md](../../samples/catalog/architecture-patterns.cm.md) |
| AST source-structure rules | `rules learn ast` | [ast.cm.md](../../samples/catalog/ast.cm.md) |
| Quality and testing | `rules learn quality` | [quality.cm.md](../../samples/catalog/quality.cm.md) |
| Test guardrails | `rules learn test-guardrails` | [test-guardrails.cm.md](../../samples/catalog/test-guardrails.cm.md) |
| Workspace symbol inventory | `rules learn workspace-symbol` | [workspace-symbol.cm.md](../../samples/catalog/workspace-symbol.cm.md) |
| Workspace grouping and uniqueness | `rules learn workspace-group` | [workspace-group.cm.md](../../samples/catalog/workspace-group.cm.md) |
| Transitive workspace paths | `rules learn workspace-path` | [workspace-path.cm.md](../../samples/catalog/workspace-path.cm.md) |
| TypeScript | `rules learn typescript` | [typescript.cm.md](../../samples/catalog/typescript.cm.md) |
| TypeScript Node backends | `rules learn node` | [typescript-node.cm.md](../../samples/catalog/typescript-node.cm.md) |
| TypeScript tests | `rules learn typescript-testing` | [typescript-testing.cm.md](../../samples/catalog/typescript-testing.cm.md) |
| JavaScript | `rules learn javascript` | [javascript.cm.md](../../samples/catalog/javascript.cm.md) |
| TSX | `rules learn tsx` | [tsx.cm.md](../../samples/catalog/tsx.cm.md) |
| React + TypeScript client SPA | `rules learn react` | [react.cm.md](../../samples/catalog/react.cm.md) |
| Routed/server React | `rules learn react-routed-server` | [react-routed-server.cm.md](../../samples/catalog/react-routed-server.cm.md) |
| JSX | `rules learn jsx` | [jsx.cm.md](../../samples/catalog/jsx.cm.md) |
| React with JavaScript/JSX | `rules learn react-jsx` | [react-jsx.cm.md](../../samples/catalog/react-jsx.cm.md) |
| Rust | `rules learn rust` | [rust.cm.md](../../samples/catalog/rust.cm.md) |
| Java | `rules learn java` | [java.cm.md](../../samples/catalog/java.cm.md) |
| Spring | `rules learn spring` | [spring.cm.md](../../samples/catalog/spring.cm.md) |
| Spring stereotypes and injection | `rules learn spring-stereotypes-injection` | [spring-stereotypes-injection.cm.md](../../samples/catalog/spring-stereotypes-injection.cm.md) |
| Spring MVC and layering | `rules learn spring-mvc-layering` | [spring-mvc-layering.cm.md](../../samples/catalog/spring-mvc-layering.cm.md) |
| Spring persistence | `rules learn spring-persistence` | [spring-persistence.cm.md](../../samples/catalog/spring-persistence.cm.md) |
| Spring transactions and proxies | `rules learn spring-transactions-proxies` | [spring-transactions-proxies.cm.md](../../samples/catalog/spring-transactions-proxies.cm.md) |
| Spring testing | `rules learn spring-testing` | [spring-testing.cm.md](../../samples/catalog/spring-testing.cm.md) |
| Spring complete reference | `rules learn spring-reference` | [spring-reference.cm.md](../../samples/catalog/spring-reference.cm.md) |
| Java and JUnit testing | `rules learn junit` | [java-testing.cm.md](../../samples/catalog/java-testing.cm.md) |
| Java FQN and nested types | `rules learn java-qualified-types` | [java-qualified-types.cm.md](../../samples/catalog/java-qualified-types.cm.md) |
| Python | `rules learn python` | [python.cm.md](../../samples/catalog/python.cm.md) |
| Go | `rules learn go` | [go.cm.md](../../samples/catalog/go.cm.md) |
| C | `rules learn c` | [c.cm.md](../../samples/catalog/c.cm.md) |
| C# | `rules learn csharp` | [csharp.cm.md](../../samples/catalog/csharp.cm.md) |
| SQL graph rules | `rules learn sql` | [sql.cm.md](../../samples/catalog/sql.cm.md) |
| PL/pgSQL syntax trees | `rules learn plpgsql` | [plpgsql.cm.md](../../samples/catalog/plpgsql.cm.md) |

Literature-inspired samples encode structural rules from canonical software
engineering literature. They are community-authored examples; attribution and
non-endorsement notes sit at the top of each file.

| Source | Sample |
| ------ | ------ |
| Robert C. Martin, *Clean Architecture* (2017) | [clean-architecture.cm.md](../../samples/catalog/clean-architecture.cm.md) |
| Martin Fowler, *Patterns of Enterprise Application Architecture* (2002) | [fowler-eaa.cm.md](../../samples/catalog/fowler-eaa.cm.md) |
| Martin Fowler, *Refactoring* (1999/2018) | [fowler-refactoring.cm.md](../../samples/catalog/fowler-refactoring.cm.md) |

See [Code smell review](code-smell-review.md) for the executable local
coverage model, current operator gaps, and the warning-first review
workflow.

### Layer boundary

```toml
[[refs.where]]
id      = "domain-depends-only-on-domain"
expr    = "source ~ '**/dir:domain/**' => target ~ '**/dir:domain/**'"
message = "Domain code may only depend on domain code."

[[refs.where]]
id   = "application-depends-inward"
expr = """
  source ~ '**/dir:application/**'
  => target ~ '**/dir:application/**'
     OR target ~ '**/dir:domain/**'
"""
```

This catches direct refs from `application` to forbidden layers, or from
`domain` to anything outside `domain`. For a boundary that must also reject
an indirect path such as `domain -> application -> infrastructure`, use the
linked workspace root:

```toml
[[workspace.path]]
id = "domain-must-not-reach-infrastructure"
from = "uri ~ '**/dir:domain/**' AND shape = 'callable'"
to = "uri ~ '**/dir:infrastructure/**'"
expect = "no_path"
relation = ["calls", "method_call"]
max_depth = 12
max_symbols = 10000
max_edges = 50000
max_pairs = 10000
min_coverage = 99
message = "Domain reaches infrastructure through {path}."
```

The complete executable example is
[workspace-path.cm.md](../../samples/catalog/workspace-path.cm.md).

### Framework imports stay out of domain

```toml
[[refs.where]]
id   = "domain-imports-no-framework"
expr = """
  source ~ '**/dir:domain/**' AND kind = 'imports_symbol'
  => NOT (target ~ '**/external_pkg:express/**'
          OR target ~ '**/external_pkg:nestjs/**'
          OR target ~ '**/external_pkg:typeorm/**')
"""
```

This rule is intentionally scoped to `imports_symbol` refs. Method calls to
framework objects already imported elsewhere need a separate rule or a SQL
query over the graph.

### Spring proxy self-invocation

Spring AOP advice in proxy mode only runs when a call enters through the
proxy. A same-class call to a `@Transactional`, `@Async`, `@Cacheable`, or
method-security annotated method bypasses the advice even though the code
looks like an ordinary method call.

This is a useful check example because the mistake is not local to one
syntax node. The executable Java sample is the copy-paste source of truth:
[samples/catalog/spring-reference.cm.md](../../samples/catalog/spring-reference.cm.md). It contains the
method-level and class-level proxy checks with the same annotation set.

Those rules first select proxy-advised declarations from annotation refs,
then inspect incoming call refs, and finally compare caller/callee parent
monikers to distinguish same-class calls from normal calls through another
component. Projects using AspectJ weaving or deliberate self-injected proxy
references should relax or remove these rules.

Source references:

- Spring AOP proxying and self-invocation:
  <https://docs.spring.io/spring-framework/reference/core/aop/proxying.html>
- Declarative transaction annotations:
  <https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative/annotations.html>
- Cache annotations and proxy/aspectj mode:
  <https://docs.spring.io/spring-framework/reference/integration/cache/annotations.html>
- Async annotation support:
  <https://docs.spring.io/spring-framework/reference/integration/scheduling.html#scheduling-annotation-support-async>
- Spring Security method security annotations:
  <https://docs.spring.io/spring-security/reference/servlet/authorization/method-security.html>
- Spring Framework resilience annotations:
  <https://docs.spring.io/spring-framework/reference/core/resilience.html>

### Keep classes small

```toml
[[ts.class.where]]
id      = "class-budget"
expr    = "count(method) <= 20 AND count(field) <= 7 AND all(method, lines <= 60)"
message = "Class `{name}` is too large for the project budget."
```

### DDD naming contracts

```toml
[[ts.class.where]]
id   = "entity-has-id"
expr = "name =~ Entity$ => any(field, name = 'id')"

[[ts.class.where]]
id   = "value-object-immutable"
expr = """
  (name =~ VO$ OR name =~ Value$)
  => all(field, visibility = 'private')
     AND none(method, name =~ ^set)
"""

[[ts.interface.where]]
id   = "repository-lives-in-domain"
expr = "name =~ Repository$ => moniker ~ '**/dir:domain/**'"
```

### Adapters implement ports

```toml
[[ts.class.where]]
id   = "adapter-implements-port"
expr = """
  name =~ Adapter$
  => any(out_refs, kind = 'implements'
                   AND target ~ '**/dir:application/**'
                   AND target.name =~ Port$)
"""
```

### Fixtures stay in tests

```toml
[[ts.class.where]]
id   = "fixtures-only-in-tests"
expr = """
  name =~ (Stub|Mock|Fake|Builder)$
  => any(segment, segment.kind = 'dir'
                  AND segment.name =~ (^tests?$|_test$))
"""
```

### Require doc comments

`require_doc_comment` is not a `where` expression. It is a field on a
kind block.

```toml
[ts.class]
require_doc_comment = "public"

[ts.interface]
require_doc_comment = "any"
```

Values are a visibility name such as `"public"` or `"private"`, plus the
special value `"any"`. A doc comment must end immediately before the
definition's doc anchor. Decorated definitions are handled by anchoring
before the decorator.

## Profiles

Profiles select a subset of the already-loaded rules. They do not decide
whether embedded defaults are loaded; `default_rules` and
`--default-rules` do that first.

Evaluation order:

1. Load embedded defaults unless disabled.
2. Merge `.code-moniker.toml` on top.
3. Discover and merge enabled `code-moniker.fragment.toml` files below the
   rules file directory.
4. If `--profile <name>` is passed, filter the resulting rule set.

Profiles use regexes over full rule ids. Full ids are built from the TOML
path:

| TOML rule | Full id |
| --------- | ------- |
| `[[refs.where]] id = "domain-no-infra"` | `refs.domain-no-infra` |
| `[[ts.class.where]] id = "class-budget"` | `ts.class.class-budget` |
| `[[shape.callable.where]] id = "max-lines"` | `shape.callable.max-lines` |
| `[[rust.shape.callable.where]] id = "max-lines"` | `rust.shape.callable.max-lines` |
| `[[default.module.where]] id = "max-lines"` | `default.module.max-lines` |
| `[[java.refs.where]] id = "no-spring"` | `java.refs.no-spring` |
| `fragment = "ui"` + `[[refs.where]] id = "store-boundary"` | `refs.ui.store-boundary` |

Rules without an `id` get generated ids such as `where_0`, but profiles
are clearer and more stable when every profiled rule has an explicit `id`.

```toml
[profiles.bugfix]
enable = ["^ts\\.class\\.", "^refs\\.domain-no-infra$"]

[profiles.naming-only]
disable = ["\\.class-budget$", "\\.domain-"]

[profiles.agent-edit]
enable = ["\\.naming$", "^refs\\.direct-layer-boundary$"]
disable = ["^java\\.class\\.slow-report$"]
```

Run a profile:

```sh
code-moniker check src/ --profile bugfix
```

Selection rule:

```text
(enable is empty OR any enable pattern matches)
AND no disable pattern matches
```

So:

| Profile field | Meaning |
| ------------- | ------- |
| no `enable`, no `disable` | keep every loaded rule |
| only `enable` | keep only matching rule ids |
| only `disable` | keep every rule except matching ids |
| both | keep matching `enable` ids, then remove matching `disable` ids |

`disable` wins when a rule id matches both lists.

Profiles are selected only by the command line or by a generated hook:

```sh
code-moniker check . --profile agent-edit
code-moniker agent install --client claude --components hooks . \
  --profile agent-edit --check-scope src
```

Defining `[profiles.agent-edit]` in TOML does not activate it by itself.
Unknown profile names and bad regexes exit `2`.

## Suppressions

Suppress the next def:

```ts
// code-moniker: ignore
// code-moniker: ignore[ts.class.class-budget]
// code-moniker: ignore[class-budget]
```

Suppress a whole file:

```ts
// code-moniker: ignore-file
// code-moniker: ignore-file[class-budget]
```

The directive uses the language line-comment marker (`//`, `#`, or `--`).
Rule filters match by suffix, so `ignore[class-budget]` matches
`ts.class.class-budget`.

## Messages

Def-scoped rules support message templates:

| Token | Value |
| ----- | ----- |
| `{name}` | bare def name |
| `{name.snake}` | bare def name converted from PascalCase/camelCase to snake_case |
| `{kind}` | def kind |
| `{moniker}` | full def moniker |
| `{expr}` | raw expression |
| `{value}` | failing left-hand value |
| `{expected}` | right-hand literal |
| `{pattern}` `{lines}` `{limit}` `{count}` | aliases for `{expected}` or `{value}` |

Ref-scoped rules also render templates:

| Token | Value |
| ----- | ----- |
| `{kind}` | ref kind |
| `{source.name}` `{source.kind}` `{source.shape}` `{source.moniker}` | source def fields |
| `{target.name}` `{target.kind}` `{target.shape}` `{target.moniker}` | target moniker fields |
| `{atom}` `{actual}` `{expected}` | failing atom and values |

Workspace-group rules render their group evaluation:

| Token | Value |
| ----- | ----- |
| `{group}` | stable projected group label |
| `{members}` | member count and bounded member sample |
| `{expr}` | raw group predicate |
| `{observations}` | evaluated counts/statistics and line-range coverage |
| `{evaluation_error}` | fail-closed reason when a statistic is unavailable |

## Output

Text output prints one violation per line:

```text
src/widget.ts:L12-L18 [ts.class.name-pascalcase] class `lower_bad` fails `name =~ ^[A-Z][A-Za-z0-9]*$` (name = lower_bad, expected ^[A-Z][A-Za-z0-9]*$)
```

If a custom `message` is present, it is printed as the explanation below
the violation. `rationale` is intentionally omitted from `check` output:

```text
src/widget.ts:L12-L18 [ts.class.name-pascalcase] class `lower_bad` fails `name =~ ^[A-Z][A-Za-z0-9]*$` (name = lower_bad, expected ^[A-Z][A-Za-z0-9]*$)
  → Class names must be PascalCase. Rename `lower_bad`.
```

Project scans end with a summary:

```text
4 violation(s) across 2 file(s) (42 scanned, elapsed 18 ms, 3 error violation(s), 1 warning(s), 1 file(s) errored).
Failed rules:
- ts.class.name-pascalcase: 2 violation(s)
- refs.domain-no-infra: 1 violation(s)
- ts.class.repository-lives-in-domain: 1 warning(s)
Read errors: 1 file(s).
```

`Failed rules` and `Read errors` are printed only when present. The failed
rule list counts unsuppressed violations, so suppressions are already
reflected in the summary.

### JSON

Use JSON when a hook or CI job needs to compute its own summary:

```sh
code-moniker check src/ --format json
code-moniker check src/ --format json --report
```

The top-level shape is shown below. The `files` array is abbreviated to one
representative report; summary counts describe the full run.

```json
{
  "summary": {
    "files_scanned": 2,
    "files_with_violations": 2,
    "total_violations": 3,
    "total_rule_errors": 2,
    "total_warnings": 1,
    "files_with_errors": 1,
    "total_errors": 1,
    "elapsed_ms": 18,
    "violations_by_srcset": {
      "main": 1,
      "test": 2
    },
    "failed_rules": [
      {
        "rule_id": "ts.class.name-pascalcase",
        "severity": "error",
        "violations": 2
      },
      {
        "rule_id": "refs.domain-no-infra",
        "severity": "error",
        "violations": 1
      }
    ]
  },
  "files": [
    {
      "file": "src/widget.ts",
      "violations": [
        {
          "rule_id": "ts.class.name-pascalcase",
          "severity": "error",
          "moniker": "code+moniker://./srcset:main/lang:ts/module:widget/class:lower_bad",
          "srcset": "main",
          "kind": "class",
          "lines": [12, 18],
          "message": "class `lower_bad` fails `name =~ ^[A-Z][A-Za-z0-9]*$`",
          "explanation": "Class names must be PascalCase. Rename `lower_bad`."
        }
      ]
    }
  ],
  "errors": [
    {
      "file": "src/unreadable.ts",
      "error": "cannot read src/unreadable.ts: permission denied"
    }
  ],
  "rule_report": [
    {
      "rule_id": "refs.domain-no-infra",
      "severity": "error",
      "domain": "refs",
      "evaluated": 42,
      "matches": 42,
      "violations": 0,
      "antecedent_matches": 0,
      "warning": "antecedent never matched"
    }
  ]
}
```

`summary` and `files` are always present for supported inputs. `files`
contains every scanned source file, including clean files with an empty
`violations` array. `summary.elapsed_ms` is the wall-clock runtime of the
`check` command in milliseconds. `summary.failed_rules` is sorted by
descending violation count, then by rule id. `errors` is present only when
project mode could not read one or more files. `rule_report` is present
only with `--report` and is omitted when empty.

`summary.violations_by_srcset` is present when at least one violation carries
a `srcset` segment. If the same result also contains violations without one,
the map includes `unspecified` so its counts still reconcile with
`total_violations`.

Violation fields:

| Field | Meaning |
| ----- | ------- |
| `rule_id` | full rule id, such as `ts.class.name-pascalcase` or `refs.domain-no-infra` |
| `severity` | `error` or `warn`; warning violations do not fail `check` by themselves |
| `moniker` | full moniker of the failing def or ref source |
| `srcset` | optional source-set identity such as `main`, `test`, or a custom source set |
| `kind` | failing def kind, or ref kind for ref-scoped rules |
| `lines` | `[start, end]`, 1-indexed inclusive line range |
| `message` | primary diagnostic text |
| `explanation` | optional custom rule message, when configured |

Rule report fields:

| Field | Meaning |
| ----- | ------- |
| `rule_id` | full rule id |
| `severity` | `error` or `warn` |
| `domain` | evaluated domain, such as `class`, `method`, or `refs` |
| `evaluated` | number of defs or refs considered by the rule |
| `matches` | number of evaluations where the assertion passed |
| `violations` | number of unsuppressed violations |
| `antecedent_matches` | optional count for implication rules (`A => B`) |
| `warning` | optional report warning, for example when an antecedent never matched |

### JSON summaries with `jq`

Print the built-in summary:

```sh
code-moniker check src/ --format json | jq '.summary'
```

List files that have violations:

```sh
code-moniker check src/ --format json \
  | jq -r '.files[] | select(.violations | length > 0) | "\(.file)\t\(.violations | length)"'
```

Count violations by rule:

```sh
code-moniker check src/ --format json \
  | jq -r '[.files[].violations[]]
           | group_by(.rule_id)[]
           | "\(length)\t\(.[0].rule_id)"'
```

Print compiler-style diagnostics:

```sh
code-moniker check src/ --format json \
  | jq -r '.files[] as $file
           | $file.violations[]
           | "\($file.file):\(.lines[0]): [\(.rule_id)] \(.message)"'
```

Show the top rules with one sample location:

```sh
code-moniker check src/ --format json \
  | jq -r '[.files[] as $file
            | $file.violations[]
            | {rule_id, file: $file.file, lines}]
           | group_by(.rule_id)[]
           | "\(length)\t\(.[0].rule_id)\t\(.[0].file):L\(.[0].lines[0])-\(.[0].lines[1])"'
```

Find rules whose implication antecedent never matched:

```sh
code-moniker check src/ --format json --report \
  | jq -r '.rule_report[]?
           | select(.antecedent_matches == 0)
           | "\(.rule_id)\t\(.domain)\tantecedent never matched"'
```

## Next

- Inspect graphs with [`extract`](extract.md).
- Write exact expressions with the [Rule DSL](check-dsl.md).
- Wire `check` into hooks or CI with [agent integration and hooks](agent.md).
