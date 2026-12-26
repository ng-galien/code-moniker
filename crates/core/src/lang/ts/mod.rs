use tree_sitter::{Language, Parser, Tree};

use crate::core::code_graph::CodeGraph;
use crate::core::moniker::Moniker;
use crate::core::shape::Shape;

use crate::lang::{ExtractionContext, KindSpec, LangExtractor, ParsedDocument};

pub mod build;
mod kinds;
mod sdk_catalog;
pub(super) mod sdk_pipeline;

pub use sdk_catalog::{TsSdkMember, TsSdkProfile};

pub fn parse(source: &str) -> Tree {
	parse_with_uri(source, "")
}

pub fn parse_with_uri(source: &str, uri: &str) -> Tree {
	parse_with_language(source, uri_uses_jsx(uri))
}

fn parse_with_language(source: &str, jsx: bool) -> Tree {
	let mut parser = Parser::new();
	let language: Language = if jsx {
		tree_sitter_typescript::LANGUAGE_TSX.into()
	} else {
		tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into()
	};
	parser.set_language(&language).unwrap_or_else(|err| {
		panic!("failed to load tree-sitter TypeScript grammar: {err}");
	});
	let tree = parser.parse(source, None).unwrap_or_else(|| {
		panic!("tree-sitter parse returned None on a non-cancelled call");
	});
	if !tree.root_node().has_error() {
		return tree;
	}
	let Some(sanitized) = rewrite_export_type_star(source.as_bytes()) else {
		return tree;
	};
	let reparsed = parser.parse(&sanitized, None).unwrap_or_else(|| {
		panic!("tree-sitter parse returned None on a non-cancelled call");
	});
	if !reparsed.root_node().has_error()
		|| count_error_nodes(reparsed.root_node()) < count_error_nodes(tree.root_node())
	{
		reparsed
	} else {
		tree
	}
}

fn count_error_nodes(root: tree_sitter::Node<'_>) -> usize {
	let mut count = 0usize;
	let mut cursor = root.walk();
	let mut descend = true;
	loop {
		if descend {
			let node = cursor.node();
			if node.is_error() || node.is_missing() {
				count += 1;
			}
			if node.has_error() && cursor.goto_first_child() {
				continue;
			}
		}
		if cursor.goto_next_sibling() {
			descend = true;
		} else if cursor.goto_parent() {
			descend = false;
		} else {
			return count;
		}
	}
}

/// Replaces the 4-byte `type` keyword in TS 5.0 `export type * [as ns] from '...'`
/// with 4 ASCII spaces so `tree-sitter-typescript` parses cleanly while keeping
/// every byte offset, line, column, and original source slice unchanged.
fn rewrite_export_type_star(source: &[u8]) -> Option<String> {
	let mut out: Option<Vec<u8>> = None;
	let mut i = 0usize;
	let mut template_brace_depths: Vec<usize> = Vec::new();
	while i < source.len() {
		match source[i] {
			b'/' if source.get(i + 1) == Some(&b'/') => {
				i += 2;
				while i < source.len() && source[i] != b'\n' {
					i += 1;
				}
			}
			b'/' if source.get(i + 1) == Some(&b'*') => {
				i += 2;
				while i + 1 < source.len() && !(source[i] == b'*' && source[i + 1] == b'/') {
					i += 1;
				}
				i = (i + 2).min(source.len());
			}
			b'\'' | b'"' => {
				i = skip_quoted_bytes(source, i, source[i]);
			}
			b'`' => {
				i = skip_template_bytes(source, i + 1, &mut template_brace_depths);
			}
			b'{' if !template_brace_depths.is_empty() => {
				if let Some(depth) = template_brace_depths.last_mut() {
					*depth += 1;
				}
				i += 1;
			}
			b'}' if !template_brace_depths.is_empty() => {
				if let Some(depth) = template_brace_depths.last_mut() {
					if *depth == 0 {
						template_brace_depths.pop();
						i = skip_template_bytes(source, i + 1, &mut template_brace_depths);
						continue;
					}
					*depth -= 1;
				}
				i += 1;
			}
			b'e' if is_export_keyword_start(source, i) => {
				if let Some(type_pos) = match_export_type_star(source, i) {
					let buf = out.get_or_insert_with(|| source.to_vec());
					buf[type_pos..type_pos + 4].fill(b' ');
					i = type_pos + 4;
				} else {
					i += 6;
				}
			}
			_ => i += 1,
		}
	}
	out.map(|bytes| String::from_utf8(bytes).expect("ASCII space substitution keeps UTF-8"))
}

fn skip_quoted_bytes(source: &[u8], start: usize, quote: u8) -> usize {
	let mut i = start + 1;
	while i < source.len() {
		match source[i] {
			b'\\' => i = (i + 2).min(source.len()),
			b if b == quote => return i + 1,
			_ => i += 1,
		}
	}
	source.len()
}

fn skip_template_bytes(source: &[u8], start: usize, brace_depths: &mut Vec<usize>) -> usize {
	let mut i = start;
	while i < source.len() {
		match source[i] {
			b'\\' => i = (i + 2).min(source.len()),
			b'`' => return i + 1,
			b'$' if source.get(i + 1) == Some(&b'{') => {
				brace_depths.push(0);
				return i + 2;
			}
			_ => i += 1,
		}
	}
	source.len()
}

