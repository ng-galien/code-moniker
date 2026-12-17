# `code-moniker langs` and `shapes`

Two discovery commands. They take no path and produce no side effect — they print the vocabulary the CLI recognises. Useful for building `--kind` / `--shape` filters on [extract](extract.md) or for writing rules with the [rule DSL](check-dsl.md).

## `langs`

```
code-moniker langs [TAG] [--format text|json]
```

| Form                       | Output                                                  |
| -------------------------- | ------------------------------------------------------- |
| `code-moniker langs`       | every supported tag, one per line                       |
| `code-moniker langs <TAG>` | kinds grouped by shape + accepted visibilities for that lang |

Supported tags:

| Tag      | Extensions        |
| -------- | ----------------- |
| `ts`     | `.ts` `.mts` `.cts` |
| `tsx`    | `.tsx`            |
| `js`     | `.js` `.mjs` `.cjs` |
| `jsx`    | `.jsx`            |
| `astro`  | `.astro`          |
| `rs`     | `.rs`             |
| `java`   | `.java`           |
| `python` | `.py` `.pyi`      |
| `go`     | `.go`             |
| `c`      | `.c` `.h`         |
| `cs`     | `.cs`             |
| `sql`    | `.sql` `.plpgsql` |
| `markdown` | `.md` `.markdown` |
| `json` | `.json` |
| `yaml` | `.yaml` `.yml` |
| `css` | `.css` |
| `html` | `.html` `.htm` |

The `ts`, `tsx`, `js`, and `jsx` tags expose independent rule sections and
moniker languages. They deliberately share one TypeScript-family extraction,
SDK, `package.json`, and linkage ecosystem so imports continue to resolve
across file variants; TSX and JSX select the JSX-capable grammar.
Run `code-moniker rules learn languages` for an executable four-file example,
then use `rules learn typescript`, `tsx`, `react`, `javascript`, or `jsx` for
the language and framework recipes.

Astro uses `astro.*` rule sections, the TypeScript parser for frontmatter,
and the same linkage ecosystem for local imports. A component's module
moniker keeps its `.astro` suffix so it can be distinguished from TypeScript
files with the same basename.

Rust deliberately has different public names at two layers: `rs` is the parser
and moniker tag, while Rust rule sections use `rust.*`. Standalone `plpgsql` is
accepted by on-demand syntax parsing and injected PostgreSQL bodies, but graph
rules over indexed database definitions use the `sql.*` namespace. See
`code-moniker rules learn plpgsql` for that boundary.

```
$ code-moniker langs rs
lang: rs
kinds:
  namespace:  impl, module
  type:       enum, struct, trait, type
  callable:   fn, method
  value:      const, local, param, static
  annotation: comment
  ref:        annotates, calls, di_register, di_require, extends, implements,
              imports_module, imports_symbol, instantiates, method_call, reads,
              references, reexports, uses_type, writes
visibilities: public, private, module
```

The kind union is `<lang>.allowed_kinds()` plus the cross-language ref kinds every extractor emits. Languages without access modelling report `visibilities: (none — ignored by this language)`.

Markdown, JSON, YAML, CSS and HTML expose structural definitions without access visibility.
See [document monikers](extract.md#document-and-data-formats) for kinds and identity conventions.

## `shapes`

```
code-moniker shapes [--format text|json]
```

Every `kind` an extractor emits belongs to exactly one shape; refs share `ref` as marker.

| Shape        | Examples                                                                |
| ------------ | ----------------------------------------------------------------------- |
| `namespace`  | `module`, `namespace`, `schema`, `impl`                                 |
| `type`       | `class`, `struct`, `enum`, `interface`, `trait`, `table`, `view`, …     |
| `callable`   | `function`, `method`, `constructor`, `procedure`, `async_function`      |
| `value`      | `field`, `column`, `constraint`, `trigger`, `const`, `param`, `local`, … |
| `annotation` | `comment`                                                               |
| `ref`        | `calls`, `imports_*`, `extends`, `uses_type`, … (every ref kind)        |

Shapes back the `--shape` filter on `extract` and the `shape` projection in `check`. Use them when a rule must match across languages — `--shape callable` picks up `fn`, `method`, `function`, `constructor` in one shot.

Source of truth: `code_moniker_core::core::shape::Shape`. Adding a kind requires it to map to one of the six variants; enforced by `every_allowed_kind_has_a_shape` in `crates/core/src/lang/mod.rs`.
