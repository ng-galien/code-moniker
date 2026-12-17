# On-demand syntax tree

Code Moniker can return a bounded Tree-sitter syntax tree directly from source
text, or for one indexed source file or symbol. Parsing happens only for the
request; the source and tree are not stored in the workspace index.

Supported language tags are `rs`, `ts`, `tsx`, `js`, `jsx`, `astro`, `java`, `python`,
`go`, `c`, `cs`, `sql`, `markdown`, `json`, `yaml`, `css`, `html`, and standalone `plpgsql`. The request delegates parsing
to the same language SDK contract as semantic extraction. A language produces
one `ParsedDocument`; both the graph extractor and the AST renderer consume it.

`ParsedDocument` can include embedded-language trees. PostgreSQL functions,
procedures, and `DO` blocks declared with `LANGUAGE plpgsql` or `LANGUAGE sql`
therefore expose their body below the host `dollar_quoted_string` instead of
leaving it as an opaque leaf. PL/pgSQL bodies also expose nested SQL statement
and expression regions. An injected root carries its language, entry point and
local error state, for example `[plpgsql,entry:block,injected-error:false]`;
all byte ranges and positions remain relative to the original `.sql` source.
Astro exposes the TypeScript frontmatter as an injected `script` below the
frontmatter node, with coordinates in the original `.astro` file.

Entry points describe how a region was parsed: `script` for a SQL body,
`block` for PL/pgSQL, `statement` for a complete nested query, and `expression`
for an expression fragment. `has_error` belongs to that injected region, so an
inner SQL error does not make the containing host tree invalid.

## MCP client

For stateless parsing, pass source text and its language:

```text
code_moniker_read
  language:"plpgsql"
  source:"DECLARE total numeric; BEGIN total := 1; RETURN total; END;"
```

This executes `syntax.parse` before workspace snapshot loading. It requires no
file, moniker, refresh, or prior indexing and does not persist the source. An
optional `uri` is only a parser filename hint; use `snippet.tsx` when TSX
grammar selection matters.

To parse current indexed source instead, pass its URI:

```text
code_moniker_read
  uri:"crates/core/src/lang/mod.rs"
  ast:true
  max_depth:6
  max_nodes:20
```

`uri` accepts:

- a workspace-relative source path;
- an absolute source path, useful when multiple workspace roots contain the
  same relative path;
- a compact or canonical moniker returned by `code_moniker_symbols`;
- a symbol id.

A file path selects the whole file. A symbol moniker or symbol id selects the
smallest matching declaration.

### MCP request fields

| Field | Type | Default | Accepted values |
| --- | --- | --- | --- |
| `uri` | string | optional for direct text; required for indexed reads | parser filename hint, file path, moniker, or symbol id |
| `source` | string | none | direct source text; requires `language` and implies `syntax.parse` |
| `language` | string | none | parser tag for `source`; requires `source` |
| `ast` | boolean | `false` | required only when `uri` selects indexed source |
| `max_depth` | integer | `6` | `>= 0`; client-selected traversal limit |
| `max_nodes` | integer | selected text budget or `500` in JSON | `>= 1`. Text is capped at the budget. JSON honors the explicit limit. |
| `named_only` | boolean | `true` | `false` includes punctuation and anonymous grammar nodes |
| `include_text` | boolean | `false` | attaches normalized source text to leaf nodes |
| `max_text_chars` | integer | `80` | `0..=1000`, used only with `include_text:true` |

Direct source is limited to 1 MiB. The normal MCP output contract still
applies: `compact:true` and `budget:"small"` are the defaults. The budget is a
structural volume profile; syntax-tree depth and node limits are applied before
the response is rendered.

Text reads default to and are capped at `20` nodes for `small`, `80` for
`medium`, and `500` for `full`. Programmatic clients can call
`code_moniker_read` with `format:"json"` and an explicit `max_nodes` to
receive a larger tree in `structuredContent`. JSON uses `500` when the
caller omits `max_nodes`. The generic `code_moniker_query` tool retains
its exploration budgets for syntax requests.

