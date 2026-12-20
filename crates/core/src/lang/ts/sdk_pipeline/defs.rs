use std::collections::HashMap;

use tree_sitter::Node;

use crate::core::code_graph::DefAttrs;
use crate::core::moniker::Moniker;
use crate::lang::callable::{callable_segment_slots, extend_segment};
use crate::lang::sdk::Namespace;
use crate::lang::tree_util::node_slice;

use super::super::kinds;
use super::canonicalize::callable_param_slots;
use super::syntax::is_callable_kind;

#[derive(Clone)]
pub(super) struct CallableEntry {
	pub(super) kind: &'static [u8],
	pub(super) segment: Vec<u8>,
	pub(super) return_type: Option<Vec<u8>>,
}

pub(super) fn namespace_for_kind(_kind: &'static [u8]) -> Namespace {
	Namespace::Unified
}

pub(super) fn visibility_attr(value: &[u8]) -> &'static [u8] {
	match value {
		b"public" => kinds::VIS_PUBLIC,
		b"protected" => kinds::VIS_PROTECTED,
		b"private" => kinds::VIS_PRIVATE,
		b"module" => kinds::VIS_MODULE,
		b"none" | b"" => kinds::VIS_NONE,
		_ => kinds::VIS_NONE,
	}
}

pub(super) fn callable_metadata(
	kind: &'static [u8],
	name: &[u8],
	attrs: &DefAttrs<'_>,
) -> (Vec<u8>, Option<usize>) {
	if !attrs.call_name.is_empty() || attrs.call_arity.is_some() {
		return (attrs.call_name.to_vec(), attrs.call_arity);
	}
	if !is_callable_kind(kind) {
		return (Vec::new(), None);
	}
	let bare = crate::core::moniker::query::bare_callable_name(name).to_vec();
	(bare, callable_arity(name))
}

pub(super) fn callable_arity(name: &[u8]) -> Option<usize> {
	let open = name.iter().position(|b| *b == b'(')?;
	let close = name.iter().rposition(|b| *b == b')')?;
	if close <= open + 1 {
		return Some(0);
	}
	Some(name[open + 1..close].split(|b| *b == b',').count())
}

pub(super) fn function_decl_info<'src>(
	node: Node<'src>,
	source: &'src [u8],
) -> Option<(&'src [u8], Vec<crate::lang::callable::CallableSlot>)> {
	if !matches!(
		node.kind(),
		"function_declaration" | "generator_function_declaration"
	) {
		return None;
	}
	let name_node = node.child_by_field_name("name")?;
	let name = node_slice(name_node, source);
	Some((name, callable_param_slots(node, source)))
}

pub(super) fn collect_callable_table<'src>(
	root: Node<'src>,
	source: &'src [u8],
	module: &Moniker,
	out: &mut HashMap<(Moniker, Vec<u8>), CallableEntry>,
) {
	visit_top_level(root, |child| match child.kind() {
		"function_declaration" | "generator_function_declaration" => {
			if let Some((name, slots)) = function_decl_info(child, source) {
				out.insert(
					(module.clone(), name.to_vec()),
					CallableEntry {
						kind: kinds::FUNCTION,
						segment: callable_segment_slots(name, &slots),
						return_type: callable_return_type(child, source),
					},
				);
			}
		}
		"lexical_declaration" | "variable_declaration" => {
			let mut nc = child.walk();
			for decl in child.named_children(&mut nc) {
				if decl.kind() != "variable_declarator" {
					continue;
				}
				let Some(name_node) = decl.child_by_field_name("name") else {
					continue;
				};
				if name_node.kind() != "identifier" {
					continue;
				}
				let name = node_slice(name_node, source);
				let (kind, seg, return_type) = match decl.child_by_field_name("value") {
					Some(v) if matches!(v.kind(), "arrow_function" | "function_expression") => {
						let slots = callable_param_slots(v, source);
						(
							kinds::FUNCTION,
							callable_segment_slots(name, &slots),
							callable_return_type(v, source),
						)
					}
					_ => (kinds::CONST, name.to_vec(), None),
				};
				out.insert(
					(module.clone(), name.to_vec()),
					CallableEntry {
						kind,
						segment: seg,
						return_type,
					},
				);
			}
		}
		_ => {}
	});
}

fn callable_return_type(node: Node<'_>, source: &[u8]) -> Option<Vec<u8>> {
	let return_type = node.child_by_field_name("return_type")?;
	let name = first_type_name(return_type, source)?;
	(!name.is_empty()).then(|| name.to_vec())
}

fn first_type_name<'src>(node: Node<'src>, source: &'src [u8]) -> Option<&'src [u8]> {
	if matches!(node.kind(), "type_identifier" | "predefined_type") {
		return Some(node_slice(node, source));
	}
	let mut cursor = node.walk();
	node.named_children(&mut cursor)
		.find_map(|child| first_type_name(child, source))
}

