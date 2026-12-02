use rustc_hash::{FxHashMap, FxHashSet};
use tree_sitter::{Node, Parser, Point, Range, Tree};

use crate::core::code_graph::{CodeGraph, RefAttrs};
use crate::core::moniker::Moniker;
use crate::lang::document::source_point;
use crate::lang::tree_util::{find_named_child, node_position};
use crate::lang::{ExtractionContext, KindSpec, LangExtractor, ParsedDocument, SyntaxEntryPoint};
use crate::lang::{SyntaxInjection, kinds, ts};

pub struct Lang;

impl LangExtractor for Lang {
	type Presets = ts::Presets;

	const LANG_TAG: &'static str = "astro";
	const ALLOWED_KINDS: &'static [&'static str] = ts::DEF_KINDS;
	const KIND_SPECS: &'static [KindSpec] = ts::DEF_KIND_SPECS;
	const ALLOWED_VISIBILITIES: &'static [&'static str] = ts::Lang::ALLOWED_VISIBILITIES;

	fn file_root(uri: &str, anchor: &Moniker) -> Option<Moniker> {
		Some(ts::sdk_pipeline::compute_module_moniker(
			anchor, uri, b"astro",
		))
	}

	fn parse(_uri: &str, source: &str) -> ParsedDocument {
		let mut parser = Parser::new();
		parser
			.set_language(&tree_sitter_astro_next::LANGUAGE.into())
			.expect("Astro grammar must be compatible with tree-sitter");
		let primary = parser.parse(source, None).expect("Astro parse cancelled");
		let Some(host) = find_named_child(primary.root_node(), "frontmatter") else {
			return ParsedDocument::new(primary);
		};
		if host.has_error()
			&& let Some((template, injection)) = recover_fences(&mut parser, source, host)
		{
			return ParsedDocument::with_injections(template, vec![injection]);
		}
		let Some(body) = find_named_child(host, "frontmatter_js_block") else {
			return ParsedDocument::new(primary);
		};
		let content = body.byte_range();
		let frontmatter = &source[content.clone()];
		if frontmatter.trim().is_empty() {
			return ParsedDocument::new(primary);
		}
		let tree = ts::parse(frontmatter);
		let injection = SyntaxInjection::new(
			"ts",
			SyntaxEntryPoint::Script,
			host.byte_range(),
			content,
			tree,
		);
		ParsedDocument::with_injections(primary, vec![injection])
	}

	fn extract_parsed(
		context: ExtractionContext<'_, Self::Presets>,
		document: &ParsedDocument,
	) -> CodeGraph {
		let module =
			ts::sdk_pipeline::compute_module_moniker(context.anchor, context.uri, b"astro");
		let Some(frontmatter) = document.injections().first() else {
			return CodeGraph::new(module, kinds::MODULE);
		};
		let root = frontmatter
			.source_root(context.source)
			.expect("Astro injects the original frontmatter");
		let mut graph = ts::sdk_pipeline::extract_module(
			module,
			context.source,
			root,
			context.anchor,
			context.deep,
			context.presets,
		);
		add_template_references(
			&mut graph,
			document.primary().root_node(),
			root,
			context.source,
		);
		graph
	}
}

/// The host scanner can mistake a quote inside a TypeScript regexp for a
/// string opener. Let the TypeScript tree identify which fence is outside
/// literals, then parse the host without making its scanner read the script.
fn recover_fences(
	parser: &mut Parser,
	source: &str,
	host: Node<'_>,
) -> Option<(Tree, SyntaxInjection)> {
	let opening = host.child(0)?.end_byte();
	let content = &source[opening..];
	let after_opening = opening + content.find('\n')? + 1;
	let typescript = ts::parse(content);
	let closing = opening + closing_fence(content, typescript.root_node())?;
	if closing < after_opening {
		return None;
	}
	parser
		.set_included_ranges(&[
			Range {
				start_byte: 0,
				end_byte: after_opening,
				start_point: Point::new(0, 0),
				end_point: source_point(source, after_opening),
			},
			Range {
				start_byte: closing,
				end_byte: source.len(),
				start_point: source_point(source, closing),
				end_point: source_point(source, source.len()),
			},
		])
		.ok()?;
	let template = parser.parse(source, None)?;
	let recovered_host = find_named_child(template.root_node(), "frontmatter")?;
	if recovered_host.has_error() {
		return None;
	}
	let range = opening..closing;
	let injection = SyntaxInjection::new(
		"ts",
		SyntaxEntryPoint::Script,
		host.start_byte()..closing + 3,
		range.clone(),
		ts::parse(&source[range]),
	);
	Some((template, injection))
}

