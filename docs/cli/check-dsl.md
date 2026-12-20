# `code-moniker check` rule DSL

Reference for the rule grammar used by the `check` subcommand. The DSL is
declarative and lives entirely in TOML — each rule is one or more
`<lhs> <op> <rhs>` assertions combined with booleans and implications. A
rule fires (= a violation is emitted) when its assertion evaluates to
**false** on a given def or ref.

## Global File Exclusions

`[exclude].uris` keeps files outside a rule pack's review surface. In CLI
project checks, it is evaluated before extraction and rule evaluation:

```toml
[exclude]
uris = [
  "**/crates/core/tests/fixtures/**",
]
```

These are URI/path globs, not boolean rule expressions. They match against
the checked file's `file://...` URI plus normalized filesystem path forms.
Use `*` for one path segment, `?` for one character inside a segment, and
`**` for any number of path segments.

## Scopes

A rule is anchored to a **scope** by its TOML path:

| TOML path                           | Scope             | Iterates over    |
| ----------------------------------- | ----------------- | ---------------- |
| `[[<lang>.<kind>.where]]`           | Def of that kind  | `graph.defs()` filtered by lang + kind |
| `[[<lang>.shape.<shape>.where]]`    | Def of that shape | `graph.defs()` filtered by lang + canonical shape |
| `[[shape.<shape>.where]]`           | Def of that shape, **any lang** | `graph.defs()` filtered by canonical shape |
| `[[default.<kind>.where]]`          | Def of that kind, **any lang** | fallback when no `[<lang>.<kind>]` entry exists for the file's language |
| `[[refs.where]]`                    | Ref (poly-lang)   | `graph.refs()`   |
| `[[<lang>.refs.where]]`             | Ref (per lang)    | `graph.refs()` filtered by lang of source |
| `[[workspace.symbol.where]]`        | Active workspace symbol | bitmap inventory for the current index generation |
| `[[workspace.group.where]]`         | Stable symbol group | bitmap buckets built from the workspace inventory |
| `[[workspace.path]]`                | Source/target symbol sets | bounded paths in the resolved workspace graph |
| `[[workspace.cycle]]`               | Directed dependency graph | `O(V + E)` Tarjan SCC cycle detection with shortest elementary cycle witnesses |
| `[[lang.where]]`                    | Multi-language expansion | expands into `[[<lang>.<kind>.where]]`, `[[<lang>.shape.<shape>.where]]`, or `[[<lang>.refs.where]]` for each listed `langs` entry |