fn is_ident_byte(b: u8) -> bool {
	b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

fn is_export_keyword_start(source: &[u8], i: usize) -> bool {
	if !source[i..].starts_with(b"export") {
		return false;
	}
	if source.get(i + 6).is_some_and(|b| is_ident_byte(*b)) {
		return false;
	}
	let Some(prev) = prev_non_trivia_byte(source, i) else {
		return true;
	};
	!is_ident_byte(prev) && prev != b'.'
}

fn prev_non_trivia_byte(source: &[u8], end: usize) -> Option<u8> {
	let mut i = end;
	while i > 0 {
		let b = source[i - 1];
		if b.is_ascii_whitespace() {
			i -= 1;
		} else {
			return Some(b);
		}
	}
	None
}

fn skip_ws_and_comments(source: &[u8], mut i: usize) -> usize {
	loop {
		while i < source.len() && source[i].is_ascii_whitespace() {
			i += 1;
		}
		if source.get(i) == Some(&b'/') && source.get(i + 1) == Some(&b'/') {
			i += 2;
			while i < source.len() && source[i] != b'\n' {
				i += 1;
			}
			continue;
		}
		if source.get(i) == Some(&b'/') && source.get(i + 1) == Some(&b'*') {
			i += 2;
			while i + 1 < source.len() && !(source[i] == b'*' && source[i + 1] == b'/') {
				i += 1;
			}
			i = (i + 2).min(source.len());
			continue;
		}
		return i;
	}
}

fn match_export_type_star(source: &[u8], export_pos: usize) -> Option<usize> {
	let type_pos = skip_ws_and_comments(source, export_pos + 6);
	if !source.get(type_pos..)?.starts_with(b"type") {
		return None;
	}
	if source.get(type_pos + 4).is_some_and(|b| is_ident_byte(*b)) {
		return None;
	}
	let star_pos = skip_ws_and_comments(source, type_pos + 4);
	if source.get(star_pos) != Some(&b'*') {
		return None;
	}
	let mut next = skip_ws_and_comments(source, star_pos + 1);
	if source.get(next..).is_some_and(|s| s.starts_with(b"as"))
		&& !source.get(next + 2).is_some_and(|b| is_ident_byte(*b))
	{
		let alias_start = skip_ws_and_comments(source, next + 2);
		let mut alias_end = alias_start;
		while alias_end < source.len() && is_ident_byte(source[alias_end]) {
			alias_end += 1;
		}
		if alias_end == alias_start {
			return None;
		}
		next = skip_ws_and_comments(source, alias_end);
	}
	if !source.get(next..)?.starts_with(b"from") {
		return None;
	}
	if source.get(next + 4).is_some_and(|b| is_ident_byte(*b)) {
		return None;
	}
	let quote_pos = skip_ws_and_comments(source, next + 4);
	matches!(source.get(quote_pos), Some(b'\'' | b'"')).then_some(type_pos)
}

fn uri_uses_jsx(uri: &str) -> bool {
	uri.ends_with(".tsx") || uri.ends_with(".jsx")
}

#[derive(Clone, Debug, Default)]
pub struct Presets {
	pub di_register_callees: Vec<String>,
	pub path_aliases: Vec<PathAlias>,
	pub sdk_profile: TsSdkProfile,
}

#[derive(Clone, Debug)]
pub struct PathAlias {
	pub pattern: String,
	pub substitution: String,
}

pub fn extract(
	uri: &str,
	source: &str,
	anchor: &Moniker,
	deep: bool,
	presets: &Presets,
) -> CodeGraph {
	<Lang as LangExtractor>::extract(uri, source, anchor, deep, presets)
}

pub struct Lang;

/// TSX is a distinct policy language while sharing TypeScript's extractor,
/// resolver, SDK catalog, and package ecosystem.
pub struct TsxLang;

/// JavaScript is a distinct policy language while sharing the TypeScript
/// parser pipeline, resolver, SDK catalog, and package ecosystem.
pub struct JsLang;

/// JSX is a distinct policy language while sharing the TypeScript family's
/// JSX parser pipeline, resolver, SDK catalog, and package ecosystem.
pub struct JsxLang;

pub(super) const DEF_KINDS: &[&str] = &[
	"class",
	"interface",
	"type",
	"function",
	"method",
	"const",
	"enum",
	"constructor",
	"field",
	"enum_constant",
	"namespace",
];

pub(super) const DEF_KIND_SPECS: &[KindSpec] = &[
	KindSpec::new("namespace", Shape::Namespace, 10, "namespace"),
	KindSpec::new("class", Shape::Type, 20, "class"),
	KindSpec::new("interface", Shape::Type, 21, "interface"),
	KindSpec::new("enum", Shape::Type, 22, "enum"),
	KindSpec::new("type", Shape::Type, 23, "type"),
	KindSpec::new("constructor", Shape::Callable, 40, "constructor"),
	KindSpec::new("method", Shape::Callable, 41, "method"),
	KindSpec::new("function", Shape::Callable, 42, "function"),
	KindSpec::new("field", Shape::Value, 60, "field"),
	KindSpec::new("enum_constant", Shape::Value, 61, "enum_constant"),
	KindSpec::new("const", Shape::Value, 62, "const"),
];

impl crate::lang::LangExtractor for Lang {
	type Presets = Presets;
	const LANG_TAG: &'static str = "ts";
	const ALLOWED_KINDS: &'static [&'static str] = DEF_KINDS;
	const KIND_SPECS: &'static [KindSpec] = DEF_KIND_SPECS;
	const ALLOWED_VISIBILITIES: &'static [&'static str] =
		&["public", "private", "protected", "module"];

	fn parse(uri: &str, source: &str) -> ParsedDocument {
		ParsedDocument::new(parse_with_uri(source, uri))
	}

	fn file_root(uri: &str, anchor: &Moniker) -> Option<Moniker> {
		Some(sdk_pipeline::compute_module_moniker(anchor, uri, b"ts"))
	}

	fn extract_parsed(
		context: ExtractionContext<'_, Self::Presets>,
		document: &ParsedDocument,
	) -> CodeGraph {
		sdk_pipeline::extract(
			context.uri,
			context.source,
			document,
			context.anchor,
			context.deep,
			context.presets,
		)
	}
}