fn closing_fence(script: &str, root: Node<'_>) -> Option<usize> {
	let mut offset = 0;
	for line in script.split_inclusive('\n') {
		if line.trim() == "---" {
			let start = offset + line.len() - line.trim_start().len();
			let mut node = root.descendant_for_byte_range(start, start + 3);
			let mut literal = false;
			while let Some(current) = node {
				if matches!(
					current.kind(),
					"comment" | "string" | "template_string" | "regex"
				) {
					literal = true;
					break;
				}
				node = current.parent();
			}
			if !literal {
				return Some(start);
			}
		}
		offset += line.len();
	}
	None
}

fn value_import_names<'source>(
	frontmatter: Node<'_>,
	source: &'source [u8],
) -> FxHashSet<&'source [u8]> {
	let mut names = FxHashSet::default();
	let mut cursor = frontmatter.walk();
	for statement in frontmatter.named_children(&mut cursor) {
		if statement.kind() != "import_statement" || has_type_keyword(statement) {
			continue;
		}
		let Some(clause) = find_named_child(statement, "import_clause") else {
			continue;
		};
		if let Some(default) = find_named_child(clause, "identifier") {
			names.insert(&source[default.byte_range()]);
		}
		if let Some(named) = find_named_child(clause, "named_imports") {
			let mut imports = named.walk();
			for specifier in named.named_children(&mut imports) {
				if specifier.kind() == "import_specifier"
					&& !has_type_keyword(specifier)
					&& let Some(name) = specifier
						.child_by_field_name("alias")
						.or_else(|| specifier.child_by_field_name("name"))
				{
					names.insert(&source[name.byte_range()]);
				}
			}
		}
	}
	names
}

fn has_type_keyword(node: Node<'_>) -> bool {
	let mut cursor = node.walk();
	node.children(&mut cursor)
		.any(|child| child.kind() == "type")
}

