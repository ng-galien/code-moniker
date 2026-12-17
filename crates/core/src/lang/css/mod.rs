use tree_sitter::Node;

use crate::core::code_graph::CodeGraph;
use crate::core::moniker::Moniker;
use crate::core::shape::Shape;
use crate::lang::{ExtractionContext, KindSpec, LangExtractor, ParsedDocument, structured};

pub struct Lang;

impl LangExtractor for Lang {
	type Presets = ();
	const LANG_TAG: &'static str = "css";
	const ALLOWED_KINDS: &'static [&'static str] = &["at_rule", "rule", "property"];
	const KIND_SPECS: &'static [KindSpec] = &[
		KindSpec::new("at_rule", Shape::Namespace, 10, "at-rule"),
		KindSpec::new("rule", Shape::Namespace, 20, "rule"),
		KindSpec::new("property", Shape::Value, 30, "property"),
	];
	const ALLOWED_VISIBILITIES: &'static [&'static str] = &[];

	fn file_root(uri: &str, anchor: &Moniker) -> Option<Moniker> {
		Some(structured::file_root(uri, anchor, b"css"))
	}

	fn parse(_uri: &str, source: &str) -> ParsedDocument {
		structured::parse(source, tree_sitter_css::LANGUAGE)
	}

	fn extract_parsed(context: ExtractionContext<'_, ()>, document: &ParsedDocument) -> CodeGraph {
		let mut defs = structured::Definitions::new(structured::file_root(
			context.uri,
			context.anchor,
			b"css",
		));
		let mut pending = vec![(document.primary().root_node(), defs.root.clone())];
		while let Some((node, parent)) = pending.pop() {
			match node.kind() {
				"rule_set" => {
					let children = structured::children(node);
					let owner = children
						.iter()
						.find(|child| child.kind() == "selectors")
						.map(|selectors| {
							normalize_label(structured::text(*selectors, context.source))
						})
						.filter(|label| !label.is_empty())
						.map(|label| defs.add(&parent, b"rule", &label, node))
						.unwrap_or(parent);
					push_block_children(&mut pending, &children, &owner);
				}
				"keyframe_block" => {
					let children = structured::children(node);
					let label = header_before_block(node, &children, context.source);
					let owner = if label.is_empty() {
						parent
					} else {
						defs.add(&parent, b"rule", &label, node)
					};
					push_block_children(&mut pending, &children, &owner);
				}
				"media_statement"
				| "supports_statement"
				| "keyframes_statement"
				| "import_statement"
				| "charset_statement"
				| "namespace_statement"
				| "scope_statement"
				| "at_rule" => {
					let children = structured::children(node);
					let label = header_before_block(node, &children, context.source);
					let owner = if label.is_empty() {
						parent
					} else {
						defs.add(&parent, b"at_rule", &label, node)
					};
					push_block_children(&mut pending, &children, &owner);
				}
				"declaration" => {
					if let Some(property) = structured::children(node)
						.into_iter()
						.find(|child| child.kind() == "property_name")
					{
						let name = structured::text(property, context.source).trim();
						if !name.is_empty() {
							defs.add(&parent, b"property", name, node);
						}
					}
				}
				_ => pending.extend(
					structured::children(node)
						.into_iter()
						.rev()
						.map(|child| (child, parent.clone())),
				),
			}
		}
		defs.finish()
	}
}

fn push_block_children<'a>(
	pending: &mut Vec<(Node<'a>, Moniker)>,
	children: &[Node<'a>],
	owner: &Moniker,
) {
	for child in children.iter().rev() {
		if matches!(child.kind(), "block" | "keyframe_block_list") {
			pending.push((*child, owner.clone()));
		}
	}
}

fn header_before_block(node: Node<'_>, children: &[Node<'_>], source: &str) -> String {
	let end = children
		.iter()
		.find(|child| matches!(child.kind(), "block" | "keyframe_block_list"))
		.map(|block| block.start_byte())
		.unwrap_or_else(|| node.end_byte());
	let raw = source
		.get(node.start_byte()..end)
		.unwrap_or_default()
		.trim()
		.trim_end_matches(';');
	normalize_label(raw)
}

fn normalize_label(raw: &str) -> String {
	raw.split_whitespace().collect::<Vec<_>>().join(" ")
}
