use code_moniker_core::core::code_graph::CodeGraph;
use code_moniker_core::core::moniker::MonikerBuilder;
use code_moniker_core::core::uri::to_uri;
use code_moniker_core::lang::{LangExtractor, assert_conformance, ts};

fn extract_ts(uri: &str, source: &str, deep: bool) -> CodeGraph {
	let anchor = MonikerBuilder::new().project(b"app").build();
	let graph =
		<ts::Lang as LangExtractor>::extract(uri, source, &anchor, deep, &ts::Presets::default());
	assert_conformance::<ts::Lang>(&graph, &anchor);
	graph
}

fn extract_tsx(uri: &str, source: &str, deep: bool) -> CodeGraph {
	let anchor = MonikerBuilder::new().project(b"app").build();
	let graph = <ts::TsxLang as LangExtractor>::extract(
		uri,
		source,
		&anchor,
		deep,
		&ts::Presets::default(),
	);
	assert_conformance::<ts::TsxLang>(&graph, &anchor);
	graph
}

fn def_by_suffix<'a>(
	graph: &'a CodeGraph,
	suffix: &str,
) -> &'a code_moniker_core::core::code_graph::DefRecord {
	let defs: Vec<_> = graph.defs().collect();
	defs.into_iter()
		.find(|d| to_uri(&d.moniker, &Default::default()).ends_with(suffix))
		.unwrap_or_else(|| {
			let all: Vec<_> = graph
				.defs()
				.map(|d| to_uri(&d.moniker, &Default::default()))
				.collect();
			panic!("missing def ending with `{suffix}` in {all:#?}");
		})
}

#[test]
fn ts_and_tsx_parse_export_type_star_and_emit_reexports() {
	let source = concat!(
		"// comment: export type * from './ignored'\n",
		"const note = \"export type * from './also-ignored'\";\n",
		"const tpl = `prefix ${1} export type * from './tpl-ignored'`;\n",
		"export type * from './types';\n",
		"export type * as TypesNs from './ns-types';\n",
		"export const ok = 1;\n",
	);

	let ts_doc = <ts::Lang as LangExtractor>::parse("index.ts", source);
	assert!(
		!ts_doc.primary().root_node().has_error(),
		"TS 5.0 export type * must parse cleanly"
	);
	let tsx_doc = <ts::TsxLang as LangExtractor>::parse("index.tsx", source);
	assert!(
		!tsx_doc.primary().root_node().has_error(),
		"TSX 5.0 export type * must parse cleanly"
	);

	let graph = extract_ts("src/index.ts", source, false);
	let reexports: Vec<_> = graph
		.refs()
		.filter(|r| r.kind == b"reexports")
		.map(|r| {
			(
				to_uri(&r.target, &Default::default()),
				String::from_utf8_lossy(&r.alias).into_owned(),
			)
		})
		.collect();
	assert!(
		reexports
			.iter()
			.any(|(t, a)| t.ends_with("/dir:src/module:types") && a.is_empty()),
		"missing bare export type * reexport: {reexports:#?}"
	);
	assert!(
		reexports
			.iter()
			.any(|(t, a)| t.ends_with("/dir:src/module:ns-types") && a == "TypesNs"),
		"missing aliased export type * as reexport: {reexports:#?}"
	);
	assert_eq!(
		reexports.len(),
		2,
		"comment/string/template occurrences must not emit reexports: {reexports:#?}"
	);

	// Byte offsets of following declarations must stay exact on the original source.
	let ok = def_by_suffix(&graph, "/const:ok");
	let (s, e) = ok.position.expect("ok position");
	assert_eq!(&source[s as usize..e as usize], "ok = 1");

	// Genuine syntax errors must remain flagged.
	assert!(
		<ts::Lang as LangExtractor>::parse("broken.ts", "export type * ;")
			.primary()
			.root_node()
			.has_error()
	);
}

#[test]
fn ts_extracts_namespaces_nested_dotted_and_inner_visibility() {
	let source = concat!(
		"export namespace Outer {\n",
		"  const hidden = 1;\n",
		"  export const shown = 2;\n",
		"  export function run(x: number): number { return x + hidden; }\n",
		"  export namespace Inner {\n",
		"    export const deepVal = 3;\n",
		"  }\n",
		"}\n",
		"namespace A.B {\n",
		"  export const leaf = 4;\n",
		"}\n",
	);
	let graph = extract_ts("ns.ts", source, false);

	let outer = def_by_suffix(&graph, "/module:ns/namespace:Outer");
	assert_eq!(outer.kind, b"namespace");
	assert_eq!(outer.visibility, b"public");

	let hidden = def_by_suffix(&graph, "/namespace:Outer/const:hidden");
	assert_eq!(hidden.visibility, b"module");

	let shown = def_by_suffix(&graph, "/namespace:Outer/const:shown");
	assert_eq!(shown.visibility, b"public");

	let run = def_by_suffix(&graph, "/namespace:Outer/function:run(x:number)");
	assert_eq!(run.visibility, b"public");
	assert_eq!(run.signature, b"(x:number): number");

	let inner = def_by_suffix(&graph, "/namespace:Outer/namespace:Inner");
	assert_eq!(inner.kind, b"namespace");
	assert_eq!(inner.visibility, b"public");
	def_by_suffix(&graph, "/namespace:Outer/namespace:Inner/const:deepVal");

	let dotted = def_by_suffix(&graph, "/module:ns/namespace:A.B");
	assert_eq!(dotted.kind, b"namespace");
	assert_eq!(dotted.visibility, b"module");
	let leaf = def_by_suffix(&graph, "/namespace:A.B/const:leaf");
	assert_eq!(leaf.visibility, b"public");
}