Top-level `[[refs.where]]` is the natural home for architectural invariants
that hold across languages ("the domain layer does not depend on
infrastructure"). The per-lang form exists only for conventions that are
genuinely language-specific (e.g. `kind = 'reexports'` only exists in TS/JS).

`[[default.<kind>.where]]` lets you state a rule once for a kind that
exists in several languages (`class`, `method`, `function`). It only
applies to a file when the file's language has **no** `[<lang>.<kind>]`
block for that kind — per-language rules win over the default.

Shape scopes are additive. A `[[shape.callable.where]]` rule and a
`[[rust.fn.where]]` rule can both evaluate on a Rust `fn`. If both define
the same `id`, the kind-specific rule wins for that kind.

### Workspace roots

`workspace` changes the inspected universe, not the expression language.
`workspace.symbol` reuses the boolean DSL against the immutable symbol
inventory. Exact facets, boolean operations and candidate sets are evaluated
as Roaring bitmaps. `workspace.group` first selects a member bitmap, then
builds stable buckets:

```toml
[[workspace.symbol.where]]
id = "repositories-under-infra"
expr = "srcset = 'main' AND shape = 'type' AND name =~ Repository$ => uri ~ '**/dir:infra/**'"

[[workspace.group.where]]
id = "unique-type-name-per-package"
members = "shape = 'type' AND segment('package') != ''"
group_by = ["lang", "srcset", "segment('package')", "name"]
expr = "count(member) <= 1"

[[workspace.group.where]]
id = "balanced-type-sizes-per-package"
severity = "warn"
members = "shape = 'type' AND segment('package') != ''"
group_by = ["lang", "srcset", "segment('package')"]
expr = "count(member) >= 8 => gini(member, lines) <= 0.65"
message = "Uneven type sizes in {group}: {observations}"
```

The posting-list-backed `workspace.symbol` facets are `name`, `kind`, `shape`,
`visibility`, and `srcset`. `srcset` supports exact and regex comparisons
through the inventory posting list; it does not rescan moniker text. `uri`
uses the identity catalog for exact comparisons and the moniker path matcher
for `~`. `workspace.group.group_by` accepts `lang`, `name`, `kind`, `shape`,
`visibility`, `source.path`, `source.root`, `srcset`, and `segment('<kind>')`.

`workspace.group.expr` accepts boolean combinations of numeric comparisons
over `count(member)` and these inventory-only aggregates:
`sum(member, lines)`, `max`, `min`, `avg`, `median`, `percentile`,
`stddev`, `var`, `cv`, and `gini`. `lines` is the inclusive extracted symbol
span (`end_line - start_line + 1`), not lexical or executable LOC. Use an
implication guard to establish a meaningful sample size before applying a
distribution heuristic.

Each aggregate walks the group's Roaring bitmap and reads the already indexed
`line_range`; it creates no second statistics index. Evaluation is fail-closed:
if any selected member lacks a valid line range, the group fails with
`unavailable (available/total line ranges)` instead of computing over a biased
subset. A false implication antecedent short-circuits the aggregate, so small
groups do not fail because an unused statistic is unavailable. Boolean
composition is order-independent: known `false` dominates `AND`, known `true`
dominates `OR`, and an unavailable operand propagates fail-closed only when no
known operand determines the result. Incremental evaluation rebuilds and folds
only group keys touched by the dirty symbol bitmaps.

The compiler infers `t1_inventory` or `t2_linkage` from the requested
capabilities. Direct `count(in_refs)` and `count(out_refs)` need linkage and
therefore use the trivalent T2 contract. `rules show` and MCP `rules` list the
inferred `plan` and `capabilities`; authors do not declare a tier.

`workspace.path` is a specialized root because a path has two independently
selected endpoint sets plus traversal limits:

```toml
[[workspace.path]]
id = "transactions-must-not-reach-repositories"
from = "shape = 'callable' AND name =~ ^transaction"
to = "shape = 'type' AND name =~ Repository$"
expect = "no_path"
relation = ["calls", "method_call"]
max_depth = 12
max_symbols = 10000
max_edges = 50000
max_pairs = 10000
min_coverage = 99
message = "Forbidden transitive dependency: {path}"
```

`from` and `to` use the same workspace-symbol expression parser, aliases and
facets. `expect` is `reachable`, `no_path`, or `all_paths_via`.
`all_paths_via` requires a third `via` selector:

```toml
[[workspace.path]]
id = "public-output-crosses-finalizer"
from = "name =~ ^dispatch"
to = "name =~ ^render"
via = "name =~ ^finalize"
expect = "all_paths_via"
require_non_empty = true
relation = ["calls", "method_call"]
```

For every selected source, `all_paths_via` requires at least one reachable
target, then searches again with every `via` symbol removed. A remaining path
is a failing bypass witness. A complete search with no bypass passes; an
incomplete connectivity or bypass search is inconclusive. `via` cannot overlap
an endpoint selector. `max_pairs` counts both connectivity and bypass
searches. Set `require_non_empty = true` on fail-closed guardrails: an empty
`from`, `to`, or required `via` selector then fails instead of becoming
inconclusive. The default remains `false` for compatibility.

Traversal delegates to the same bounded engine as `graph.path`; defaults are
the values shown above, except `min_coverage`, which inherits
`[workspace].min_linkage_coverage` and otherwise defaults to `100`. `relation`
defaults to `["calls", "method_call"]`.

A found path is conclusive: it passes `reachable` and fails `no_path`.
Absence is conclusive only when every selected pair was searched completely
and linkage coverage meets the configured threshold. Empty selectors,
insufficient coverage, or any depth/symbol/edge/pair limit produces
`inconclusive`, never a false `pass`. An index/linkage generation mismatch is
instead rejected as a technical stale-snapshot error before rule evaluation,
so it produces no misleading rule verdict. Reports expose endpoint and `via` counts,
evaluated pairs, explored symbols/edges, limit flags, reasons, coverage, and
the witness path with files and line ranges.

Workspace rules require a complete project check. Plain one-shot `check`
builds an ephemeral linked snapshot; daemon and MCP checks use the same
execution contract. `check --file` explicitly reports workspace rules as not
run because a touched-file subset is not a complete workspace universe.
Global exclusions are removed from the active bitmap and cannot become
subjects or intermediate path vertices.

Executable catalog coverage:

- [`workspace-symbol.cm.md`](../../samples/catalog/workspace-symbol.cm.md)
  exercises inventory placement;
- [`workspace-group.cm.md`](../../samples/catalog/workspace-group.cm.md)
  exercises stable bitmap grouping;
- [`workspace-path.cm.md`](../../samples/catalog/workspace-path.cm.md)
  exercises a transitive violation with a witness, a proven reachable path,
  a proven absence, a mandatory boundary with a bypass witness, and a
  deliberately inconclusive traversal limit.

## Grammar

Expressions are written in the `expr = "..."` string of a `where` rule.

### Synopsis

```text
<expr> ::=
    <predicate>
  | NOT <expr>
  | <expr> disjoint <expr>
  | <expr> AND <expr>
  | <expr> OR <expr>
  | <expr> => <expr>
  | ( <expr> )

<predicate> ::=
    <string_projection> ( = | != ) <string_value_or_projection>
  | <string_projection> ( =~ | !~ ) <regex>
  | <number_expr> <number_operator> <number_expr>
  | mode( <domain_value_expr> ) ( = | != ) <value_or_projection>
  | <collection_expr> subset <collection_expr>
  | <moniker_projection> ( = | != ) <moniker_value_or_projection>
  | <moniker_projection> <moniker_relation_operator> <moniker_uri>
  | <moniker_projection> ~ '<path_pattern>'
  | any( <count_domain>, <expr> )
  | all( <count_domain>, <expr> )
  | none( <count_domain>, <expr> )
  | <segment_lookup> ( = | != ) <string_value_or_projection>
  | <segment_lookup> ( =~ | !~ ) <regex>
  | has_segment( '<segment_kind>', '<segment_name>' )
  | require( '<uri_pattern>' )
  | vertical_layout( <item_domain>, <layout_policy> [, ...] )
  | $<alias_name>

<string_projection> ::=
    name | kind | shape | visibility | text | confidence
  | parent.name | parent.kind | parent.shape
  | source.name | source.kind | source.shape | source.visibility
  | target.name | target.kind | target.shape | target.visibility
  | segment.name | segment.kind

<number_projection> ::=
    lines | start_line | end_line | start_byte | end_byte | depth

<number_expr> ::=
    <number>
  | <number_projection>
  | count( <count_domain> [, <expr> ] )
  | ( sum | max | min | avg | median | stddev | var | cv | gini )
      ( <item_domain>, <number_expr> )
  | percentile( <item_domain>, <number_expr>, <number> )
  | entropy( <domain_value_expr> )
  | size( <collection_expr> )
  | <metric_name>( self | each )

<domain_value_expr> ::=
    <item_domain>
  | <item_domain>, <value_expr>
  | <item_domain>.<projection_path>

<value_expr> ::=
    <string_projection>
  | <moniker_projection>
  | <number_expr>

<collection_expr> ::=
    <collection_projection>
  | <pair_collection_projection>
  | unique( <collection_expr> )
  | <collection_expr> ( intersect | union | diff ) <collection_expr>

<collection_projection> ::=
    <item_domain>[.<projection_path>]

<pair_collection_projection> ::=
    ( a | b ).<item_domain>[.<projection_path>]

<moniker_projection> ::=
    uri | moniker | source | source.parent | target | target.parent

<pair_projection> ::=
    ( a | b )[.<projection_path>]

<segment_lookup> ::=
    segment( '<segment_kind>' )
  | source.segment( '<segment_kind>' )
  | target.segment( '<segment_kind>' )

<count_domain> ::=
    ast
  | <item_domain>
  | pairs( <item_domain> )

<item_domain> ::=
    <kind>
  | shape:<shape>
  | descendants( <kind> | shape:<shape> )
  | segment
  | out_refs
  | in_refs
  | source.out_refs
  | source.in_refs
  | target.out_refs
  | target.in_refs
  | source.ancestors.out_refs
  | source.ancestors.in_refs

<metric_name> ::=
    lcom4 | cbo | rfc | wmc | dit | noc | fan_in | fan_out

<current_projection>          ::= current.<string_projection> | current.<moniker_projection> | current.<number_projection>
<string_value_or_projection>  ::= <string_value> | <string_projection> | <pair_projection> | <current_projection>
<moniker_value_or_projection> ::= <moniker_uri> | <moniker_projection> | <pair_projection> | <current_projection>
<value_or_projection>         ::= <string_value> | <string_projection> | <moniker_projection> | <pair_projection> | <current_projection>

<number_operator>            ::= = | != | < | <= | > | >=
<moniker_relation_operator>  ::= @> | <@ | ?=

<path_pattern> ::=
    <path_step> [ / <path_step> ... ]

<uri_pattern> ::=
    <path_pattern_with_template_placeholders>

<path_step> ::=
    <kind>:<name>
  | <kind>:*
  | *:<name>
  | *
  | <kind>:/<regex>/
  | **
```

Operator precedence (loosest first): `=>`, `OR`, `AND`, `disjoint`,
`NOT`. Use parens to override.

### Parameters

`<expr>`
: A boolean assertion evaluated for one def or one ref, depending on the
  rule scope. A rule emits a violation when `<expr>` is false.

`<predicate>`
: A single test. It can compare a projection, count a domain, evaluate a
  quantifier, match a moniker path, require a derived URI, check for a
  moniker segment, or expand an alias.

`<string_projection>`
: A projection that yields text. `name`, `visibility`, `text`,
  `parent.*`, and `segment.*` are def-scope projections. Unprefixed
  `kind` is the current def kind in def scope and the ref kind in ref
  scope. Unprefixed `shape` is the current def shape in def scope and the
  source def shape in ref scope. `text` is available in def and ref scope
  when extraction provides a source span. `confidence`, `source.*`, and
  `target.*` are ref-scope projections.

`<number_projection>`
: A numeric projection. `lines` is the 1-indexed line span of the current
  def body. `start_line`, `end_line`, `start_byte`, and `end_byte` expose
  the current def/ref source position when extraction provides one.
  `depth` is the number of segments in the current def moniker.

`<number_expr>`
: A numeric literal, projection, cardinality, aggregate, collection size,
  entropy, or named metric. Numeric expressions can appear on either side
  of numeric operators and inside numeric aggregators.

`<domain_value_expr>`
: A domain plus the value extracted from each item. `mode` returns the most
  frequent value and `entropy` returns the normalized entropy of the value
  distribution. The preferred spelling is `mode(out_refs, target.parent)`;
  older projection spelling such as `mode(out_refs.target.parent)` is still
  accepted for compatibility.

`<collection_expr>`
: A multiset expression. A projection such as `method.name` evaluates the
  path for each item in the domain. `unique(...)` removes duplicates.
  `intersect`, `union`, and `diff` perform multiset algebra. Use
  `size(...)` to turn a collection into a number, or `subset` to compare
  two collections as multisets.

`<pair_projection>`
: A projection bound inside `pairs(...)` filters. `a` and `b` refer to the
  two items of the current pair. `a.name = b.name` compares their projected
  values; `a` or `b` without a suffix means the item's moniker when the
  item is a def or ref-backed value. Collection expressions inside a
  `pairs(...)` filter may also start from a pair binding. For example,
  `a.param.name` means the names of `param` children under pair item `a`.

`<moniker_projection>`
: A projection that yields a moniker URI. In def scope, `uri` and
  `moniker` are the current def. In ref scope, `uri`, `moniker`, and
  `source` are the ref source def; `source.parent` is the source def
  parent; `target` is the ref target; `target.parent` is the target
  moniker parent. Prefer `uri` in new rules and documentation; `moniker`
  remains accepted for compatibility with older rule packs.

`<segment_lookup>`
: Returns the first segment name with the requested kind, or `""` when the
  segment is absent. Use `segment(...)` in def scope and
  `source.segment(...)` / `target.segment(...)` in ref scope.

`<count_domain>`
: The collection inspected by `count`, `any`, `all`, or `none`.
  It accepts every `<item_domain>`, plus `pairs(D)`.

`<item_domain>`
: A collection of concrete local graph items.
  `<kind>` means direct child defs of that kind. `shape:<shape>` means
  direct child defs whose kind maps to the canonical shape.
  `descendants(D)` walks strict descendant defs matching a kind or shape
  domain, which lets combinators such as `pairs(descendants(fn))` reason across
  nested scopes. In project checks, descendant domains first filter the
  lightweight file-root moniker catalog, then lazily extract only files whose
  root is a strict descendant of the current owner. Languages return no
  cross-file candidates when their SDK cannot establish a file-root identity;
  there is no project-wide extraction fallback. `segment` means moniker
  segments. `out_refs` and `in_refs` mean refs whose source or target is the
  current def. In ref scope, `source.out_refs` and `source.in_refs` inspect refs
  attached to the current ref source def; `target.out_refs` and `target.in_refs`
  inspect refs attached to a locally resolved target def; `source.ancestors.out_refs` and
  `source.ancestors.in_refs` inspect refs attached to ancestor defs of that
  source. Aggregates, domain-value expressions, and collection projections use
  item domains; `pairs(D)` is only valid for `count`, `any`, `all`, and `none`.

`<current_projection>`
: Inside nested domain filters, `current.<projection>` refers to the item from
  the outer evaluation context. This lets a rule compare each iterated candidate
  with the item that opened the quantifier.

`<metric_name>`
: One of the local named metrics. `self` binds to the rule's owner def.
  `each` binds to the item currently evaluated by an aggregate; outside an
  aggregate, `self` and `each` both point to the current def.

`vertical_layout(...)`
: A dedicated layout predicate for Clean Code G10-style vertical separation.
  It evaluates direct child declarations from a def domain such as
  `shape:callable` or `method`. Supported policies are `public_first` and
  `private_after_first_use`; `max_gap = N` controls how far a private child
  may sit after its first same-owner caller before the owner is reported.
  Violations include current order, suggested order, and the first move.

`<kind>`
: A def kind accepted by the current language, such as `class`, `method`,
  `function`, `field`, or `enum_constant`, plus internal kinds such as
  `module`, `comment`, `param`, and `local`. Use `code-moniker langs
  <lang>` to inspect the vocabulary.

`<string_value_or_projection>`
: A string literal or another string projection. For `=` and `!=`, a
  quoted right-hand value is always a string literal. An unquoted
  right-hand token that names a projection is evaluated as that projection.

`<regex>`
: A Rust regular expression used by `=~` and `!~`.

`<number_operator>`
: Numeric comparison between numeric expressions.

`<moniker_value_or_projection>`
: A full moniker URI or another moniker projection. `moniker = target`
  compares the current/source moniker to the ref target moniker.

`<moniker_relation_operator>`
: Moniker relationship comparison. `@>` means the left moniker is an
  ancestor of the right moniker, `<@` means descendant, and `?=` performs
  asymmetric `bind_match` for cross-file symbol resolution. The right-hand
  side may be a literal URI or a moniker projection; inside a reference
  quantifier, `target @> current.target` compares the iterated target with the
  outer reference target.

`<string_value>`
: A bare or quoted string. Quote values that contain whitespace or boolean
  boundary tokens such as `AND`, `OR`, `disjoint`, or `=>`.

`<moniker_uri>`
: A full moniker URI parsed with the CLI scheme, usually
  `code+moniker://`.

`<path_pattern>`
: A slash-separated moniker path pattern. `**` matches zero or more
  segments; `*` matches one segment; `<kind>:/<regex>/` matches one segment
  of a fixed kind whose name matches the regex.

`has_segment( '<segment_kind>', '<segment_name>' )`
: Sugar for `moniker ~ '**/<segment_kind>:<segment_name>/**'`. In ref
  scope, `moniker` means the ref source def.

`$<alias_name>`
: Textual alias expansion from the effective alias table. The expanded
  expression is wrapped in parentheses before parsing.

## Semantics

### Operators

The op set is the moniker algebra plus comparison, regex, and collection
subset:

| Op    | Domain                | Meaning                                  |
| ----- | --------------------- | ---------------------------------------- |
| `=` `!=` | string / number / moniker | structural equality                   |
| `<` `<=` `>` `>=` | number       | numeric ordering                         |
| `=~` `!~` | string + regex    | regex match / no-match                   |
| `@>`  | moniker               | left is an ancestor of right             |
| `<@`  | moniker               | left is a descendant of right            |
| `?=`  | moniker               | asymmetric `bind_match` (per-lang arm)   |
| `~`   | moniker + path        | moniker matches the path pattern         |
| `subset` | collection         | left multiset is contained in right multiset |

### Booleans and implication

- `A AND B` — both true
- `A OR B` — at least one true
- `NOT A` — flip
- `A disjoint B` — equivalent to `NOT (A AND B)`. Reads as "A and B must not
  both hold for the same item". Symmetric: `A disjoint B` and
  `B disjoint A` are the same rule.
- `A => B` — equivalent to `(NOT A) OR B`. Reads as "when A holds, B must
  hold". The most common form for architectural rules — without it,
  conjunctive rules end up flagging every def that doesn't match the
  premise.

`disjoint` is not XOR: an item matching neither operand is valid. It binds
tighter than `AND` and `OR`, so a compound operand takes parentheses —
`(A OR B) disjoint (C AND D)`.

A chain excludes every pair, the way sets are pairwise disjoint:
`A disjoint B disjoint C` fails as soon as any two of the three hold, and
passes when at most one does.

Use it when a constraint has no source and no target — mutual exclusion is
symmetric, so writing it as two `=>` rules repeats the same policy twice:

```toml
[aliases]
package_a = "source ~ '**/dir:package-a/**' OR target ~ '**/dir:package-a/**'"
package_b = "source ~ '**/dir:package-b/**' OR target ~ '**/dir:package-b/**'"

[[refs.where]]
id = "package-a-and-package-b-do-not-import-each-other"
expr = "kind = 'imports_module' => $package_a disjoint $package_b"
```

A reference internal to either package matches one alias and passes; a
reference crossing the boundary in either direction matches both and fails.

### Quantifiers

`count(<count_domain>, <expr>?)` returns a cardinal and can be used anywhere a
number expression is accepted, including against another `count(...)`.
`any(<count_domain>, <expr>)`, `all(<count_domain>, <expr>)`, and
`none(<count_domain>, <expr>)` return booleans.

Domains:

| Domain      | Iterates over (relative to the current def/ref) |
| ----------- | ----------------------------------------------- |
| `ast`       | named AST nodes inside the current def subject  |
| `<KIND>`    | direct children defs of that kind               |
| `shape:<S>` | direct children defs of shape `S`               |
| `pairs(D)`  | unordered pairs of distinct items from domain `D` |
| `segment`   | segments of the moniker (top-down)              |
| `out_refs`  | refs whose source is the current def            |
| `in_refs`   | refs whose target is the current def            |
| `source.out_refs` | refs whose source is the current ref source def |
| `source.in_refs` | refs whose target is the current ref source def |
| `target.out_refs` | refs whose source is the current ref target def, when local |
| `target.in_refs` | refs whose target is the current ref target def, when local |
| `source.ancestors.out_refs` | refs emitted by ancestor defs of the current ref source |
| `source.ancestors.in_refs` | refs targeting ancestor defs of the current ref source |

`ast` is a count/quantifier domain, not a separate rule language. It reuses
`count`, `any`, `all`, `none`, boolean operators, messages, severities, and
reports. Its population is the strict named descendants of the exact AST node
corresponding to the current def subject; module subjects use the file root.
The subject itself is the scope, not an item returned by `ast`.

Inside an AST filter, these existing scalar projections refer to the iterated
syntax node:

| Projection | AST value |
| ---------- | --------- |
| `kind` | grammar-specific named node kind |
| `text` | exact source slice covered by the node |
| `parent.kind` | nearest named parent kind |
| `operator` | exact `operator` field slice when present (`==`, `!=`, `delete`, `+`, `++`, `+=`), else direct unnamed keyword token(s) (`let`, `const`, `var`, `get`, `set`, `readonly`, `async`, `static`, `abstract`, `declare`, or `type` on import/export nodes), space-joined when multiple, else `""` |
| `field` | Tree-sitter field name in the parent node (e.g. `pattern`, `value`, `return_type`), else `""` |
| `ancestors` | `/`-prefixed path of named ancestor kinds from document root down to nearest named parent |
| `children` | `,`-joined direct named non-extra children (comments skipped), formatted `<field>:<kind>` when fielded or `<kind>` otherwise |
| `start_byte` / `end_byte` | zero-based half-open source byte range |
| `start_line` / `end_line` | one-based inclusive source lines |
| `lines` | inclusive line count |

AST kind names are checked against the selected language grammar at
compilation. In this first version, `kind` and `parent.kind` require exact
names; regex comparisons on them are rejected, while `text` keeps its normal
regex operators. `rules show` exposes `ast` in the compiled rule's
`capabilities`; rules without that capability keep the ordinary graph-only
evaluation path.

```toml
[[ts.function.where]]
id = "no-switch"
expr = "none(ast, kind = 'switch_statement')"
```

Traversal and diagnostics are deterministic. `none(ast, filter)` points to the
first matching syntax node, `all(ast, filter)` points to the first failing node,
and an upper-bound `count(ast, filter)` violation points to the first match
beyond the allowed count when such a witness exists. This keeps a construction
ban or budget attached to the construction that caused it, while the violation
retains the current definition's moniker.

The `ast` domain requires a def subject and is rejected at compilation in ref
rules, aggregates, collections, pair domains, `mode`, `entropy`, and
`vertical_layout`. In this first version, an `ast` use nested below the filter or
numeric expression of another domain is also rejected at compilation. Parse
errors or syntax injections inside the current AST scope, or a def range that
cannot be mapped to one exact AST node, or a scope above the 100,000-node
traversal limit do not become an empty domain:
evaluation emits an explicit analysis diagnostic, and rule reports mark that
subject inconclusive. Errors and injections in a disjoint symbol scope do not
affect the current subject. With `--report`, a rule whose subject population is
empty receives a warning; if the population stays empty across the whole run,
the aggregate rule result is marked inconclusive.
Availability is checked only when evaluation reaches the AST branch. A false
`AND`, true `OR`, or false implication premise that already decides the rule
does not parse or diagnose an unreachable AST branch.

Every language registered by Code Moniker uses this same domain contract, but
the available kinds and analyzable scopes remain grammar- and extractor-
specific. A rule that names `switch_statement`, for example, must live in a
language namespace whose grammar defines that node kind. This is structural
source analysis only: it does not imply type resolution, dataflow,
control-flow, or cross-file catalog comparison.

The optional `<expr>` is evaluated with **the iterated item** as context,
so its projections refer to that item's attributes. For `segment`, only
`segment.kind` and `segment.name` are available. For ref domains, the full ref
scope (`kind`, `source.*`, `target.*`, `text`) is in scope. Use `current.*` to
compare that iterated item to the outer item that opened the domain filter.

Target-ref domains make correlated local graph checks possible without a separate
path language. For example, this expression counts thin methods whose sole private
free-function target has one caller and uses the method owner type:

```text
count(method,
  lines <= 13
  AND count(out_refs,
    kind = 'calls' AND target.kind = 'fn' AND target.visibility = 'private'
  ) = 1
  AND any(out_refs,
    kind = 'calls'
    AND target.kind = 'fn'
    AND target.visibility = 'private'
    AND count(target.in_refs, kind = 'calls') = 1
    AND any(target.out_refs,
      kind = 'uses_type'
      AND target = current.source.parent
    )
  )
)
```

Inside `target.out_refs`, `current` remains the call reference that opened the
nested domain. `current.source.parent` is therefore the owner of the calling
method. A non-local target yields an empty target-ref domain.

### Numeric analytics

Numeric aggregators evaluate a numeric expression once for each item of a
domain:

| Function | Meaning |
| -------- | ------- |
| `sum(D, E)` | sum of numeric values |
| `max(D, E)` / `min(D, E)` | maximum / minimum |
| `avg(D, E)` | arithmetic mean |
| `median(D, E)` | 50th percentile |
| `percentile(D, E, P)` | percentile `P`, from `0` to `100` |
| `stddev(D, E)` / `var(D, E)` | population standard deviation / variance |
| `cv(D, E)` | coefficient of variation, `stddev / abs(mean)` |
| `gini(D, E)` | Gini coefficient over non-negative numeric values |

Inside an aggregate, `each` binds to the iterated domain item and `self`
keeps pointing to the rule owner. This is useful for skew rules:

```toml
[[rust.struct.where]]
id   = "balanced-method-fanout"
expr = "count(method) >= 5 => cv(method, fan_out(each)) <= 0.6"
```

`entropy(D, E)` computes normalized entropy over any value expression,
not only numbers. `mode(D, E)` returns the most frequent value and can be
compared with `=` or `!=`. Both accept an optional third filter expression:
`entropy(D, E, F)` and `mode(D, E, F)` evaluate only domain items for which
`F` passes. The filter uses the same item-local `source`/`target` projections
as `count(D, F)`.

```toml
[[rust.struct.where]]
id   = "shared-field-usage"
expr = "count(field) >= 3 => avg(field, entropy(in_refs, source)) >= 0.5"

[[rust.method.where]]
id   = "feature-envy"
expr = "count(out_refs) >= 5 => mode(out_refs, target.parent) = source.parent"

[[rust.method.where]]
id   = "production-caller-entropy"
expr = "count(in_refs, NOT source ~ '**/module:tests/**') >= 6 => entropy(in_refs, source.parent, NOT source ~ '**/module:tests/**') >= 0.5"
```

### Collections and multisets

A collection projection such as `method.name`, `out_refs.target.parent`,
or `field.in_refs.source.parent` returns a multiset. Duplicates are kept
unless `unique(...)` is used.

Available collection operations:

| Expression | Meaning |
| ---------- | ------- |
| `unique(M)` | remove duplicate values |
| `size(M)` | multiset cardinality as a number |
| `M1 intersect M2` | multiset intersection, minimum count per value |
| `M1 union M2` | multiset union, maximum count per value |
| `M1 diff M2` | multiset difference, saturating count subtraction |
| `M1 subset M2` | true when every value count in `M1` is present in `M2` |

The DSL deliberately uses ASCII keywords for collection algebra.

```toml
[[ts.class.where]]
id   = "unique-method-names"
expr = "size(unique(method.name)) = size(method.name)"

[[ts.class.where]]
id   = "fields-have-matching-methods"
expr = "field.name subset method.name"
```

Collection projections are local. `field.in_refs.source.parent` starts
from each direct field, follows that field's local incoming refs, and then
projects the parent of each ref source.

### Pair domains

`pairs(D)` is accepted in `count`, `any`, `all`, and `none`. It enumerates
unordered pairs of distinct items from `D`. Within the filter, `a` and `b`
bind the two pair items.

```toml
[[ts.class.where]]
id   = "no-duplicate-method-names"
expr = "count(pairs(method), a.name = b.name) = 0"

[[ts.class.where]]
id   = "method-pairs-owned-by-class"
expr = "all(pairs(method), a.parent = self AND b.parent = self)"

[[ts.class.where]]
id   = "no-data-clumps"
expr = "count(pairs(method), size(a.param.name intersect b.param.name) >= 3) = 0"
```

For a domain with zero or one item, `count(pairs(D))` is `0`; `all` over
the pair domain is vacuously true, and `any` is false.

### Named local metrics

Named metrics are numeric expressions with an explicit binding:

| Metric | Local formula |
| ------ | ------------- |
| `fan_in(X)` | refs whose target is `X` |
| `fan_out(X)` | refs whose source is `X` |
| `wmc(X)` | direct callable children, weight 1 per callable |
| `rfc(X)` | direct callables plus distinct targets called by those callables |
| `cbo(X)` | distinct external namespace/type buckets coupled through refs of `X` or descendants |
| `lcom4(X)` | connected components among direct callables, linked by method calls or shared direct field use |
| `dit(X)` | longest local inheritance chain through `extends`, `inherits`, `inheritance`, or `subclasses` refs |
| `noc(X)` | local children that inherit from `X` through those same ref kinds |

`X` is either `self` or `each`. Metrics are local to the file graph under
check. They do not use project-wide linkage or cross-file resolution.

```toml
[[rust.struct.where]]
id   = "low-lack-of-cohesion"
expr = "count(method) >= 4 => lcom4(self) <= 1"

[[java.class.where]]
id   = "lanza-marinescu-bounds"
expr = "cbo(self) <= 14 AND rfc(self) <= 50 AND wmc(self) <= 47"

[[java.class.where]]
id   = "inheritance-bounds"
expr = "dit(self) <= 5 AND noc(self) <= 10"
```

### Projections

In **def scope**, the bare attribute refers to the current def:

| Projection      | Source                                       |
| --------------- | -------------------------------------------- |
| `name`          | bare callable name of the last segment       |
| `kind`          | def kind                                     |
| `shape`         | def's canonical shape (see below)            |
| `visibility`    | def visibility                               |
| `srcset`        | source-set segment (`main`, `test`, custom), or `""` |
| `lines`         | line count of the def's body                 |
| `depth`         | number of segments in the moniker            |
| `moniker`       | the moniker itself (operands: `=` `<@` `@>` `?=` `~`) |
| `parent.name`   | bare name of the moniker's penultimate segment |
| `parent.kind`   | kind of the moniker's penultimate segment    |
| `parent.shape`  | shape of the moniker's penultimate segment   |
| `segment(<K>)`  | name of the first segment of kind `K`, or `""` |

Files under common build layouts such as `src/main/...` and `src/test/...`
also carry a `srcset:main` or `srcset:test` segment near the start
of the moniker. This is useful for rules that apply only to production or
test sources, including languages such as Java where package canonicalization
otherwise replaces most path directories.

In **ref scope**, every projection is prefixed by `source.` or `target.`,
and an unprefixed `kind` refers to the ref kind (e.g. `calls`, `imports`,
`uses_type`, `implements`, `annotates`). Available projections on each
side: `name`, `kind`, `shape`, `visibility`, `srcset`, `moniker`, plus path matching
via `~` and `has_segment(...)` / `segment(...)`.

### Shape — the canonical kind grouping

`shape` collapses the 30+ per-language `kind` strings into five
language-agnostic buckets. It is the right projection for invariants that
hold *structurally* across languages, regardless of how each language
spells its keywords.

| Shape          | Kinds it covers                                                                 |
| -------------- | ------------------------------------------------------------------------------- |
| `namespace`    | `module`, `namespace`, `schema`, `impl`                                         |
| `type`         | `class`, `struct`, `interface`, `trait`, `enum`, `record`, `annotation_type`, `table`, `type`, `view`, `delegate` |
| `callable`     | `function`, `method`, `constructor`, `fn`, `func`, `procedure`, `async_function` |
| `value`        | `field`, `property`, `event`, `enum_constant`, `const`, `static`, `var`, `param`, `local` |
| `annotation`   | `comment`                                                                       |

```toml
# This block still iterates only over TypeScript classes, but the
# expression can speak in structural terms.
[[ts.class.where]]
id   = "class-name-pascalcase"
expr = "shape = 'type' => name =~ ^[A-Z][A-Za-z0-9]*$"

# Cross-language architectural rule expressed in shapes, not kinds.
[[refs.where]]
id   = "annotations-only-annotate"
expr = "source.shape = 'annotation' => kind = 'annotates'"
```

There is no top-level "all defs" scope. To cover several related kinds, use
a shape scope such as `[[shape.callable.where]]`; for one exact kind across
languages, use `[[default.<kind>.where]]` when a shared fallback rule is
acceptable.

The mapping table lives in `crates/core/src/core/shape.rs` and is the same one
exposed as the `shape` column of `graph_defs(code_graph)` in SQL — rules
written in shape terms transfer verbatim to ad-hoc queries against an
ingested `code_graph` corpus.

`target.visibility` requires that the ref's target is **resolved locally**
in the file under check. If the target is external (cross-file), that
projection is not applicable for the current ref and the atom is skipped
by the trivalent evaluator. Use `target.name` or `target ~ '<path>'` for
rules that should hold regardless of resolution status.

### Path patterns

`uri ~ '<path>'` (or `source ~ '...'`, `target ~ '...'`) matches a
moniker URI against a glob-like pattern composed of segments separated by
`/`. `moniker ~ '<path>'` is accepted as a compatibility alias for
`uri ~ '<path>'`:

| Step                 | Matches                                       |
| -------------------- | --------------------------------------------- |
| `module:domain`      | exact `(kind, name)` segment                  |
| `class:*`            | any name of that kind                         |
| `*:Foo`              | any kind with that name                       |
| `*`                  | exactly one segment, anything                 |
| `class:/^[A-Z][a-z]+Port$/` | regex on the name (kind fixed)         |
| `*:/^(api|web)$/`    | regex on the name, regardless of segment kind |
| `method:load*`      | a method whose name starts with `load`         |
| `external_*:driver` | kind starts with `external_`, name is `driver` |
| `**`                 | zero or more segments (positional wildcard)   |

A pattern is anchored at the moniker's root unless it starts with `**/`.
`<@ <uri>` (subtree) is equivalent to `~ '<segments-of-uri>/**'`.
Use segment regexes to collapse repeated path-pattern ORs when only the
segment name varies, for example
`target ~ '**/*:/^(api|web|controller)$/**'` instead of three separate
`target ~ ...` arms.

Within a kind or name, `*` matches zero or more characters of that segment.
The rest of the field is literal and the match covers the whole field.
Use backticks around the name for an exact match on a name containing
a slash or a literal `*`. Double an embedded backtick. For example,
``target ~ '**/external_pkg:`@example/driver`/**'`` matches a scoped package.

### Derived requirements

`require('<uri-pattern>')` asserts that a derived URI exists. It is meant
for correlated-existence rules: the current symbol determines the address
of another required resource or symbol.

```toml
[[rust.enum.where]]
id = "command-variants-have-command-modules"
expr = """
uri ~ '**/module:args/enum:Command' => all(enum_constant,
  require("**/dir:crates/dir:cli/dir:src/dir:{name.snake}/module:mod")
)
"""
message = "CLI command variant `{name}` must have an owning module."
```

The pattern is rendered in the current item context. Supported template
placeholders are `{name}` and `{name.snake}`. In the example above, enum
constant `Stats` requires a `dir:stats/module:mod` URI.

`require(...)` is declarative from the rule author's point of view, but
the runner may resolve the expected URI lazily. In `check --file` mode, it
must not turn the invocation into a full project scan; it should resolve
only the concrete target files implied by the rendered requirement. A
repo-scoped `check` remains the completeness gate for edits that do not
touch the source symbol that drives the rule.

### Aliases

```toml
[aliases]
domain = "uri ~ '**/module:domain/**'"
infra  = "uri ~ '**/module:infrastructure/**'"
port   = "uri ~ '**/interface:/Port$/'"
```

A `$name` reference is substituted **textually** (wrapped in parens to
preserve precedence) before parsing. Aliases may reference other aliases
provided there is no cycle; unknown aliases and cycles are reported at
config load time.

The root `.code-moniker.toml` defines global aliases. A
`code-moniker.fragment.toml` can also define `[aliases]`; those names are
local to the fragment source file and are namespaced during merge. For a
fragment `fragment = "ui"`, local alias `panels` is stored as effective
alias `ui_panels`, and `$panels` in that fragment's rules or aliases is
rewritten to `$ui_panels`. Fragment aliases may reference global aliases.
They may also reference other local aliases. A fragment alias cannot
shadow an existing alias name, and its effective namespaced key cannot
collide with another alias. Aliases shared by several fragments should be
defined in the root `.code-moniker.toml`.

Because substitution is textual, an alias bundles **both** its
projection and its right-hand side. An alias written for def scope
(`uri ~ '...'`) can't be reused in ref scope by writing
`source $domain` — that would expand to `source (uri ~ '...')`
which is malformed. For ref-scope rules, write `source ~ '...'`
explicitly, or define separate aliases per scope (`src_domain`,
`tgt_domain`).

## Configuration topology

```
[aliases]                                  # optional, top-level
<name> = "<expr-or-fragment>"

[[<lang>.<kind>.where]]                    # def-scoped, lang-specific
id      = "..."
expr    = "..."
severity = "error"                         # optional; "error" (default) or "warn"
message = "..."                            # optional; templates are rendered
rationale = "..."                          # optional; rules-show metadata

[[shape.<shape>.where]]                    # def-scoped, cross-language shape
[[<lang>.shape.<shape>.where]]             # def-scoped, lang-specific shape
[[refs.where]]                             # ref-scoped, poly-lang
[[<lang>.refs.where]]                      # ref-scoped, lang-specific
[[workspace.symbol.where]]                 # symbol-scoped, full inventory
[[workspace.group.where]]                  # grouped full-inventory symbols
[[workspace.path]]                         # bounded source -> target paths, optionally via a mandatory boundary
[[workspace.cycle]]                        # Tarjan SCC cycle detection (module or symbol scope)
[[lang.where]]                             # multi-language expansion via `langs = [...]` + one of `kind`, `shape`, or `refs = true`

[<lang>.<kind>]
require_doc_comment = "public"             # spatial rule, outside `where`
```

Merge: with `--default-rules on`, embedded defaults load first, followed by
any opted-in built-in presets (`presets = ["modern-web"]`, `presets = ["functional"]` in
`.code-moniker.toml` or `--preset <NAME>` on the CLI; see
`code-moniker rules presets`). User TOML then merges on top by rule id
(replace in place) or appends new rules. `require_doc_comment`
overrides if set. Aliases from the user merge on top of embedded ones with
the same replace-by-name rule. With `--default-rules off`, embedded defaults
are skipped (opted-in presets still load if requested), and no embedded default
alias remains available unless the user TOML defines it again.
`check --rules-inline <TOML>` accepts the
same TOML shape as a command-line overlay; inline overlays merge after the
project file and discovered fragments, in command-line order.
`workspace.source_group` is structural workspace configuration, not a rule
overlay: it is accepted only in the canonical root `.code-moniker.toml` and is
rejected in inline, standalone, and fragment sources.

The same file can also declare `[[views]]`. A view URI is
`workspace/views/<view.id>` from the `workspace/views` listing — not the
`fragment` field and not the file path. View `symbols` entries are identity
suffixes scoped to the fragment directory, not compact monikers. See
`code-moniker rules learn fragments`.

Fragments use the file name `code-moniker.fragment.toml` below the canonical
root `.code-moniker.toml` directory. A differently named `--rules` file is
standalone and does not discover sibling fragments:

```toml
fragment = "domain"                         # required
enabled = true                              # optional, default true

[aliases]                                  # optional, local to this fragment
domain = "source ~ '**/dir:domain/**'"

[[refs.where]]
id      = "domain-is-infrastructure-free"  # required in fragments
expr    = "$domain => NOT target ~ '**/dir:infrastructure/**'"
message = "Domain code should stay independent from infrastructure."
```

Fragments are merged after `.code-moniker.toml`. They do not support
overrides: a rule collision is an error. A fragment rule id is local and
gets the fragment id injected before it enters the effective config, so
the example rule id is `refs.domain.domain-is-infrastructure-free`. Disabled fragments
remain visible in `rules show` but contribute no active rules or aliases.

`message` is rendered as the optional violation explanation. `severity`
accepts `"error"` or `"warn"` and defaults to `"error"` when omitted.
Warning rules are reported but do not make `check` exit `1` unless another
error-severity rule fails or a file read error occurs. `rationale` is
optional architectural context shown by `rules show`; it is not emitted as
a check violation explanation. Def rule messages can use `{name}`,
`{name.snake}`, `{kind}`, `{moniker}`, `{expr}`, `{value}`, `{expected}`
and the aliases `{pattern}`, `{lines}`, `{limit}`, `{count}`. Ref rule
messages can use `{kind}`, `{source.name}`, `{source.kind}`, `{source.shape}`,
`{source.moniker}`, `{target.name}`, `{target.kind}`, `{target.shape}`,
`{target.moniker}`, `{atom}`, `{actual}`, and `{expected}`. Workspace group
messages can use `{group}`, `{members}`, `{expr}`, `{observations}`, and
`{evaluation_error}`. The default group diagnostic always includes evaluated
observations and line-range coverage, even when the custom message omits these
tokens.

## Recipes and suppression directives

Worked examples for layer boundaries, DDD contracts, adapters, test modules,
and doc comments live in the [recipes section of check](check.md#recipes).
Executable catalog scenarios live in [samples/catalog](../../samples/catalog),
with one scenario per supported language or rule family. They are also embedded
in the progressive CLI knowledge base: run `code-moniker rules learn` for the
Markdown summary, follow its section commands, and use
`code-moniker rules learn <name>` to print the canonical executable document.
The cross-language [AST source-structure recipe](../../samples/catalog/ast.cm.md)
demonstrates construction bans, assertion budgets, JSX attribute policies, and
an unsafe-code boundary through the same quantifier DSL.
Use `code-moniker rules learn --format json` when a tool needs the complete
inventory rather than progressive human navigation.
Workspace inventory, group and transitive-path roots have dedicated catalog
scenarios linked in [Workspace roots](#workspace-roots). Focused executable DSL
learning scenarios live in [samples/learn](../../samples/learn), including
[taxonomy](../../samples/learn/taxonomy.cm.md) for architectural patterns,
components, scoped components, aliases, and diagnostic interpretation, and
[fragments](../../samples/learn/fragments.cm.md) for view URIs and namespaced
rule ids. [languages](../../samples/learn/languages.cm.md) indexes the parser
tags, while the [TypeScript-family namespace scenario](../../samples/catalog/typescript-family-namespaces.cm.md)
proves why TS, TSX, JS, and JSX share an analysis ecosystem but keep independent rules. Agent
workflow routing lives in
`agents/skills/code-moniker/SKILL.md`.
Suppression directives live in [suppressions](check.md#suppressions). They
use this grammar; no new construct is introduced.

## Local and workspace graph boundaries

Local def/ref roots still evaluate only the extracted file graph. Their named
metrics and domains keep their original local meaning. Workspace roots add
cross-file inventory, structural predicates over resolved symbols and
references, direct linked-reference counts, and bounded transitive path
constraints without changing local-rule behavior.

The workspace DSL does not yet expose dataflow, taint,
resource-acquisition semantics, historical co-change, or unbounded transitive
closure. Path rules are intentionally bounded and confidence-aware.
`[[workspace.cycle]]` detects circular dependencies via iterative `O(V + E)`
Tarjan SCC extraction with deterministic shortest elementary cycle witnesses
(`{cycle}`, `{length}`, `{scope}`), supporting `scope = "module"` (default;
relations `["imports_module", "imports_symbol", "reexports"]`) or `"symbol"`
(relations `["calls", "method_call"]`), optional T1 `members`, `allow_self`,
`min_coverage`, `max_cycles` (default `32`), and `require_non_empty`.

### TypeScript / TSX / JSON extraction guarantees

- **TS 5.0 `export type *`** (`export type * from '...'` and `export type * as ns from '...'`): byte-length-preserving parse fallback masks only `type` on parse error so AST rules stay error-free and `reexports` refs still emit with unchanged byte offsets.
- **JSONC trailing commas**: byte-length-preserving parse fallback masks valid trailing commas before `}` or `]` on parse error while leaving malformed JSON (`{,}`, `[,]`) in error state; comments (`//`, `/* */`) are accepted natively.
- **TS `namespace` & merged `interface`**: `internal_module` emits `kind = "namespace"` defs (`public` if exported, `module` otherwise; dotted `namespace A.B` emits `namespace:A.B`). Repeated `interface Foo` declarations in the same scope emit `interface:Foo`, `interface:Foo~2`, `interface:Foo~3`.
- **TS `signature`**: callables emit `[const|let|var ] [async ] [get|set ] [* ] (<slots>)[: <NormalizedReturnType>]` (falling back to `variable_declarator` type annotations on typed arrows); top-level bindings emit `<const|let|var>[: <NormalizedType>]`; fields emit `[readonly][: <NormalizedType>]`.

### Signatures and ordered prefixes

`signature`, `source.signature` and `target.signature` expose the extractor's
stored signature as text. Collection projections also accept `.signature`.
Signatures are language-specific data; an absent signature is an empty string.
An unresolved reference target has no signature value.

`A prefix B` compares the complete ordered sequence A with the beginning of B,
including duplicate values. Direct child projections follow source position,
so ordinal 10 does not sort before ordinal 2. An empty sequence is a prefix of
any sequence. `subset` retains its existing multiset semantics.
`current.<domain>.<projection>` selects children of the enclosing item in a
nested filter; for references, child domains belong to the source definition.
For example, inside a `target.in_refs` filter:

```text
current.constraint_column.signature prefix index_key.signature
```

The complete SQL example is `samples/sql-indexes/rules.toml`. It uses a
`[[workspace.symbol.where]]` rule, evaluated against the published index and
resolved linkage (`t2_structure`). `any`, `all`, `none`, filtered `count`, `size`,
child-kind/shape domains, incoming/outgoing reference traversal, signatures,
`current` projections and `prefix` work across source documents in this scope.
The shared boolean and value-comparison evaluator preserves local DSL semantics.
Explicit `member_of` relations define semantic ownership and take precedence
over lexical parents when building workspace child domains. This keeps table
constraints and indexes discoverable as children even when their declarations
arrive independently. An ambiguous owner makes the corresponding child set
uncertain. Source byte ranges retained in the index determine child order. `prefix` accepts
direct child projections, not multiset algebra with no ordering contract.
Each compared sequence must have source positions in a single declaration
document; independent declarations in different documents have no implicit
relative order. The two sequences may of course come from different documents
(as do a foreign key and its index).

Only resolved relations count as structural evidence. An unresolved target or
an uncertain incoming set propagates an inconclusive result; a definite witness
can still establish `any`, and a counterexample can disprove `all`. These
structural assertions require resolved evidence even when a lower linkage
coverage threshold is configured for reference-count rules. The report includes
`verdict` and `inconclusive`; callers must check them before claiming coverage.
The selected workspace/file universe limits rule subjects, while dependency
traversal uses the complete snapshot. Statements are never concatenated or
reparsed for evaluation. Unsupported local-only features (AST, source text,
layout and local metrics) remain rejected in workspace predicates.