pub(super) fn collect_type_table<'src>(
	root: Node<'src>,
	source: &'src [u8],
	module: &Moniker,
	out: &mut HashMap<Vec<u8>, Moniker>,
) {
	visit_top_level(root, |child| match child.kind() {
		"class_declaration" | "abstract_class_declaration" => {
			if let Some(name_node) = child.child_by_field_name("name") {
				let name = node_slice(name_node, source);
				out.insert(name.to_vec(), extend_segment(module, kinds::CLASS, name));
			}
		}
		"interface_declaration" => {
			if let Some(name_node) = child.child_by_field_name("name") {
				let name = node_slice(name_node, source);
				out.insert(
					name.to_vec(),
					extend_segment(module, kinds::INTERFACE, name),
				);
			}
		}
		"enum_declaration" => {
			if let Some(name_node) = child.child_by_field_name("name") {
				let name = node_slice(name_node, source);
				out.insert(name.to_vec(), extend_segment(module, kinds::ENUM, name));
			}
		}
		"type_alias_declaration" => {
			if let Some(name_node) = child.child_by_field_name("name") {
				let name = node_slice(name_node, source);
				out.insert(name.to_vec(), extend_segment(module, kinds::TYPE, name));
			}
		}
		_ => {}
	});
}

fn visit_top_level<'src, F: FnMut(Node<'src>)>(root: Node<'src>, mut f: F) {
	let mut cursor = root.walk();
	for child in root.children(&mut cursor) {
		match child.kind() {
			"export_statement" => {
				let mut ec = child.walk();
				for inner in child.named_children(&mut ec) {
					f(inner);
				}
			}
			_ => f(child),
		}
	}
}

pub(super) fn variable_decl_keyword(decl: Node<'_>) -> Option<&'static [u8]> {
	let parent = decl.parent()?;
	let mut cursor = parent.walk();
	for child in parent.children(&mut cursor) {
		match child.kind() {
			"const" => return Some(b"const"),
			"let" => return Some(b"let"),
			"var" => return Some(b"var"),
			_ => {}
		}
	}
	None
}

pub(super) fn callable_signature(
	callable_node: Node<'_>,
	decl_keyword: Option<&'static [u8]>,
	decl_type: Option<Node<'_>>,
	source: &[u8],
) -> Vec<u8> {
	let mut prefix: Vec<&'static [u8]> = Vec::new();
	if let Some(kw) = decl_keyword {
		prefix.push(kw);
	}
	let mut has_star = matches!(
		callable_node.kind(),
		"generator_function_declaration" | "generator_function"
	);
	let mut has_async = false;
	let mut accessor: Option<&'static [u8]> = None;
	let mut cursor = callable_node.walk();
	for child in callable_node.children(&mut cursor) {
		match child.kind() {
			"async" => has_async = true,
			"get" => accessor = Some(b"get"),
			"set" => accessor = Some(b"set"),
			"*" => has_star = true,
			_ => {}
		}
	}
	if has_async {
		prefix.push(b"async");
	}
	if let Some(acc) = accessor {
		prefix.push(acc);
	}
	if has_star {
		prefix.push(b"*");
	}
	let slots = callable_param_slots(callable_node, source);
	let params = callable_segment_slots(b"", &slots);
	let mut out = Vec::with_capacity(params.len() + 32);
	for (idx, token) in prefix.iter().enumerate() {
		if idx > 0 {
			out.push(b' ');
		}
		out.extend_from_slice(token);
	}
	if !prefix.is_empty() {
		out.push(b' ');
	}
	out.extend_from_slice(&params);
	if let Some(ty) = callable_node
		.child_by_field_name("return_type")
		.or(decl_type)
		.map(|node| normalize_ts_type_bytes(node_slice(node, source)))
		.filter(|ty| !ty.is_empty())
	{
		out.extend_from_slice(b": ");
		out.extend_from_slice(&ty);
	}
	out
}

pub(super) fn binding_signature(
	decl_keyword: Option<&'static [u8]>,
	type_annot: Option<Node<'_>>,
	source: &[u8],
) -> Vec<u8> {
	let mut out = Vec::new();
	if let Some(kw) = decl_keyword {
		out.extend_from_slice(kw);
	}
	if let Some(ty) = type_annot
		.map(|node| normalize_ts_type_bytes(node_slice(node, source)))
		.filter(|ty| !ty.is_empty())
	{
		out.extend_from_slice(b": ");
		out.extend_from_slice(&ty);
	}
	out
}

pub(super) fn field_signature(node: Node<'_>, source: &[u8]) -> Vec<u8> {
	let mut is_readonly = false;
	let mut cursor = node.walk();
	for child in node.children(&mut cursor) {
		if child.kind() == "readonly" {
			is_readonly = true;
			break;
		}
	}
	let mut out = Vec::new();
	if is_readonly {
		out.extend_from_slice(b"readonly");
	}
	if let Some(ty) = node
		.child_by_field_name("type")
		.map(|type_node| normalize_ts_type_bytes(node_slice(type_node, source)))
		.filter(|ty| !ty.is_empty())
	{
		out.extend_from_slice(b": ");
		out.extend_from_slice(&ty);
	}
	out
}

fn normalize_ts_type_bytes(raw: &[u8]) -> Vec<u8> {
	let mut i = 0usize;
	while i < raw.len() && raw[i].is_ascii_whitespace() {
		i += 1;
	}
	if raw.get(i) == Some(&b':') {
		i += 1;
		while i < raw.len() && raw[i].is_ascii_whitespace() {
			i += 1;
		}
	}
	let mut end = raw.len();
	while end > i && raw[end - 1].is_ascii_whitespace() {
		end -= 1;
	}
	let mut out = Vec::with_capacity(end - i);
	let mut prev_ws = false;
	for &b in &raw[i..end] {
		if b.is_ascii_whitespace() {
			prev_ws = true;
		} else {
			if prev_ws {
				out.push(b' ');
				prev_ws = false;
			}
			out.push(b);
		}
	}
	out
}