`max_depth` remains client-selected. Both the dedicated JSON read and the
typed daemon query let clients choose a node limit that fits their latency
and memory constraints. Read `truncated`, `emitted_nodes`, and `total_nodes`
to establish coverage before processing the tree.

### MCP response

Indexed response:

```text
uri: syntax.tree
completeness: bounded
file: crates/core/src/lang/mod.rs
language: rs
focus: crates/core/src/lang/mod.rs
nodes: 20/1571 max_depth:3 parse_error:false
tree:
- source_file 1:0-470:0
  - mod_item 1:0-1:23
    - visibility_modifier 1:0-1:3
    - identifier 1:8-1:22
```

`completeness` is `full` when every node under the selected root was emitted,
and `bounded` when a depth or node limit omitted part of the tree.
`nodes` is `emitted_nodes/total_nodes`. Positions use one-based lines and
zero-based UTF-8 byte columns. Nodes can carry a language marker such as
`plpgsql`, plus `anonymous`, `error`, or `missing` flags. Leaf text appears
only when requested.

A direct parse has the same tree shape but starts with `uri: syntax.parse`;
`file` and `focus` contain the supplied parser hint or a generated name such as
`snippet.plpgsql`.

## TypeScript daemon client

`@code-moniker/client` exposes the same protocol through its typed generic
query method:

```ts
const parsed = await client.queryData(
	{
		op: "syntax_parse",
		language: "plpgsql",
		source: "BEGIN RETURN 1; END;",
		uri: null,
		max_depth: 6,
		max_nodes: 100,
		named_only: true,
		include_text: false,
		max_text_chars: 80,
	},
	"syntax_tree",
);

const tree = await client.queryData(
	{
		op: "syntax_tree",
		workspace: null,
		focus: "crates/core/src/lang/mod.rs",
		max_depth: 6,
		max_nodes: 100,
		named_only: true,
		include_text: false,
		max_text_chars: 80,
	},
	"syntax_tree",
);
```

The result is a generated `SyntaxTreeResult`:

```ts
interface SyntaxTreeResult {
	file: string;
	language: string;
	focus: string;
	focus_line_range?: [number, number] | null;
	root: SyntaxNodeDto;
	emitted_nodes: number;
	total_nodes: number;
	max_depth: number;
	truncated: boolean;
	has_error: boolean;
}

interface SyntaxNodeDto {
	kind: string;
	language?: string | null;
	entry_point?: "script" | "block" | "statement" | "expression" | null;
	has_error?: boolean | null;
	named: boolean;
	error: boolean;
	missing: boolean;
	byte_range: [number, number];
	start: { line: number; column: number };
	end: { line: number; column: number };
	text?: string | null;
	children: SyntaxNodeDto[];
}
```

`language`, `entry_point`, and `has_error` are omitted for ordinary nodes and
present at the root of an injected region. `entry_point` identifies the grammar
contract used for that region; `has_error` reports the injected tree's own parse
state independently from the containing document.

The TypeScript client exposes the same contract through `client.syntax.tree()`
and `client.syntax.parse()`.

## Errors

The typed daemon response uses stable error codes:

| Code | Meaning |
| --- | --- |
| `source_not_found` | no indexed source matches the requested path |
| `source_ambiguous` | the relative path exists in more than one selected root |
| `symbol_not_found` | the moniker or symbol id does not resolve |
| `symbol_not_in_workspace` | the symbol is outside the selected workspace |
| `syntax_language_unsupported` | the indexed source has no supported parser |
| `syntax_source_too_large` | direct source exceeds 1 MiB |
| `invalid_syntax_node_limit` | `max_nodes` is `0` |
| `invalid_syntax_text_limit` | `max_text_chars` exceeds 1000 |
| `syntax_tree_empty` | the parser produced no renderable root |

The MCP schema rejects invalid field types and out-of-range values before
running the query.

## Authoritative artifacts

- MCP request and rendered Markdown response:
  `crates/cli/src/mcp/tools/read.rs`
- Typed Rust query and response DTOs:
  `crates/query/src/lib.rs`
- Generated JSON Schema:
  `docs/schema/daemon.schema.json`
- Generated TypeScript types:
  `packages/client/src/generated.ts`