#[test]
fn ts_merges_duplicate_interfaces_with_occurrence_suffix() {
	let source = concat!(
		"export interface Foo { a: number; }\n",
		"export interface Foo { readonly b: string; }\n",
		"export interface Foo { c: boolean; }\n",
		"export function use(f: Foo): Foo { return f; }\n",
	);
	let graph = extract_ts("merge.ts", source, false);

	let f1 = def_by_suffix(&graph, "/module:merge/interface:Foo");
	let f2 = def_by_suffix(&graph, "/module:merge/interface:Foo~2");
	let f3 = def_by_suffix(&graph, "/module:merge/interface:Foo~3");
	assert_eq!(f1.kind, b"interface");
	assert_eq!(f2.kind, b"interface");
	assert_eq!(f3.kind, b"interface");

	def_by_suffix(&graph, "/interface:Foo/field:a");
	let b = def_by_suffix(&graph, "/interface:Foo~2/field:b");
	assert_eq!(b.signature, b"readonly: string");
	def_by_suffix(&graph, "/interface:Foo~3/field:c");

	assert!(
		graph.refs().any(|r| r.kind == b"uses_type"
			&& to_uri(&r.target, &Default::default()).ends_with("/interface:Foo")),
		"type resolution must still target the first interface:Foo declaration"
	);
}

#[test]
fn ts_and_tsx_populate_structural_signatures() {
	let source = concat!(
		"export const c = 1;\n",
		"export let l: number = 2;\n",
		"export var v: readonly string[] = [];\n",
		"export const arrow = (x: number): readonly string[] => [];\n",
		"export let asyncArrow = async (x: string): Promise<void> => {};\n",
		"export const typedArrow: (x: number) => boolean = (x) => x > 0;\n",
		"export function* gen(n: number): Generator<number> { yield n; }\n",
		"export async function* asyncGen(n: number): AsyncGenerator<number> { yield n; }\n",
		"export class Box {\n",
		"  readonly id: string = '';\n",
		"  mut: number = 0;\n",
		"  readonly bare = 1;\n",
		"  plain = 2;\n",
		"  constructor(id: string) {}\n",
		"  get value(): number { return this.mut; }\n",
		"  set value(next: number) { this.mut = next; }\n",
		"  async fetch(): Promise<string> { return this.id; }\n",
		"}\n",
		"export interface I {\n",
		"  readonly tag: string;\n",
		"  label: string;\n",
		"}\n",
	);
	let graph = extract_ts("sigs.ts", source, false);

	assert_eq!(def_by_suffix(&graph, "/const:c").signature, b"const");
	assert_eq!(def_by_suffix(&graph, "/const:l").signature, b"let: number");
	assert_eq!(
		def_by_suffix(&graph, "/const:v").signature,
		b"var: readonly string[]"
	);
	assert_eq!(
		def_by_suffix(&graph, "/function:arrow(x:number)").signature,
		b"const (x:number): readonly string[]"
	);
	assert_eq!(
		def_by_suffix(&graph, "/function:asyncArrow(x:string)").signature,
		b"let async (x:string): Promise<void>"
	);
	assert_eq!(
		def_by_suffix(&graph, "/function:typedArrow(x)").signature,
		b"const (x): (x: number) => boolean"
	);
	assert_eq!(
		def_by_suffix(&graph, "/function:gen(n:number)").signature,
		b"* (n:number): Generator<number>"
	);
	assert_eq!(
		def_by_suffix(&graph, "/function:asyncGen(n:number)").signature,
		b"async * (n:number): AsyncGenerator<number>"
	);
	assert_eq!(
		def_by_suffix(&graph, "/class:Box/field:id").signature,
		b"readonly: string"
	);
	assert_eq!(
		def_by_suffix(&graph, "/class:Box/field:mut").signature,
		b": number"
	);
	assert_eq!(
		def_by_suffix(&graph, "/class:Box/field:bare").signature,
		b"readonly"
	);
	assert_eq!(
		def_by_suffix(&graph, "/class:Box/field:plain").signature,
		b""
	);
	assert_eq!(
		def_by_suffix(&graph, "/class:Box/constructor:constructor(id:string)").signature,
		b"(id:string)"
	);
	assert_eq!(
		def_by_suffix(&graph, "/class:Box/method:value()").signature,
		b"get (): number"
	);
	assert_eq!(
		def_by_suffix(&graph, "/class:Box/method:value(next:number)").signature,
		b"set (next:number)"
	);
	assert_eq!(
		def_by_suffix(&graph, "/class:Box/method:fetch()").signature,
		b"async (): Promise<string>"
	);
	assert_eq!(
		def_by_suffix(&graph, "/interface:I/field:tag").signature,
		b"readonly: string"
	);
	assert_eq!(
		def_by_suffix(&graph, "/interface:I/field:label").signature,
		b": string"
	);

	let tsx = extract_tsx(
		"Card.tsx",
		"export const Card = ({ title }: { readonly title: string }): JSX.Element => <div>{title}</div>;\n",
		true,
	);
	assert_eq!(
		def_by_suffix(&tsx, "/function:Card({readonlytitle:string})").signature,
		b"const ({readonlytitle:string}): JSX.Element"
	);
}
