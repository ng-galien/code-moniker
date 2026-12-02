use crate::core::code_graph::CodeGraph;
use crate::core::moniker::Moniker;
use crate::lang::ParsedDocument;
use crate::lang::sdk::{DiscoveredFile, GraphEmitter, ImportTable, ScopeTree};
use tree_sitter::Node;

mod canonicalize;
mod defs;
mod discover;
mod module_loads;
mod refs;
mod syntax;

use discover::TsDiscover;

use super::Presets;
use super::kinds;

pub(in crate::lang) fn compute_module_moniker(
	anchor: &Moniker,
	uri: &str,
	language: &[u8],
) -> Moniker {
	canonicalize::compute_module_moniker(anchor, uri, language)
}

pub fn extract(
	uri: &str,
	source: &str,
	document: &ParsedDocument,
	anchor: &Moniker,
	deep: bool,
	presets: &Presets,
) -> CodeGraph {
	let module = compute_module_moniker(anchor, uri, b"ts");
	extract_module(
		module,
		source,
		document.primary().root_node(),
		anchor,
		deep,
		presets,
	)
}

pub fn extract_tsx(
	uri: &str,
	source: &str,
	document: &ParsedDocument,
	anchor: &Moniker,
	deep: bool,
	presets: &Presets,
) -> CodeGraph {
	let module = compute_module_moniker(anchor, uri, b"tsx");
	extract_module(
		module,
		source,
		document.primary().root_node(),
		anchor,
		deep,
		presets,
	)
}

pub fn extract_js(
	uri: &str,
	source: &str,
	document: &ParsedDocument,
	anchor: &Moniker,
	deep: bool,
	presets: &Presets,
) -> CodeGraph {
	let module = compute_module_moniker(anchor, uri, b"js");
	extract_module(
		module,
		source,
		document.primary().root_node(),
		anchor,
		deep,
		presets,
	)
}

pub fn extract_jsx(
	uri: &str,
	source: &str,
	document: &ParsedDocument,
	anchor: &Moniker,
	deep: bool,
	presets: &Presets,
) -> CodeGraph {
	let module = compute_module_moniker(anchor, uri, b"jsx");
	extract_module(
		module,
		source,
		document.primary().root_node(),
		anchor,
		deep,
		presets,
	)
}

pub(in crate::lang) fn extract_module(
	module: Moniker,
	source: &str,
	root: Node<'_>,
	anchor: &Moniker,
	deep: bool,
	presets: &Presets,
) -> CodeGraph {
	let discovered_parts =
		TsDiscover::run(module.clone(), anchor.clone(), source, deep, presets, root);
	let discovered = DiscoveredFile::new(
		module,
		kinds::MODULE,
		discovered_parts.defs,
		ScopeTree::new(discovered_parts.root),
		ImportTable::default(),
	);
	GraphEmitter::emit(&discovered, &discovered_parts.refs)
		.unwrap_or_else(|err| panic!("TypeScript SDK graph emission failed: {err}"))
}