fn add_template_references(
	graph: &mut CodeGraph,
	template: Node<'_>,
	frontmatter: Node<'_>,
	source: &str,
) {
	let value_names = value_import_names(frontmatter, source.as_bytes());
	let imports: FxHashMap<_, _> = graph
		.refs()
		.filter_map(|reference| {
			if reference.source != 0 || reference.kind.as_ref() != kinds::IMPORTS_SYMBOL {
				return None;
			}
			let name = if reference.alias.is_empty() {
				reference.target.as_view().segments().last()?.name
			} else {
				reference.alias.as_ref()
			};
			Some((
				*value_names.get(name)?,
				(reference.target.clone(), reference.confidence.clone()),
			))
		})
		.collect();
	if imports.is_empty() {
		return;
	}
	let module = graph.root().clone();
	let mut cursor = template.walk();
	loop {
		let node = cursor.node();
		if matches!(node.kind(), "start_tag" | "self_closing_tag")
			&& let Some(tag) = find_named_child(node, "tag_name")
			&& let Some(name) = source.get(tag.byte_range())
			&& name.chars().next().is_some_and(char::is_uppercase)
			&& let Some((target, confidence)) = imports.get(name.as_bytes())
		{
			let _ = graph.add_ref_attrs(
				&module,
				target.clone(),
				kinds::READS,
				Some(node_position(tag)),
				&RefAttrs {
					confidence,
					..RefAttrs::default()
				},
			);
		}
		if node.kind() != "frontmatter" && cursor.goto_first_child() {
			continue;
		}
		while !cursor.goto_next_sibling() {
			if !cursor.goto_parent() {
				return;
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::core::moniker::MonikerBuilder;

	fn extract(source: &str) -> CodeGraph {
		let anchor = MonikerBuilder::new().project(b".").build();
		let graph = Lang::extract(
			"src/Layout.astro",
			source,
			&anchor,
			true,
			&ts::Presets::default(),
		);
		crate::lang::assert_conformance::<Lang>(&graph, &anchor);
		graph
	}

	#[test]
	fn preserves_frontmatter_and_template_coordinates() {
		let source = "\u{feff}---\r\n// Café\r\nimport Tile from './Tile.astro';\r\nconst heading: string = 'été';\r\n---\r\n<p>Café <Tile name={heading} /></p>";
		let graph = extract(source);
		let identifier = graph
			.defs()
			.find(|def| {
				def.moniker
					.as_view()
					.segments()
					.last()
					.is_some_and(|s| s.name == b"heading")
			})
			.expect("TypeScript declaration");
		let (start, end) = identifier.position.unwrap();
		assert!(source[start as usize..end as usize].contains("heading: string"));
		let reference = graph
			.refs()
			.find(|reference| {
				reference.kind.as_ref() == kinds::READS
					&& reference
						.target
						.as_view()
						.segments()
						.last()
						.is_some_and(|s| s.name == b"Tile.astro")
			})
			.expect("imported component usage");
		let (start, end) = reference.position.unwrap();
		assert_eq!(source.find("<Tile ").unwrap() + 1, start as usize);
		assert_eq!(&source[start as usize..end as usize], "Tile");

		let document = Lang::parse("src/Layout.astro", source);
		let injection = &document.injections()[0];
		assert_eq!(injection.language(), "ts");
		assert!(source[injection.content_byte_range()].contains("const heading"));
	}

	#[test]
	fn recovers_frontmatter_with_apostrophes_in_regexp_classes() {
		let source = r#"---
import Tile from "./Tile.astro";
const title = `Café
---
Suite`;
const pieces = title.split(/[\s'’-]+/);
---
<Tile title={pieces} />
"#;
		let graph = extract(source);
		let reference = graph
			.refs()
			.find(|reference| {
				reference.kind.as_ref() == kinds::READS
					&& reference
						.target
						.as_view()
						.segments()
						.last()
						.is_some_and(|s| s.name == b"Tile.astro")
			})
			.expect("component usage after the real closing fence");
		let (start, end) = reference.position.unwrap();
		assert_eq!(&source[start as usize..end as usize], "Tile");
		assert_eq!(source.find("<Tile ").unwrap() + 1, start as usize);
		let ast = Lang::parse("src/Layout.astro", source);
		assert!(!ast.primary().root_node().has_error());
		assert!(source[ast.injections()[0].content_byte_range()].contains("const pieces"));
	}

	#[test]
	fn recognises_components_without_frontmatter() {
		let graph = extract("<main><p>Plain template</p><slot /></main>");
		assert_eq!(graph.def_count(), 1);
		assert!(graph.refs().next().is_none());
		assert_eq!(
			graph.root().as_view().lang_segment(),
			Some(b"astro".as_slice())
		);
		assert!(
			Lang::parse("Plain.astro", "---\n---\n<p>Empty</p>")
				.injections()
				.is_empty()
		);
	}

	#[test]
	fn links_value_imports_only_at_opening_tags() {
		let source = r#"---
import Tile from "./Tile.astro";
import type Hidden from "./Hidden.astro";
import lowerCase from "./Ignored.astro";
import { Named as Alias, type TypesOnly } from "./Widgets";
---
<Tile>Tile</Tile>
{true && <Alias />}
<Hidden />
<lowerCase />
<TypesOnly />
<!-- <Tile/> -->
<script>const literal = "<Tile/>";</script>
"#;
		let graph = extract(source);
		let tags: Vec<_> = graph
			.refs()
			.filter_map(|reference| {
				if reference.kind.as_ref() != kinds::READS {
					return None;
				}
				let (start, end) = reference.position?;
				Some(&source[start as usize..end as usize])
			})
			.collect();
		assert_eq!(tags, ["Tile", "Alias"]);
	}
}