impl crate::lang::LangExtractor for TsxLang {
	type Presets = Presets;
	const LANG_TAG: &'static str = "tsx";
	const ALLOWED_KINDS: &'static [&'static str] = DEF_KINDS;
	const KIND_SPECS: &'static [KindSpec] = DEF_KIND_SPECS;
	const ALLOWED_VISIBILITIES: &'static [&'static str] =
		&["public", "private", "protected", "module"];

	fn parse(_uri: &str, source: &str) -> ParsedDocument {
		ParsedDocument::new(parse_with_language(source, true))
	}

	fn file_root(uri: &str, anchor: &Moniker) -> Option<Moniker> {
		Some(sdk_pipeline::compute_module_moniker(anchor, uri, b"tsx"))
	}

	fn extract_parsed(
		context: ExtractionContext<'_, Self::Presets>,
		document: &ParsedDocument,
	) -> CodeGraph {
		sdk_pipeline::extract_tsx(
			context.uri,
			context.source,
			document,
			context.anchor,
			context.deep,
			context.presets,
		)
	}
}

impl crate::lang::LangExtractor for JsLang {
	type Presets = Presets;
	const LANG_TAG: &'static str = "js";
	const ALLOWED_KINDS: &'static [&'static str] = DEF_KINDS;
	const KIND_SPECS: &'static [KindSpec] = DEF_KIND_SPECS;
	const ALLOWED_VISIBILITIES: &'static [&'static str] =
		&["public", "private", "protected", "module"];

	fn parse(_uri: &str, source: &str) -> ParsedDocument {
		ParsedDocument::new(parse_with_language(source, false))
	}

	fn file_root(uri: &str, anchor: &Moniker) -> Option<Moniker> {
		Some(sdk_pipeline::compute_module_moniker(anchor, uri, b"js"))
	}

	fn extract_parsed(
		context: ExtractionContext<'_, Self::Presets>,
		document: &ParsedDocument,
	) -> CodeGraph {
		sdk_pipeline::extract_js(
			context.uri,
			context.source,
			document,
			context.anchor,
			context.deep,
			context.presets,
		)
	}
}

