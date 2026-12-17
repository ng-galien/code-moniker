use tree_sitter::Node;

use crate::core::code_graph::CodeGraph;
use crate::core::moniker::Moniker;
use crate::core::shape::Shape;
use crate::lang::{ExtractionContext, KindSpec, LangExtractor, ParsedDocument, structured};

pub struct Lang;

impl LangExtractor for Lang {
	type Presets = ();
	const LANG_TAG: &'static str = "html";
	const ALLOWED_KINDS: &'static [&'static str] = &["element", "attribute"];
	const KIND_SPECS: &'static [KindSpec] = &[
		KindSpec::new("element", Shape::Namespace, 10, "element"),
		KindSpec::new("attribute", Shape::Value, 20, "attribute"),
	];
	const ALLOWED_VISIBILITIES: &'static [&'static str] = &[];

	fn file_root(uri: &str, anchor: &Moniker) -> Option<Moniker> {
		Some(structured::file_root(uri, anchor, b"html"))
	}

	fn parse(_uri: &str, source: &str) -> ParsedDocument {
		structured::parse(source, tree_sitter_html::LANGUAGE)
	}

	fn extract_parsed(context: ExtractionContext<'_, ()>, document: &ParsedDocument) -> CodeGraph {
		let mut defs = structured::Definitions::new(structured::file_root(
			context.uri,
			context.anchor,
			b"html",
		));
		let mut pending = vec![(document.primary().root_node(), defs.root.clone())];
		while let Some((node, parent)) = pending.pop() {
			match node.kind() {
				"element" | "script_element" | "style_element" => {
					let children = structured::children(node);
					let owner = opening_tag(&children)
						.and_then(|tag| {
							let name = tag_name(tag, context.source)?;
							let owner = defs.add(&parent, b"element", &name, node);
							extract_attributes(tag, &owner, context.source, &mut defs);
							Some(owner)
						})
						.unwrap_or(parent);
					pending.extend(
						children
							.into_iter()
							.rev()
							.filter(|child| {
								!matches!(
									child.kind(),
									"start_tag" | "self_closing_tag" | "end_tag"
								)
							})
							.map(|child| (child, owner.clone())),
					);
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

fn opening_tag<'a>(children: &[Node<'a>]) -> Option<Node<'a>> {
	children
		.iter()
		.copied()
		.find(|child| matches!(child.kind(), "start_tag" | "self_closing_tag"))
}

fn tag_name(tag: Node<'_>, source: &str) -> Option<String> {
	let name = structured::children(tag)
		.into_iter()
		.find(|child| child.kind() == "tag_name")
		.map(|node| structured::text(node, source).trim().to_ascii_lowercase())?;
	(!name.is_empty()).then_some(name)
}

fn extract_attributes(
	tag: Node<'_>,
	owner: &Moniker,
	source: &str,
	defs: &mut structured::Definitions,
) {
	for child in structured::children(tag) {
		if child.kind() != "attribute" {
			continue;
		}
		if let Some(attr_name) = structured::children(child)
			.into_iter()
			.find(|item| item.kind() == "attribute_name")
		{
			let name = structured::text(attr_name, source)
				.trim()
				.to_ascii_lowercase();
			if !name.is_empty() {
				defs.add(owner, b"attribute", &name, child);
			}
		}
	}
}
