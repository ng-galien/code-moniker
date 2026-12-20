use crate::core::code_graph::CodeGraph;
use crate::core::moniker::Moniker;
use crate::core::shape::Shape;
use crate::lang::{ExtractionContext, KindSpec, LangExtractor, ParsedDocument, structured};

pub struct Lang;

impl LangExtractor for Lang {
	type Presets = ();
	const LANG_TAG: &'static str = "json";
	const ALLOWED_KINDS: &'static [&'static str] = &["key", "item"];
	const KIND_SPECS: &'static [KindSpec] = &[
		KindSpec::new("key", Shape::Namespace, 10, "key"),
		KindSpec::new("item", Shape::Namespace, 20, "array item"),
	];
	const ALLOWED_VISIBILITIES: &'static [&'static str] = &[];

	fn file_root(uri: &str, anchor: &Moniker) -> Option<Moniker> {
		Some(structured::file_root(uri, anchor, b"json"))
	}

	fn parse(_uri: &str, source: &str) -> ParsedDocument {
		let document = structured::parse(source, tree_sitter_json::LANGUAGE);
		if !document.primary().root_node().has_error() {
			return document;
		}
		let Some(sanitized) = strip_jsonc_trailing_commas(source.as_bytes()) else {
			return document;
		};
		let reparsed = structured::parse(&sanitized, tree_sitter_json::LANGUAGE);
		if !reparsed.primary().root_node().has_error()
			|| error_node_count(reparsed.primary().root_node())
				< error_node_count(document.primary().root_node())
		{
			reparsed
		} else {
			document
		}
	}

	fn extract_parsed(context: ExtractionContext<'_, ()>, document: &ParsedDocument) -> CodeGraph {
		let mut defs = structured::Definitions::new(structured::file_root(
			context.uri,
			context.anchor,
			b"json",
		));
		let mut pending = vec![(document.primary().root_node(), defs.root.clone())];
		while let Some((node, parent)) = pending.pop() {
			match node.kind() {
				"pair" => {
					if let Some(key) = node.child_by_field_name("key") {
						let raw = structured::text(key, context.source);
						let name =
							serde_json::from_str::<String>(raw).unwrap_or_else(|_| raw.to_string());
						let owner = defs.add(&parent, b"key", &name, node);
						if let Some(value) = node.child_by_field_name("value") {
							pending.push((value, owner));
						}
					}
				}
				"array" => {
					let mut items = Vec::new();
					for (index, item) in structured::children(node)
						.into_iter()
						.filter(|n| !n.is_extra())
						.enumerate()
					{
						let owner = defs.add(&parent, b"item", &index.to_string(), item);
						items.push((item, owner));
					}
					pending.extend(items.into_iter().rev());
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

fn error_node_count(root: tree_sitter::Node<'_>) -> usize {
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

/// Replaces JSONC trailing commas immediately preceding `}` or `]` (across
/// ASCII whitespace and `//` / `/* */` comments) with a single space byte so
/// `tree-sitter-json` parses without error while preserving every byte offset.
fn strip_jsonc_trailing_commas(source: &[u8]) -> Option<String> {
	let mut out: Option<Vec<u8>> = None;
	let mut i = 0usize;
	let mut last_sig_byte: Option<u8> = None;
	while i < source.len() {
		match source[i] {
			b'"' => {
				i += 1;
				while i < source.len() {
					match source[i] {
						b'\\' => i = (i + 2).min(source.len()),
						b'"' => {
							i += 1;
							break;
						}
						_ => i += 1,
					}
				}
				last_sig_byte = Some(b'"');
			}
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
			b',' => {
				let prev_allows_trailing =
					!matches!(last_sig_byte, None | Some(b'{' | b'[' | b','));
				if prev_allows_trailing && next_is_closing_delim(source, i + 1) {
					let buf = out.get_or_insert_with(|| source.to_vec());
					buf[i] = b' ';
					last_sig_byte = Some(b' ');
				} else {
					last_sig_byte = Some(b',');
				}
				i += 1;
			}
			b if b.is_ascii_whitespace() => i += 1,
			b => {
				last_sig_byte = Some(b);
				i += 1;
			}
		}
	}
	out.map(|bytes| String::from_utf8(bytes).expect("ASCII space substitution keeps UTF-8"))
}

fn next_is_closing_delim(source: &[u8], mut i: usize) -> bool {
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
		return matches!(source.get(i), Some(b'}' | b']'));
	}
}