impl crate::lang::LangExtractor for JsxLang {
	type Presets = Presets;
	const LANG_TAG: &'static str = "jsx";
	const ALLOWED_KINDS: &'static [&'static str] = DEF_KINDS;
	const KIND_SPECS: &'static [KindSpec] = DEF_KIND_SPECS;
	const ALLOWED_VISIBILITIES: &'static [&'static str] =
		&["public", "private", "protected", "module"];

	fn parse(_uri: &str, source: &str) -> ParsedDocument {
		ParsedDocument::new(parse_with_language(source, true))
	}

	fn file_root(uri: &str, anchor: &Moniker) -> Option<Moniker> {
		Some(sdk_pipeline::compute_module_moniker(anchor, uri, b"jsx"))
	}

	fn extract_parsed(
		context: ExtractionContext<'_, Self::Presets>,
		document: &ParsedDocument,
	) -> CodeGraph {
		sdk_pipeline::extract_jsx(
			context.uri,
			context.source,
			document,
			context.anchor,
			context.deep,
			context.presets,
		)
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::core::moniker::MonikerBuilder;
	use crate::lang::assert_conformance;

	fn extract(uri: &str, source: &str, anchor: &Moniker, deep: bool) -> CodeGraph {
		let g = super::extract(uri, source, anchor, deep, &Presets::default());
		assert_conformance::<super::Lang>(&g, anchor);
		g
	}

	fn make_anchor() -> Moniker {
		MonikerBuilder::new()
			.project(b"my-app")
			.segment(b"path", b"main")
			.build()
	}

	#[test]
	fn parse_empty_source_returns_program() {
		let tree = parse("");
		assert_eq!(tree.root_node().kind(), "program");
		assert_eq!(tree.root_node().child_count(), 0);
	}

	#[test]
	fn parse_simple_class_has_class_declaration() {
		let tree = parse("class Foo {}");
		assert_eq!(
			tree.root_node().child(0).unwrap().kind(),
			"class_declaration"
		);
	}

	#[test]
	fn parse_invalid_syntax_marks_errors() {
		assert!(parse("class { ").root_node().has_error());
	}

	#[test]
	fn extract_strips_each_known_extension() {
		let anchor = make_anchor();
		for uri in [
			"foo.ts", "foo.tsx", "foo.mts", "foo.cts", "foo.js", "foo.jsx", "foo.mjs", "foo.cjs",
		] {
			let g = extract(uri, "", &anchor, false);
			let last = g.root().as_view().segments().last().unwrap();
			assert_eq!(last.name, b"foo", "extension not stripped on {uri}");
		}
	}

	#[test]
	fn extract_dot_only_specifier_resolves_relative_not_external() {
		let g = extract(
			"src/__tests__/foo.test.ts",
			"import { z } from \"..\";",
			&make_anchor(),
			false,
		);
		let r = g.refs().next().unwrap();
		let target = MonikerBuilder::new()
			.project(b"my-app")
			.segment(b"path", b"main")
			.segment(b"lang", b"ts")
			.segment(b"dir", b"src")
			.segment(b"path", b"z")
			.build();
		assert_eq!(r.target, target);
	}

	#[test]
	fn extract_dotdot_import_walks_up_then_down() {
		let g = extract(
			"src/lib/foo.ts",
			"import { X } from '../other';",
			&make_anchor(),
			false,
		);
		let r = g.refs().next().unwrap();
		let target = MonikerBuilder::new()
			.project(b"my-app")
			.segment(b"path", b"main")
			.segment(b"lang", b"ts")
			.segment(b"dir", b"src")
			.segment(b"module", b"other")
			.segment(b"path", b"X")
			.build();
		assert_eq!(r.target, target);
	}

	#[test]
	fn extract_call_to_nested_function_is_resolved() {
		let src = r#"
function outer() {
    function inner() {}
    inner();
}
"#;
		let g = extract("util.ts", src, &make_anchor(), false);
		let r = g
			.refs()
			.find(|r| {
				r.kind == b"calls"
					&& r.target
						.as_view()
						.segments()
						.last()
						.unwrap()
						.name
						.starts_with(b"inner")
			})
			.expect("calls ref for inner");
		assert_eq!(
			r.confidence,
			b"resolved",
			"call to nested fn must be resolved; got {:?}",
			std::str::from_utf8(&r.confidence)
		);
		let segs: Vec<_> = r.target.as_view().segments().collect();
		assert!(
			segs.iter()
				.any(|s| s.kind == b"function" && s.name.starts_with(b"outer")),
			"target must be scoped under outer; got {:?}",
			segs.iter()
				.map(|s| (
					std::str::from_utf8(s.kind).unwrap_or("?"),
					std::str::from_utf8(s.name).unwrap_or("?")
				))
				.collect::<Vec<_>>()
		);
	}

	#[test]
	fn extract_call_hoists_nested_fn_used_before_decl() {
		let src = r#"
function outer() {
    inner();
    function inner() {}
}
"#;
		let g = extract("util.ts", src, &make_anchor(), false);
		let r = g
			.refs()
			.find(|r| {
				r.kind == b"calls"
					&& r.target
						.as_view()
						.segments()
						.last()
						.unwrap()
						.name
						.starts_with(b"inner")
			})
			.expect("calls ref for inner");
		assert_eq!(
			r.confidence,
			b"resolved",
			"hoisted nested fn call must be resolved; got {:?}",
			std::str::from_utf8(&r.confidence)
		);
	}

	#[test]
	fn extract_reads_param_marks_confidence_local() {
		let g = extract(
			"util.ts",
			"function f(x) { return x; }",
			&make_anchor(),
			true,
		);
		let r = g.refs().find(|r| r.kind == b"reads").expect("reads ref");
		assert_eq!(r.confidence, b"local".to_vec(), "ref to a param is local");
	}

	#[test]
	fn extract_calls_local_function_marks_confidence_local() {
		let g = extract(
			"util.ts",
			"function f() { const helper = () => 1; helper(); }",
			&make_anchor(),
			true,
		);
		let r = g.refs().find(|r| r.kind == b"calls").expect("calls ref");
		assert_eq!(
			r.confidence,
			b"local".to_vec(),
			"call into a locally-bound name is local"
		);
	}

	#[test]
	fn extract_local_def_has_no_visibility() {
		let g = extract(
			"util.ts",
			"function f() { let x = 1; }",
			&make_anchor(),
			true,
		);
		let local = g.defs().find(|d| d.kind == b"local").expect("local def");
		assert!(
			local.visibility.is_empty(),
			"locals must not carry a synthetic visibility, got {:?}",
			String::from_utf8_lossy(&local.visibility)
		);
	}

	#[test]
	fn extract_param_def_has_no_visibility() {
		let g = extract("util.ts", "function f(x) {}", &make_anchor(), true);
		let p = g.defs().find(|d| d.kind == b"param").expect("param def");
		assert!(p.visibility.is_empty());
	}

	#[test]
	fn extract_di_register_fires_only_when_callee_in_preset() {
		let presets = Presets {
			di_register_callees: vec!["register".into(), "bind".into()],
			..Presets::default()
		};
		let g = super::extract(
			"util.ts",
			"register(UserService);",
			&make_anchor(),
			false,
			&presets,
		);
		assert!(g.refs().any(|r| r.kind == b"di_register"));
	}

	#[test]
	fn extract_di_register_silent_without_preset() {
		let g = extract("util.ts", "register(UserService);", &make_anchor(), false);
		assert!(
			g.refs().all(|r| r.kind != b"di_register"),
			"di_register must stay silent without a preset",
		);
	}

	#[test]
	fn extract_di_register_skips_non_matching_callee() {
		let presets = Presets {
			di_register_callees: vec!["register".into()],
			..Presets::default()
		};
		let g = super::extract("util.ts", "expect(value);", &make_anchor(), false, &presets);
		assert!(g.refs().all(|r| r.kind != b"di_register"));
	}

	#[test]
	fn extract_di_register_register_with_name_and_factory() {
		let presets = Presets {
			di_register_callees: vec!["register".into()],
			..Presets::default()
		};
		let g = super::extract(
			"util.ts",
			"register('repoStore', makeRepoStore);",
			&make_anchor(),
			false,
			&presets,
		);
		assert!(
			g.refs().any(|r| r.kind == b"di_register"),
			"register('name', factory) must emit di_register on the factory identifier",
		);
	}

	#[test]
	fn extract_di_register_member_callee_register() {
		let presets = Presets {
			di_register_callees: vec!["register".into()],
			..Presets::default()
		};
		let g = super::extract(
			"util.ts",
			"container.register('repoStore', makeRepoStore);",
			&make_anchor(),
			false,
			&presets,
		);
		assert!(
			g.refs().any(|r| r.kind == b"di_register"),
			"container.register(...) must emit di_register when 'register' is in the preset",
		);
	}

	#[test]
	fn extract_di_register_recurses_into_factory_call_argument() {
		let presets = Presets {
			di_register_callees: vec!["register".into()],
			..Presets::default()
		};
		let g = super::extract(
			"util.ts",
			"register('repoStore', asFunction(makeRepoStore));",
			&make_anchor(),
			false,
			&presets,
		);
		assert!(
			g.refs().any(|r| r.kind == b"di_register"),
			"register('name', asFunction(make)) must recurse to find 'make'",
		);
	}

	#[test]
	fn extract_di_register_recurses_through_chained_call_postfix() {
		let presets = Presets {
			di_register_callees: vec!["asFunction".into()],
			..Presets::default()
		};
		let g = super::extract(
			"util.ts",
			"asFunction(makeRepoStore).singleton();",
			&make_anchor(),
			false,
			&presets,
		);
		assert!(
			g.refs().any(|r| r.kind == b"di_register"),
			"asFunction(make).singleton() chain must still register the inner 'make'",
		);
	}

	#[test]
	fn extract_di_register_full_awilix_pattern() {
		let presets = Presets {
			di_register_callees: vec!["register".into()],
			..Presets::default()
		};
		let g = super::extract(
			"util.ts",
			"container.register('readResource', asFunction(makeReadResource).singleton());",
			&make_anchor(),
			false,
			&presets,
		);
		assert!(
			g.refs().any(|r| r.kind == b"di_register"),
			"container.register('name', asFunction(make).singleton()) must emit di_register",
		);
	}
	#[test]
	fn extract_shallow_skips_param_and_local() {
		let g = extract(
			"util.ts",
			"function f(a: number) { let x = 1; }",
			&make_anchor(),
			false,
		);
		assert!(
			g.defs().all(|d| d.kind != b"param" && d.kind != b"local"),
			"shallow extraction must not produce param/local defs"
		);
	}

	#[test]
	fn extract_deep_emits_params_and_locals() {
		let g = extract(
			"util.ts",
			"function f(a: number, b: number) { let sum = a + b; }",
			&make_anchor(),
			true,
		);
		let pa = MonikerBuilder::new()
			.project(b"my-app")
			.segment(b"path", b"main")
			.segment(b"lang", b"ts")
			.segment(b"module", b"util")
			.segment(b"function", b"f(a:number,b:number)")
			.segment(b"param", b"a")
			.build();
		let pb = MonikerBuilder::new()
			.project(b"my-app")
			.segment(b"path", b"main")
			.segment(b"lang", b"ts")
			.segment(b"module", b"util")
			.segment(b"function", b"f(a:number,b:number)")
			.segment(b"param", b"b")
			.build();
		let sum = MonikerBuilder::new()
			.project(b"my-app")
			.segment(b"path", b"main")
			.segment(b"lang", b"ts")
			.segment(b"module", b"util")
			.segment(b"function", b"f(a:number,b:number)")
			.segment(b"local", b"sum")
			.build();
		assert!(
			g.contains(&pa),
			"missing param a; defs: {:?}",
			g.def_monikers()
		);
		assert!(g.contains(&pb));
		assert!(g.contains(&sum));
	}

	#[test]
	fn extract_deep_anonymous_callback_uses_position_name() {
		let g = extract(
			"util.ts",
			"function f() { [1].map(x => x); }",
			&make_anchor(),
			true,
		);
		let monikers = g.def_monikers();
		let cb = monikers
			.iter()
			.find(|m| {
				let last = m.as_view().segments().last().unwrap();
				last.kind == b"function" && last.name.starts_with(b"__cb_")
			})
			.expect("anonymous callback def with __cb_ prefix")
			.clone();
		let view = cb.as_view();
		let last = view.segments().last().unwrap();
		assert_eq!(last.kind, b"function");
		assert!(g.defs().any(|d| {
			let dv = d.moniker.as_view();
			dv.segment_count() == view.segment_count() + 1
				&& dv.segments().last().unwrap().kind == b"param"
		}));
	}

	#[test]
	fn extract_alias_import_routes_to_project_rooted_module() {
		let presets = Presets {
			path_aliases: vec![PathAlias {
				pattern: "@/*".into(),
				substitution: "./src/*".into(),
			}],
			..Presets::default()
		};
		let g = super::extract(
			"src/router.tsx",
			"import { AppShell } from '@/components/layout/app-shell';",
			&make_anchor(),
			false,
			&presets,
		);
		let r = g.refs().next().expect("one ref");
		let target = MonikerBuilder::new()
			.project(b"my-app")
			.segment(b"path", b"main")
			.segment(b"lang", b"ts")
			.segment(b"dir", b"src")
			.segment(b"dir", b"components")
			.segment(b"dir", b"layout")
			.segment(b"module", b"app-shell")
			.segment(b"path", b"AppShell")
			.build();
		assert_eq!(
			r.target, target,
			"alias-resolved import must point at the project-rooted module, not external_pkg",
		);
	}

	#[test]
	fn extract_alias_import_keeps_external_when_no_alias_matches() {
		let presets = Presets {
			path_aliases: vec![PathAlias {
				pattern: "@/*".into(),
				substitution: "./src/*".into(),
			}],
			..Presets::default()
		};
		let g = super::extract(
			"util.ts",
			"import { join } from '@scope/pkg/sub';",
			&make_anchor(),
			false,
			&presets,
		);
		let r = g.refs().next().unwrap();
		let head = r.target.as_view().segments().next().unwrap();
		assert_eq!(head.kind, b"external_pkg");
	}

	#[test]
	fn extract_unknown_member_call_does_not_claim_sdk_provenance() {
		let g = extract(
			"app.ts",
			"function read(store: Store) { return store.getState(); }",
			&make_anchor(),
			false,
		);
		let call = g
			.refs()
			.find(|reference| {
				reference.kind == b"method_call"
					&& reference
						.target
						.as_view()
						.segments()
						.last()
						.is_some_and(|segment| segment.name == b"getState")
			})
			.expect("getState method call");
		let first = call.target.as_view().segments().next().unwrap();
		assert_ne!(first.kind, b"sdk");
		assert_eq!(call.confidence.as_ref(), b"name_match");
	}

	#[test]
	fn extract_global_member_call_preserves_runtime_owner() {
		let g = extract(
			"app.ts",
			"function read() { return Object.fromEntries([]); }",
			&make_anchor(),
			false,
		);
		let call = g
			.refs()
			.find(|reference| reference.kind == b"method_call")
			.expect("Object.fromEntries method call");
		let segments = call.target.as_view().segments().collect::<Vec<_>>();
		assert_eq!(
			segments
				.iter()
				.map(|segment| (segment.kind, segment.name))
				.collect::<Vec<_>>(),
			vec![
				(b"sdk".as_slice(), b"ts".as_slice()),
				(b"path".as_slice(), b"runtime".as_slice()),
				(b"path".as_slice(), b"Object".as_slice()),
				(b"method".as_slice(), b"fromEntries".as_slice()),
			]
		);
	}

	#[test]
	fn extract_dom_profile_owns_globals_types_and_typed_member_chains() {
		let presets = Presets {
			sdk_profile: TsSdkProfile::from_libraries(["ES2022", "DOM"]),
			..Presets::default()
		};
		let graph = super::extract(
			"app.ts",
			"function makeButton(button: HTMLButtonElement): HTMLButtonElement { return button; }
			function render(button: HTMLButtonElement) {
				document.createElement('div');
				button.replaceChildren();
				button.classList.add('active');
				const created = document.createElement('button');
				created.replaceChildren();
				created.classList.add('created');
				const fromHelper = makeButton(button);
				fromHelper.classList.add('helper');
				getComputedStyle(button);
			}",
			&make_anchor(),
			true,
			&presets,
		);

		for name in [
			b"HTMLButtonElement".as_slice(),
			b"createElement".as_slice(),
			b"replaceChildren".as_slice(),
			b"add".as_slice(),
			b"getComputedStyle".as_slice(),
		] {
			assert!(
				graph.refs().any(|reference| {
					reference
						.target
						.as_view()
						.segments()
						.last()
						.is_some_and(|segment| segment.name == name)
						&& reference
							.target
							.as_view()
							.segments()
							.next()
							.is_some_and(|segment| segment.kind == b"sdk")
				}),
				"{:?} must resolve through the active DOM SDK profile",
				String::from_utf8_lossy(name),
			);
		}
		let sdk_add_calls = graph
			.refs()
			.filter(|reference| {
				reference.kind == b"method_call"
					&& reference
						.target
						.as_view()
						.segments()
						.last()
						.is_some_and(|segment| segment.name == b"add")
					&& reference
						.target
						.as_view()
						.segments()
						.next()
						.is_some_and(|segment| segment.kind == b"sdk")
			})
			.count();
		assert_eq!(
			sdk_add_calls, 3,
			"typed params, SDK call results and local typed helper results must preserve DOM ownership",
		);
	}

	#[test]
	fn extract_es_only_profile_does_not_promote_dom_or_react() {
		let presets = Presets {
			sdk_profile: TsSdkProfile::from_libraries(["ES2022"]),
			..Presets::default()
		};
		let graph = super::extract(
			"server.ts",
			"function run(node: HTMLElement, React: unknown) {
				document.createElement('div');
				node.replaceChildren();
				React.createElement('div');
				return Promise.resolve(node);
			}",
			&make_anchor(),
			true,
			&presets,
		);

		for name in [
			b"document".as_slice(),
			b"HTMLElement".as_slice(),
			b"replaceChildren".as_slice(),
			b"React".as_slice(),
		] {
			assert!(
				graph
					.refs()
					.filter(|reference| {
						reference
							.target
							.as_view()
							.segments()
							.last()
							.is_some_and(|segment| segment.name == name)
					})
					.all(|reference| reference
						.target
						.as_view()
						.segments()
						.next()
						.is_none_or(|segment| segment.kind != b"sdk")),
				"{:?} must not be promoted by an ES-only profile",
				String::from_utf8_lossy(name),
			);
		}
		assert!(graph.refs().any(|reference| {
			reference
				.target
				.as_view()
				.segments()
				.last()
				.is_some_and(|segment| segment.name == b"resolve")
				&& reference
					.target
					.as_view()
					.segments()
					.next()
					.is_some_and(|segment| segment.kind == b"sdk")
		}));
	}

	#[test]
	fn extract_imported_type_shadows_same_named_dom_type_for_member_calls() {
		let presets = Presets {
			sdk_profile: TsSdkProfile::from_libraries(["ES2022", "DOM"]),
			..Presets::default()
		};
		let graph = super::extract(
			"server.ts",
			"import type { Response } from 'express';
			function send(res: Response) { res.json({ ok: true }); }",
			&make_anchor(),
			true,
			&presets,
		);
		let call = graph
			.refs()
			.find(|reference| {
				reference.kind == b"method_call"
					&& reference
						.target
						.as_view()
						.segments()
						.last()
						.is_some_and(|segment| segment.name == b"json")
			})
			.expect("res.json method call");

		assert!(
			call.target
				.as_view()
				.segments()
				.next()
				.is_none_or(|segment| segment.kind != b"sdk"),
			"the imported Express Response must shadow the DOM Response catalog entry",
		);
	}

	#[test]
	fn extract_callable_local_type_shadows_same_named_dom_type() {
		let presets = Presets {
			sdk_profile: TsSdkProfile::from_libraries(["ES2022", "DOM"]),
			..Presets::default()
		};
		let graph = super::extract(
			"server.ts",
			"interface CustomResponse { json(): void }
			function send() {
				type Response = CustomResponse;
				const response: Response = {} as Response;
				response.json();
			}",
			&make_anchor(),
			true,
			&presets,
		);
		let call = graph
			.refs()
			.find(|reference| {
				reference.kind == b"method_call" && reference.call_name.as_ref() == b"json"
			})
			.expect("response.json method call");
		assert!(
			call.target
				.as_view()
				.segments()
				.next()
				.is_none_or(|segment| segment.kind != b"sdk"),
			"a callable-local Response alias must shadow the DOM Response",
		);
	}

	#[test]
	fn extract_hoists_callable_local_type_shadow_before_declaration() {
		let presets = Presets {
			sdk_profile: TsSdkProfile::from_libraries(["ES2022", "DOM"]),
			..Presets::default()
		};
		let graph = super::extract(
			"server.ts",
			"interface CustomResponse { json(): void }
			function send() {
				const response: Response = {} as Response;
				response.json();
				type Response = CustomResponse;
			}",
			&make_anchor(),
			true,
			&presets,
		);
		let call = graph
			.refs()
			.find(|reference| {
				reference.kind == b"method_call" && reference.call_name.as_ref() == b"json"
			})
			.expect("response.json method call");
		assert!(
			call.target
				.as_view()
				.segments()
				.next()
				.is_none_or(|segment| segment.kind != b"sdk"),
			"callable-local type declarations must shadow the SDK before their declaration",
		);
	}

	#[test]
	fn extract_destructured_parameter_does_not_share_one_sdk_type_between_leaves() {
		let presets = Presets {
			sdk_profile: TsSdkProfile::from_libraries(["ES2022", "DOM"]),
			..Presets::default()
		};
		let graph = super::extract(
			"app.ts",
			"function render(
				{ button, label }: { button: HTMLButtonElement; label: string }
			) {
				button.replaceChildren();
				label.replaceChildren();
			}",
			&make_anchor(),
			true,
			&presets,
		);
		let sdk_calls = graph
			.refs()
			.filter(|reference| {
				reference.kind == b"method_call"
					&& reference.call_name.as_ref() == b"replaceChildren"
					&& reference
						.target
						.as_view()
						.segments()
						.next()
						.is_some_and(|segment| segment.kind == b"sdk")
			})
			.count();
		assert_eq!(
			sdk_calls, 1,
			"button must keep its DOM type without assigning HTMLButtonElement to label",
		);
	}

	#[test]
	fn extract_module_typed_binding_preserves_sdk_owner_inside_callables() {
		let presets = Presets {
			sdk_profile: TsSdkProfile::from_libraries(["ES2022", "DOM"]),
			..Presets::default()
		};
		let graph = super::extract(
			"app.ts",
			"const button: HTMLButtonElement = document.createElement('button');
			function render() { button.replaceChildren(); }",
			&make_anchor(),
			true,
			&presets,
		);
		let call = graph
			.refs()
			.find(|reference| {
				reference.kind == b"method_call"
					&& reference.call_name.as_ref() == b"replaceChildren"
			})
			.expect("button.replaceChildren method call");
		assert_eq!(
			call.target.as_view().segments().next().unwrap().kind,
			b"sdk",
			"an explicitly typed module binding must retain its DOM owner",
		);
	}

	#[test]
	fn extract_imported_type_shadows_same_named_dom_type_for_module_binding() {
		let presets = Presets {
			sdk_profile: TsSdkProfile::from_libraries(["ES2022", "DOM"]),
			..Presets::default()
		};
		let graph = super::extract(
			"server.ts",
			"import type { Response } from 'express';
			const response: Response = {} as Response;
			export function send() { response.json(); }",
			&make_anchor(),
			true,
			&presets,
		);
		let call = graph
			.refs()
			.find(|reference| {
				reference.kind == b"method_call" && reference.call_name.as_ref() == b"json"
			})
			.expect("response.json method call");
		assert!(
			call.target
				.as_view()
				.segments()
				.next()
				.is_none_or(|segment| segment.kind != b"sdk"),
			"an imported module binding type must shadow the DOM catalog entry",
		);
	}

	#[test]
	fn extract_namespace_constructor_uses_sdk_catalog() {
		let presets = Presets {
			sdk_profile: TsSdkProfile::from_libraries(["ES2022"]),
			..Presets::default()
		};
		let graph = super::extract(
			"app.ts",
			"const formatter = Intl.DateTimeFormat('fr-FR');",
			&make_anchor(),
			true,
			&presets,
		);
		let call = graph
			.refs()
			.find(|reference| {
				reference.kind == b"method_call"
					&& reference.call_name.as_ref() == b"DateTimeFormat"
			})
			.expect("Intl.DateTimeFormat call");
		assert_eq!(
			call.target.as_view().segments().next().unwrap().kind,
			b"sdk",
			"declare namespace members must be represented by the generated SDK catalog",
		);
	}

	#[test]
	fn extract_webworker_profile_owns_worker_without_dom() {
		let presets = Presets {
			sdk_profile: TsSdkProfile::from_libraries(["ES2022", "WebWorker"]),
			..Presets::default()
		};
		let graph = super::extract(
			"worker.ts",
			"postMessage('ready'); document.createElement('div');",
			&make_anchor(),
			true,
			&presets,
		);

		assert!(graph.refs().any(|reference| {
			reference.call_name.as_ref() == b"postMessage"
				&& reference
					.target
					.as_view()
					.segments()
					.next()
					.is_some_and(|segment| segment.kind == b"sdk")
		}));
		assert!(
			graph
				.refs()
				.filter(|reference| {
					reference
						.target
						.as_view()
						.segments()
						.last()
						.is_some_and(|segment| segment.name == b"document")
				})
				.all(|reference| reference
					.target
					.as_view()
					.segments()
					.next()
					.is_none_or(|segment| segment.kind != b"sdk"))
		);
	}

	#[test]
	fn extract_local_binding_shadows_runtime_global_for_member_calls() {
		let g = extract(
			"app.ts",
			"interface Logger { flush(): void } function run(console: Logger) { console.flush(); }",
			&make_anchor(),
			true,
		);
		let call = g
			.refs()
			.find(|reference| {
				reference.kind == b"method_call" && reference.call_name.as_ref() == b"flush"
			})
			.expect("console.flush method call");
		assert_ne!(
			call.target.as_view().segments().next().unwrap().kind,
			b"sdk",
			"a lexical binding named like a runtime global must win",
		);
	}

	#[test]
	fn extract_module_binding_shadows_runtime_global_for_member_calls() {
		let g = extract(
			"app.ts",
			"const console = { flush() {} }; export function run() { console.flush(); }",
			&make_anchor(),
			true,
		);
		let call = g
			.refs()
			.find(|reference| {
				reference.kind == b"method_call" && reference.call_name.as_ref() == b"flush"
			})
			.expect("console.flush method call");
		assert_ne!(
			call.target.as_view().segments().next().unwrap().kind,
			b"sdk",
			"a module binding named like a runtime global must win",
		);
		let segments = call.target.as_view().segments().collect::<Vec<_>>();
		assert!(
			segments.windows(2).any(|pair| {
				pair[0].kind == b"const"
					&& pair[0].name == b"console"
					&& pair[1].kind == b"method"
					&& pair[1].name == b"flush"
			}),
			"unexpected target {segments:?}",
		);
	}

	#[test]
	fn extract_jsx_expression_identifier_still_emits_read() {
		let g = extract(
			"app.tsx",
			"function App(label: string) { return <div>{label}</div>; }",
			&make_anchor(),
			true,
		);
		assert!(
			g.refs().any(|r| r.kind == b"reads"
				&& r.target.as_view().segments().last().unwrap().name == b"label"),
			"identifier inside jsx_expression must still surface as a read",
		);
	}

	#[test]
	fn extract_closure_read_targets_outer_param_def() {
		let src = "function outer({ x }: { x: string }) { return function inner() { return x; }; }";
		let g = extract("util.ts", src, &make_anchor(), true);
		let read = g
			.refs()
			.find(|r| {
				r.kind == b"reads" && r.target.as_view().segments().last().unwrap().name == b"x"
			})
			.expect("reads ref for x");
		let segs: Vec<_> = read.target.as_view().segments().collect();
		assert!(
			segs.iter().any(|s| s.kind == b"param" && s.name == b"x"),
			"target must terminate with param:x of the defining frame, got: {segs:?}"
		);
		assert!(
			!segs
				.iter()
				.any(|s| s.kind == b"function" && s.name == b"inner()"),
			"target must NOT carry the inner frame segment, got: {segs:?}"
		);
	}

	#[test]
	fn extract_closure_uses_type_targets_outer_type_alias_def() {
		let src = "function outer() { type Local = string; function inner(x: Local): Local { return x; } return inner; }";
		let g = extract("util.ts", src, &make_anchor(), true);
		let r = g
			.refs()
			.find(|r| {
				r.kind == b"uses_type"
					&& r.target.as_view().segments().last().unwrap().name == b"Local"
			})
			.expect("uses_type ref for Local");
		let segs: Vec<_> = r.target.as_view().segments().collect();
		assert!(
			segs.iter().any(|s| s.kind == b"type" && s.name == b"Local"),
			"target must terminate with type:Local of the defining frame, got: {segs:?}"
		);
		assert!(
			segs.iter()
				.any(|s| s.kind == b"function" && s.name.starts_with(b"outer")),
			"target must be parented under outer (the defining frame), got: {segs:?}"
		);
	}

	#[test]
	fn extract_generic_use_of_an_imported_type_targets_the_import() {
		let src = "import { Option } from './option'; import * as results from './results'; interface A { plain: Option; generic: Option<string>; nested: results.Result<string>; }";
		let g = extract("util.ts", src, &make_anchor(), true);
		let targets = |name: &[u8]| {
			g.refs()
				.filter(|r| {
					r.kind == b"uses_type"
						&& r.target.as_view().segments().last().unwrap().name == name
				})
				.map(|r| r.target.clone())
				.collect::<Vec<_>>()
		};
		let options = targets(b"Option");
		assert_eq!(options.len(), 2);
		assert_eq!(options[0], options[1]);
		let results = targets(b"Result");
		assert_eq!(results.len(), 1);
		let result = results[0].as_view().segments().last().unwrap();
		assert_eq!(result.kind, b"class");
	}

	#[test]
	fn extract_closure_uses_type_targets_outer_interface_def() {
		let src = "function outer() { interface Local { v: string; } function inner(x: Local): Local { return x; } return inner; }";
		let g = extract("util.ts", src, &make_anchor(), true);
		let r = g
			.refs()
			.find(|r| {
				r.kind == b"uses_type"
					&& r.target.as_view().segments().last().unwrap().name == b"Local"
			})
			.expect("uses_type ref for Local");
		let segs: Vec<_> = r.target.as_view().segments().collect();
		assert!(
			segs.iter()
				.any(|s| s.kind == b"interface" && s.name == b"Local"),
			"target must terminate with interface:Local of the defining frame, got: {segs:?}"
		);
		assert!(
			segs.iter()
				.any(|s| s.kind == b"function" && s.name.starts_with(b"outer")),
			"target must be parented under outer, got: {segs:?}"
		);
	}

	#[test]
	fn extract_closure_instantiates_targets_outer_class_def() {
		let src = "function outer() { class Local { ok = true; } function inner() { return new Local(); } return inner; }";
		let g = extract("util.ts", src, &make_anchor(), true);
		let r = g
			.refs()
			.find(|r| {
				r.kind == b"instantiates"
					&& r.target.as_view().segments().last().unwrap().name == b"Local"
			})
			.expect("instantiates ref for Local");
		let segs: Vec<_> = r.target.as_view().segments().collect();
		assert!(
			segs.iter()
				.any(|s| s.kind == b"class" && s.name == b"Local"),
			"target must terminate with class:Local of the defining frame, got: {segs:?}"
		);
		assert!(
			segs.iter()
				.any(|s| s.kind == b"function" && s.name.starts_with(b"outer")),
			"target must be parented under outer, got: {segs:?}"
		);
	}

	#[test]
	fn extract_closure_uses_type_targets_outer_enum_def() {
		let src = "function outer() { enum Mode { A, B } function inner(m: Mode): Mode { return m; } return inner; }";
		let g = extract("util.ts", src, &make_anchor(), true);
		let r = g
			.refs()
			.find(|r| {
				r.kind == b"uses_type"
					&& r.target.as_view().segments().last().unwrap().name == b"Mode"
			})
			.expect("uses_type ref for Mode");
		let segs: Vec<_> = r.target.as_view().segments().collect();
		assert!(
			segs.iter().any(|s| s.kind == b"enum" && s.name == b"Mode"),
			"target must terminate with enum:Mode of the defining frame, got: {segs:?}"
		);
		assert!(
			segs.iter()
				.any(|s| s.kind == b"function" && s.name.starts_with(b"outer")),
			"target must be parented under outer, got: {segs:?}"
		);
	}

	#[test]
	fn extract_closure_call_targets_outer_local_def() {
		let src = "function outer() { const helper = () => 1; return function inner() { return helper(); }; }";
		let g = extract("util.ts", src, &make_anchor(), true);
		let call = g
			.refs()
			.find(|r| {
				r.kind == b"calls"
					&& r.target.as_view().segments().last().unwrap().name == b"helper"
			})
			.expect("calls ref for helper");
		let segs: Vec<_> = call.target.as_view().segments().collect();
		assert!(
			segs.iter()
				.any(|s| s.kind == b"local" && s.name == b"helper"),
			"target must terminate with local:helper of the defining frame, got: {segs:?}"
		);
		assert!(
			!segs
				.iter()
				.any(|s| s.kind == b"function" && s.name == b"inner()"),
			"target must NOT carry the inner frame segment, got: {segs:?}"
		);
	}
}
