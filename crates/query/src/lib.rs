use std::collections::{BTreeMap, BTreeSet};
use std::fmt::{self, Write};
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use serde_json::Value;

mod discovery;
pub use discovery::*;
mod bounded;
pub use bounded::*;

#[cfg(feature = "rpc")]
pub mod rpc {
	use jsonrpsee::core::SubscriptionResult;
	use jsonrpsee::proc_macros::rpc;
	use jsonrpsee::types::ErrorObjectOwned;

	use crate::{
		CommandRequest, CommandResponse, HandshakeResponse, QueryRequest, QueryResponse,
		WorkspaceEventDto,
	};

	pub const RPC_NAMESPACE: &str = "moniker";

	#[rpc(server, client, namespace = "moniker")]
	pub trait DaemonRpc {
		#[method(name = "handshake")]
		async fn handshake(&self, client: String) -> Result<HandshakeResponse, ErrorObjectOwned>;

		#[method(name = "query")]
		async fn query(&self, request: QueryRequest) -> Result<QueryResponse, ErrorObjectOwned>;

		#[method(name = "command")]
		async fn command(
			&self,
			request: CommandRequest,
		) -> Result<CommandResponse, ErrorObjectOwned>;

		#[method(name = "shutdown")]
		async fn shutdown(&self) -> Result<(), ErrorObjectOwned>;

		#[subscription(name = "subscribeEvents" => "events", unsubscribe = "unsubscribeEvents", item = WorkspaceEventDto)]
		async fn subscribe_events(&self) -> SubscriptionResult;
	}
}

#[cfg(feature = "rpc")]
pub use rpc::*;

pub const PROTOCOL_VERSION: u32 = 24;
pub const SYNTAX_TREE_DEFAULT_MAX_DEPTH: usize = 6;
pub const SYNTAX_TREE_DEFAULT_MAX_NODES: usize = 100;
pub const SYNTAX_TREE_DEFAULT_MAX_TEXT_CHARS: usize = 80;
pub const SYNTAX_TREE_MAX_TEXT_CHARS: usize = 1_000;
pub const SYNTAX_PARSE_MAX_SOURCE_BYTES: usize = 1024 * 1024;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ProtocolRequest {
	Query(Box<QueryRequest>),
	Command(CommandRequest),
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ProtocolResponse {
	Query(Box<QueryResponse>),
	Command(CommandResponse),
	Error(QueryError),
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct HandshakeResponse {
	pub protocol_version: u32,
	pub daemon_version: String,
	#[serde(default)]
	pub build: BuildIdentity,
	pub workspace_root: String,
	pub workspace_roots: Vec<String>,
	pub capabilities: CapabilitySet,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DaemonWorkspaceConfig {
	pub roots: Vec<String>,
	pub project: Option<String>,
	pub cache_dir: Option<String>,
	pub live_refresh: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CapabilitySet {
	pub queries: Vec<String>,
	#[serde(default)]
	pub query_mcp_tools: BTreeMap<String, String>,
	pub commands: Vec<String>,
	pub events: Vec<String>,
}

impl Default for CapabilitySet {
	fn default() -> Self {
		let mut queries: Vec<String> = query_capability_specs()
			.iter()
			.map(|spec| spec.name.to_string())
			.collect();
		queries.push("diff-impact.compare".to_string());
		Self {
			queries,
			query_mcp_tools: query_capability_specs()
				.iter()
				.map(|spec| (spec.name.to_string(), spec.mcp_tool.to_string()))
				.collect(),
			commands: [
				"workspace.refresh",
				"workspace.source_set.replace",
				"workspace.source_set.remove",
			]
			.into_iter()
			.map(str::to_string)
			.collect(),
			events: Vec::new(),
		}
	}
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct QueryCapabilitySpec {
	pub name: &'static str,
	pub category: &'static str,
	pub read_only: bool,
	pub mcp_tool: &'static str,
	pub fields: &'static [&'static str],
	pub required_fields: &'static [&'static str],
	pub positionals: usize,
	pub projection: bool,
	pub paginated: bool,
	pub example: &'static str,
}

const GENERIC_QUERY_TOOL: &str = "code_moniker_query";
const ALWAYS_REQUEST_FIELDS: &[&str] = &["consistency"];
const PAGINATION_FIELDS: &[&str] = &["limit", "cursor"];
const BOUNDED_RESULT_FIELDS: &[&str] = &["limit"];
const MULTI_VALUE_FIELDS: &[&str] = &[
	"path", "lang", "kind", "shape", "srcset", "severity", "file", "relation", "presets",
];

const QUERY_CAPABILITY_SPECS: &[QueryCapabilitySpec] = &[
	QueryCapabilitySpec {
		name: "query.describe",
		category: "discovery",
		read_only: true,
		mcp_tool: "code_moniker_query",
		fields: &["verb"],
		required_fields: &[],
		positionals: 1,
		projection: false,
		paginated: false,
		example: "query.describe verb:\"symbol.usages\"",
	},
	QueryCapabilitySpec {
		name: "workspace.status",
		category: "workspace",
		read_only: true,
		mcp_tool: "code_moniker_read",
		fields: &[],
		required_fields: &[],
		positionals: 0,
		projection: false,
		paginated: false,
		example: "workspace.status",
	},
	QueryCapabilitySpec {
		name: "tree.children",
		category: "navigation",
		read_only: true,
		mcp_tool: "code_moniker_read",
		fields: &["workspace", "path", "depth", "lang"],
		required_fields: &[],
		positionals: 0,
		projection: true,
		paginated: true,
		example: "tree.children path:\"src/**\" depth:2 limit:20",
	},
	QueryCapabilitySpec {
		name: "symbol.search",
		category: "symbol",
		read_only: true,
		mcp_tool: "code_moniker_symbols",
		fields: &[
			"workspace",
			"path",
			"lang",
			"kind",
			"shape",
			"name",
			"include_non_navigable",
			"include_code",
			"context_lines",
		],
		required_fields: &[],
		positionals: 1,
		projection: true,
		paginated: true,
		example: "symbol.search name:\"PaymentService\" shape:type limit:10",
	},
	QueryCapabilitySpec {
		name: "symbol.insights",
		category: "symbol",
		read_only: true,
		mcp_tool: "code_moniker_symbols",
		fields: &[
			"workspace",
			"path",
			"lang",
			"kind",
			"shape",
			"name",
			"include_non_navigable",
		],
		required_fields: &[],
		positionals: 0,
		projection: true,
		paginated: false,
		example: "symbol.insights path:\"src/**\"",
	},
	QueryCapabilitySpec {
		name: "symbol.detail",
		category: "symbol",
		read_only: true,
		mcp_tool: "code_moniker_read",
		fields: &["workspace", "uri", "context_lines"],
		required_fields: &["uri"],
		positionals: 1,
		projection: false,
		paginated: false,
		example: "symbol.detail uri:\"code+moniker://...\" context_lines:2",
	},
	QueryCapabilitySpec {
		name: "syntax.tree",
		category: "syntax",
		read_only: true,
		mcp_tool: "code_moniker_read",
		fields: &[
			"workspace",
			"focus",
			"max_depth",
			"max_nodes",
			"named_only",
			"include_text",
			"max_text_chars",
		],
		required_fields: &["focus"],
		positionals: 1,
		projection: false,
		paginated: false,
		example: "syntax.tree focus:\"src/service.ts\" max_depth:6 max_nodes:100",
	},
	QueryCapabilitySpec {
		name: "syntax.parse",
		category: "syntax",
		read_only: true,
		mcp_tool: "code_moniker_read",
		fields: &[
			"language",
			"source",
			"uri",
			"max_depth",
			"max_nodes",
			"named_only",
			"include_text",
			"max_text_chars",
		],
		required_fields: &["language", "source"],
		positionals: 0,
		projection: false,
		paginated: false,
		example: "syntax.parse language:\"rs\" source:\"fn main() {}\"",
	},
	QueryCapabilitySpec {
		name: "symbol.usages",
		category: "symbol",
		read_only: true,
		mcp_tool: "code_moniker_usages",
		fields: &[
			"workspace",
			"uri",
			"direction",
			"path",
			"lang",
			"include_descendants",
		],
		required_fields: &["uri"],
		positionals: 1,
		projection: true,
		paginated: true,
		example: "symbol.usages uri:\"code+moniker://...\" direction:incoming limit:20",
	},
	QueryCapabilitySpec {
		name: "view.read",
		category: "context",
		read_only: true,
		mcp_tool: "code_moniker_read",
		fields: &["uri", "scheme", "context_lines", "include_code"],
		required_fields: &["uri"],
		positionals: 1,
		projection: false,
		paginated: false,
		example: "view.read uri:\"workspace/views\"",
	},
	QueryCapabilitySpec {
		name: "rules.list",
		category: "rules",
		read_only: true,
		mcp_tool: "code_moniker_rules",
		fields: &[
			"workspace",
			"profile",
			"rules",
			"presets",
			"default_rules",
			"lang",
			"severity",
		],
		required_fields: &[],
		positionals: 0,
		projection: false,
		paginated: true,
		example: "rules.list profile:agent limit:20",
	},
	QueryCapabilitySpec {
		name: "rules.check",
		category: "rules",
		read_only: true,
		mcp_tool: "code_moniker_rules",
		fields: &[
			"workspace",
			"profile",
			"rules",
			"presets",
			"default_rules",
			"inline_rules",
			"file",
			"report",
		],
		required_fields: &[],
		positionals: 0,
		projection: false,
		paginated: true,
		example: "rules.check profile:agent file:\"src/**\" limit:20",
	},
	QueryCapabilitySpec {
		name: "rules.presets",
		category: "rules",
		read_only: true,
		mcp_tool: "code_moniker_rules",
		fields: &[],
		required_fields: &[],
		positionals: 0,
		projection: false,
		paginated: false,
		example: "rules.presets",
	},
	QueryCapabilitySpec {
		name: "rules.applicable",
		category: "rules",
		read_only: true,
		mcp_tool: "code_moniker_query",
		fields: &["workspace", "focus", "profile", "rules"],
		required_fields: &["focus"],
		positionals: 1,
		projection: false,
		paginated: true,
		example: "rules.applicable focus:\"code+moniker://...\" profile:agent limit:20",
	},
	QueryCapabilitySpec {
		name: "change.review",
		category: "change",
		read_only: true,
		mcp_tool: "code_moniker_diff",
		fields: &["workspace"],
		required_fields: &[],
		positionals: 0,
		projection: false,
		paginated: false,
		example: "change.review",
	},
	QueryCapabilitySpec {
		name: "change.context",
		category: "change",
		read_only: true,
		mcp_tool: "code_moniker_context",
		fields: &["workspace", "focus", "profile", "max_items"],
		required_fields: &["focus"],
		positionals: 1,
		projection: false,
		paginated: false,
		example: "change.context focus:\"code+moniker://...\" profile:agent max_items:20",
	},
	QueryCapabilitySpec {
		name: "symbol.graph",
		category: "graph",
		read_only: true,
		mcp_tool: "code_moniker_graph",
		fields: &[
			"workspace",
			"focus",
			"direction",
			"relation",
			"min_count",
			"include_internal",
		],
		required_fields: &["focus"],
		positionals: 1,
		projection: false,
		paginated: false,
		example: "symbol.graph focus:\"src/service.ts\"",
	},
	QueryCapabilitySpec {
		name: "graph.path",
		category: "graph",
		read_only: true,
		mcp_tool: "code_moniker_query",
		fields: &[
			"workspace",
			"from",
			"to",
			"expect",
			"relation",
			"max_depth",
			"max_symbols",
			"max_edges",
			"min_coverage",
		],
		required_fields: &["from", "to"],
		positionals: 0,
		projection: false,
		paginated: false,
		example: "graph.path from:\"src/app.ts\" to:\"code+moniker://...\" expect:no_path",
	},
	QueryCapabilitySpec {
		name: "graph.cycles",
		category: "graph",
		read_only: true,
		mcp_tool: "code_moniker_query",
		fields: &["workspace", "path", "scope", "relation", "max_cycles"],
		required_fields: &[],
		positionals: 0,
		projection: false,
		paginated: false,
		example: "graph.cycles path:\"src/**\"",
	},
	QueryCapabilitySpec {
		name: "graph.corridor",
		category: "graph",
		read_only: true,
		mcp_tool: "code_moniker_query",
		fields: &[
			"workspace",
			"from",
			"to",
			"path",
			"lang",
			"kind",
			"shape",
			"srcset",
			"relation",
			"max_depth",
			"max_symbols",
			"max_edges",
			"min_coverage",
		],
		required_fields: &["from", "to", "relation"],
		positionals: 0,
		projection: false,
		paginated: false,
		example: "graph.corridor from:\"code+moniker://...\" to:\"code+moniker://...\" relation:calls shape:callable",
	},
	QueryCapabilitySpec {
		name: "graph.snapshot",
		category: "graph",
		read_only: true,
		mcp_tool: "code_moniker_query",
		fields: &[
			"workspace",
			"path",
			"max_symbols",
			"max_edges",
			"include_non_navigable",
		],
		required_fields: &[],
		positionals: 0,
		projection: false,
		paginated: false,
		example: "graph.snapshot path:\"src/**\"",
	},
	QueryCapabilitySpec {
		name: "identity.children",
		category: "graph",
		read_only: true,
		mcp_tool: "code_moniker_query",
		fields: &["workspace", "prefix"],
		required_fields: &[],
		positionals: 1,
		projection: false,
		paginated: false,
		example: "identity.children prefix:\"lang:rs/dir:crates\"",
	},
	QueryCapabilitySpec {
		name: "identity.graph",
		category: "graph",
		read_only: true,
		mcp_tool: "code_moniker_query",
		fields: &["workspace", "prefix", "path", "min_count"],
		required_fields: &[],
		positionals: 1,
		projection: false,
		paginated: true,
		example: "identity.graph prefix:\"lang:rs/dir:crates\"",
	},
	QueryCapabilitySpec {
		name: "metrics.coupling",
		category: "metrics",
		read_only: true,
		mcp_tool: "code_moniker_query",
		fields: &["workspace", "from", "to", "relation", "snapshot", "export"],
		required_fields: &["from", "to"],
		positionals: 0,
		projection: false,
		paginated: false,
		example: "metrics.coupling from:\"lang:rs/dir:crates/dir:check\" to:\"lang:rs/dir:crates/dir:workspace\"",
	},
	QueryCapabilitySpec {
		name: "resolution.audit",
		category: "diagnostic",
		read_only: true,
		mcp_tool: "code_moniker_query",
		fields: &["workspace", "prefix", "cluster"],
		required_fields: &[],
		positionals: 1,
		projection: false,
		paginated: true,
		example: "resolution.audit prefix:\"lang:java\" limit:20",
	},
	QueryCapabilitySpec {
		name: "notes",
		category: "notes",
		read_only: false,
		mcp_tool: "code_moniker_notes",
		fields: &[
			"action",
			"id",
			"moniker",
			"kind",
			"status",
			"title",
			"body",
			"created_by",
			"orphan",
			"include_done",
		],
		required_fields: &[],
		positionals: 0,
		projection: false,
		paginated: true,
		example: "notes action:list limit:20",
	},
];

pub fn query_capability_specs() -> &'static [QueryCapabilitySpec] {
	QUERY_CAPABILITY_SPECS
}

pub fn query_capability_spec(name: &str) -> Option<&'static QueryCapabilitySpec> {
	QUERY_CAPABILITY_SPECS.iter().find(|spec| spec.name == name)
}

pub fn query_projection_fields(name: &str) -> &'static [&'static str] {
	match name {
		"tree.children" => &[
			"root",
			"path",
			"kind",
			"language",
			"defs",
			"refs",
			"change_count",
		],
		"symbol.search" => &[
			"root",
			"uri",
			"id",
			"name",
			"kind",
			"visibility",
			"signature",
			"file",
			"language",
			"line_range",
			"navigable",
			"score",
			"match_reason",
			"source",
		],
		"symbol.insights" => &[
			"files",
			"symbols",
			"references",
			"navigable_symbols",
			"non_navigable_symbols",
			"languages",
			"kinds",
			"shapes",
			"top_files_by_symbols",
			"top_files_by_refs",
		],
		"symbol.usages" => &[
			"root",
			"direction",
			"reference",
			"kind",
			"actor",
			"context",
			"endpoint",
			"file",
			"prefix",
			"location",
			"line_range",
			"via",
		],
		_ => &[],
	}
}

pub fn describe_query_capabilities(verb: Option<&str>) -> Option<QueryDescribeResult> {
	let specs: Vec<&QueryCapabilitySpec> = match verb {
		Some(name) => vec![query_capability_spec(name)?],
		None => QUERY_CAPABILITY_SPECS.iter().collect(),
	};
	Some(QueryDescribeResult {
		capabilities: specs.into_iter().map(query_capability_dto).collect(),
	})
}

fn query_capability_dto(spec: &QueryCapabilitySpec) -> QueryCapabilityDto {
	let fields = spec
		.fields
		.iter()
		.chain(ALWAYS_REQUEST_FIELDS)
		.chain(
			spec.paginated
				.then_some(PAGINATION_FIELDS)
				.into_iter()
				.flatten(),
		)
		.chain(
			supports_bounded_result(spec.name)
				.then_some(BOUNDED_RESULT_FIELDS)
				.into_iter()
				.flatten(),
		)
		.map(|name| {
			let required = spec.required_fields.contains(name);
			QueryFieldDto {
				name: (*name).to_string(),
				value_type: query_field_type(name).to_string(),
				multiple: MULTI_VALUE_FIELDS.contains(name),
				required,
				default: (!required)
					.then(|| query_field_default(spec.name, name))
					.flatten()
					.unwrap_or("none")
					.to_string(),
				allowed: query_field_allowed(spec.name, name)
					.unwrap_or("any")
					.to_string(),
			}
		})
		.collect();
	QueryCapabilityDto {
		name: spec.name.to_string(),
		category: spec.category.to_string(),
		read_only: spec.read_only,
		mcp_tool: spec.mcp_tool.to_string(),
		projection: spec.projection,
		projection_fields: query_projection_fields(spec.name)
			.iter()
			.map(|field| (*field).to_string())
			.collect(),
		paginated: spec.paginated,
		positionals: spec.positionals,
		fields,
		constraints: query_constraints(spec.name)
			.iter()
			.map(|constraint| (*constraint).to_string())
			.collect(),
		example: spec.example.to_string(),
	}
}

fn query_constraints(name: &str) -> &'static [&'static str] {
	match name {
		"syntax.parse" => &[
			"language must be one of ts, tsx, js, jsx, astro, rs, java, python, go, c, cs, sql, markdown, json, yaml, css, html, or plpgsql",
			"source must not exceed 1048576 UTF-8 bytes",
		],
		"graph.path" => &[
			"from and to accept a symbol or a relative file path; a file stands for all its symbols",
			"relation requires 1..16 non-blank values of at most 64 characters",
		],
		"graph.cycles" => &[
			"scope:module follows imports and reexports between files; scope:symbol follows calls between symbols; relation replaces either default",
			"path keeps only cycles whose every file matches",
		],
		"graph.corridor" => &[
			"requires at least one semantic scope facet: path, lang, kind, shape, or srcset",
			"each scope facet accepts 1..16 non-blank values of at most 256 characters",
			"relation requires 1..16 non-blank values of at most 64 characters",
			"the matched semantic scope, including endpoints, must not exceed max_symbols",
		],
		"graph.snapshot" => &[
			"returns one generation-bound snapshot with no partial result",
			"exceeding max_symbols or max_edges fails cleanly with a typed budget error",
		],
		_ => &[],
	}
}

fn query_field_type(name: &str) -> &'static str {
	match name {
		"limit" | "depth" | "context_lines" | "max_items" | "min_count" | "max_depth"
		| "max_nodes" | "max_text_chars" | "max_symbols" | "max_edges" | "min_coverage"
		| "max_cycles" => "unsigned_integer",
		"include_non_navigable"
		| "include_code"
		| "include_descendants"
		| "include_internal"
		| "include_text"
		| "named_only"
		| "default_rules"
		| "report"
		| "orphan"
		| "include_done"
		| "export" => "boolean",
		"direction" => "enum:incoming|outgoing|both",
		"expect" => "enum:reachable|no_path",
		"scope" => "enum:module|symbol",
		"consistency" => "enum:current|refresh-if-stale|stale-ok",
		"action" => "enum:list|get|create|update|transition|delete",
		"cursor" => "cursor",
		name if MULTI_VALUE_FIELDS.contains(&name) => "string_list",
		_ => "string",
	}
}

fn query_field_default(verb: &str, name: &str) -> Option<&'static str> {
	match (verb, name) {
		("resolution.audit", "limit") => Some("20"),
		("symbol.graph", "limit") => Some("40"),
		(_, "limit") => Some("80"),
		(_, "consistency") => Some("current"),
		("tree.children", "depth") => Some("1"),
		("symbol.detail" | "view.read", "context_lines") => Some("2"),
		("syntax.tree" | "syntax.parse", "max_depth") => Some("6"),
		("syntax.tree" | "syntax.parse", "max_nodes") => Some("100"),
		("syntax.tree" | "syntax.parse", "named_only") => Some("true"),
		("syntax.tree" | "syntax.parse", "include_text") => Some("false"),
		("syntax.tree" | "syntax.parse", "max_text_chars") => Some("80"),
		("symbol.search", "context_lines") => Some("0"),
		("symbol.usages", "direction") => Some("incoming"),
		("symbol.graph", "direction") => Some("both"),
		("symbol.graph", "min_count") => Some("1"),
		("symbol.graph", "include_internal") => Some("true"),
		("identity.graph", "min_count") => Some("1"),
		("graph.path", "expect") => Some("reachable"),
		("graph.path", "relation") => Some("calls,method_call"),
		("graph.path", "max_depth") => Some("12"),
		("graph.path", "max_symbols") => Some("10000"),
		("graph.path", "max_edges") => Some("50000"),
		("graph.path", "min_coverage") => Some("100"),
		("graph.cycles", "scope") => Some("module"),
		("graph.cycles", "max_cycles") => Some("32"),
		("graph.corridor", "max_depth") => Some("12"),
		("graph.corridor", "max_symbols") => Some("256"),
		("graph.corridor", "max_edges") => Some("1024"),
		("graph.corridor", "min_coverage") => Some("100"),
		("graph.snapshot", "max_symbols") => Some("150000"),
		("graph.snapshot", "max_edges") => Some("1000000"),
		("graph.snapshot", "include_non_navigable") => Some("true"),
		("rules.check", "report") => Some("true"),
		("change.context", "max_items") => Some("20"),
		("notes", "action") => Some("list"),
		(
			_,
			"include_non_navigable"
			| "include_code"
			| "include_descendants"
			| "include_done"
			| "export",
		) => Some("false"),
		(_, field) if MULTI_VALUE_FIELDS.contains(&field) => Some("[]"),
		_ => None,
	}
}

fn query_field_allowed(verb: &str, name: &str) -> Option<&'static str> {
	match (verb, name) {
		(_, "consistency") => Some("current|refresh-if-stale|stale-ok"),
		("symbol.graph" | "identity.children", "limit" | "max_items") => Some("1..500"),
		("change.context", "max_items" | "limit") => Some("1..100"),
		(_, "limit" | "depth" | "context_lines" | "max_items") => Some("0..unbounded"),
		("syntax.tree" | "syntax.parse", "max_depth") => Some("0..unbounded"),
		("syntax.tree" | "syntax.parse", "max_nodes") => Some("1..unbounded"),
		("syntax.tree" | "syntax.parse", "max_text_chars") => Some("0..1000"),
		("syntax.parse", "language") => Some(
			"ts|tsx|js|jsx|astro|rs|java|python|go|c|cs|sql|markdown|json|yaml|css|html|plpgsql",
		),
		("syntax.parse", "source") => Some("<=1048576 UTF-8 bytes"),
		("symbol.graph" | "identity.graph", "min_count") => {
			Some("0..unbounded; effective minimum=1")
		}
		("symbol.usages" | "symbol.graph", "direction") => Some("incoming|outgoing|both"),
		("graph.path", "expect") => Some("reachable|no_path"),
		("graph.cycles", "scope") => Some("module|symbol"),
		("graph.cycles", "max_cycles") => Some("1..500"),
		("graph.cycles", "relation") => Some("0..16 non-blank values; each <=64 characters"),
		("graph.path" | "graph.corridor", "relation") => {
			Some("1..16 non-blank values; each <=64 characters")
		}
		("graph.corridor", "path" | "lang" | "kind" | "shape" | "srcset") => {
			Some("0..16 non-blank values; each <=256 characters")
		}
		("graph.path" | "graph.corridor", "max_depth") => Some("0..64"),
		("graph.path" | "graph.corridor", "max_symbols") => Some("1..100000"),
		("graph.path" | "graph.corridor", "max_edges") => Some("1..500000"),
		("graph.snapshot", "max_symbols") => Some("1..500000"),
		("graph.snapshot", "max_edges") => Some("1..2000000"),
		("graph.path" | "graph.corridor", "min_coverage") => Some("0..100"),
		("notes", "action") => Some("list|get|create|update|transition|delete"),
		("notes", "kind") => Some("note|todo|gotcha|request"),
		("notes", "status") => Some("pending|ongoing|done"),
		("notes", "created_by") => Some("user|agent"),
		(_, name) if query_field_type(name) == "boolean" => Some("true|false"),
		_ => None,
	}
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct QueryRequest {
	pub query: Query,
	pub consistency: Consistency,
	pub page: Page,
}

impl QueryRequest {
	pub fn new(query: Query) -> Self {
		Self {
			query,
			consistency: Consistency::Current,
			page: Page::default(),
		}
	}

	pub fn validate(&self) -> Result<(), QueryError> {
		validate_query_request(self)
	}
}

fn validate_query_request(request: &QueryRequest) -> Result<(), QueryError> {
	let bounded_limit = match &request.query {
		Query::SymbolGraph(query) => Some(("symbol.graph", query.limit)),
		Query::IdentityChildren(query) => Some(("identity.children", query.limit)),
		Query::GraphCycles(query) => Some(("graph.cycles", query.max_cycles)),
		_ => None,
	};
	if let Some((operation, limit)) = bounded_limit
		&& !(1..=MAX_BOUNDED_RESULT_ITEMS).contains(&limit)
	{
		return Err(QueryError::new(
			"invalid_result_limit",
			format!("{operation} limit={limit} is outside 1..={MAX_BOUNDED_RESULT_ITEMS}"),
		));
	}
	if let Query::ChangeContext(query) = &request.query
		&& !(1..=MAX_CHANGE_CONTEXT_ITEMS).contains(&query.max_items)
	{
		return Err(QueryError::new(
			"invalid_result_limit",
			format!(
				"change.context max_items={} is outside 1..={MAX_CHANGE_CONTEXT_ITEMS}",
				query.max_items
			),
		));
	}
	let limits = match &request.query {
		Query::GraphPath(query) => Some(query.limits()),
		Query::GraphCorridor(query) => Some(query.limits()),
		_ => None,
	};
	if let Some(limits) = limits {
		limits.validate().map_err(|error| {
			QueryError::new(
				"invalid_graph_limits",
				format!(
					"{}={} is outside the supported graph bounds",
					error.field, error.value
				),
			)
		})?;
	}
	if let Query::GraphPath(query) = &request.query {
		validate_relations(&query.relation).map_err(|error| {
			let code = if query.relation.is_empty() {
				"missing_required"
			} else {
				error.code
			};
			QueryError::new(code, format!("{}: {}", error.field, error.message))
		})?;
	}
	if let Query::GraphCycles(query) = &request.query
		&& !query.relation.is_empty()
	{
		validate_relations(&query.relation).map_err(|error| {
			QueryError::new(error.code, format!("{}: {}", error.field, error.message))
		})?;
	}
	if let Query::GraphCorridor(query) = &request.query {
		query.validate_scope().map_err(|error| {
			let code = if error.message.starts_with("at least one") {
				"missing_required"
			} else {
				error.code
			};
			QueryError::new(code, format!("{}: {}", error.field, error.message))
		})?;
		if request.page.cursor.is_some() {
			return Err(QueryError::new(
				"graph_corridor_not_paginated",
				"graph.corridor is stateless and returns one complete bounded result; narrow its semantic scope or bounds instead of using a cursor",
			));
		}
		if request.page.limit != Page::default().limit {
			return Err(QueryError::new(
				"graph_corridor_not_paginated",
				"graph.corridor does not accept a page limit; narrow its semantic scope or graph bounds instead",
			));
		}
	}
	if let Query::GraphSnapshot(query) = &request.query {
		query.validate_limits().map_err(|error| {
			QueryError::new(
				"invalid_graph_limits",
				format!(
					"{}={} is outside the supported graph snapshot bounds",
					error.field, error.value
				),
			)
		})?;
		if request.page.cursor.is_some() {
			return Err(QueryError::new(
				"graph_snapshot_not_paginated",
				"graph.snapshot returns one complete generation-bound snapshot; narrow path/workspace instead of using a cursor",
			));
		}
	}
	Ok(())
}

pub const MAX_GRAPH_DEPTH: usize = 64;
pub const MAX_GRAPH_SYMBOLS: usize = 100_000;
pub const MAX_GRAPH_EDGES: usize = 500_000;
pub const DEFAULT_GRAPH_SNAPSHOT_SYMBOLS: usize = 150_000;
pub const MAX_GRAPH_SNAPSHOT_SYMBOLS: usize = 500_000;
pub const DEFAULT_GRAPH_SNAPSHOT_EDGES: usize = 1_000_000;
pub const MAX_GRAPH_SNAPSHOT_EDGES: usize = 2_000_000;
pub const MAX_GRAPH_SCOPE_VALUES: usize = 16;
pub const MAX_GRAPH_SCOPE_VALUE_CHARS: usize = 256;
pub const MAX_GRAPH_RELATIONS: usize = 16;
pub const MAX_GRAPH_RELATION_CHARS: usize = 64;
pub const MAX_BOUNDED_RESULT_ITEMS: usize = 500;
pub const DEFAULT_CHANGE_CONTEXT_ITEMS: usize = 20;
pub const MAX_CHANGE_CONTEXT_ITEMS: usize = 100;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphLimitError {
	pub field: &'static str,
	pub value: usize,
}

#[derive(Clone, Copy)]
struct GraphLimits {
	max_depth: usize,
	max_symbols: usize,
	max_edges: usize,
	min_coverage: usize,
}

impl GraphLimits {
	fn validate(self) -> Result<(), GraphLimitError> {
		for (field, value, valid) in [
			(
				"max_depth",
				self.max_depth,
				self.max_depth <= MAX_GRAPH_DEPTH,
			),
			(
				"max_symbols",
				self.max_symbols,
				(1..=MAX_GRAPH_SYMBOLS).contains(&self.max_symbols),
			),
			(
				"max_edges",
				self.max_edges,
				(1..=MAX_GRAPH_EDGES).contains(&self.max_edges),
			),
			("min_coverage", self.min_coverage, self.min_coverage <= 100),
		] {
			if !valid {
				return Err(GraphLimitError { field, value });
			}
		}
		Ok(())
	}
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Query {
	QueryDescribe(QueryDescribeQuery),
	WorkspaceStatus,
	TreeChildren(TreeChildrenQuery),
	SymbolSearch(SymbolSearchQuery),
	SymbolInsights(SymbolSearchQuery),
	SymbolDetail(SymbolDetailQuery),
	SyntaxTree(SyntaxTreeQuery),
	SyntaxParse(SyntaxParseQuery),
	SymbolUsages(SymbolUsagesQuery),
	ViewRead(ViewReadQuery),
	RulesList(RulesListQuery),
	RulesCheck(RulesCheckQuery),
	RulesPresets,
	RulesApplicable(RulesApplicableQuery),
	ChangeReview(ChangeReviewQuery),
	DiffImpactCompare(DiffImpactCompareQuery),
	ChangeContext(ChangeContextQuery),
	SymbolGraph(SymbolGraphQuery),
	GraphPath(GraphPathQuery),
	GraphCycles(GraphCyclesQuery),
	GraphCorridor(GraphCorridorQuery),
	GraphSnapshot(GraphSnapshotQuery),
	IdentityChildren(IdentityChildrenQuery),
	IdentityGraph(IdentityGraphQuery),
	MetricsCoupling(MetricsCouplingQuery),
	ResolutionAudit(ResolutionAuditQuery),
	Notes(NotesQuery),
}

impl Query {
	pub fn capability(&self) -> &'static str {
		match self {
			Self::QueryDescribe(_) => "query.describe",
			Self::WorkspaceStatus => "workspace.status",
			Self::TreeChildren(_) => "tree.children",
			Self::SymbolSearch(_) => "symbol.search",
			Self::SymbolInsights(_) => "symbol.insights",
			Self::SymbolDetail(_) => "symbol.detail",
			Self::SyntaxTree(_) => "syntax.tree",
			Self::SyntaxParse(_) => "syntax.parse",
			Self::SymbolUsages(_) => "symbol.usages",
			Self::ViewRead(_) => "view.read",
			Self::RulesList(_) => "rules.list",
			Self::RulesCheck(_) => "rules.check",
			Self::RulesPresets => "rules.presets",
			Self::RulesApplicable(_) => "rules.applicable",
			Self::ChangeReview(_) => "change.review",
			Self::DiffImpactCompare(_) => "diff-impact.compare",
			Self::ChangeContext(_) => "change.context",
			Self::SymbolGraph(_) => "symbol.graph",
			Self::GraphPath(_) => "graph.path",
			Self::GraphCycles(_) => "graph.cycles",
			Self::GraphCorridor(_) => "graph.corridor",
			Self::GraphSnapshot(_) => "graph.snapshot",
			Self::IdentityChildren(_) => "identity.children",
			Self::IdentityGraph(_) => "identity.graph",
			Self::MetricsCoupling(_) => "metrics.coupling",
			Self::ResolutionAudit(_) => "resolution.audit",
			Self::Notes(_) => "notes",
		}
	}

	pub fn requires_workspace_snapshot(&self) -> bool {
		!matches!(
			self,
			Self::QueryDescribe(_)
				| Self::WorkspaceStatus
				| Self::SyntaxParse(_)
				| Self::DiffImpactCompare(_)
				| Self::RulesPresets
		)
	}
}

pub fn query_projection(query: &Query) -> &[String] {
	match query {
		Query::TreeChildren(query) => &query.projection,
		Query::SymbolSearch(query) | Query::SymbolInsights(query) => &query.projection,
		Query::SymbolUsages(query) => &query.projection,
		_ => &[],
	}
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct QueryDescribeQuery {
	pub verb: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct QueryCapabilityDto {
	pub name: String,
	pub category: String,
	pub read_only: bool,
	pub mcp_tool: String,
	pub projection: bool,
	pub projection_fields: Vec<String>,
	pub paginated: bool,
	pub positionals: usize,
	pub fields: Vec<QueryFieldDto>,
	pub constraints: Vec<String>,
	pub example: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct QueryFieldDto {
	pub name: String,
	pub value_type: String,
	pub multiple: bool,
	pub required: bool,
	pub default: String,
	pub allowed: String,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct QueryDescribeResult {
	pub capabilities: Vec<QueryCapabilityDto>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct TreeChildrenQuery {
	pub workspace: Option<String>,
	pub path: Vec<String>,
	pub depth: usize,
	pub lang: Vec<String>,
	pub projection: Vec<String>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SymbolSearchQuery {
	pub workspace: Option<String>,
	pub text: Option<String>,
	pub path: Vec<String>,
	pub lang: Vec<String>,
	pub kind: Vec<String>,
	pub shape: Vec<String>,
	pub name: Option<String>,
	pub include_non_navigable: bool,
	pub include_code: bool,
	pub context_lines: usize,
	pub projection: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SymbolDetailQuery {
	pub workspace: Option<String>,
	pub uri: String,
	pub context_lines: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SyntaxTreeQuery {
	pub workspace: Option<String>,
	pub focus: String,
	#[cfg_attr(feature = "schema", schemars(range(min = 0)))]
	pub max_depth: usize,
	#[cfg_attr(feature = "schema", schemars(range(min = 1)))]
	pub max_nodes: usize,
	pub named_only: bool,
	pub include_text: bool,
	#[cfg_attr(feature = "schema", schemars(range(min = 0, max = 1000)))]
	pub max_text_chars: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SyntaxParseQuery {
	pub language: String,
	pub source: String,
	pub uri: Option<String>,
	#[cfg_attr(feature = "schema", schemars(range(min = 0)))]
	pub max_depth: usize,
	#[cfg_attr(feature = "schema", schemars(range(min = 1)))]
	pub max_nodes: usize,
	pub named_only: bool,
	pub include_text: bool,
	#[cfg_attr(feature = "schema", schemars(range(min = 0, max = 1000)))]
	pub max_text_chars: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SymbolUsagesQuery {
	pub workspace: Option<String>,
	pub uri: String,
	pub direction: UsageDirection,
	pub path: Vec<String>,
	pub lang: Vec<String>,
	pub include_descendants: bool,
	pub projection: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ViewReadQuery {
	pub uri: String,
	pub scheme: Option<String>,
	pub context_lines: usize,
	pub include_code: bool,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ResolutionAuditQuery {
	pub workspace: Option<String>,
	pub prefix: String,
	pub limit: usize,
	pub cluster: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum UsageDirection {
	#[default]
	Incoming,
	Outgoing,
	Both,
}

impl UsageDirection {
	pub fn as_str(self) -> &'static str {
		match self {
			Self::Incoming => "incoming",
			Self::Outgoing => "outgoing",
			Self::Both => "both",
		}
	}
}

impl FromStr for UsageDirection {
	type Err = QueryParseError;

	fn from_str(value: &str) -> Result<Self, Self::Err> {
		match value {
			"incoming" => Ok(Self::Incoming),
			"outgoing" => Ok(Self::Outgoing),
			"both" => Ok(Self::Both),
			_ => Err(QueryParseError::InvalidValue {
				key: "direction".to_string(),
				value: value.to_string(),
			}),
		}
	}
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RulesListQuery {
	pub workspace: Option<String>,
	pub profile: Option<String>,
	pub rules: Option<String>,
	#[serde(default)]
	pub presets: Vec<String>,
	#[serde(default)]
	pub default_rules: Option<bool>,
	pub lang: Vec<String>,
	pub severity: Vec<String>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RulesCheckQuery {
	#[serde(default)]
	pub inline_rules: Vec<String>,
	pub workspace: Option<String>,
	pub profile: Option<String>,
	pub rules: Option<String>,
	#[serde(default)]
	pub presets: Vec<String>,
	#[serde(default)]
	pub default_rules: Option<bool>,
	pub file: Vec<String>,
	pub report: bool,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RulesApplicableQuery {
	pub workspace: Option<String>,
	pub focus: String,
	pub profile: Option<String>,
	pub rules: Option<String>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChangeReviewQuery {
	pub workspace: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiffImpactCompareQuery {
	pub scope: String,
	pub project: Option<String>,
	pub base: WorkspaceSourceSetDto,
	pub head: WorkspaceSourceSetDto,
	pub files: Vec<DiffImpactCompareFile>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiffImpactCompareFile {
	pub status: DiffImpactFileStatus,
	pub old_uri: Option<String>,
	pub new_uri: Option<String>,
	#[serde(default)]
	pub old_hunks: Vec<DiffImpactLineSpan>,
	#[serde(default)]
	pub new_hunks: Vec<DiffImpactLineSpan>,
	pub rename_score: Option<u8>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum DiffImpactFileStatus {
	Added,
	Modified,
	Deleted,
	Renamed,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiffImpactLineSpan {
	pub start: u32,
	pub end: u32,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChangeContextQuery {
	pub workspace: Option<String>,
	pub focus: String,
	pub profile: Option<String>,
	#[cfg_attr(feature = "schema", schemars(range(min = 1, max = 100)))]
	pub max_items: usize,
}

impl Default for ChangeContextQuery {
	fn default() -> Self {
		Self {
			workspace: None,
			focus: String::new(),
			profile: None,
			max_items: DEFAULT_CHANGE_CONTEXT_ITEMS,
		}
	}
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SymbolGraphQuery {
	pub workspace: Option<String>,
	pub focus: String,
	pub direction: UsageDirection,
	pub relation: Vec<String>,
	pub min_count: usize,
	pub include_internal: bool,
	#[cfg_attr(feature = "schema", schemars(range(min = 1, max = 500)))]
	pub limit: usize,
}

impl Default for SymbolGraphQuery {
	fn default() -> Self {
		Self {
			workspace: None,
			focus: String::new(),
			direction: UsageDirection::Both,
			relation: Vec::new(),
			min_count: 1,
			include_internal: true,
			limit: 40,
		}
	}
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphPathQuery {
	pub workspace: Option<String>,
	pub from: String,
	pub to: String,
	pub expect: GraphPathExpectation,
	#[cfg_attr(feature = "schema", schemars(schema_with = "graph_relations_schema"))]
	pub relation: Vec<String>,
	#[cfg_attr(feature = "schema", schemars(range(min = 0, max = 64)))]
	pub max_depth: usize,
	#[cfg_attr(feature = "schema", schemars(range(min = 1, max = 100000)))]
	pub max_symbols: usize,
	#[cfg_attr(feature = "schema", schemars(range(min = 1, max = 500000)))]
	pub max_edges: usize,
	#[cfg_attr(feature = "schema", schemars(range(min = 0, max = 100)))]
	pub min_coverage: usize,
}

impl GraphPathQuery {
	fn limits(&self) -> GraphLimits {
		GraphLimits {
			max_depth: self.max_depth,
			max_symbols: self.max_symbols,
			max_edges: self.max_edges,
			min_coverage: self.min_coverage,
		}
	}
}

impl Default for GraphPathQuery {
	fn default() -> Self {
		Self {
			workspace: None,
			from: String::new(),
			to: String::new(),
			expect: GraphPathExpectation::Reachable,
			relation: vec!["calls".to_string(), "method_call".to_string()],
			max_depth: 12,
			max_symbols: 10_000,
			max_edges: 50_000,
			min_coverage: 100,
		}
	}
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
pub struct GraphSymbolScope {
	#[serde(default, skip_serializing_if = "Vec::is_empty")]
	pub path: Vec<String>,
	#[serde(default, skip_serializing_if = "Vec::is_empty")]
	pub lang: Vec<String>,
	#[serde(default, skip_serializing_if = "Vec::is_empty")]
	pub kind: Vec<String>,
	#[serde(default, skip_serializing_if = "Vec::is_empty")]
	pub shape: Vec<String>,
	#[serde(default, skip_serializing_if = "Vec::is_empty")]
	pub srcset: Vec<String>,
}

impl GraphSymbolScope {
	fn is_empty(&self) -> bool {
		self.path.is_empty()
			&& self.lang.is_empty()
			&& self.kind.is_empty()
			&& self.shape.is_empty()
			&& self.srcset.is_empty()
	}

	fn facets(&self) -> [(&'static str, &[String]); 5] {
		[
			("path", &self.path),
			("lang", &self.lang),
			("kind", &self.kind),
			("shape", &self.shape),
			("srcset", &self.srcset),
		]
	}
}

#[cfg(feature = "schema")]
impl schemars::JsonSchema for GraphSymbolScope {
	fn schema_name() -> String {
		"GraphSymbolScope".to_string()
	}

	fn json_schema(generator: &mut schemars::r#gen::SchemaGenerator) -> schemars::schema::Schema {
		graph_symbol_scope_schema(generator)
	}
}

#[cfg(feature = "schema")]
fn graph_symbol_scope_schema(
	generator: &mut schemars::r#gen::SchemaGenerator,
) -> schemars::schema::Schema {
	use schemars::JsonSchema;
	use schemars::schema::{ObjectValidation, SchemaObject, SubschemaValidation};

	let mut schema = GraphSymbolScopeSchema::json_schema(generator).into_object();
	let properties = schema
		.object
		.as_ref()
		.map(|object| object.properties.clone())
		.unwrap_or_default();
	let any_of = ["path", "lang", "kind", "shape", "srcset"]
		.into_iter()
		.map(|field| {
			let mut object = ObjectValidation::default();
			object.required.insert(field.to_string());
			if let Some(property) = properties.get(field) {
				let mut property = property.clone().into_object();
				property.array().min_items = Some(1);
				object.properties.insert(field.to_string(), property.into());
			}
			SchemaObject {
				object: Some(Box::new(object)),
				..Default::default()
			}
			.into()
		})
		.collect();
	schema
		.subschemas
		.get_or_insert_with(|| Box::new(SubschemaValidation::default()))
		.any_of = Some(any_of);
	schema.into()
}

#[cfg(feature = "schema")]
#[derive(schemars::JsonSchema)]
#[allow(dead_code)]
struct GraphSymbolScopeSchema {
	#[serde(default)]
	#[schemars(length(max = 16))]
	path: Vec<GraphScopeValue>,
	#[serde(default)]
	#[schemars(length(max = 16))]
	lang: Vec<GraphScopeValue>,
	#[serde(default)]
	#[schemars(length(max = 16))]
	kind: Vec<GraphScopeValue>,
	#[serde(default)]
	#[schemars(length(max = 16))]
	shape: Vec<GraphScopeValue>,
	#[serde(default)]
	#[schemars(length(max = 16))]
	srcset: Vec<GraphScopeValue>,
}

#[cfg(feature = "schema")]
#[allow(dead_code)]
struct GraphScopeValue(String);

#[cfg(feature = "schema")]
impl schemars::JsonSchema for GraphScopeValue {
	fn schema_name() -> String {
		"GraphScopeValue".to_string()
	}

	fn json_schema(_: &mut schemars::r#gen::SchemaGenerator) -> schemars::schema::Schema {
		bounded_string_schema(256)
	}
}

#[cfg(feature = "schema")]
#[allow(dead_code)]
struct GraphRelationValue(String);

#[cfg(feature = "schema")]
impl schemars::JsonSchema for GraphRelationValue {
	fn schema_name() -> String {
		"GraphRelationValue".to_string()
	}

	fn json_schema(_: &mut schemars::r#gen::SchemaGenerator) -> schemars::schema::Schema {
		bounded_string_schema(64)
	}
}

#[cfg(feature = "schema")]
fn bounded_string_schema(max_length: u32) -> schemars::schema::Schema {
	use schemars::schema::{InstanceType, SchemaObject, StringValidation};

	SchemaObject {
		instance_type: Some(InstanceType::String.into()),
		string: Some(Box::new(StringValidation {
			min_length: Some(1),
			max_length: Some(max_length),
			pattern: Some(r".*\S.*".to_string()),
		})),
		..Default::default()
	}
	.into()
}

#[cfg(feature = "schema")]
fn graph_relations_schema(
	generator: &mut schemars::r#gen::SchemaGenerator,
) -> schemars::schema::Schema {
	let mut schema = generator
		.subschema_for::<Vec<GraphRelationValue>>()
		.into_object();
	schema.array().min_items = Some(1);
	schema.array().max_items = Some(16);
	schema.into()
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphSnapshotQuery {
	#[serde(default)]
	pub workspace: Option<String>,
	#[serde(default)]
	pub path: Vec<String>,
	#[serde(default = "default_graph_snapshot_max_symbols")]
	#[cfg_attr(feature = "schema", schemars(range(min = 1, max = 500000)))]
	pub max_symbols: usize,
	#[serde(default = "default_graph_snapshot_max_edges")]
	#[cfg_attr(feature = "schema", schemars(range(min = 1, max = 2000000)))]
	pub max_edges: usize,
	#[serde(default = "default_graph_snapshot_include_non_navigable")]
	pub include_non_navigable: bool,
}

fn default_graph_snapshot_max_symbols() -> usize {
	DEFAULT_GRAPH_SNAPSHOT_SYMBOLS
}

fn default_graph_snapshot_max_edges() -> usize {
	DEFAULT_GRAPH_SNAPSHOT_EDGES
}

fn default_graph_snapshot_include_non_navigable() -> bool {
	true
}

impl Default for GraphSnapshotQuery {
	fn default() -> Self {
		Self {
			workspace: None,
			path: Vec::new(),
			max_symbols: DEFAULT_GRAPH_SNAPSHOT_SYMBOLS,
			max_edges: DEFAULT_GRAPH_SNAPSHOT_EDGES,
			include_non_navigable: true,
		}
	}
}

impl GraphSnapshotQuery {
	fn validate_limits(&self) -> Result<(), GraphLimitError> {
		if !(1..=MAX_GRAPH_SNAPSHOT_SYMBOLS).contains(&self.max_symbols) {
			return Err(GraphLimitError {
				field: "max_symbols",
				value: self.max_symbols,
			});
		}
		if !(1..=MAX_GRAPH_SNAPSHOT_EDGES).contains(&self.max_edges) {
			return Err(GraphLimitError {
				field: "max_edges",
				value: self.max_edges,
			});
		}
		Ok(())
	}
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphCorridorQuery {
	pub workspace: Option<String>,
	pub from: String,
	pub to: String,
	pub scope: GraphSymbolScope,
	#[cfg_attr(feature = "schema", schemars(schema_with = "graph_relations_schema"))]
	pub relation: Vec<String>,
	#[cfg_attr(feature = "schema", schemars(range(min = 0, max = 64)))]
	pub max_depth: usize,
	#[cfg_attr(feature = "schema", schemars(range(min = 1, max = 100000)))]
	pub max_symbols: usize,
	#[cfg_attr(feature = "schema", schemars(range(min = 1, max = 500000)))]
	pub max_edges: usize,
	#[cfg_attr(feature = "schema", schemars(range(min = 0, max = 100)))]
	pub min_coverage: usize,
}

impl GraphCorridorQuery {
	fn limits(&self) -> GraphLimits {
		GraphLimits {
			max_depth: self.max_depth,
			max_symbols: self.max_symbols,
			max_edges: self.max_edges,
			min_coverage: self.min_coverage,
		}
	}

	fn validate_scope(&self) -> Result<(), GraphScopeError> {
		validate_relations(&self.relation)?;
		if self.scope.is_empty() {
			return Err(GraphScopeError::new(
				"invalid_graph_scope",
				"scope",
				"at least one semantic scope is required: path, lang, kind, shape, or srcset",
			));
		}
		for (field, values) in self.scope.facets() {
			validate_values(
				"invalid_graph_scope",
				field,
				values,
				MAX_GRAPH_SCOPE_VALUES,
				MAX_GRAPH_SCOPE_VALUE_CHARS,
			)?;
		}
		Ok(())
	}
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct GraphScopeError {
	code: &'static str,
	field: &'static str,
	message: &'static str,
}

impl GraphScopeError {
	fn new(code: &'static str, field: &'static str, message: &'static str) -> Self {
		Self {
			code,
			field,
			message,
		}
	}
}

fn validate_values(
	code: &'static str,
	field: &'static str,
	values: &[String],
	max_values: usize,
	max_chars: usize,
) -> Result<(), GraphScopeError> {
	if values.len() > max_values {
		return Err(GraphScopeError::new(
			code,
			field,
			"too many values in this facet",
		));
	}
	if values
		.iter()
		.any(|value| value.trim().is_empty() || value.chars().count() > max_chars)
	{
		return Err(GraphScopeError::new(
			code,
			field,
			"values must be non-empty and within the supported size bound",
		));
	}
	Ok(())
}

fn validate_relations(relations: &[String]) -> Result<(), GraphScopeError> {
	if relations.is_empty() {
		return Err(GraphScopeError::new(
			"invalid_graph_relations",
			"relation",
			"at least one relation is required",
		));
	}
	validate_values(
		"invalid_graph_relations",
		"relation",
		relations,
		MAX_GRAPH_RELATIONS,
		MAX_GRAPH_RELATION_CHARS,
	)
}

impl Default for GraphCorridorQuery {
	fn default() -> Self {
		Self {
			workspace: None,
			from: String::new(),
			to: String::new(),
			scope: GraphSymbolScope::default(),
			relation: Vec::new(),
			max_depth: 12,
			max_symbols: 256,
			max_edges: 1_024,
			min_coverage: 100,
		}
	}
}

pub const DEFAULT_GRAPH_CYCLES: usize = 32;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphCyclesQuery {
	pub workspace: Option<String>,
	pub path: Vec<String>,
	pub scope: GraphCycleScope,
	/// Empty for the default relations of `scope`.
	pub relation: Vec<String>,
	#[cfg_attr(feature = "schema", schemars(range(min = 1, max = 500)))]
	pub max_cycles: usize,
}

impl Default for GraphCyclesQuery {
	fn default() -> Self {
		Self {
			workspace: None,
			path: Vec::new(),
			scope: GraphCycleScope::Module,
			relation: Vec::new(),
			max_cycles: DEFAULT_GRAPH_CYCLES,
		}
	}
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum GraphCycleScope {
	#[default]
	Module,
	Symbol,
}

impl GraphCycleScope {
	pub fn as_str(self) -> &'static str {
		match self {
			Self::Module => "module",
			Self::Symbol => "symbol",
		}
	}
}

impl FromStr for GraphCycleScope {
	type Err = QueryParseError;

	fn from_str(value: &str) -> Result<Self, Self::Err> {
		match value {
			"module" => Ok(Self::Module),
			"symbol" => Ok(Self::Symbol),
			_ => Err(QueryParseError::InvalidValue {
				key: "scope".to_string(),
				value: value.to_string(),
			}),
		}
	}
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum GraphPathExpectation {
	#[default]
	Reachable,
	NoPath,
}

impl GraphPathExpectation {
	pub fn as_str(self) -> &'static str {
		match self {
			Self::Reachable => "reachable",
			Self::NoPath => "no_path",
		}
	}
}

impl FromStr for GraphPathExpectation {
	type Err = QueryParseError;

	fn from_str(value: &str) -> Result<Self, Self::Err> {
		match value {
			"reachable" => Ok(Self::Reachable),
			"no_path" => Ok(Self::NoPath),
			_ => Err(QueryParseError::InvalidValue {
				key: "expect".to_string(),
				value: value.to_string(),
			}),
		}
	}
}

// One level of the identity tree: children of a moniker identity prefix
// (`""` = the workspace root). The symbolic navigation surface - no
// filesystem involved.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityChildrenQuery {
	pub workspace: Option<String>,
	pub prefix: String,
	#[cfg_attr(feature = "schema", schemars(range(min = 1, max = 500)))]
	pub limit: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityGraphQuery {
	pub workspace: Option<String>,
	pub prefix: String,
	pub path: Vec<String>,
	pub min_count: usize,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MetricsCouplingQuery {
	pub workspace: Option<String>,
	pub from: String,
	pub to: String,
	pub relation: Vec<String>,
	pub snapshot: Option<String>,
	pub export: bool,
}

impl Default for IdentityGraphQuery {
	fn default() -> Self {
		Self {
			workspace: None,
			prefix: String::new(),
			path: Vec::new(),
			min_count: 1,
		}
	}
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct NotesQuery {
	pub action: NotesAction,
	pub id: Option<String>,
	pub moniker: Option<String>,
	pub kind: Option<String>,
	pub status: Option<String>,
	pub title: Option<String>,
	pub body: Option<String>,
	pub created_by: Option<String>,
	pub orphan: Option<bool>,
	pub include_done: bool,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum NotesAction {
	#[default]
	List,
	Get,
	Create,
	Update,
	Transition,
	Delete,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CommandRequest {
	pub command: Command,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct WorkspaceSourceSetDto {
	pub srcset: String,
	pub revision: Option<String>,
	pub documents: Vec<WorkspaceSourceDocumentDto>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct WorkspaceSourceDocumentDto {
	pub uri: String,
	pub language: String,
	pub content: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Command {
	WorkspaceRefresh,
	WorkspaceSourceSetReplace { source_set: WorkspaceSourceSetDto },
	WorkspaceSourceSetRemove { srcset: String },
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum Consistency {
	#[default]
	Current,
	RefreshIfStale,
	StaleOk,
}

impl FromStr for Consistency {
	type Err = QueryParseError;

	fn from_str(value: &str) -> Result<Self, Self::Err> {
		match value {
			"current" => Ok(Self::Current),
			"refresh-if-stale" => Ok(Self::RefreshIfStale),
			"stale-ok" => Ok(Self::StaleOk),
			_ => Err(QueryParseError::InvalidValue {
				key: "consistency".to_string(),
				value: value.to_string(),
			}),
		}
	}
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct Page {
	pub cursor: Option<QueryCursor>,
	pub limit: usize,
}

impl Default for Page {
	fn default() -> Self {
		Self {
			cursor: None,
			limit: 80,
		}
	}
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct QueryCursor {
	pub offset: usize,
	pub generation: Option<WorkspaceGeneration>,
}

impl QueryCursor {
	pub fn new(offset: usize, generation: Option<WorkspaceGeneration>) -> Self {
		Self { offset, generation }
	}
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct WorkspaceGeneration(pub u64);

/// A workspace change pushed to attached clients over a daemon subscription.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct WorkspaceEventDto {
	pub kind: WorkspaceEventKind,
	pub generation: Option<WorkspaceGeneration>,
	pub stale_summary: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceEventKind {
	Stale,
	Refreshed,
	Failed,
	Notes,
	GitBase,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct QueryResponse {
	pub generation: Option<WorkspaceGeneration>,
	pub result: QueryResult,
	pub next_cursor: Option<QueryCursor>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "kind", content = "data", rename_all = "snake_case")]
pub enum QueryResult {
	QueryDescribe(QueryDescribeResult),
	WorkspaceStatus(WorkspaceStatus),
	TreeChildren(TreeChildrenResult),
	SymbolList(SymbolListResult),
	SymbolInsights(SymbolInsightsResult),
	SymbolDetail(SymbolDetailResult),
	SyntaxTree(SyntaxTreeResult),
	SymbolUsages(Box<SymbolUsagesResult>),
	ViewRead(ViewReadResult),
	RulesList(RulesListResult),
	RulesCheck(RulesCheckResult),
	RulesPresets(RulesPresetsResult),
	RulesApplicable(Box<RulesApplicableResult>),
	ChangeReview(Box<ChangeReviewResult>),
	DiffImpact(Box<DiffImpactResult>),
	ChangeContext(Box<ChangeContextResult>),
	SymbolGraph(Box<SymbolGraphResult>),
	GraphPath(Box<GraphPathResult>),
	GraphCycles(Box<GraphCyclesResult>),
	GraphCorridor(Box<GraphCorridorResult>),
	GraphSnapshot(Box<GraphSnapshotResult>),
	IdentityChildren(IdentityChildrenResult),
	IdentityGraph(Box<IdentityGraphResult>),
	MetricsCoupling(Box<MetricsCouplingResult>),
	ResolutionAudit(Box<ResolutionAuditResult>),
	Notes(NotesResult),
}

// Refs without a unique in-workspace target, decomposed so explained decisions
// never masquerade as resolution gaps. Candidate and dynamic references remain
// outside the graph while preserving their honest classification.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct UnlinkedRefsDto {
	pub external: usize,
	pub sdk: usize,
	pub dependency: usize,
	pub injected_external: usize,
	pub unknown_external: usize,
	pub candidate: usize,
	pub dynamic: usize,
	pub manifest_blocked: usize,
	pub unresolved: usize,
	pub unresolved_reasons: BTreeMap<String, usize>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SymbolGraphResult {
	pub focus: SymbolGraphFocus,
	pub direction: UsageDirection,
	pub coverage: SymbolGraphCoverage,
	pub members: Vec<SymbolDto>,
	pub internal_edges: Vec<SymbolGraphEdge>,
	pub callers: Vec<SymbolGraphNeighbor>,
	pub callees: Vec<SymbolGraphNeighbor>,
	pub unlinked: UnlinkedRefsDto,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SymbolGraphCoverage {
	pub members: GraphSectionCoverage,
	pub internal_edges: GraphSectionCoverage,
	pub callers: GraphSectionCoverage,
	pub callees: GraphSectionCoverage,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphSectionCoverage {
	pub total: usize,
	pub matching: usize,
	pub returned: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SymbolGraphFocus {
	Symbol { symbol: Box<SymbolDto> },
	File { path: String },
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SymbolGraphNeighbor {
	pub symbol: SymbolDto,
	pub kinds: Vec<String>,
	pub count: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SymbolGraphEdge {
	pub source: String,
	pub target: String,
	pub kinds: Vec<String>,
	pub count: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphPathResult {
	pub from: SymbolDto,
	pub to: SymbolDto,
	pub from_endpoint_symbols: usize,
	pub to_endpoint_symbols: usize,
	pub expectation: GraphPathExpectation,
	pub verdict: GraphPathVerdict,
	pub reachable: Option<bool>,
	pub no_path: Option<bool>,
	pub path: Vec<GraphPathStep>,
	pub coverage: GraphPathCoverage,
	pub search: GraphPathSearchStats,
	pub reasons: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphCyclesResult {
	pub scope: GraphCycleScope,
	pub path: Vec<String>,
	pub relation: Vec<String>,
	/// Files or symbols examined, depending on `scope`.
	pub nodes: usize,
	pub edges: usize,
	/// Groups of mutually reachable nodes, including those beyond `max_cycles`.
	pub total: usize,
	pub truncated: bool,
	pub cycles: Vec<GraphCycle>,
	pub coverage: GraphPathCoverage,
}

/// One shortest cycle of a group of mutually reachable nodes.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphCycle {
	pub group_size: usize,
	pub steps: Vec<GraphPathStep>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum GraphPathVerdict {
	Pass,
	Fail,
	Inconclusive,
}

impl GraphPathVerdict {
	pub fn as_str(self) -> &'static str {
		match self {
			Self::Pass => "pass",
			Self::Fail => "fail",
			Self::Inconclusive => "inconclusive",
		}
	}
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphPathStep {
	pub source: SymbolDto,
	pub target: SymbolDto,
	pub relation: String,
	pub reference: String,
	pub file: String,
	pub line_range: Option<(u32, u32)>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphPathCoverage {
	pub total: usize,
	pub decided: usize,
	pub resolved: usize,
	pub external: usize,
	pub candidate: usize,
	pub dynamic: usize,
	pub manifest_blocked: usize,
	pub unresolved: usize,
	pub percent: usize,
	pub gap_reasons: BTreeMap<String, usize>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphPathSearchStats {
	pub max_depth: usize,
	pub max_symbols: usize,
	pub max_edges: usize,
	pub depth_reached: usize,
	pub explored_symbols: usize,
	pub explored_edges: usize,
	pub admitted_references: usize,
	pub depth_limit_reached: bool,
	pub symbol_limit_reached: bool,
	pub edge_limit_reached: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphSnapshotNode {
	pub id: String,
	pub uri: String,
	pub file: String,
	pub name: String,
	pub kind: String,
	pub shape: String,
	pub root: String,
	pub visibility: String,
	pub line_range: Option<(u32, u32)>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphSnapshotEdge {
	pub source: u32,
	pub target: u32,
	pub kind: String,
	pub count: u32,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphSnapshotProvenance {
	pub symbols: usize,
	pub resolved_references: usize,
	pub outside_scope: usize,
	pub indirect_references_excluded: usize,
	pub unmapped_sources: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphSnapshotResult {
	pub nodes: Vec<GraphSnapshotNode>,
	pub edges: Vec<GraphSnapshotEdge>,
	pub provenance: GraphSnapshotProvenance,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphCorridorResult {
	pub from: SymbolDto,
	pub to: SymbolDto,
	pub from_endpoint_symbols: usize,
	pub to_endpoint_symbols: usize,
	pub member_count: usize,
	pub edge_count: usize,
	pub members: Vec<SymbolDto>,
	pub edges: Vec<GraphCorridorEdge>,
	pub connected: Option<bool>,
	pub result_complete: bool,
	pub search_complete: bool,
	pub coverage: GraphPathCoverage,
	pub search: GraphCorridorSearchStats,
	pub reasons: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphCorridorEdge {
	pub source: SymbolDto,
	pub target: SymbolDto,
	pub relations: Vec<String>,
	pub count: usize,
	pub representative_reference: String,
	pub representative_file: String,
	pub representative_line_range: Option<(u32, u32)>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GraphCorridorSearchStats {
	pub max_depth: usize,
	pub max_symbols: usize,
	pub max_edges: usize,
	pub forward_depth_reached: usize,
	pub reverse_depth_reached: usize,
	pub explored_symbols: usize,
	pub explored_edges: usize,
	pub admitted_references: usize,
	pub depth_limit_reached: bool,
	pub symbol_limit_reached: bool,
	pub edge_limit_reached: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityChildrenResult {
	pub prefix: String,
	pub total: usize,
	pub children: Vec<IdentitySegmentDto>,
}

// One child segment under the requested prefix. `symbol` is attached when the
// segment itself is a navigable definition; organizational segments (package,
// dir, srcset, lang, module wrappers) only aggregate what lives below.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentitySegmentDto {
	pub segment: String,
	pub kind: String,
	pub name: String,
	pub identity: String,
	pub defs: usize,
	pub has_children: bool,
	pub symbol: Option<Box<SymbolDto>>,
}

// The embedded resolution audit partitions every reference by decision class
// and clusters candidates, dynamic references, and unresolved references under
// mechanical pattern keys. Stable cluster ids support paginated drill-downs.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ResolutionAuditResult {
	pub prefix: String,
	pub totals: AuditTotalsDto,
	pub clusters: Vec<AuditClusterDto>,
	pub zones: Vec<AuditZoneDto>,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AuditTotalsDto {
	pub references: usize,
	pub resolved: usize,
	pub unique: usize,
	pub candidate: usize,
	pub external: usize,
	pub sdk: usize,
	pub dependency: usize,
	pub injected_external: usize,
	pub unknown_external: usize,
	pub dynamic: usize,
	pub blocked: usize,
	pub unresolved: usize,
	pub explained: usize,
	pub weak_or_unexplained: usize,
	pub name_match_resolved: usize,
	pub name_match_candidate: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AuditClusterDto {
	pub id: String,
	pub pattern: String,
	pub count: usize,
	pub samples: Vec<AuditSampleDto>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AuditSampleDto {
	pub file: String,
	pub line_range: Option<(u32, u32)>,
	pub snippet: String,
	pub source: String,
	pub call_name: String,
	pub receiver: String,
	pub target: String,
	pub evidence: String,
	pub constraints: Vec<String>,
	pub candidates: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct AuditZoneDto {
	pub zone: String,
	pub unresolved: usize,
	pub dominant_pattern: String,
}

// The scoped exploration graph: one level of the identity tree projected as
// a graph. Nodes are the prefix's children; edges are resolved references
// rolled up to the pair of child segments they connect; ports aggregate what
// crosses the scope boundary.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityGraphResult {
	pub prefix: String,
	pub path: Vec<String>,
	pub min_count: usize,
	pub coverage: IdentityGraphCoverage,
	pub nodes: Vec<IdentitySegmentDto>,
	pub edges: Vec<IdentityGraphEdge>,
	pub ports_in: Vec<IdentityGraphPort>,
	pub ports_out: Vec<IdentityGraphPort>,
	pub unlinked: UnlinkedRefsDto,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityGraphCoverage {
	pub rows_total: usize,
	pub rows_matching: usize,
	pub rows_emitted: usize,
	pub nodes_total: usize,
	pub nodes_emitted: usize,
	pub edges_total: usize,
	pub edges_matching: usize,
	pub edges_emitted: usize,
	pub ports_in_total: usize,
	pub ports_in_matching: usize,
	pub ports_in_emitted: usize,
	pub ports_out_total: usize,
	pub ports_out_matching: usize,
	pub ports_out_emitted: usize,
}

// source/target are child segment identities of the requested prefix.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityGraphEdge {
	pub source: String,
	pub target: String,
	pub kinds: Vec<String>,
	pub count: usize,
}

// Aggregated boundary crossing: `identity` is the nearest out-of-scope
// segment (rolled up to the scope's own depth in the identity tree).
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct IdentityGraphPort {
	pub identity: String,
	pub kinds: Vec<String>,
	pub count: usize,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MetricsCouplingResult {
	pub from: String,
	pub to: String,
	pub relation: Vec<String>,
	pub snapshot: String,
	pub git: Option<GitRevisionDto>,
	pub export_requested: bool,
	pub export_recorded: bool,
	pub references: usize,
	pub connections: usize,
	pub source_symbols: usize,
	pub target_symbols: usize,
	pub same_symbol_references: usize,
	pub coverage: MetricsCouplingCoverage,
	pub by_kind: Vec<CountDto>,
	pub by_target: Vec<MetricsCouplingTargetUsage>,
	pub unlinked: UnlinkedRefsDto,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MetricsCouplingTargetUsage {
	pub moniker: String,
	pub references: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct GitRevisionDto {
	pub branch: String,
	pub commit: String,
	pub dirty: bool,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MetricsCouplingCoverage {
	pub source_references: usize,
	pub resolved_source_references: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChangeReviewResult {
	pub scope: String,
	pub summary: ChangeReviewSummary,
	pub files: Vec<ChangeReviewFile>,
	pub symbol_changes: Vec<ChangeReviewSymbol>,
	pub ref_changes: Vec<ChangeReviewRef>,
	pub diagnostics: Vec<String>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChangeReviewSummary {
	pub files: usize,
	pub analyzable_files: usize,
	pub symbol_changes: usize,
	pub ref_changes: usize,
	pub retargeted_refs: usize,
	pub residual_files: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChangeReviewFile {
	pub old_path: Option<String>,
	pub new_path: Option<String>,
	pub disposition: String,
	pub analyzable: bool,
	pub symbol_changes: usize,
	pub moved_symbols: usize,
	pub coverage_explained: bool,
	pub old_residual: Vec<(u32, u32)>,
	pub new_residual: Vec<(u32, u32)>,
	pub test_artifact: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChangeReviewSymbol {
	pub kind: String,
	pub confidence: String,
	pub body_changed: bool,
	pub signature_changed: bool,
	pub visibility_changed: bool,
	pub header_changed: bool,
	pub file_moved: bool,
	pub old: Option<ChangeReviewSide>,
	pub new: Option<ChangeReviewSide>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChangeReviewSide {
	pub identity: String,
	pub file: String,
	pub kind: String,
	pub name: String,
	pub visibility: String,
	pub lines: Option<(u32, u32)>,
	pub test_artifact: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChangeReviewRef {
	pub kind: String,
	pub file: String,
	pub ref_kind: String,
	pub old_target: Option<String>,
	pub new_target: Option<String>,
	pub old_lines: Option<(u32, u32)>,
	pub new_lines: Option<(u32, u32)>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiffImpactResult {
	pub scope: String,
	pub summary: DiffImpactSummary,
	pub files: Vec<DiffImpactFile>,
	pub symbol_changes: Vec<DiffImpactSymbol>,
	pub ref_changes: Vec<DiffImpactRef>,
	pub diagnostics: Vec<String>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiffImpactSummary {
	pub files: usize,
	pub analyzable_files: usize,
	pub symbol_changes: usize,
	pub ref_changes: usize,
	pub retargeted_refs: usize,
	pub residual_files: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiffImpactFile {
	pub old_path: Option<String>,
	pub new_path: Option<String>,
	pub disposition: String,
	pub analyzable: bool,
	pub symbol_changes: usize,
	pub moved_symbols: usize,
	pub coverage_explained: bool,
	pub old_residual: Vec<(u32, u32)>,
	pub new_residual: Vec<(u32, u32)>,
	pub test_artifact: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiffImpactSymbol {
	pub kind: String,
	pub confidence: String,
	pub body_changed: bool,
	pub signature_changed: bool,
	pub visibility_changed: bool,
	pub header_changed: bool,
	pub file_moved: bool,
	pub old: Option<DiffImpactSide>,
	pub new: Option<DiffImpactSide>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiffImpactSide {
	pub identity: String,
	pub compact_identity: String,
	pub file: String,
	pub kind: String,
	pub name: String,
	pub signature: String,
	pub visibility: String,
	pub lines: Option<(u32, u32)>,
	pub test_artifact: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct DiffImpactRef {
	pub kind: String,
	pub file: String,
	pub ref_kind: String,
	pub old_source: Option<String>,
	pub new_source: Option<String>,
	pub old_source_compact: Option<String>,
	pub new_source_compact: Option<String>,
	pub old_target: Option<String>,
	pub new_target: Option<String>,
	pub old_target_compact: Option<String>,
	pub new_target_compact: Option<String>,
	pub old_lines: Option<(u32, u32)>,
	pub new_lines: Option<(u32, u32)>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CommandResponse {
	pub generation: Option<WorkspaceGeneration>,
	pub message: String,
	pub status: Option<Box<WorkspaceStatus>>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ViewReadResult {
	List(ViewListResult),
	Detail(Box<ViewDetailResult>),
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ViewListResult {
	pub views: Vec<ViewSummaryDto>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ViewSummaryDto {
	pub id: String,
	pub title: Option<String>,
	pub fragment: String,
	pub anchor: String,
	pub scope: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ViewDetailResult {
	pub id: String,
	pub title: Option<String>,
	pub fragment: String,
	pub anchor: String,
	pub scope: String,
	pub intent: Option<String>,
	pub summary: Option<String>,
	pub rules: Vec<ViewRuleDto>,
	pub boundaries: Vec<ViewBoundaryDto>,
	pub gotchas: Vec<ViewGotchaDto>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ViewRuleDto {
	pub id: String,
	pub severity: String,
	pub domain: String,
	pub rationale: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ViewRuleRefDto {
	pub id: String,
	pub present: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ViewBoundaryDto {
	pub id: String,
	pub owns: Vec<String>,
	pub forbids: Vec<String>,
	pub forbid_rules: Vec<String>,
	pub rationale: Option<String>,
	pub rule_refs: Vec<ViewRuleRefDto>,
	pub evidence: Vec<ViewEvidenceDto>,
	pub missing: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ViewGotchaDto {
	pub id: String,
	pub rationale: String,
	pub check: Option<String>,
	pub rule_refs: Vec<ViewRuleRefDto>,
	pub evidence: Vec<ViewEvidenceDto>,
	pub missing: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ViewEvidenceDto {
	pub selector: String,
	pub label: String,
	pub moniker: String,
	pub file: String,
	pub slice: Option<(u32, u32)>,
	pub active_slice: Option<(u32, u32)>,
	pub code: Vec<SourceLine>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct WorkspaceStatus {
	#[serde(default)]
	pub producer: BuildIdentity,
	pub root: String,
	pub phase: WorkspacePhase,
	#[serde(default)]
	pub failure: Option<WorkspaceFailureDto>,
	pub roots: Vec<WorkspaceRootStatus>,
	pub generation: Option<WorkspaceGeneration>,
	pub files: usize,
	pub symbols: usize,
	pub references: usize,
	pub stale: bool,
	pub stale_summary: String,
	#[serde(default)]
	pub timings: WorkspaceTimingsDto,
	#[serde(default)]
	pub runtime_dependencies: Vec<RuntimeDependencyDto>,
	#[serde(default)]
	pub effective_capabilities: Vec<EffectiveCapabilityDto>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum RuntimeDependencyState {
	Checking,
	Available,
	Unavailable,
	Incompatible,
	TimedOut,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum RuntimeDependencyResolutionSource {
	ExplicitConfiguration,
	InheritedPath,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum RuntimeDependencyRootState {
	Worktree,
	RepositoryOnly,
	NotRepository,
	Unavailable,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RuntimeDependencyFailureDto {
	pub category: String,
	pub message: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RuntimeDependencyRootDto {
	pub root: String,
	pub state: RuntimeDependencyRootState,
	pub repository_root: Option<String>,
	pub failure: Option<RuntimeDependencyFailureDto>,
	pub message: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RuntimeDependencyDto {
	pub name: String,
	pub process_scope: String,
	pub state: RuntimeDependencyState,
	pub resolution_source: Option<RuntimeDependencyResolutionSource>,
	pub executable: Option<String>,
	pub version: Option<String>,
	pub supported_version_range: String,
	pub compatible: Option<bool>,
	pub failure: Option<RuntimeDependencyFailureDto>,
	pub checked_at_unix_ms: Option<u64>,
	pub duration_ms: Option<u64>,
	pub roots: Vec<RuntimeDependencyRootDto>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum EffectiveCapabilityState {
	Checking,
	Available,
	Degraded,
	Unavailable,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct EffectiveCapabilityDto {
	pub name: String,
	pub state: EffectiveCapabilityState,
	pub dependency: Option<String>,
	pub scope: String,
	pub reason: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct WorkspaceLifecycle {
	pub phase: WorkspacePhase,
	#[serde(default)]
	pub failure: Option<WorkspaceFailureDto>,
}

impl WorkspaceLifecycle {
	pub fn loading() -> Self {
		Self {
			phase: WorkspacePhase::Loading,
			failure: None,
		}
	}

	pub fn ready() -> Self {
		Self {
			phase: WorkspacePhase::Ready,
			failure: None,
		}
	}

	pub fn failed(message: impl Into<String>) -> Self {
		Self {
			phase: WorkspacePhase::Failed,
			failure: Some(WorkspaceFailureDto {
				resource: None,
				message: message.into(),
			}),
		}
	}
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum WorkspacePhase {
	Loading,
	Ready,
	Refreshing,
	Failed,
}

impl std::fmt::Display for WorkspacePhase {
	fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		formatter.write_str(match self {
			Self::Loading => "loading",
			Self::Ready => "ready",
			Self::Refreshing => "refreshing",
			Self::Failed => "failed",
		})
	}
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct WorkspaceFailureDto {
	pub resource: Option<String>,
	pub message: String,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct WorkspaceTimingsDto {
	pub source_catalog_ms: u64,
	pub extract_sources_ms: u64,
	pub semantic_index_ms: u64,
	pub code_index_ms: u64,
	pub linkage_ms: u64,
	pub change_overlay_ms: u64,
	pub total_ms: u64,
	#[serde(default)]
	pub memory_source_refresh: Option<MemorySourceRefreshDto>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct MemorySourceRefreshDto {
	pub mode: MemorySourceRefreshModeDto,
	pub documents_total: usize,
	pub added: usize,
	pub modified: usize,
	pub removed: usize,
	pub unchanged: usize,
	pub extraction_jobs: usize,
	pub extraction_workers: usize,
	pub linkage_invocations: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum MemorySourceRefreshModeDto {
	Bulk,
	Incremental,
}

impl fmt::Display for MemorySourceRefreshModeDto {
	fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
		formatter.write_str(match self {
			Self::Bulk => "bulk",
			Self::Incremental => "incremental",
		})
	}
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct WorkspaceRootStatus {
	pub root: String,
	pub generation: Option<WorkspaceGeneration>,
	pub files: usize,
	pub symbols: usize,
	pub references: usize,
	pub stale: bool,
	pub stale_summary: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct TreeChildrenResult {
	pub root: String,
	pub roots: Vec<String>,
	pub rows: Vec<TreeNode>,
	pub total: usize,
	pub total_files: usize,
	pub scoped_files: usize,
	pub languages: Vec<CountDto>,
	pub prefixes: Vec<CountDto>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct TreeNode {
	pub root: String,
	pub path: String,
	pub kind: TreeNodeKind,
	pub language: Option<String>,
	pub defs: usize,
	pub refs: usize,
	pub change_count: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum TreeNodeKind {
	File,
	Directory,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SymbolListResult {
	pub rows: Vec<SymbolDto>,
	pub total: usize,
	pub hint: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SymbolDto {
	pub root: String,
	pub uri: String,
	pub id: String,
	pub name: String,
	pub kind: String,
	pub visibility: String,
	pub signature: String,
	pub file: String,
	pub language: String,
	pub line_range: Option<(u32, u32)>,
	pub navigable: bool,
	pub score: Option<u32>,
	pub match_reason: Option<String>,
	pub source: Option<SourceSnippet>,
}

pub fn symbol_is_test_artifact(kind: &str, file: &str, uri: &str) -> bool {
	kind == "test"
		|| uri
			.split('/')
			.any(|segment| matches!(segment, "module:test" | "module:tests"))
		|| file.split(['/', '\\']).any(|component| {
			matches!(
				component,
				"test"
					| "tests" | "bench"
					| "benches" | "fixture"
					| "fixtures" | "testdata"
					| "__tests__"
			)
		})
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SymbolInsightsResult {
	pub files: usize,
	pub symbols: usize,
	pub references: usize,
	pub navigable_symbols: usize,
	pub non_navigable_symbols: usize,
	pub languages: Vec<CountDto>,
	pub kinds: Vec<CountDto>,
	pub shapes: Vec<CountDto>,
	pub top_files_by_symbols: Vec<CountDto>,
	pub top_files_by_refs: Vec<CountDto>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SymbolDetailResult {
	pub symbol: SymbolDto,
	pub source: Option<SourceSnippet>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SyntaxTreeResult {
	pub file: String,
	pub language: String,
	pub focus: String,
	pub focus_line_range: Option<(u32, u32)>,
	pub root: SyntaxNodeDto,
	pub emitted_nodes: usize,
	pub total_nodes: usize,
	pub max_depth: usize,
	pub truncated: bool,
	pub has_error: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SyntaxNodeDto {
	pub kind: String,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub language: Option<String>,
	/// Grammar entry point of an injected region's root; absent on every other node.
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub entry_point: Option<String>,
	/// Whether an injected region's own tree has errors; absent on every other node.
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub has_error: Option<bool>,
	pub named: bool,
	pub error: bool,
	pub missing: bool,
	pub byte_range: (usize, usize),
	pub start: SyntaxPointDto,
	pub end: SyntaxPointDto,
	pub text: Option<String>,
	pub children: Vec<SyntaxNodeDto>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SyntaxPointDto {
	/// One-based line number.
	pub line: u32,
	/// Zero-based UTF-8 byte column, matching Tree-sitter.
	pub column: u32,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SourceSnippet {
	pub file: String,
	pub first_line: u32,
	pub last_line: u32,
	pub lines: Vec<SourceLine>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SourceLine {
	pub number: u32,
	pub text: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct SymbolUsagesResult {
	pub target: SymbolDto,
	pub direction: UsageDirection,
	pub include_descendants: bool,
	pub targets: usize,
	pub rows: Vec<UsageDto>,
	pub total: usize,
	/// Usages counted in `total` that reach the target through another type.
	#[serde(default)]
	pub indirect: usize,
	pub incoming_summary: Option<UsageSummaryDto>,
	pub outgoing_summary: Option<UsageSummaryDto>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct UsageSummaryDto {
	pub refs: usize,
	pub files: usize,
	pub contexts: usize,
	pub prefixes: usize,
	pub dominant_prefix: String,
	pub kinds: Vec<CountDto>,
	pub top_actors: Vec<CountDto>,
	pub top_prefixes: Vec<CountDto>,
	pub shared_helper_signal: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct UsageDto {
	pub root: String,
	pub direction: UsageDirection,
	pub reference: String,
	pub kind: String,
	pub actor: String,
	pub context: String,
	pub endpoint: String,
	pub file: String,
	pub prefix: String,
	pub location: String,
	pub line_range: Option<(u32, u32)>,
	pub via: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RulesListResult {
	pub roots: Vec<String>,
	pub rows: Vec<RuleDto>,
	pub total: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PresetFeatureDto {
	pub name: String,
	pub summary: String,
	pub default_enabled: bool,
	pub languages: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct PresetDto {
	pub name: String,
	pub summary: String,
	pub languages: Vec<String>,
	pub features: Vec<PresetFeatureDto>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RulesPresetsResult {
	pub presets: Vec<PresetDto>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RuleDto {
	pub root: String,
	pub id: String,
	pub severity: String,
	pub lang: String,
	pub rule_root: String,
	pub subject: String,
	pub plan: String,
	pub capabilities: Vec<String>,
	#[serde(default)]
	pub group_by: Vec<String>,
	pub domain: String,
	pub kind: Option<String>,
	pub expr: String,
	pub expanded_expr: String,
	pub message: Option<String>,
	pub rationale: Option<String>,
	pub require_doc_comment: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RulesApplicableResult {
	pub focus: SymbolGraphFocus,
	pub file: String,
	pub language: String,
	pub symbol_kind: Option<String>,
	pub total: usize,
	pub rows: Vec<RuleApplicabilityDto>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RuleApplicabilityDto {
	pub rule: RuleDto,
	pub status: String,
	pub reason: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChangeContextResult {
	pub focus: SymbolGraphFocus,
	pub source: Option<SourceSnippet>,
	pub graph: Box<SymbolGraphResult>,
	pub notes: Vec<NoteDto>,
	pub rules: Vec<RuleApplicabilityDto>,
	pub changed_files: Vec<ChangeReviewFile>,
	pub changed_symbols: Vec<ChangeReviewSymbol>,
	pub change_dependency: RuntimeDependencyDto,
	pub suggested_checks: Vec<String>,
	pub coverage: ChangeContextCoverageDto,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ChangeContextCoverageDto {
	pub members_total: usize,
	pub members_emitted: usize,
	pub internal_edges_total: usize,
	pub internal_edges_emitted: usize,
	pub callers_total: usize,
	pub callers_emitted: usize,
	pub callees_total: usize,
	pub callees_emitted: usize,
	pub notes_total: usize,
	pub notes_emitted: usize,
	pub rules_total: usize,
	pub rules_emitted: usize,
	pub changes_total: usize,
	pub changes_emitted: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RulesCheckResult {
	pub verdict: RulesCheckVerdict,
	pub exit: String,
	pub summary: CheckSummaryDto,
	pub roots: Vec<RulesCheckRootResult>,
	pub violations: Vec<ViolationDto>,
	pub errors: Vec<FileErrorDto>,
	pub rule_reports: Vec<RuleReportDto>,
	pub skip_reasons: Vec<CheckSkipReasonDto>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RulesCheckRootResult {
	pub root: String,
	pub verdict: RulesCheckVerdict,
	pub exit: String,
	pub summary: CheckSummaryDto,
	pub violations: Vec<ViolationDto>,
	pub errors: Vec<FileErrorDto>,
	pub rule_reports: Vec<RuleReportDto>,
	pub skip_reason: Option<CheckSkipReasonDto>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum RulesCheckVerdict {
	Pass,
	Fail,
	Error,
}

impl RulesCheckVerdict {
	pub fn from_exit(exit: &str) -> Self {
		match exit {
			"match" => Self::Pass,
			"no_match" => Self::Fail,
			_ => Self::Error,
		}
	}

	pub fn as_str(self) -> &'static str {
		match self {
			Self::Pass => "pass",
			Self::Fail => "fail",
			Self::Error => "error",
		}
	}
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CheckSummaryDto {
	pub files_scanned: usize,
	pub files_with_violations: usize,
	pub total_violations: usize,
	pub total_rule_errors: usize,
	pub total_warnings: usize,
	pub files_with_errors: usize,
	pub total_errors: usize,
	pub elapsed_ms: u64,
	pub failed_rules: Vec<FailedRuleDto>,
	#[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
	pub violations_by_srcset: BTreeMap<String, usize>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct FailedRuleDto {
	pub rule_id: String,
	pub severity: String,
	pub violations: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct ViolationDto {
	pub root: String,
	pub path: String,
	pub rule_id: String,
	pub severity: String,
	pub moniker: String,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub srcset: Option<String>,
	pub kind: String,
	pub lines: (u32, u32),
	pub message: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct FileErrorDto {
	pub root: String,
	pub path: String,
	pub error: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RuleReportDto {
	pub root: String,
	pub path: Option<String>,
	pub rule_id: String,
	pub severity: String,
	pub domain: String,
	pub evaluated: usize,
	pub matches: usize,
	pub violations: usize,
	pub antecedent_matches: Option<usize>,
	pub warning: Option<String>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub inconclusive: Option<usize>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub verdict: Option<String>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub coverage: Option<RuleCoverageDto>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub path_analysis: Option<RulePathReportDto>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RuleCoverageDto {
	pub total: usize,
	pub decided: usize,
	pub resolved: usize,
	pub external: usize,
	pub candidate: usize,
	pub dynamic: usize,
	pub blocked: usize,
	pub unresolved: usize,
	pub percent: usize,
	pub min_percent: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RulePathStepDto {
	pub source: String,
	pub target: String,
	pub relation: String,
	pub reference: String,
	pub file: String,
	pub line_range: Option<(u32, u32)>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct RulePathReportDto {
	pub expectation: String,
	pub relation: Vec<String>,
	pub max_depth: usize,
	pub max_symbols: usize,
	pub max_edges: usize,
	pub max_pairs: usize,
	pub min_coverage: usize,
	pub source_symbols: usize,
	pub target_symbols: usize,
	pub via_symbols: usize,
	pub evaluated_pairs: usize,
	pub explored_symbols: usize,
	pub explored_edges: usize,
	pub depth_limit_reached: bool,
	pub symbol_limit_reached: bool,
	pub edge_limit_reached: bool,
	pub pair_limit_reached: bool,
	pub reasons: Vec<String>,
	pub witness: Vec<RulePathStepDto>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CheckSkipReasonDto {
	pub root: String,
	pub reason: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct NotesResult {
	pub action: String,
	pub total: usize,
	pub rows: Vec<NoteDto>,
	pub deleted: Option<NoteDto>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct NoteDto {
	pub id: String,
	pub moniker: String,
	pub kind: String,
	pub status: String,
	pub title: String,
	pub body: String,
	pub created_by: String,
	pub updated_at: String,
	pub resolution: NoteResolutionDto,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum NoteResolutionDto {
	Resolved {
		target: String,
		file: String,
		slice: Option<(u32, u32)>,
	},
	Orphan,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct CountDto {
	pub name: String,
	pub count: usize,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum DaemonEvent {
	WorkspaceStale {
		generation: Option<WorkspaceGeneration>,
		summary: String,
	},
	WorkspaceRefreshed {
		generation: WorkspaceGeneration,
	},
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct QueryError {
	pub code: String,
	pub message: String,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub category: Option<String>,
}

impl QueryError {
	pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
		Self {
			code: code.into(),
			message: message.into(),
			category: None,
		}
	}

	pub fn with_category(mut self, category: impl Into<String>) -> Self {
		self.category = Some(category.into());
		self
	}
}

impl fmt::Display for QueryError {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		write!(f, "{}: {}", self.code, self.message)
	}
}

impl std::error::Error for QueryError {}

#[derive(Debug, thiserror::Error)]
pub enum QueryParseError {
	#[error("empty query")]
	Empty,
	#[error("unknown query operation `{0}`")]
	UnknownOperation(String),
	#[error("invalid token `{0}`")]
	InvalidToken(String),
	#[error("invalid value for `{key}`: `{value}`")]
	InvalidValue { key: String, value: String },
	#[error("missing required `{0}`")]
	MissingRequired(&'static str),
	#[error(
		"missing required `scope`: at least one semantic scope is required: path, lang, kind, shape, or srcset"
	)]
	MissingSemanticScope,
	#[error("unknown field `{key}` for `{op}`{hint}")]
	UnknownField {
		op: String,
		key: String,
		hint: String,
	},
	#[error("unexpected argument `{value}` for `{op}`")]
	UnexpectedArgument { op: String, value: String },
	#[error("`project` is not supported by `{op}`")]
	UnsupportedProjection { op: String },
	#[error("unknown projection field `{field}` for `{op}`{hint}")]
	UnknownProjectionField {
		op: String,
		field: String,
		hint: String,
	},
}

pub fn parse_query(input: &str) -> Result<QueryRequest, QueryParseError> {
	let mut lines = input.lines().map(str::trim).filter(|line| !line.is_empty());
	let first = lines.next().ok_or(QueryParseError::Empty)?;
	let mut tokens = tokenize(first)?;
	let op = tokens
		.first()
		.map(|token| token.text.clone())
		.ok_or(QueryParseError::Empty)?;
	tokens.remove(0);
	let mut fields = FieldBag::default();
	let mut positional = Vec::new();
	collect_tokens(&tokens, &mut fields, &mut positional)?;
	for line in lines {
		collect_line(line, &mut fields, &mut positional)?;
	}
	fields.positional = positional;
	let spec = verb_spec(&op).ok_or_else(|| QueryParseError::UnknownOperation(op.clone()))?;
	normalize_field_aliases(spec, &mut fields)?;
	validate_fields(&op, spec, &fields)?;
	if let Some(value) = fields.one("consistency") {
		fields.consistency = value.parse()?;
	}
	let page = fields.page()?;
	let consistency = fields.consistency;
	let query = build_query(&op, fields)?;
	Ok(QueryRequest {
		query,
		consistency,
		page,
	})
}

fn normalize_field_aliases(
	spec: &QueryCapabilitySpec,
	fields: &mut FieldBag,
) -> Result<(), QueryParseError> {
	for (key, _) in &mut fields.values {
		if key == "max_items"
			&& (spec.fields.contains(&"limit") || supports_bounded_result(spec.name))
		{
			*key = "limit".to_string();
		} else if key == "limit" && spec.fields.contains(&"max_items") {
			*key = "max_items".to_string();
		}
	}
	Ok(())
}

fn supports_bounded_result(op: &str) -> bool {
	matches!(op, "symbol.graph" | "identity.children")
}

fn collect_line(
	line: &str,
	fields: &mut FieldBag,
	positional: &mut Vec<String>,
) -> Result<(), QueryParseError> {
	let mut tokens = tokenize(line)?;
	if tokens.is_empty() {
		return Ok(());
	}
	let section = tokens.remove(0);
	if section.named_parts().is_some() {
		let mut all = vec![section];
		all.extend(tokens);
		return collect_tokens(&all, fields, positional);
	}
	match section.text.as_str() {
		"filter" | "page" => collect_tokens(&tokens, fields, positional)?,
		"project" => {
			fields.projection.extend(
				tokens
					.into_iter()
					.map(|token| token.text.trim_end_matches(',').to_string())
					.filter(|token| !token.is_empty()),
			);
		}
		"consistency" => {
			let value = tokens
				.first()
				.ok_or(QueryParseError::MissingRequired("consistency value"))?;
			fields.consistency = value.text.parse()?;
		}
		"direction" => {
			let value = tokens
				.first()
				.ok_or(QueryParseError::MissingRequired("direction value"))?;
			fields.values.push((
				"direction".to_string(),
				FieldValue {
					text: value.text.clone(),
				},
			));
		}
		_ => return Err(QueryParseError::InvalidToken(section.text)),
	}
	Ok(())
}

fn build_query(op: &str, fields: FieldBag) -> Result<Query, QueryParseError> {
	let query = match op {
		"query.describe" => Query::QueryDescribe(QueryDescribeQuery {
			verb: fields
				.one("verb")
				.or_else(|| fields.positional.first().cloned()),
		}),
		"workspace.status" => Query::WorkspaceStatus,
		"tree.children" => Query::TreeChildren(TreeChildrenQuery {
			workspace: fields.one("workspace"),
			path: fields.many("path"),
			depth: fields.usize("depth")?.unwrap_or(1),
			lang: fields.many("lang"),
			projection: fields.projection,
		}),
		"symbol.search" => Query::SymbolSearch(symbol_search_query(&fields)?),
		"symbol.insights" => Query::SymbolInsights(symbol_insights_query(&fields)?),
		"symbol.detail" => Query::SymbolDetail(SymbolDetailQuery {
			workspace: fields.one("workspace"),
			uri: fields
				.one("uri")
				.or_else(|| fields.positional.first().cloned())
				.ok_or(QueryParseError::MissingRequired("uri"))?,
			context_lines: fields.usize("context_lines")?.unwrap_or(2),
		}),
		"syntax.tree" => Query::SyntaxTree(SyntaxTreeQuery {
			workspace: fields.one("workspace"),
			focus: fields
				.one("focus")
				.or_else(|| fields.positional.first().cloned())
				.ok_or(QueryParseError::MissingRequired("focus"))?,
			max_depth: fields
				.usize("max_depth")?
				.unwrap_or(SYNTAX_TREE_DEFAULT_MAX_DEPTH),
			max_nodes: fields
				.usize("max_nodes")?
				.unwrap_or(SYNTAX_TREE_DEFAULT_MAX_NODES),
			named_only: fields.bool("named_only")?.unwrap_or(true),
			include_text: fields.bool("include_text")?.unwrap_or(false),
			max_text_chars: fields
				.usize("max_text_chars")?
				.unwrap_or(SYNTAX_TREE_DEFAULT_MAX_TEXT_CHARS),
		}),
		"syntax.parse" => Query::SyntaxParse(syntax_parse_query(&fields)?),
		"symbol.usages" => Query::SymbolUsages(symbol_usages_query(&fields)?),
		"view.read" => Query::ViewRead(ViewReadQuery {
			uri: fields
				.one("uri")
				.or_else(|| fields.positional.first().cloned())
				.ok_or(QueryParseError::MissingRequired("uri"))?,
			scheme: fields.one("scheme"),
			context_lines: fields.usize("context_lines")?.unwrap_or(2),
			include_code: fields.bool("include_code")?.unwrap_or(false),
		}),
		"rules.list" => Query::RulesList(RulesListQuery {
			workspace: fields.one("workspace"),
			profile: fields.one("profile"),
			rules: fields.one("rules"),
			presets: fields.many("presets"),
			default_rules: fields.bool("default_rules")?,
			lang: fields.many("lang"),
			severity: fields.many("severity"),
		}),
		"rules.check" => Query::RulesCheck(RulesCheckQuery {
			inline_rules: fields.many("inline_rules"),
			workspace: fields.one("workspace"),
			profile: fields.one("profile"),
			rules: fields.one("rules"),
			presets: fields.many("presets"),
			default_rules: fields.bool("default_rules")?,
			file: fields.many("file"),
			report: fields.bool("report")?.unwrap_or(true),
		}),
		"rules.presets" => Query::RulesPresets,
		"rules.applicable" => Query::RulesApplicable(RulesApplicableQuery {
			workspace: fields.one("workspace"),
			focus: fields
				.one("focus")
				.or_else(|| fields.positional.first().cloned())
				.ok_or(QueryParseError::MissingRequired("focus"))?,
			profile: fields.one("profile"),
			rules: fields.one("rules"),
		}),
		"change.review" => Query::ChangeReview(ChangeReviewQuery {
			workspace: fields.one("workspace"),
		}),
		"change.context" => {
			let max_items = fields
				.usize("max_items")?
				.unwrap_or(DEFAULT_CHANGE_CONTEXT_ITEMS);
			validate_change_context_items(max_items)?;
			Query::ChangeContext(ChangeContextQuery {
				workspace: fields.one("workspace"),
				focus: fields
					.one("focus")
					.or_else(|| fields.positional.first().cloned())
					.ok_or(QueryParseError::MissingRequired("focus"))?,
				profile: fields.one("profile"),
				max_items,
			})
		}
		"symbol.graph" => Query::SymbolGraph(symbol_graph_query(&fields)?),
		"graph.path" => Query::GraphPath(graph_path_query(&fields)?),
		"graph.cycles" => Query::GraphCycles(graph_cycles_query(&fields)?),
		"graph.corridor" => Query::GraphCorridor(graph_corridor_query(&fields)?),
		"graph.snapshot" => Query::GraphSnapshot(graph_snapshot_query(&fields)?),
		"identity.children" => Query::IdentityChildren(identity_children_query(&fields)?),
		"identity.graph" => Query::IdentityGraph(identity_graph_query(&fields)?),
		"metrics.coupling" => Query::MetricsCoupling(MetricsCouplingQuery {
			workspace: fields.one("workspace"),
			from: fields
				.one("from")
				.ok_or(QueryParseError::MissingRequired("from"))?,
			to: fields
				.one("to")
				.ok_or(QueryParseError::MissingRequired("to"))?,
			relation: fields.many("relation"),
			snapshot: fields.one("snapshot"),
			export: fields.bool("export")?.unwrap_or(false),
		}),
		"resolution.audit" => Query::ResolutionAudit(ResolutionAuditQuery {
			workspace: fields.one("workspace"),
			prefix: fields
				.one("prefix")
				.or_else(|| fields.positional.first().cloned())
				.unwrap_or_default(),
			limit: fields.usize("limit")?.unwrap_or(20),
			cluster: fields.one("cluster"),
		}),
		"notes" => Query::Notes(notes_query(&fields)?),
		_ => return Err(QueryParseError::UnknownOperation(op.to_string())),
	};
	Ok(query)
}

fn verb_spec(op: &str) -> Option<&'static QueryCapabilitySpec> {
	query_capability_spec(op)
}

fn validate_fields(
	op: &str,
	spec: &QueryCapabilitySpec,
	fields: &FieldBag,
) -> Result<(), QueryParseError> {
	for (index, (key, value)) in fields.values.iter().enumerate() {
		let key = key.as_str();
		if !request_field_allowed(spec, key) {
			return Err(QueryParseError::UnknownField {
				op: op.to_string(),
				key: key.to_string(),
				hint: field_hint(key, spec),
			});
		}
		if MULTI_VALUE_FIELDS.contains(&key)
			&& value.text.starts_with('[') != value.text.ends_with(']')
		{
			return Err(QueryParseError::InvalidValue {
				key: key.to_string(),
				value: value.text.clone(),
			});
		}
		if !MULTI_VALUE_FIELDS.contains(&key) {
			let mut repeated = fields.values[index + 1..]
				.iter()
				.filter(|(candidate, _)| candidate == key)
				.map(|(_, value)| value.scalar(key))
				.peekable();
			if repeated.peek().is_none() {
				continue;
			}
			let first = value.scalar(key);
			if let Some(conflicting) = repeated.find(|candidate| candidate != &first) {
				return Err(QueryParseError::InvalidValue {
					key: key.to_string(),
					value: format!(
						"conflicting repeated scalar values `{first}` and `{conflicting}`"
					),
				});
			}
		}
	}
	if let Some(key) = positional_field(op)
		&& let (Some(positional), Some(named)) = (fields.positional.first(), fields.one(key))
		&& positional != &named
	{
		return Err(QueryParseError::InvalidValue {
			key: key.to_string(),
			value: format!("conflicting positional and named values `{positional}` and `{named}`"),
		});
	}
	for (index, required) in spec.required_fields.iter().enumerate() {
		let supplied_positionally =
			index < spec.positionals && fields.positional.get(index).is_some();
		if !supplied_positionally && !fields.values.iter().any(|(key, _)| key == required) {
			return Err(QueryParseError::MissingRequired(required));
		}
	}
	if let Some(extra) = fields.positional.get(spec.positionals) {
		return Err(QueryParseError::UnexpectedArgument {
			op: op.to_string(),
			value: extra.clone(),
		});
	}
	if !spec.projection && !fields.projection.is_empty() {
		return Err(QueryParseError::UnsupportedProjection { op: op.to_string() });
	}
	let projection_fields = query_projection_fields(op);
	for field in &fields.projection {
		if !projection_fields.contains(&field.as_str()) {
			return Err(QueryParseError::UnknownProjectionField {
				op: op.to_string(),
				field: field.clone(),
				hint: projection_field_hint(field, projection_fields),
			});
		}
	}
	Ok(())
}

fn positional_field(op: &str) -> Option<&'static str> {
	match op {
		"query.describe" => Some("verb"),
		"symbol.detail" | "symbol.usages" | "view.read" => Some("uri"),
		"syntax.tree" | "rules.applicable" | "change.context" | "symbol.graph" => Some("focus"),
		"identity.children" | "identity.graph" | "resolution.audit" => Some("prefix"),
		_ => None,
	}
}

fn projection_field_hint(field: &str, allowed: &'static [&'static str]) -> String {
	if let Some(suggestion) = allowed
		.iter()
		.copied()
		.map(|candidate| (candidate, levenshtein(field, candidate)))
		.filter(|(_, distance)| *distance <= 2)
		.min_by_key(|(_, distance)| *distance)
		.map(|(candidate, _)| candidate)
	{
		return format!(", did you mean `{suggestion}`?");
	}
	format!(" (valid projection fields: {})", allowed.join(", "))
}

fn field_hint(key: &str, spec: &QueryCapabilitySpec) -> String {
	if let Some(suggestion) = suggest_field(key, spec) {
		return format!(", did you mean `{suggestion}`?");
	}
	let mut valid: Vec<&str> = spec
		.fields
		.iter()
		.copied()
		.chain(ALWAYS_REQUEST_FIELDS.iter().copied())
		.chain(
			spec.paginated
				.then_some(PAGINATION_FIELDS)
				.into_iter()
				.flatten()
				.copied(),
		)
		.chain(
			supports_bounded_result(spec.name)
				.then_some(BOUNDED_RESULT_FIELDS)
				.into_iter()
				.flatten()
				.copied(),
		)
		.collect();
	valid.sort_unstable();
	format!(" (valid fields: {})", valid.join(", "))
}

fn suggest_field(key: &str, spec: &QueryCapabilitySpec) -> Option<&'static str> {
	const ALIASES: &[(&str, &str)] = &[("text", "name"), ("query", "name"), ("filename", "path")];
	for (alias, target) in ALIASES {
		if *alias == key && spec.fields.contains(target) {
			return Some(target);
		}
	}
	spec.fields
		.iter()
		.chain(ALWAYS_REQUEST_FIELDS)
		.chain(
			spec.paginated
				.then_some(PAGINATION_FIELDS)
				.into_iter()
				.flatten(),
		)
		.chain(
			supports_bounded_result(spec.name)
				.then_some(BOUNDED_RESULT_FIELDS)
				.into_iter()
				.flatten(),
		)
		.copied()
		.map(|candidate| (candidate, levenshtein(key, candidate)))
		.filter(|(_, distance)| *distance <= 2)
		.min_by_key(|(_, distance)| *distance)
		.map(|(candidate, _)| candidate)
}

fn request_field_allowed(spec: &QueryCapabilitySpec, field: &str) -> bool {
	spec.fields.contains(&field)
		|| ALWAYS_REQUEST_FIELDS.contains(&field)
		|| (spec.paginated && PAGINATION_FIELDS.contains(&field))
		|| (supports_bounded_result(spec.name) && BOUNDED_RESULT_FIELDS.contains(&field))
}

fn levenshtein(a: &str, b: &str) -> usize {
	let b: Vec<char> = b.chars().collect();
	let mut row: Vec<usize> = (0..=b.len()).collect();
	for (i, ca) in a.chars().enumerate() {
		let mut previous = row[0];
		row[0] = i + 1;
		for (j, cb) in b.iter().enumerate() {
			let substitution = previous + usize::from(ca != *cb);
			previous = row[j + 1];
			row[j + 1] = substitution.min(previous + 1).min(row[j] + 1);
		}
	}
	row[b.len()]
}

fn symbol_search_query(fields: &FieldBag) -> Result<SymbolSearchQuery, QueryParseError> {
	Ok(SymbolSearchQuery {
		workspace: fields.one("workspace"),
		text: fields.positional.first().cloned(),
		path: fields.many("path"),
		lang: fields.many("lang"),
		kind: fields.many("kind"),
		shape: fields.many("shape"),
		name: fields.one("name"),
		include_non_navigable: fields.bool("include_non_navigable")?.unwrap_or(false),
		include_code: fields.bool("include_code")?.unwrap_or(false),
		context_lines: fields.usize("context_lines")?.unwrap_or(0),
		projection: fields.projection.clone(),
	})
}

fn symbol_usages_query(fields: &FieldBag) -> Result<SymbolUsagesQuery, QueryParseError> {
	Ok(SymbolUsagesQuery {
		workspace: fields.one("workspace"),
		uri: fields
			.one("uri")
			.or_else(|| fields.positional.first().cloned())
			.ok_or(QueryParseError::MissingRequired("uri"))?,
		direction: fields
			.one("direction")
			.unwrap_or_else(|| "incoming".to_string())
			.parse()?,
		path: fields.many("path"),
		lang: fields.many("lang"),
		include_descendants: fields.bool("include_descendants")?.unwrap_or(false),
		projection: fields.projection.clone(),
	})
}

fn syntax_parse_query(fields: &FieldBag) -> Result<SyntaxParseQuery, QueryParseError> {
	Ok(SyntaxParseQuery {
		language: fields
			.one("language")
			.ok_or(QueryParseError::MissingRequired("language"))?,
		source: fields
			.one("source")
			.ok_or(QueryParseError::MissingRequired("source"))?,
		uri: fields.one("uri"),
		max_depth: fields
			.usize("max_depth")?
			.unwrap_or(SYNTAX_TREE_DEFAULT_MAX_DEPTH),
		max_nodes: fields
			.usize("max_nodes")?
			.unwrap_or(SYNTAX_TREE_DEFAULT_MAX_NODES),
		named_only: fields.bool("named_only")?.unwrap_or(true),
		include_text: fields.bool("include_text")?.unwrap_or(false),
		max_text_chars: fields
			.usize("max_text_chars")?
			.unwrap_or(SYNTAX_TREE_DEFAULT_MAX_TEXT_CHARS),
	})
}

fn symbol_insights_query(fields: &FieldBag) -> Result<SymbolSearchQuery, QueryParseError> {
	let mut query = symbol_search_query(fields)?;
	query.text = None;
	query.include_code = false;
	query.context_lines = 0;
	Ok(query)
}

fn notes_query(fields: &FieldBag) -> Result<NotesQuery, QueryParseError> {
	Ok(NotesQuery {
		action: parse_notes_action(fields.one("action").as_deref().unwrap_or("list"))?,
		id: fields.one("id"),
		moniker: fields.one("moniker"),
		kind: fields.one("kind"),
		status: fields.one("status"),
		title: fields.one("title"),
		body: fields.one("body"),
		created_by: fields.one("created_by"),
		orphan: fields.bool("orphan")?,
		include_done: fields.bool("include_done")?.unwrap_or(false),
	})
}

fn identity_children_query(fields: &FieldBag) -> Result<IdentityChildrenQuery, QueryParseError> {
	let query = IdentityChildrenQuery {
		workspace: fields.one("workspace"),
		prefix: fields
			.one("prefix")
			.or_else(|| fields.positional.first().cloned())
			.unwrap_or_default(),
		limit: fields.usize("limit")?.unwrap_or(80),
	};
	validate_bounded_result_limit("identity.children", query.limit)?;
	Ok(query)
}

fn identity_graph_query(fields: &FieldBag) -> Result<IdentityGraphQuery, QueryParseError> {
	Ok(IdentityGraphQuery {
		workspace: fields.one("workspace"),
		prefix: fields
			.one("prefix")
			.or_else(|| fields.positional.first().cloned())
			.unwrap_or_default(),
		path: fields.many("path"),
		min_count: fields.usize("min_count")?.unwrap_or(1).max(1),
	})
}

fn symbol_graph_query(fields: &FieldBag) -> Result<SymbolGraphQuery, QueryParseError> {
	let query = SymbolGraphQuery {
		workspace: fields.one("workspace"),
		focus: fields
			.one("focus")
			.or_else(|| fields.positional.first().cloned())
			.ok_or(QueryParseError::MissingRequired("focus"))?,
		direction: fields
			.one("direction")
			.unwrap_or_else(|| "both".to_string())
			.parse()?,
		relation: fields.many("relation"),
		min_count: fields.usize("min_count")?.unwrap_or(1).max(1),
		include_internal: fields.bool("include_internal")?.unwrap_or(true),
		limit: fields.usize("limit")?.unwrap_or(40),
	};
	validate_bounded_result_limit("symbol.graph", query.limit)?;
	Ok(query)
}

fn validate_bounded_result_limit(operation: &str, limit: usize) -> Result<(), QueryParseError> {
	if (1..=MAX_BOUNDED_RESULT_ITEMS).contains(&limit) {
		Ok(())
	} else {
		Err(QueryParseError::InvalidValue {
			key: "limit".to_string(),
			value: format!(
				"{limit} is outside {operation}'s supported range 1..={MAX_BOUNDED_RESULT_ITEMS}"
			),
		})
	}
}

fn validate_change_context_items(max_items: usize) -> Result<(), QueryParseError> {
	if (1..=MAX_CHANGE_CONTEXT_ITEMS).contains(&max_items) {
		Ok(())
	} else {
		Err(QueryParseError::InvalidValue {
			key: "max_items".to_string(),
			value: format!(
				"{max_items} is outside change.context's supported range 1..={MAX_CHANGE_CONTEXT_ITEMS}"
			),
		})
	}
}

fn graph_path_query(fields: &FieldBag) -> Result<GraphPathQuery, QueryParseError> {
	let max_depth = fields.usize("max_depth")?.unwrap_or(12);
	let min_coverage = fields.usize("min_coverage")?.unwrap_or(100);
	let max_symbols = fields.usize("max_symbols")?.unwrap_or(10_000);
	let max_edges = fields.usize("max_edges")?.unwrap_or(50_000);
	let relation = fields.many("relation");
	let query = GraphPathQuery {
		workspace: fields.one("workspace"),
		from: fields
			.one("from")
			.ok_or(QueryParseError::MissingRequired("from"))?,
		to: fields
			.one("to")
			.ok_or(QueryParseError::MissingRequired("to"))?,
		expect: fields
			.one("expect")
			.unwrap_or_else(|| "reachable".to_string())
			.parse()?,
		relation: if relation.is_empty() {
			vec!["calls".to_string(), "method_call".to_string()]
		} else {
			relation
		},
		max_depth,
		max_symbols,
		max_edges,
		min_coverage,
	};
	validate_graph_query(query.limits())?;
	validate_relations(&query.relation).map_err(|error| QueryParseError::InvalidValue {
		key: error.field.to_string(),
		value: error.message.to_string(),
	})?;
	Ok(query)
}

fn graph_cycles_query(fields: &FieldBag) -> Result<GraphCyclesQuery, QueryParseError> {
	let scope = fields.one("scope").map(|value| value.parse()).transpose()?;
	Ok(GraphCyclesQuery {
		workspace: fields.one("workspace"),
		path: fields.many("path"),
		scope: scope.unwrap_or_default(),
		relation: fields.many("relation"),
		max_cycles: fields.usize("max_cycles")?.unwrap_or(DEFAULT_GRAPH_CYCLES),
	})
}

fn graph_corridor_query(fields: &FieldBag) -> Result<GraphCorridorQuery, QueryParseError> {
	let max_depth = fields.usize("max_depth")?.unwrap_or(12);
	let min_coverage = fields.usize("min_coverage")?.unwrap_or(100);
	let max_symbols = fields.usize("max_symbols")?.unwrap_or(256);
	let max_edges = fields.usize("max_edges")?.unwrap_or(1_024);
	let query = GraphCorridorQuery {
		workspace: fields.one("workspace"),
		from: fields
			.one("from")
			.ok_or(QueryParseError::MissingRequired("from"))?,
		to: fields
			.one("to")
			.ok_or(QueryParseError::MissingRequired("to"))?,
		scope: GraphSymbolScope {
			path: fields.many("path"),
			lang: fields.many("lang"),
			kind: fields.many("kind"),
			shape: fields.many("shape"),
			srcset: fields.many("srcset"),
		},
		relation: fields.many("relation"),
		max_depth,
		max_symbols,
		max_edges,
		min_coverage,
	};
	validate_graph_query(query.limits())?;
	query.validate_scope().map_err(|error| {
		if error.message.starts_with("at least one") {
			QueryParseError::MissingSemanticScope
		} else {
			QueryParseError::InvalidValue {
				key: error.field.to_string(),
				value: error.message.to_string(),
			}
		}
	})?;
	Ok(query)
}

fn graph_snapshot_query(fields: &FieldBag) -> Result<GraphSnapshotQuery, QueryParseError> {
	let query = GraphSnapshotQuery {
		workspace: fields.one("workspace"),
		path: fields.many("path"),
		max_symbols: fields
			.usize("max_symbols")?
			.unwrap_or(DEFAULT_GRAPH_SNAPSHOT_SYMBOLS),
		max_edges: fields
			.usize("max_edges")?
			.unwrap_or(DEFAULT_GRAPH_SNAPSHOT_EDGES),
		include_non_navigable: fields.bool("include_non_navigable")?.unwrap_or(true),
	};
	query
		.validate_limits()
		.map_err(|error| QueryParseError::InvalidValue {
			key: error.field.to_string(),
			value: error.value.to_string(),
		})?;
	Ok(query)
}

fn validate_graph_query(limits: GraphLimits) -> Result<(), QueryParseError> {
	limits
		.validate()
		.map_err(|error| QueryParseError::InvalidValue {
			key: error.field.to_string(),
			value: error.value.to_string(),
		})
}

fn parse_notes_action(value: &str) -> Result<NotesAction, QueryParseError> {
	match value {
		"list" => Ok(NotesAction::List),
		"get" => Ok(NotesAction::Get),
		"create" => Ok(NotesAction::Create),
		"update" => Ok(NotesAction::Update),
		"transition" => Ok(NotesAction::Transition),
		"delete" => Ok(NotesAction::Delete),
		_ => Err(QueryParseError::InvalidValue {
			key: "action".to_string(),
			value: value.to_string(),
		}),
	}
}

pub fn format_query_response(response: &QueryResponse) -> String {
	format_query_response_projected(response, &[])
}

pub fn format_query_response_projected(response: &QueryResponse, projection: &[String]) -> String {
	let mut out = String::new();
	if let Some(generation) = response.generation {
		let _ = writeln!(out, "generation: {}", generation.0);
	}
	if let Some(cursor) = &response.next_cursor {
		if let Some(generation) = cursor.generation {
			let _ = writeln!(out, "next_cursor: {}:{}", generation.0, cursor.offset);
		} else {
			let _ = writeln!(out, "next_cursor: {}", cursor.offset);
		}
	}
	match &response.result {
		QueryResult::QueryDescribe(result) => format_query_describe(&mut out, result),
		QueryResult::WorkspaceStatus(status) => format_workspace_status(&mut out, status),
		QueryResult::TreeChildren(result) => format_tree_children(&mut out, result, projection),
		QueryResult::SymbolList(result) => format_symbol_list(&mut out, result, projection),
		QueryResult::SymbolInsights(result) if !projection.is_empty() => {
			format_projected_value(&mut out, result, projection);
		}
		QueryResult::SymbolInsights(result) => format_symbol_insights(&mut out, result),
		QueryResult::SymbolDetail(result) => format_symbol_detail(&mut out, result),
		QueryResult::SyntaxTree(result) => format_syntax_tree(&mut out, result),
		QueryResult::SymbolUsages(result) => format_symbol_usages(&mut out, result, projection),
		QueryResult::ViewRead(result) => format_view_read(&mut out, result),
		QueryResult::RulesList(result) => {
			let _ = writeln!(out, "rules: {}", result.total);
			format_rules_list_rows(&mut out, result);
		}
		QueryResult::RulesCheck(result) => format_rules_check(&mut out, result),
		QueryResult::RulesPresets(result) => format_rules_presets(&mut out, result),
		QueryResult::RulesApplicable(result) => format_rules_applicable(&mut out, result),
		QueryResult::ChangeReview(result) => format_change_review(&mut out, result),
		QueryResult::DiffImpact(result) => format_diff_impact(&mut out, result),
		QueryResult::ChangeContext(result) => format_change_context(&mut out, result),
		QueryResult::SymbolGraph(result) => format_symbol_graph(&mut out, result),
		QueryResult::GraphPath(result) => format_graph_path(&mut out, result),
		QueryResult::GraphCycles(result) => format_graph_cycles(&mut out, result),
		QueryResult::GraphCorridor(result) => format_graph_corridor(&mut out, result),
		QueryResult::GraphSnapshot(result) => format_graph_snapshot(&mut out, result),
		QueryResult::IdentityChildren(result) => format_identity_children(&mut out, result),
		QueryResult::IdentityGraph(result) => format_identity_graph(&mut out, result),
		QueryResult::MetricsCoupling(result) => format_metrics_coupling(&mut out, result),
		QueryResult::ResolutionAudit(result) => format_resolution_audit(&mut out, result),
		QueryResult::Notes(result) => format_notes(&mut out, result),
	}
	out
}

fn format_workspace_status(out: &mut String, status: &WorkspaceStatus) {
	let _ = writeln!(out, "workspace: {}", status.root);
	let _ = writeln!(
		out,
		"producer: {} {}",
		status.producer.version, status.producer.fingerprint
	);
	let _ = writeln!(out, "phase: {}", status.phase);
	let _ = writeln!(
		out,
		"files: {} symbols: {} references: {}",
		status.files, status.symbols, status.references
	);
	let _ = writeln!(out, "stale: {} ({})", status.stale, status.stale_summary);
	let timings = &status.timings;
	let _ = writeln!(
		out,
		"timings_ms: total={} catalog={} extract={} semantic={} linkage={} changes={}",
		timings.total_ms,
		timings.source_catalog_ms,
		timings.extract_sources_ms,
		timings.semantic_index_ms,
		timings.linkage_ms,
		timings.change_overlay_ms,
	);
	if let Some(refresh) = &timings.memory_source_refresh {
		let _ = writeln!(
			out,
			"memory_refresh: mode={} documents={} added={} modified={} removed={} unchanged={} extraction_jobs={} workers={} linkage_invocations={}",
			refresh.mode,
			refresh.documents_total,
			refresh.added,
			refresh.modified,
			refresh.removed,
			refresh.unchanged,
			refresh.extraction_jobs,
			refresh.extraction_workers,
			refresh.linkage_invocations,
		);
	}
	if status.roots.len() > 1 {
		let _ = writeln!(out, "roots:");
		for root in &status.roots {
			let _ = writeln!(
				out,
				"- {} files:{} symbols:{} references:{} stale:{}",
				root.root, root.files, root.symbols, root.references, root.stale
			);
		}
	}
	for dependency in &status.runtime_dependencies {
		let _ = writeln!(
			out,
			"runtime_dependency: {} state={:?} source={:?} executable={} version={} range={} duration_ms={}",
			dependency.name,
			dependency.state,
			dependency.resolution_source,
			dependency.executable.as_deref().unwrap_or("unresolved"),
			dependency.version.as_deref().unwrap_or("unknown"),
			dependency.supported_version_range,
			dependency
				.duration_ms
				.map_or_else(|| "pending".to_string(), |duration| duration.to_string()),
		);
		for root in &dependency.roots {
			let _ = writeln!(
				out,
				"- root={} state={:?} repository={}",
				root.root,
				root.state,
				root.repository_root.as_deref().unwrap_or("none")
			);
		}
	}
	for capability in &status.effective_capabilities {
		let _ = writeln!(
			out,
			"effective_capability: {} state={:?} scope={}{}",
			capability.name,
			capability.state,
			capability.scope,
			capability
				.reason
				.as_deref()
				.map_or_else(String::new, |reason| format!(" reason={reason}")),
		);
	}
}

fn format_tree_children(out: &mut String, result: &TreeChildrenResult, projection: &[String]) {
	let _ = writeln!(out, "tree: {}", result.root);
	for row in &result.rows {
		if !projection.is_empty() {
			format_projected_value(out, row, projection);
			continue;
		}
		let kind = match row.kind {
			TreeNodeKind::File => "file",
			TreeNodeKind::Directory => "dir",
		};
		let _ = writeln!(
			out,
			"- {kind} {} defs:{} refs:{}",
			row.path, row.defs, row.refs
		);
	}
}

fn format_symbol_list(out: &mut String, result: &SymbolListResult, projection: &[String]) {
	let _ = writeln!(out, "symbols: {}", result.total);
	for row in &result.rows {
		if projection.is_empty() {
			let _ = writeln!(out, "- {} {} {} {}", row.kind, row.name, row.file, row.uri);
		} else {
			format_projected_value(out, row, projection);
		}
	}
	if let Some(hint) = &result.hint {
		let _ = writeln!(out, "hint: {hint}");
	}
}

fn format_symbol_detail(out: &mut String, result: &SymbolDetailResult) {
	let symbol = &result.symbol;
	let _ = writeln!(out, "symbol: {} {}", symbol.kind, symbol.name);
	let _ = writeln!(out, "uri: {}", symbol.uri);
	let _ = writeln!(out, "file: {}", symbol.file);
	if let Some(source) = &result.source {
		for line in &source.lines {
			let _ = writeln!(out, "{:>6} | {}", line.number, line.text);
		}
	}
}

fn format_syntax_tree(out: &mut String, result: &SyntaxTreeResult) {
	let _ = writeln!(out, "file: {}", result.file);
	let _ = writeln!(out, "language: {}", result.language);
	let _ = writeln!(out, "focus: {}", result.focus);
	let _ = writeln!(
		out,
		"nodes: {}/{} max_depth:{} truncated:{} parse_error:{}",
		result.emitted_nodes,
		result.total_nodes,
		result.max_depth,
		result.truncated,
		result.has_error
	);
	let _ = writeln!(out, "tree:");
	format_syntax_node(out, &result.root, 0);
}

fn format_syntax_node(out: &mut String, node: &SyntaxNodeDto, depth: usize) {
	let language = node
		.language
		.as_deref()
		.map(|language| format!(" lang:{language}"))
		.unwrap_or_default();
	let entry_point = node
		.entry_point
		.as_deref()
		.map(|entry_point| format!(" entry:{entry_point}"))
		.unwrap_or_default();
	let injected_error = node
		.has_error
		.map(|has_error| format!(" injected_error:{has_error}"))
		.unwrap_or_default();
	let marker = if node.error {
		" error"
	} else if node.missing {
		" missing"
	} else {
		""
	};
	let text = node
		.text
		.as_deref()
		.map(|text| format!(" text={text:?}"))
		.unwrap_or_default();
	let _ = writeln!(
		out,
		"{}- {}{}{}{} {}:{}-{}:{}{}{}",
		"  ".repeat(depth),
		node.kind,
		language,
		entry_point,
		injected_error,
		node.start.line,
		node.start.column,
		node.end.line,
		node.end.column,
		marker,
		text
	);
	for child in &node.children {
		format_syntax_node(out, child, depth + 1);
	}
}

fn format_symbol_usages(out: &mut String, result: &SymbolUsagesResult, projection: &[String]) {
	let _ = writeln!(out, "uri: {}", result.target.uri);
	let _ = writeln!(out, "direction: {}", result.direction.as_str());
	let scope = if result.include_descendants {
		"descendants"
	} else {
		"exact"
	};
	let _ = writeln!(out, "target_scope: {scope} ({} symbols)", result.targets);
	if result.indirect == 0 {
		let _ = writeln!(out, "usages: {}", result.total);
	} else {
		let _ = writeln!(
			out,
			"usages: {} ({} direct, {} indirect through another type, marked `via`)",
			result.total,
			result.total.saturating_sub(result.indirect),
			result.indirect
		);
	}
	for row in &result.rows {
		if projection.is_empty() {
			let via = row
				.via
				.as_deref()
				.and_then(|via| via.split(" (").next())
				.map(|alias| format!(" via {alias}"))
				.unwrap_or_default();
			let _ = writeln!(
				out,
				"- {} {} {} {}{via}",
				row.direction.as_str(),
				row.kind,
				row.actor,
				row.file
			);
		} else {
			format_projected_value(out, row, projection);
		}
	}
}

fn format_view_read(out: &mut String, result: &ViewReadResult) {
	match result {
		ViewReadResult::List(list) => {
			let _ = writeln!(out, "views: {}", list.views.len());
			for view in &list.views {
				let _ = writeln!(out, "- {} ({})", view.id, view.scope);
			}
		}
		ViewReadResult::Detail(detail) => {
			let _ = writeln!(out, "view: {}", detail.id);
			let _ = writeln!(out, "fragment: {}", detail.fragment);
			let _ = writeln!(out, "scope: {}", detail.scope);
			let _ = writeln!(
				out,
				"rules: {} boundaries: {} gotchas: {}",
				detail.rules.len(),
				detail.boundaries.len(),
				detail.gotchas.len()
			);
		}
	}
}

fn format_projected_value(out: &mut String, value: &impl Serialize, projection: &[String]) {
	let Ok(Value::Object(fields)) = serde_json::to_value(value) else {
		return;
	};
	let rendered = projection
		.iter()
		.filter_map(|name| fields.get(name).map(|value| (name, value)))
		.map(|(name, value)| format!("{name}={}", compact_json_value(value)))
		.collect::<Vec<_>>()
		.join(" ");
	let _ = writeln!(out, "- {rendered}");
}

fn compact_json_value(value: &Value) -> String {
	match value {
		Value::String(value) => value.clone(),
		Value::Null => "-".to_string(),
		_ => serde_json::to_string(value).unwrap_or_else(|_| "?".to_string()),
	}
}

fn format_query_describe(out: &mut String, result: &QueryDescribeResult) {
	match result.capabilities.as_slice() {
		[capability] => format_query_capability(out, capability),
		capabilities => format_query_inventory(out, capabilities),
	}
}

fn format_query_inventory(out: &mut String, capabilities: &[QueryCapabilityDto]) {
	let _ = writeln!(
		out,
		"queries: {} (* required, + repeatable, → dedicated MCP tool; every query also accepts {})",
		capabilities.len(),
		ALWAYS_REQUEST_FIELDS.join(", ")
	);
	let _ = writeln!(
		out,
		"types, defaults, bounds and an example: query.describe verb:\"<name>\""
	);
	for (category, capabilities) in
		group_in_order(capabilities, |capability| capability.category.as_str())
	{
		let _ = writeln!(out, "{category}:");
		for capability in capabilities {
			let fields = capability
				.fields
				.iter()
				.filter(|field| !ALWAYS_REQUEST_FIELDS.contains(&field.name.as_str()))
				.map(query_field_label)
				.collect::<Vec<_>>()
				.join(" ");
			let access = if capability.read_only {
				""
			} else {
				" (writes)"
			};
			let tool = if capability.mcp_tool == GENERIC_QUERY_TOOL {
				String::new()
			} else {
				format!(" → {}", capability.mcp_tool)
			};
			let line = format!("- {}{access} {fields}", capability.name);
			let _ = writeln!(out, "{}{tool}", line.trim_end());
		}
	}
}

fn query_field_label(field: &QueryFieldDto) -> String {
	let required = if field.required { "*" } else { "" };
	let multiple = if field.multiple { "+" } else { "" };
	format!("{}{required}{multiple}", field.name)
}

fn format_query_capability(out: &mut String, capability: &QueryCapabilityDto) {
	let access = if capability.read_only {
		"read-only"
	} else {
		"writes"
	};
	let paginated = if capability.paginated {
		", paginated"
	} else {
		""
	};
	let _ = writeln!(
		out,
		"{} [{}] {access}{paginated}, MCP tool {}",
		capability.name, capability.category, capability.mcp_tool
	);
	let _ = writeln!(out, "fields (* required, + repeatable):");
	for field in &capability.fields {
		let mut line = format!("- {}: ", query_field_label(field));
		let value_type = field
			.value_type
			.strip_prefix("enum:")
			.unwrap_or(&field.value_type);
		line.push_str(match value_type {
			"string_list" => "string",
			"unsigned_integer" => "integer",
			value_type => value_type,
		});
		if !matches!(field.allowed.as_str(), "any" | "true|false") && field.allowed != value_type {
			let _ = write!(line, " {}", field.allowed);
		}
		if !matches!(field.default.as_str(), "none" | "[]") {
			let _ = write!(line, ", default {}", field.default);
		}
		let _ = writeln!(out, "{line}");
	}
	for constraint in &capability.constraints {
		let _ = writeln!(out, "note: {constraint}");
	}
	if !capability.projection_fields.is_empty() {
		let _ = writeln!(out, "project: {}", capability.projection_fields.join(", "));
	}
	let _ = writeln!(out, "example: {}", capability.example);
}

fn format_rules_applicable(out: &mut String, result: &RulesApplicableResult) {
	let _ = writeln!(out, "focus: {}", result.file);
	let _ = writeln!(out, "language: {}", result.language);
	if let Some(kind) = &result.symbol_kind {
		let _ = writeln!(out, "symbol_kind: {kind}");
	}
	let applicable = result
		.rows
		.iter()
		.filter(|row| row.status == "applicable")
		.count();
	let _ = writeln!(out, "rules: {} applicable: {applicable}", result.total);
	for row in &result.rows {
		let _ = writeln!(
			out,
			"- {} [{}] {} — {}",
			row.rule.id, row.rule.severity, row.status, row.reason
		);
	}
}

fn format_change_context(out: &mut String, result: &ChangeContextResult) {
	let _ = writeln!(out, "facts:");
	match &result.focus {
		SymbolGraphFocus::Symbol { symbol } => {
			let _ = writeln!(out, "focus: {} {}", symbol.kind, symbol.name);
			let _ = writeln!(out, "uri: {}", symbol.uri);
			let _ = writeln!(out, "file: {}", symbol.file);
		}
		SymbolGraphFocus::File { path } => {
			let _ = writeln!(out, "focus: file {path}");
		}
	}
	if let Some(source) = &result.source {
		let _ = writeln!(out, "source:");
		for line in &source.lines {
			let _ = writeln!(out, "{:>6} | {}", line.number, line.text);
		}
	}
	format_context_graph(out, &result.graph);
	let coverage = result.coverage;
	let _ = writeln!(
		out,
		"change_dependency: git {:?}",
		result.change_dependency.state
	);
	if let Some(failure) = &result.change_dependency.failure {
		let _ = writeln!(
			out,
			"change_failure: {} — {}",
			failure.category, failure.message
		);
	}
	let _ = writeln!(out, "coverage:");
	let _ = writeln!(
		out,
		"- members {}/{} · internal_edges {}/{} · callers {}/{} · callees {}/{}",
		coverage.members_emitted,
		coverage.members_total,
		coverage.internal_edges_emitted,
		coverage.internal_edges_total,
		coverage.callers_emitted,
		coverage.callers_total,
		coverage.callees_emitted,
		coverage.callees_total
	);
	let _ = writeln!(
		out,
		"- notes {}/{} · rules {}/{} · changes {}/{}",
		coverage.notes_emitted,
		coverage.notes_total,
		coverage.rules_emitted,
		coverage.rules_total,
		coverage.changes_emitted,
		coverage.changes_total
	);
	if !result.notes.is_empty() {
		let _ = writeln!(out, "notes:");
		for note in &result.notes {
			let _ = writeln!(out, "- {} [{}] {}", note.id, note.status, note.title);
		}
	}
	if !result.rules.is_empty() {
		let _ = writeln!(out, "applicable_rules:");
		for row in &result.rules {
			let _ = writeln!(out, "- {} [{}]", row.rule.id, row.rule.severity);
		}
	}
	format_context_changes(out, &result.changed_files, &result.changed_symbols);
	if !result.suggested_checks.is_empty() {
		let _ = writeln!(out, "suggested_checks:");
		for check in &result.suggested_checks {
			let _ = writeln!(out, "- {check}");
		}
	}
}

fn format_context_graph(out: &mut String, graph: &SymbolGraphResult) {
	if !graph.members.is_empty() {
		let _ = writeln!(out, "members:");
		for member in &graph.members {
			let _ = writeln!(
				out,
				"- {} {} ({}) {}",
				member.kind, member.name, member.file, member.uri
			);
		}
	}
	if !graph.internal_edges.is_empty() {
		let member_labels: BTreeMap<&str, String> = graph
			.members
			.iter()
			.map(|member| {
				(
					member.id.as_str(),
					format!("{} {}", member.kind, member.name),
				)
			})
			.collect();
		let unlisted_labels: BTreeMap<&str, String> = graph
			.internal_edges
			.iter()
			.flat_map(|edge| [edge.source.as_str(), edge.target.as_str()])
			.filter(|endpoint| {
				endpoint.starts_with("symbol:") && !member_labels.contains_key(endpoint)
			})
			.collect::<std::collections::BTreeSet<_>>()
			.into_iter()
			.enumerate()
			.map(|(index, endpoint)| {
				(
					endpoint,
					format!("unlisted internal member {}", index.saturating_add(1)),
				)
			})
			.collect();
		let endpoint_label = |endpoint: &str| {
			member_labels
				.get(endpoint)
				.or_else(|| unlisted_labels.get(endpoint))
				.cloned()
				.unwrap_or_else(|| endpoint.to_string())
		};
		let _ = writeln!(out, "internal_edges:");
		for edge in &graph.internal_edges {
			let _ = writeln!(
				out,
				"- {} -> {} x{} [{}]",
				endpoint_label(&edge.source),
				endpoint_label(&edge.target),
				edge.count,
				edge.kinds.join(",")
			);
		}
	}
	format_unlinked(out, &graph.unlinked);
	for (marker, neighbors) in [("<", &graph.callers), (">", &graph.callees)] {
		for neighbor in neighbors {
			let _ = writeln!(
				out,
				"{marker} {} {} x{} [{}] {}",
				neighbor.symbol.kind,
				neighbor.symbol.name,
				neighbor.count,
				neighbor.kinds.join(","),
				neighbor.symbol.uri
			);
		}
	}
}

fn format_context_changes(
	out: &mut String,
	files: &[ChangeReviewFile],
	symbols: &[ChangeReviewSymbol],
) {
	if !files.is_empty() {
		let _ = writeln!(out, "changed_files:");
		for file in files {
			let old = file.old_path.as_deref().unwrap_or("-");
			let new = file.new_path.as_deref().unwrap_or("-");
			let _ = writeln!(out, "- {old} -> {new} [{}]", file.disposition);
		}
	}
	if !symbols.is_empty() {
		let _ = writeln!(out, "changed_symbols:");
		for symbol in symbols {
			let old = symbol
				.old
				.as_ref()
				.map(|side| side.identity.as_str())
				.unwrap_or("-");
			let new = symbol
				.new
				.as_ref()
				.map(|side| side.identity.as_str())
				.unwrap_or("-");
			let _ = writeln!(
				out,
				"- {} [{}] {old} -> {new}",
				symbol.kind, symbol.confidence
			);
		}
	}
}

fn format_resolution_audit(out: &mut String, result: &ResolutionAuditResult) {
	let t = &result.totals;
	if !result.prefix.is_empty() {
		let _ = writeln!(out, "prefix: {}", result.prefix);
	}
	let _ = writeln!(
		out,
		"refs: {} unique: {} candidate: {} external: {} sdk: {} dependency: {} injected_external: {} unknown_external: {} dynamic: {} blocked: {} unresolved: {} explained: {} weak_or_unexplained: {} name_match_candidate: {}",
		t.references,
		t.unique,
		t.candidate,
		t.external,
		t.sdk,
		t.dependency,
		t.injected_external,
		t.unknown_external,
		t.dynamic,
		t.blocked,
		t.unresolved,
		t.explained,
		t.weak_or_unexplained,
		t.name_match_candidate
	);
	let _ = writeln!(out, "clusters:");
	for cluster in &result.clusters {
		let _ = writeln!(
			out,
			"- [{:>6}] {} {}",
			cluster.count, cluster.id, cluster.pattern
		);
		let sample_limit = if result.clusters.len() == 1 {
			cluster.samples.len()
		} else {
			1
		};
		for sample in cluster.samples.iter().take(sample_limit) {
			let location = match sample.line_range {
				Some((start, end)) if start == end => format!("{}:{start}", sample.file),
				Some((start, end)) => format!("{}:{start}-{end}", sample.file),
				None => sample.file.clone(),
			};
			let _ = writeln!(
				out,
				"           ex: {} {} {} -> {} evidence:{}",
				location, sample.call_name, sample.receiver, sample.target, sample.evidence
			);
			if !sample.candidates.is_empty() {
				let _ = writeln!(
					out,
					"           candidates: {}",
					sample.candidates.join(", ")
				);
			}
			if !sample.constraints.is_empty() {
				let _ = writeln!(
					out,
					"           constraints: {}",
					sample.constraints.join(", ")
				);
			}
			if !sample.snippet.is_empty() {
				let _ = writeln!(out, "           code: {}", sample.snippet);
			}
		}
	}
	let _ = writeln!(out, "zones:");
	for zone in &result.zones {
		let _ = writeln!(
			out,
			"- [{:>5}] {} — {}",
			zone.unresolved, zone.zone, zone.dominant_pattern
		);
	}
}

fn format_symbol_insights(out: &mut String, result: &SymbolInsightsResult) {
	let _ = writeln!(out, "files: {}", result.files);
	let _ = writeln!(out, "symbols: {}", result.symbols);
	let _ = writeln!(out, "refs: {}", result.references);
	let _ = writeln!(out, "languages:");
	for row in &result.languages {
		let _ = writeln!(out, "- {}: {}", row.name, row.count);
	}
}

fn format_notes(out: &mut String, result: &NotesResult) {
	let _ = writeln!(out, "action: {}", result.action);
	let _ = writeln!(out, "notes: {}", result.total);
	for row in &result.rows {
		let _ = writeln!(out, "- {} [{}] {}", row.id, row.status, row.title);
	}
	if result.action == "list" && result.total == 0 {
		let _ = writeln!(
			out,
			"result: no notes match this workspace and the selected filters"
		);
	}
}

fn format_rules_presets(out: &mut String, result: &RulesPresetsResult) {
	let _ = writeln!(out, "presets: {}", result.presets.len());
	for preset in &result.presets {
		let _ = writeln!(
			out,
			"- {} [{}] {}",
			preset.name,
			preset.languages.join(","),
			preset.summary
		);
		for feature in &preset.features {
			let default_label = if feature.default_enabled {
				"default"
			} else {
				"optional"
			};
			let _ = writeln!(
				out,
				"  - {} ({default_label}) [{}] {}",
				feature.name,
				feature.languages.join(","),
				feature.summary
			);
		}
	}
}

fn format_graph_snapshot(out: &mut String, result: &GraphSnapshotResult) {
	let _ = writeln!(
		out,
		"snapshot: nodes={} edges={} resolved_references={} outside_scope={} indirect_references_excluded={} unmapped_sources={}",
		result.nodes.len(),
		result.edges.len(),
		result.provenance.resolved_references,
		result.provenance.outside_scope,
		result.provenance.indirect_references_excluded,
		result.provenance.unmapped_sources
	);
}

fn format_rules_list_rows(out: &mut String, result: &RulesListResult) {
	for row in &result.rows {
		let _ = writeln!(
			out,
			"- {} [{}] root={} lang={} domain={}",
			row.id, row.severity, row.root, row.lang, row.domain
		);
		if let Some(message) = &row.message {
			let _ = writeln!(out, "  message: {message}");
		}
	}
}

fn format_identity_children(out: &mut String, result: &IdentityChildrenResult) {
	let prefix = if result.prefix.is_empty() {
		"<root>"
	} else {
		&result.prefix
	};
	let _ = writeln!(out, "prefix: {prefix}");
	let _ = writeln!(out, "children: {}/{}", result.children.len(), result.total);
	for child in &result.children {
		let marker = if child.symbol.is_some() { "def" } else { "…" };
		let _ = writeln!(
			out,
			"- {} [{}] defs={} {}",
			child.segment, marker, child.defs, child.identity
		);
	}
}

fn format_unlinked(out: &mut String, unlinked: &UnlinkedRefsDto) {
	let _ = writeln!(
		out,
		"unlinked refs: external {} (sdk {} · dependency {} · injected {} · unknown {}) · candidate {} · dynamic {} · manifest-blocked {} · unresolved {}",
		unlinked.external,
		unlinked.sdk,
		unlinked.dependency,
		unlinked.injected_external,
		unlinked.unknown_external,
		unlinked.candidate,
		unlinked.dynamic,
		unlinked.manifest_blocked,
		unlinked.unresolved
	);
	if !unlinked.unresolved_reasons.is_empty() {
		let reasons = unlinked
			.unresolved_reasons
			.iter()
			.map(|(reason, count)| format!("{reason} {count}"))
			.collect::<Vec<_>>()
			.join(" · ");
		let _ = writeln!(out, "unresolved by reason: {reasons}");
	}
}

fn format_identity_graph(out: &mut String, result: &IdentityGraphResult) {
	let prefix = if result.prefix.is_empty() {
		"<root>"
	} else {
		&result.prefix
	};
	let _ = writeln!(out, "scope: {prefix}");
	if !result.path.is_empty() {
		let _ = writeln!(out, "path: {}", result.path.join(", "));
	}
	if result.min_count > 1 {
		let _ = writeln!(out, "min_count: {}", result.min_count);
	}
	let coverage = &result.coverage;
	let _ = writeln!(
		out,
		"shown: nodes {}/{} · edges {} · ports_in {} · ports_out {}",
		coverage.nodes_emitted,
		coverage.nodes_total,
		filtered_share(
			coverage.edges_emitted,
			coverage.edges_matching,
			coverage.edges_total
		),
		filtered_share(
			coverage.ports_in_emitted,
			coverage.ports_in_matching,
			coverage.ports_in_total
		),
		filtered_share(
			coverage.ports_out_emitted,
			coverage.ports_out_matching,
			coverage.ports_out_total
		),
	);
	format_unlinked(out, &result.unlinked);
	if !result.nodes.is_empty() {
		let _ = writeln!(out, "nodes in scope, with definition counts:");
	}
	for node in &result.nodes {
		let leaf = if node.has_children { "" } else { " leaf" };
		let _ = writeln!(
			out,
			"  {} {}{leaf}",
			relative_identity(&node.identity, &result.prefix),
			node.defs
		);
	}
	format_identity_edges(out, result);
	format_identity_ports(out, "ports_in", &result.ports_in);
	format_identity_ports(out, "ports_out", &result.ports_out);
}

fn filtered_share(emitted: usize, matching: usize, total: usize) -> String {
	if matching == total {
		format!("{emitted}/{matching}")
	} else {
		format!("{emitted}/{matching} matching of {total}")
	}
}

fn relative_identity<'a>(identity: &'a str, prefix: &str) -> &'a str {
	identity
		.strip_prefix(prefix)
		.and_then(|rest| rest.strip_prefix('/'))
		.unwrap_or(identity)
}

/// Splits an identity before its last segment; a `/` quoted by backticks
/// belongs to a segment name.
fn split_identity_parent(identity: &str) -> (&str, &str) {
	let mut quoted = false;
	let mut split = None;
	for (index, character) in identity.char_indices() {
		match character {
			'`' => quoted = !quoted,
			'/' if !quoted => split = Some(index),
			_ => {}
		}
	}
	split.map_or(("", identity), |index| {
		(&identity[..index], &identity[index + 1..])
	})
}

/// Groups rows by key in the order keys first appear.
fn group_in_order<'a, T>(
	rows: &'a [T],
	key: impl Fn(&'a T) -> &'a str,
) -> Vec<(&'a str, Vec<&'a T>)> {
	let mut groups: Vec<(&str, Vec<&T>)> = Vec::new();
	let mut positions = BTreeMap::new();
	for row in rows {
		let name = key(row);
		let position = *positions.entry(name).or_insert_with(|| {
			groups.push((name, Vec::new()));
			groups.len() - 1
		});
		groups[position].1.push(row);
	}
	groups
}

fn format_identity_edges(out: &mut String, result: &IdentityGraphResult) {
	if result.edges.is_empty() {
		return;
	}
	let _ = writeln!(out, "edges in scope, with reference counts:");
	for (source, edges) in group_in_order(&result.edges, |edge| edge.source.as_str()) {
		let targets = edges
			.iter()
			.map(|edge| {
				format!(
					"{} {} [{}]",
					relative_identity(&edge.target, &result.prefix),
					edge.count,
					edge.kinds.join(",")
				)
			})
			.collect::<Vec<_>>()
			.join(", ");
		let _ = writeln!(
			out,
			"  {} -> {targets}",
			relative_identity(source, &result.prefix)
		);
	}
}

fn format_identity_ports(out: &mut String, label: &str, ports: &[IdentityGraphPort]) {
	if ports.is_empty() {
		return;
	}
	let _ = writeln!(out, "{label}, grouped by parent:");
	for (parent, ports) in group_in_order(ports, |port| split_identity_parent(&port.identity).0) {
		let kinds = ports
			.iter()
			.flat_map(|port| port.kinds.iter().map(String::as_str))
			.collect::<BTreeSet<_>>()
			.into_iter()
			.collect::<Vec<_>>()
			.join(",");
		let names = ports
			.iter()
			.map(|port| format!("{} {}", split_identity_parent(&port.identity).1, port.count))
			.collect::<Vec<_>>()
			.join(", ");
		let parent = if parent.is_empty() { "<root>" } else { parent };
		let _ = writeln!(out, "  {parent} [{kinds}]: {names}");
	}
}

fn format_metrics_coupling(out: &mut String, result: &MetricsCouplingResult) {
	let _ = writeln!(out, "from: {}", result.from);
	let _ = writeln!(out, "to: {}", result.to);
	let _ = writeln!(out, "snapshot: {}", result.snapshot);
	if let Some(git) = &result.git {
		let _ = writeln!(
			out,
			"git: branch {} commit {} dirty {}",
			git.branch, git.commit, git.dirty
		);
	}
	if !result.relation.is_empty() {
		let _ = writeln!(out, "relation: {}", result.relation.join(", "));
	}
	let export = match (result.export_requested, result.export_recorded) {
		(false, _) => "not requested",
		(true, true) => "recorded",
		(true, false) => "telemetry disabled",
	};
	let _ = writeln!(out, "otel export: {export}");
	let _ = writeln!(
		out,
		"coupling: references {} connections {} source_symbols {} target_symbols {}",
		result.references, result.connections, result.source_symbols, result.target_symbols
	);
	let _ = writeln!(
		out,
		"coverage: resolved source references {}/{}",
		result.coverage.resolved_source_references, result.coverage.source_references
	);
	if result.same_symbol_references > 0 {
		let _ = writeln!(
			out,
			"same-symbol references excluded: {}",
			result.same_symbol_references
		);
	}
	format_unlinked(out, &result.unlinked);
	if !result.by_target.is_empty() {
		let _ = writeln!(out, "public boundary usage by target:");
		for target in &result.by_target {
			let _ = writeln!(out, "- {} x{}", target.moniker, target.references);
		}
	}
	if !result.by_kind.is_empty() {
		let _ = writeln!(out, "usage by relation kind:");
	}
	for kind in &result.by_kind {
		let _ = writeln!(out, "- {} x{}", kind.name, kind.count);
	}
}

fn format_symbol_graph(out: &mut String, result: &SymbolGraphResult) {
	match &result.focus {
		SymbolGraphFocus::Symbol { symbol } => {
			let _ = writeln!(
				out,
				"focus: {} {} ({})",
				symbol.kind, symbol.name, symbol.file
			);
		}
		SymbolGraphFocus::File { path } => {
			let _ = writeln!(out, "focus: file {path}");
		}
	}
	let _ = writeln!(
		out,
		"members: {}/{} internal edges: {}/{} matching ({} total)",
		result.coverage.members.returned,
		result.coverage.members.total,
		result.coverage.internal_edges.returned,
		result.coverage.internal_edges.matching,
		result.coverage.internal_edges.total
	);
	format_unlinked(out, &result.unlinked);
	if result.direction == UsageDirection::Outgoing {
		let _ = writeln!(
			out,
			"callers: omitted (direction=outgoing; {} exist)",
			result.coverage.callers.total
		);
	} else {
		let _ = writeln!(
			out,
			"callers: {}/{} matching ({} total)",
			result.coverage.callers.returned,
			result.coverage.callers.matching,
			result.coverage.callers.total
		);
		for caller in &result.callers {
			let _ = writeln!(
				out,
				"< {} {} ({}) x{} [{}]",
				caller.symbol.kind,
				caller.symbol.name,
				caller.symbol.file,
				caller.count,
				caller.kinds.join(",")
			);
		}
	}
	if result.direction == UsageDirection::Incoming {
		let _ = writeln!(
			out,
			"callees: omitted (direction=incoming; {} exist)",
			result.coverage.callees.total
		);
	} else {
		let _ = writeln!(
			out,
			"callees: {}/{} matching ({} total)",
			result.coverage.callees.returned,
			result.coverage.callees.matching,
			result.coverage.callees.total
		);
		for callee in &result.callees {
			let _ = writeln!(
				out,
				"> {} {} ({}) x{} [{}]",
				callee.symbol.kind,
				callee.symbol.name,
				callee.symbol.file,
				callee.count,
				callee.kinds.join(",")
			);
		}
	}
}

fn format_graph_path(out: &mut String, result: &GraphPathResult) {
	let _ = writeln!(
		out,
		"expectation: {} verdict: {}",
		result.expectation.as_str(),
		result.verdict.as_str()
	);
	let _ = writeln!(
		out,
		"from: {} {} ({})",
		result.from.kind, result.from.name, result.from.file
	);
	let _ = writeln!(
		out,
		"to: {} {} ({})",
		result.to.kind, result.to.name, result.to.file
	);
	let _ = writeln!(
		out,
		"endpoint_scope: owner-and-descendants from={} to={}",
		result.from_endpoint_symbols, result.to_endpoint_symbols
	);
	let truth = |value: Option<bool>| match value {
		Some(true) => "true",
		Some(false) => "false",
		None => "unknown",
	};
	let _ = writeln!(
		out,
		"reachable: {} no_path: {} path_length: {}",
		truth(result.reachable),
		truth(result.no_path),
		result.path.len()
	);
	let _ = writeln!(
		out,
		"coverage: {}% ({}/{}) resolved={} external={} candidate={} dynamic={} manifest_blocked={} unresolved={}",
		result.coverage.percent,
		result.coverage.decided,
		result.coverage.total,
		result.coverage.resolved,
		result.coverage.external,
		result.coverage.candidate,
		result.coverage.dynamic,
		result.coverage.manifest_blocked,
		result.coverage.unresolved
	);
	let _ = writeln!(
		out,
		"search: depth={}/{} symbols={}/{} references={}/{} resolved_edges={} depth_limit_reached={} symbol_limit_reached={} edge_limit_reached={}",
		result.search.depth_reached,
		result.search.max_depth,
		result.search.explored_symbols,
		result.search.max_symbols,
		result.search.admitted_references,
		result.search.max_edges,
		result.search.explored_edges,
		result.search.depth_limit_reached,
		result.search.symbol_limit_reached,
		result.search.edge_limit_reached
	);
	if !result.reasons.is_empty() {
		let _ = writeln!(out, "reasons: {}", result.reasons.join(", "));
	}
	for (index, step) in result.path.iter().enumerate() {
		let location = step.line_range.map_or_else(
			|| step.file.clone(),
			|(start, end)| {
				if start == end {
					format!("{}:L{start}", step.file)
				} else {
					format!("{}:L{start}-L{end}", step.file)
				}
			},
		);
		let _ = writeln!(
			out,
			"{}. {} -> {} [{}] {}",
			index + 1,
			step.source.uri,
			step.target.uri,
			step.relation,
			location
		);
	}
}

fn format_graph_cycles(out: &mut String, result: &GraphCyclesResult) {
	let unit = match result.scope {
		GraphCycleScope::Module => "files",
		GraphCycleScope::Symbol => "symbols",
	};
	if !result.path.is_empty() {
		let _ = writeln!(out, "path: {}", result.path.join(", "));
	}
	let _ = writeln!(
		out,
		"cycles: {}/{} among {} {unit} and {} links [{}]",
		result.cycles.len(),
		result.total,
		result.nodes,
		result.edges,
		result.relation.join(",")
	);
	let _ = writeln!(
		out,
		"coverage: {}% ({}/{} references decided)",
		result.coverage.percent, result.coverage.decided, result.coverage.total
	);
	if !result.cycles.is_empty() {
		let _ = writeln!(out, "one shortest cycle per group:");
	}
	for (index, cycle) in result.cycles.iter().enumerate() {
		let node = |step: &GraphPathStep| match result.scope {
			GraphCycleScope::Module => step.file.clone(),
			GraphCycleScope::Symbol => format!("{} {}", step.source.name, step.file),
		};
		let mut chain = cycle
			.steps
			.iter()
			.map(|step| {
				let line = step
					.line_range
					.map(|(start, _)| format!(":{start}"))
					.unwrap_or_default();
				format!("{}{line}", node(step))
			})
			.collect::<Vec<_>>();
		if cycle.group_size == 1 {
			let _ = writeln!(out, "{}. to itself: {}", index + 1, chain.join(" -> "));
			continue;
		}
		chain.extend(cycle.steps.first().map(node));
		let _ = writeln!(
			out,
			"{}. group of {} {unit}: {}",
			index + 1,
			cycle.group_size,
			chain.join(" -> ")
		);
	}
}

fn format_graph_corridor(out: &mut String, result: &GraphCorridorResult) {
	let connected = match result.connected {
		Some(true) => "true",
		Some(false) => "false",
		None => "unknown",
	};
	let _ = writeln!(
		out,
		"connected: {connected} result_complete: {} search_complete: {} members: {}/{} edges: {}/{}",
		result.result_complete,
		result.search_complete,
		result.members.len(),
		result.member_count,
		result.edges.len(),
		result.edge_count
	);
	let _ = writeln!(out, "from: {}", result.from.uri);
	let _ = writeln!(out, "to: {}", result.to.uri);
	let _ = writeln!(
		out,
		"endpoint_scope: owner-and-descendants from={} to={}",
		result.from_endpoint_symbols, result.to_endpoint_symbols
	);
	let _ = writeln!(
		out,
		"coverage: {}% ({}/{}) resolved={} external={} candidate={} dynamic={} manifest_blocked={} unresolved={}",
		result.coverage.percent,
		result.coverage.decided,
		result.coverage.total,
		result.coverage.resolved,
		result.coverage.external,
		result.coverage.candidate,
		result.coverage.dynamic,
		result.coverage.manifest_blocked,
		result.coverage.unresolved
	);
	let _ = writeln!(
		out,
		"search: forward_depth={}/{} reverse_depth={}/{} symbols={}/{} references={}/{} resolved_edges={} depth_limit_reached={} symbol_limit_reached={} edge_limit_reached={}",
		result.search.forward_depth_reached,
		result.search.max_depth,
		result.search.reverse_depth_reached,
		result.search.max_depth,
		result.search.explored_symbols,
		result.search.max_symbols,
		result.search.admitted_references,
		result.search.max_edges,
		result.search.explored_edges,
		result.search.depth_limit_reached,
		result.search.symbol_limit_reached,
		result.search.edge_limit_reached
	);
	if !result.reasons.is_empty() {
		let _ = writeln!(out, "reasons: {}", result.reasons.join(", "));
	}
	for member in &result.members {
		let _ = writeln!(out, "- {} {} ({})", member.kind, member.name, member.file);
	}
	for edge in &result.edges {
		let _ = writeln!(
			out,
			"> {} -> {} x{} [{}] representative={}",
			edge.source.uri,
			edge.target.uri,
			edge.count,
			edge.relations.join(","),
			edge.representative_reference
		);
	}
}

fn format_change_review(out: &mut String, result: &ChangeReviewResult) {
	let _ = writeln!(out, "scope: {}", result.scope);
	let _ = writeln!(
		out,
		"files: {} ({} analyzable) symbols: {} refs: {} ({} retargeted) residual: {}",
		result.summary.files,
		result.summary.analyzable_files,
		result.summary.symbol_changes,
		result.summary.ref_changes,
		result.summary.retargeted_refs,
		result.summary.residual_files
	);
	if result.summary.files == 0 {
		let _ = writeln!(out, "result: no symbolic changes in {}", result.scope);
	}
	for file in &result.files {
		let path = match (&file.old_path, &file.new_path) {
			(Some(old), Some(new)) if old != new => format!("{old} -> {new}"),
			(_, Some(new)) => new.clone(),
			(Some(old), None) => old.clone(),
			(None, None) => "<unknown>".to_string(),
		};
		let _ = writeln!(
			out,
			"- {path} {}{}{}",
			file.disposition,
			if file.analyzable {
				""
			} else {
				" (not analyzable)"
			},
			if file.coverage_explained {
				""
			} else {
				" [residual]"
			}
		);
	}
	for change in &result.symbol_changes {
		let side = change.new.as_ref().or(change.old.as_ref());
		let Some(side) = side else { continue };
		let _ = writeln!(
			out,
			"  {} {} {} [{}]",
			change.kind, side.kind, side.name, change.confidence
		);
	}
	for diagnostic in &result.diagnostics {
		let _ = writeln!(out, "diagnostic: {diagnostic}");
	}
}

fn format_diff_impact(out: &mut String, result: &DiffImpactResult) {
	let _ = writeln!(out, "scope: {}", result.scope);
	let _ = writeln!(
		out,
		"files: {} ({} analyzable) symbols: {} refs: {} ({} retargeted) residual: {}",
		result.summary.files,
		result.summary.analyzable_files,
		result.summary.symbol_changes,
		result.summary.ref_changes,
		result.summary.retargeted_refs,
		result.summary.residual_files
	);
	for file in &result.files {
		let path = match (&file.old_path, &file.new_path) {
			(Some(old), Some(new)) if old != new => format!("{old} -> {new}"),
			(_, Some(new)) => new.clone(),
			(Some(old), None) => old.clone(),
			(None, None) => "<unknown>".to_string(),
		};
		let _ = writeln!(
			out,
			"- {path} {}{}{}",
			file.disposition,
			if file.analyzable {
				""
			} else {
				" (not analyzable)"
			},
			if file.coverage_explained {
				""
			} else {
				" [residual]"
			}
		);
	}
	for change in &result.symbol_changes {
		let side = change.new.as_ref().or(change.old.as_ref());
		let Some(side) = side else { continue };
		let _ = writeln!(
			out,
			"  {} {} {} [{}]",
			change.kind, side.kind, side.compact_identity, change.confidence
		);
	}
	for diagnostic in &result.diagnostics {
		let _ = writeln!(out, "diagnostic: {diagnostic}");
	}
}

fn format_rules_check(out: &mut String, result: &RulesCheckResult) {
	let _ = writeln!(out, "verdict: {}", result.verdict.as_str());
	let _ = writeln!(out, "exit: {}", result.exit);
	let _ = writeln!(
		out,
		"violations: {} errors: {} elapsed_ms: {}",
		result.summary.total_violations, result.summary.total_errors, result.summary.elapsed_ms
	);
	for violation in &result.violations {
		let _ = writeln!(
			out,
			"- {} {}:{}-{} [{}] {}",
			violation.root,
			violation.path,
			violation.lines.0,
			violation.lines.1,
			violation.rule_id,
			violation.message
		);
	}
	if !result.rule_reports.is_empty() {
		let _ = writeln!(out, "rule_reports: {}", result.rule_reports.len());
		for report in result.rule_reports.iter().filter(|report| {
			report.verdict.is_some() || report.coverage.is_some() || report.path_analysis.is_some()
		}) {
			let _ = writeln!(
				out,
				"  - {} verdict={} evaluated={} violations={}",
				report.rule_id,
				report.verdict.as_deref().unwrap_or("not_applicable"),
				report.evaluated,
				report.violations
			);
			if let Some(coverage) = &report.coverage {
				let _ = writeln!(
					out,
					"    coverage={}%, minimum={}%",
					coverage.percent, coverage.min_percent
				);
			}
			if let Some(path) = &report.path_analysis {
				let _ = writeln!(
					out,
					"    path expect={} pairs={} explored_symbols={} explored_edges={} witness_steps={}",
					path.expectation,
					path.evaluated_pairs,
					path.explored_symbols,
					path.explored_edges,
					path.witness.len()
				);
			}
		}
	}
}

#[derive(Default)]
struct FieldBag {
	values: Vec<(String, FieldValue)>,
	positional: Vec<String>,
	projection: Vec<String>,
	consistency: Consistency,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct FieldValue {
	text: String,
}

impl FieldValue {
	fn scalar(&self, key: &str) -> String {
		if key == "source"
			&& let Ok(source) = serde_json::from_str::<String>(&self.text)
		{
			return source;
		}
		scalar_value(&self.text)
	}
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct QueryToken {
	text: String,
}

impl QueryToken {
	fn named_parts(&self) -> Option<(&str, &str)> {
		if self.text.starts_with('"') {
			return None;
		}
		self.text.split_once(':')
	}
}

impl FieldBag {
	fn bool(&self, key: &str) -> Result<Option<bool>, QueryParseError> {
		self.one(key)
			.map(|value| match value.as_str() {
				"true" => Ok(true),
				"false" => Ok(false),
				_ => Err(QueryParseError::InvalidValue {
					key: key.to_string(),
					value,
				}),
			})
			.transpose()
	}

	fn page(&self) -> Result<Page, QueryParseError> {
		let limit = self.usize("limit")?.unwrap_or(80);
		let cursor = self
			.one("cursor")
			.map(|value| parse_cursor(&value))
			.transpose()?;
		Ok(Page { cursor, limit })
	}

	fn usize(&self, key: &str) -> Result<Option<usize>, QueryParseError> {
		self.one(key)
			.map(|value| {
				value
					.parse::<usize>()
					.map_err(|_| QueryParseError::InvalidValue {
						key: key.to_string(),
						value,
					})
			})
			.transpose()
	}

	fn one(&self, key: &str) -> Option<String> {
		self.values
			.iter()
			.find(|(candidate, _)| candidate == key)
			.map(|(_, value)| value.scalar(key))
	}

	fn many(&self, key: &str) -> Vec<String> {
		self.values
			.iter()
			.filter(|(candidate, _)| candidate == key)
			.flat_map(|(_, value)| list_values(key, &value.text))
			.collect()
	}
}

fn collect_tokens(
	tokens: &[QueryToken],
	fields: &mut FieldBag,
	positional: &mut Vec<String>,
) -> Result<(), QueryParseError> {
	for token in tokens {
		if let Some((key, value)) = token.named_parts() {
			fields.values.push((
				key.to_string(),
				FieldValue {
					text: value.to_string(),
				},
			));
		} else {
			positional.push(scalar_value(token.text.trim_end_matches(',')));
		}
	}
	Ok(())
}

fn parse_cursor(value: &str) -> Result<QueryCursor, QueryParseError> {
	let Some((generation, offset)) = value.split_once(':') else {
		return Err(QueryParseError::InvalidValue {
			key: "cursor".to_string(),
			value: value.to_string(),
		});
	};
	let generation = generation
		.parse::<u64>()
		.map_err(|_| QueryParseError::InvalidValue {
			key: "cursor".to_string(),
			value: value.to_string(),
		})?;
	let offset = offset
		.parse::<usize>()
		.map_err(|_| QueryParseError::InvalidValue {
			key: "cursor".to_string(),
			value: value.to_string(),
		})?;
	Ok(QueryCursor::new(
		offset,
		Some(WorkspaceGeneration(generation)),
	))
}

fn tokenize(input: &str) -> Result<Vec<QueryToken>, QueryParseError> {
	let mut tokens = Vec::new();
	let mut current = String::new();
	let mut chars = input.chars().peekable();
	let mut quoted = false;
	let mut bracket_depth = 0usize;
	while let Some(ch) = chars.next() {
		match ch {
			'"' => {
				quoted = !quoted;
				current.push(ch);
			}
			'\\' if quoted => {
				if let Some(next) = chars.next() {
					current.push(ch);
					current.push(next);
				}
			}
			'[' if !quoted => {
				bracket_depth += 1;
				current.push(ch);
			}
			']' if !quoted => {
				bracket_depth = bracket_depth.saturating_sub(1);
				current.push(ch);
			}
			ch if ch.is_whitespace() && !quoted && bracket_depth == 0 => {
				if !current.is_empty() {
					tokens.push(QueryToken {
						text: std::mem::take(&mut current),
					});
				}
			}
			ch => current.push(ch),
		}
	}
	if quoted {
		return Err(QueryParseError::InvalidToken(input.to_string()));
	}
	if !current.is_empty() {
		tokens.push(QueryToken { text: current });
	}
	Ok(tokens)
}

fn scalar_value(value: &str) -> String {
	let value = value.trim();
	let unquoted = value
		.strip_prefix('"')
		.and_then(|inner| inner.strip_suffix('"'))
		.unwrap_or(value);
	unescape_quoted(unquoted)
}

fn list_values(key: &str, value: &str) -> Vec<String> {
	if !MULTI_VALUE_FIELDS.contains(&key) {
		return vec![scalar_value(value)];
	}
	if let Some(contents) = value
		.trim()
		.strip_prefix('[')
		.and_then(|inner| inner.strip_suffix(']'))
	{
		return split_structured_csv(contents);
	}
	let normalized = scalar_value(value);
	let (contents, structured) = normalized
		.strip_prefix('[')
		.and_then(|inner| inner.strip_suffix(']'))
		.map_or((normalized.as_str(), false), |inner| (inner, true));
	if structured {
		split_structured_csv(contents)
	} else {
		split_csv(contents)
	}
}

fn split_structured_csv(value: &str) -> Vec<String> {
	let mut entries = Vec::new();
	let mut current = String::new();
	let mut quoted = false;
	let mut escaped = false;
	for ch in value.chars() {
		if escaped {
			current.push(ch);
			escaped = false;
			continue;
		}
		match ch {
			'\\' if quoted => escaped = true,
			'"' => quoted = !quoted,
			',' if !quoted => {
				let entry = current.trim();
				if !entry.is_empty() {
					entries.push(entry.to_string());
				}
				current.clear();
			}
			_ => current.push(ch),
		}
	}
	let entry = current.trim();
	if !entry.is_empty() {
		entries.push(entry.to_string());
	}
	entries
}

fn unescape_quoted(value: &str) -> String {
	let mut result = String::with_capacity(value.len());
	let mut chars = value.chars();
	while let Some(ch) = chars.next() {
		if ch == '\\'
			&& let Some(next) = chars.next()
		{
			result.push(next);
		} else {
			result.push(ch);
		}
	}
	result
}

pub fn split_csv(value: &str) -> Vec<String> {
	value
		.split(',')
		.map(str::trim)
		.filter(|entry| !entry.is_empty())
		.map(ToOwned::to_owned)
		.collect()
}

#[cfg(test)]
mod tests {
	use super::*;
	use serde::Serialize;

	fn serialized_fields(value: impl Serialize) -> Vec<String> {
		let mut fields = serde_json::to_value(value)
			.expect("serialize query DTO")
			.as_object()
			.expect("query DTO object")
			.keys()
			.cloned()
			.collect::<Vec<_>>();
		fields.sort();
		fields
	}

	fn dto_fields(verb: &str) -> Vec<String> {
		match verb {
			"query.describe" => serialized_fields(QueryDescribeQuery::default()),
			"workspace.status" => Vec::new(),
			"tree.children" => serialized_fields(TreeChildrenQuery::default()),
			"symbol.search" | "symbol.insights" => serialized_fields(SymbolSearchQuery::default()),
			"symbol.detail" => serialized_fields(SymbolDetailQuery {
				workspace: None,
				uri: String::new(),
				context_lines: 0,
			}),
			"syntax.tree" => serialized_fields(SyntaxTreeQuery {
				workspace: None,
				focus: String::new(),
				max_depth: 0,
				max_nodes: 0,
				named_only: true,
				include_text: false,
				max_text_chars: 0,
			}),
			"syntax.parse" => serialized_fields(SyntaxParseQuery {
				language: String::new(),
				source: String::new(),
				uri: None,
				max_depth: 0,
				max_nodes: 0,
				named_only: true,
				include_text: false,
				max_text_chars: 0,
			}),
			"symbol.usages" => serialized_fields(SymbolUsagesQuery {
				workspace: None,
				uri: String::new(),
				direction: UsageDirection::Incoming,
				path: Vec::new(),
				lang: Vec::new(),
				include_descendants: false,
				projection: Vec::new(),
			}),
			"view.read" => serialized_fields(ViewReadQuery {
				uri: String::new(),
				scheme: None,
				context_lines: 0,
				include_code: false,
			}),
			"rules.list" => serialized_fields(RulesListQuery::default()),
			"rules.check" => serialized_fields(RulesCheckQuery::default()),
			"rules.presets" => Vec::new(),
			"rules.applicable" => serialized_fields(RulesApplicableQuery::default()),
			"change.review" => serialized_fields(ChangeReviewQuery::default()),
			"change.context" => serialized_fields(ChangeContextQuery::default()),
			"symbol.graph" => serialized_fields(SymbolGraphQuery::default()),
			"graph.path" => serialized_fields(GraphPathQuery::default()),
			"graph.cycles" => serialized_fields(GraphCyclesQuery::default()),
			"graph.corridor" => serialized_fields(GraphCorridorQuery::default()),
			"graph.snapshot" => serialized_fields(GraphSnapshotQuery::default()),
			"identity.children" => serialized_fields(IdentityChildrenQuery::default()),
			"identity.graph" => serialized_fields(IdentityGraphQuery::default()),
			"metrics.coupling" => serialized_fields(MetricsCouplingQuery::default()),
			"resolution.audit" => serialized_fields(ResolutionAuditQuery::default()),
			"notes" => serialized_fields(NotesQuery {
				action: NotesAction::List,
				id: None,
				moniker: None,
				kind: None,
				status: None,
				title: None,
				body: None,
				created_by: None,
				orphan: None,
				include_done: false,
			}),
			other => panic!("missing DTO field fixture for {other}"),
		}
	}

	#[test]
	fn capability_registry_fields_exist_on_query_dtos() {
		for spec in query_capability_specs() {
			let dto = dto_fields(spec.name);
			for field in spec.fields {
				assert!(
					dto.iter().any(|candidate| candidate == field)
						|| (spec.name == "graph.corridor"
							&& ["path", "lang", "kind", "shape", "srcset"].contains(field)
							&& dto.iter().any(|candidate| candidate == "scope")),
					"{} field `{field}` missing from DTO fields {dto:?}",
					spec.name
				);
			}
			assert!(
				spec.fields
					.iter()
					.all(|field| !ALWAYS_REQUEST_FIELDS.contains(field)
						&& !PAGINATION_FIELDS.contains(field)),
				"{} repeats a common request field",
				spec.name
			);
		}
	}

	#[test]
	fn describes_live_query_contract() {
		let request = parse_query("query.describe symbol.usages").expect("query describe");
		assert!(matches!(
			request.query,
			Query::QueryDescribe(QueryDescribeQuery { verb: Some(ref verb) })
				if verb == "symbol.usages"
		));
		let result = describe_query_capabilities(Some("symbol.usages")).expect("capability");
		let capability = result.capabilities.first().expect("described query");
		assert!(capability.read_only);
		assert_eq!(capability.mcp_tool, "code_moniker_usages");
		assert!(capability.projection);
		assert!(capability.paginated);
		assert!(
			capability
				.fields
				.iter()
				.any(|field| field.name == "uri" && field.required)
		);
		assert!(capability.projection_fields.contains(&"actor".to_string()));
		assert_eq!(
			CapabilitySet::default().query_mcp_tools["symbol.usages"],
			"code_moniker_usages"
		);

		for capability in describe_query_capabilities(None)
			.expect("all capabilities")
			.capabilities
		{
			for field in capability.fields {
				if field.value_type == "unsigned_integer" {
					assert!(
						field.allowed != "any",
						"{}.{} has no explicit accepted range",
						capability.name,
						field.name,
					);
				}
			}
		}

		let corridor =
			describe_query_capabilities(Some("graph.corridor")).expect("corridor capability");
		let response = QueryResponse {
			generation: None,
			result: QueryResult::QueryDescribe(corridor),
			next_cursor: None,
		};
		let formatted = format_query_response(&response);
		assert!(
			formatted.contains("\n- max_depth: integer 0..64, default 12\n"),
			"{formatted}"
		);
		assert!(
			formatted.contains("\n- max_symbols: integer 1..100000, default 256\n"),
			"{formatted}"
		);
		assert!(
			formatted
				.contains("\n- relation*+: string 1..16 non-blank values; each <=64 characters\n"),
			"{formatted}"
		);
		let inventory = format_query_response(&QueryResponse {
			generation: None,
			result: QueryResult::QueryDescribe(
				describe_query_capabilities(None).expect("all capabilities"),
			),
			next_cursor: None,
		});
		for spec in query_capability_specs() {
			assert!(
				inventory.contains(&format!("\n- {}", spec.name)),
				"{inventory}"
			);
		}
		assert!(
			inventory.contains("\n- symbol.usages workspace uri* direction path+ lang+ "),
			"{inventory}"
		);
		assert!(inventory.contains("\n- notes (writes) "), "{inventory}");
		assert!(inventory.len() < 4_000, "{} bytes", inventory.len());

		for (verb, expected_default) in [("symbol.graph", "40"), ("identity.children", "80")] {
			let capability = describe_query_capabilities(Some(verb))
				.expect("bounded result capability")
				.capabilities
				.pop()
				.expect("bounded result descriptor");
			let limit = capability
				.fields
				.iter()
				.find(|field| field.name == "limit")
				.expect("explicit bounded result limit");
			assert_eq!(limit.default, expected_default);
			assert_eq!(limit.allowed, "1..500");
			assert!(!capability.paginated);
		}
	}

	#[test]
	fn empty_results_state_their_scope_in_plain_language() {
		let notes = format_query_response(&QueryResponse {
			generation: None,
			result: QueryResult::Notes(NotesResult {
				action: "list".to_string(),
				total: 0,
				rows: Vec::new(),
				deleted: None,
			}),
			next_cursor: None,
		});
		assert!(
			notes.contains("no notes match this workspace and the selected filters"),
			"{notes}"
		);

		let review = format_query_response(&QueryResponse {
			generation: None,
			result: QueryResult::ChangeReview(Box::new(ChangeReviewResult {
				scope: "HEAD..worktree".to_string(),
				summary: ChangeReviewSummary::default(),
				files: Vec::new(),
				symbol_changes: Vec::new(),
				ref_changes: Vec::new(),
				diagnostics: Vec::new(),
			})),
			next_cursor: None,
		});
		assert!(
			review.contains("no symbolic changes in HEAD..worktree"),
			"{review}"
		);
	}

	#[test]
	fn parses_bounded_syntax_tree_contract() {
		let request = parse_query(
			"syntax.tree focus:\"src/service.ts\" max_depth:4 max_nodes:120 named_only:false include_text:true max_text_chars:40",
		)
		.expect("syntax tree query");
		assert_eq!(
			request.query,
			Query::SyntaxTree(SyntaxTreeQuery {
				workspace: None,
				focus: "src/service.ts".to_string(),
				max_depth: 4,
				max_nodes: 120,
				named_only: false,
				include_text: true,
				max_text_chars: 40,
			})
		);
	}

	#[test]
	fn parses_stateless_syntax_contract() {
		let request = parse_query(
			"syntax.parse language:\"rs\" source:\"fn main() {}\" uri:\"snippet.rs\" max_depth:4 max_nodes:120",
		)
		.expect("stateless syntax query");
		assert_eq!(
			request.query,
			Query::SyntaxParse(SyntaxParseQuery {
				language: "rs".to_string(),
				source: "fn main() {}".to_string(),
				uri: Some("snippet.rs".to_string()),
				max_depth: 4,
				max_nodes: 120,
				named_only: true,
				include_text: false,
				max_text_chars: SYNTAX_TREE_DEFAULT_MAX_TEXT_CHARS,
			})
		);
		assert!(!request.query.requires_workspace_snapshot());

		let request = parse_query(
			"syntax.parse language:\"sql\" source:\"SELECT 1\" max_depth:1000 max_nodes:20000",
		)
		.expect("client-selected syntax limits");
		let Query::SyntaxParse(query) = request.query else {
			panic!("expected syntax.parse query");
		};
		assert_eq!(query.max_depth, 1_000);
		assert_eq!(query.max_nodes, 20_000);
	}

	#[test]
	fn syntax_parse_decodes_json_source_without_changing_other_escapes() {
		let source = "fn main() {\n\tlet value = \"a\\\\b\";\n}";
		let encoded = serde_json::to_string(source).expect("encode source");
		let request = parse_query(&format!(
			r#"syntax.parse language:rs source:{encoded} uri:"legacy\name.rs""#
		))
		.expect("stateless syntax query");
		let Query::SyntaxParse(query) = request.query else {
			panic!("expected syntax.parse");
		};
		assert_eq!(query.source, source);
		assert_eq!(query.uri.as_deref(), Some("legacyname.rs"));
		assert!(matches!(
			parse_query(r#"syntax.parse language:rs source:"a\n" source:an"#),
			Err(QueryParseError::InvalidValue { key, .. }) if key == "source"
		));
	}

	#[test]
	fn quoted_positional_moniker_agrees_with_the_named_form() {
		let uri = "code+moniker://workspace/lang:ts/module:billing/class:Invoice";
		let positional =
			parse_query(&format!(r#"symbol.detail "{uri}""#)).expect("positional moniker");
		let named = parse_query(&format!(r#"symbol.detail uri:"{uri}""#)).expect("named moniker");
		assert_eq!(positional.query, named.query);
	}

	#[test]
	fn parses_symbol_graph_relational_filters() {
		let request = parse_query(
			"symbol.graph focus:\"src/lib.rs\" direction:incoming relation:[calls,uses_type] min_count:2 include_internal:false",
		)
		.expect("symbol graph filters");
		let Query::SymbolGraph(query) = request.query else {
			panic!("expected symbol graph query");
		};
		assert_eq!(query.direction, UsageDirection::Incoming);
		assert_eq!(query.relation, vec!["calls", "uses_type"]);
		assert_eq!(query.min_count, 2);
		assert!(!query.include_internal);
	}

	#[test]
	fn parses_bounded_graph_path_contract() {
		let request = parse_query(
			"graph.path from:\"code+moniker://./fn:callback()\" to:\"code+moniker://./fn:repository()\" expect:no_path relation:[calls,method_call] max_depth:6 max_symbols:200 max_edges:500 min_coverage:95",
		)
		.expect("graph path contract");
		let Query::GraphPath(query) = request.query else {
			panic!("expected graph path query");
		};
		assert_eq!(query.from, "code+moniker://./fn:callback()");
		assert_eq!(query.to, "code+moniker://./fn:repository()");
		assert_eq!(query.expect, GraphPathExpectation::NoPath);
		assert_eq!(query.relation, vec!["calls", "method_call"]);
		assert_eq!(query.max_depth, 6);
		assert_eq!(query.max_symbols, 200);
		assert_eq!(query.max_edges, 500);
		assert_eq!(query.min_coverage, 95);
	}

	#[test]
	fn rejects_unbounded_graph_path_limits() {
		assert!(matches!(
			parse_query(
				"graph.path from:\"symbol:0:0\" to:\"symbol:0:1\" max_depth:65"
			),
			Err(QueryParseError::InvalidValue { ref key, .. }) if key == "max_depth"
		));
		assert!(matches!(
			parse_query(
				"graph.path from:\"symbol:0:0\" to:\"symbol:0:1\" min_coverage:101"
			),
			Err(QueryParseError::InvalidValue { ref key, .. }) if key == "min_coverage"
		));
		assert!(matches!(
			parse_query(
				"graph.path from:\"symbol:0:0\" to:\"symbol:0:1\" max_symbols:0"
			),
			Err(QueryParseError::InvalidValue { ref key, .. }) if key == "max_symbols"
		));
	}

	#[test]
	fn graph_corridor_rejects_pagination_fields() {
		for field in ["limit:1", "cursor:7:40"] {
			let error = parse_query(&format!(
				"graph.corridor from:\"symbol:0:0\" to:\"symbol:0:1\" relation:calls shape:callable {field}"
			))
			.expect_err("corridor pagination must be rejected");
			assert!(matches!(error, QueryParseError::UnknownField { .. }));
		}
		let capability = describe_query_capabilities(Some("graph.corridor"))
			.expect("corridor capability")
			.capabilities
			.pop()
			.expect("corridor descriptor");
		assert!(!capability.paginated);
		assert!(
			capability
				.fields
				.iter()
				.all(|field| field.name != "limit" && field.name != "cursor")
		);
	}

	#[test]
	fn graph_corridor_direct_request_rejects_non_default_page_limit() {
		let mut request = QueryRequest::new(Query::GraphCorridor(GraphCorridorQuery {
			from: "symbol:0:0".to_string(),
			to: "symbol:0:1".to_string(),
			scope: GraphSymbolScope {
				shape: vec!["appelé".repeat(42)],
				..GraphSymbolScope::default()
			},
			relation: vec!["appels".repeat(10)],
			..GraphCorridorQuery::default()
		}));
		assert!(
			request.validate().is_ok(),
			"Unicode bounds count characters"
		);
		request.page.limit = 1;
		assert_eq!(
			request.validate().expect_err("page limit").code,
			"graph_corridor_not_paginated"
		);
	}

	#[test]
	fn preserves_commas_in_quoted_symbol_uri() {
		let uri = "code+moniker://./lang:ts/dir:src/module:Session/class:Session/method:launchRequest(response:DebugProtocol.LaunchResponse,args:LaunchRequestArguments)";
		let request = parse_query(&format!(
			"symbol.usages uri:\"{uri}\" direction:outgoing limit:5"
		))
		.expect("quoted symbol URI");
		let Query::SymbolUsages(query) = request.query else {
			panic!("expected symbol usages query");
		};
		assert_eq!(query.uri, uri);
	}

	#[test]
	fn quoted_multi_value_fields_are_normalized_as_natural_lists() {
		for fields in [
			"path:src/generated,a.ts shape:callable,type",
			"path:\"src/generated,a.ts\" shape:\"callable,type\"",
			"path:[src/generated,a.ts] shape:[callable,type]",
			"path:[\"src/generated\",\"a.ts\"] shape:[\"callable\",\"type\"]",
		] {
			let request = parse_query(&format!("symbol.search {fields}"))
				.expect("natural multi-value field syntax");
			let Query::SymbolSearch(query) = request.query else {
				panic!("expected symbol search query");
			};
			assert_eq!(query.path, vec!["src/generated", "a.ts"]);
			assert_eq!(query.shape, vec!["callable", "type"]);
		}
	}

	#[test]
	fn structured_lists_preserve_quoted_commas_and_accept_spaces() {
		let request = parse_query(
			r#"symbol.search path:["src/generated,a.ts", "tests/b.ts", "tests/with\"quote.ts", "tests/with\\slash.ts"] shape:["callable", "type"]"#,
		)
		.expect("structured multi-value fields");
		let Query::SymbolSearch(query) = request.query else {
			panic!("expected symbol search query");
		};
		assert_eq!(
			query.path,
			vec![
				"src/generated,a.ts",
				"tests/b.ts",
				"tests/with\"quote.ts",
				"tests/with\\slash.ts"
			]
		);
		assert_eq!(query.shape, vec!["callable", "type"]);
	}

	#[test]
	fn bounded_result_fields_accept_limit_and_max_items_as_aliases() {
		for field in ["limit:7", "max_items:7"] {
			let request = parse_query(&format!("symbol.graph focus:App {field}"))
				.expect("bounded symbol graph");
			let Query::SymbolGraph(query) = request.query else {
				panic!("expected symbol graph query");
			};
			assert_eq!(query.limit, 7);

			let request = parse_query(&format!("identity.children prefix:lang:rs {field}"))
				.expect("bounded identity children");
			let Query::IdentityChildren(query) = request.query else {
				panic!("expected identity children query");
			};
			assert_eq!(query.limit, 7);

			let request = parse_query(&format!("change.context focus:App {field}"))
				.expect("bounded change context");
			let Query::ChangeContext(query) = request.query else {
				panic!("expected change context query");
			};
			assert_eq!(query.max_items, 7);
		}
	}

	#[test]
	fn bounded_result_aliases_reject_conflicting_duplicates() {
		let error = parse_query("symbol.graph focus:App limit:5 max_items:20")
			.expect_err("conflicting aliases");
		assert!(matches!(
			error,
			QueryParseError::InvalidValue { ref key, .. } if key == "limit"
		));
		let request = parse_query("symbol.graph focus:App limit:20 max_items:20")
			.expect("identical aliases are one unambiguous scalar");
		let Query::SymbolGraph(query) = request.query else {
			panic!("expected symbol graph query");
		};
		assert_eq!(query.limit, 20);
	}

	#[test]
	fn scalar_fields_reject_conflicting_repetitions_but_accept_identical_values() {
		for expression in [
			"graph.path from:A from:B to:C relation:calls",
			"graph.corridor from:A to:B relation:calls shape:callable max_symbols:1 max_symbols:100000",
			"change.context focus:A max_items:1 max_items:100",
		] {
			assert!(matches!(
				parse_query(expression),
				Err(QueryParseError::InvalidValue { .. })
			));
		}
		let request = parse_query("change.context focus:A focus:A max_items:20 max_items:20")
			.expect("identical scalar repetitions are normalized");
		let Query::ChangeContext(query) = request.query else {
			panic!("expected change context query");
		};
		assert_eq!(query.focus, "A");
		assert_eq!(query.max_items, DEFAULT_CHANGE_CONTEXT_ITEMS);
	}

	#[test]
	fn positional_and_named_scalar_values_must_agree() {
		let request = parse_query("symbol.detail A uri:A")
			.expect("identical positional and named values are accepted");
		let Query::SymbolDetail(query) = request.query else {
			panic!("expected symbol detail query");
		};
		assert_eq!(query.uri, "A");

		let error = parse_query("symbol.detail A uri:B")
			.expect_err("conflicting positional and named values");
		assert!(matches!(
			error,
			QueryParseError::InvalidValue { ref key, .. } if key == "uri"
		));
	}

	#[test]
	fn bounded_result_limits_are_consistently_validated() {
		for expression in [
			"symbol.graph focus:App limit:0",
			"symbol.graph focus:App max_items:501",
			"identity.children prefix:lang:rs limit:0",
			"identity.children prefix:lang:rs max_items:501",
		] {
			assert!(matches!(
				parse_query(expression),
				Err(QueryParseError::InvalidValue { ref key, .. }) if key == "limit"
			));
		}
	}

	#[test]
	fn direct_bounded_result_requests_enforce_the_public_limit_contract() {
		for query in [
			Query::SymbolGraph(SymbolGraphQuery {
				focus: "App".to_string(),
				limit: 0,
				..Default::default()
			}),
			Query::IdentityChildren(IdentityChildrenQuery {
				prefix: String::new(),
				limit: MAX_BOUNDED_RESULT_ITEMS + 1,
				..Default::default()
			}),
		] {
			let error = QueryRequest::new(query)
				.validate()
				.expect_err("invalid direct result limit");
			assert_eq!(error.code, "invalid_result_limit");
			assert!(error.message.contains("1..=500"), "{error:?}");
		}
	}

	#[test]
	fn change_context_limit_is_consistent_for_dsl_direct_requests_and_describe() {
		for max_items in [0, MAX_CHANGE_CONTEXT_ITEMS + 1] {
			assert!(matches!(
				parse_query(&format!("change.context focus:App max_items:{max_items}")),
				Err(QueryParseError::InvalidValue { ref key, .. }) if key == "max_items"
			));
			let error = QueryRequest::new(Query::ChangeContext(ChangeContextQuery {
				focus: "App".to_string(),
				max_items,
				..Default::default()
			}))
			.validate()
			.expect_err("invalid direct change.context limit");
			assert_eq!(error.code, "invalid_result_limit");
		}
		let capability = describe_query_capabilities(Some("change.context"))
			.expect("change.context capability")
			.capabilities
			.pop()
			.expect("change.context descriptor");
		let field = capability
			.fields
			.iter()
			.find(|field| field.name == "max_items")
			.expect("max_items field");
		assert_eq!(field.default, DEFAULT_CHANGE_CONTEXT_ITEMS.to_string());
		assert_eq!(field.allowed, "1..100");
	}

	#[test]
	fn corridor_reports_absent_relation_and_scope_as_missing_required() {
		let missing_relation =
			parse_query("graph.corridor from:symbol:0:0 to:symbol:0:1 shape:callable")
				.expect_err("relation is required");
		assert!(matches!(
			missing_relation,
			QueryParseError::MissingRequired("relation")
		));

		let missing_scope =
			parse_query("graph.corridor from:symbol:0:0 to:symbol:0:1 relation:calls")
				.expect_err("semantic scope is required");
		assert!(matches!(
			missing_scope,
			QueryParseError::MissingSemanticScope
		));
		assert!(
			missing_scope
				.to_string()
				.contains("path, lang, kind, shape, or srcset")
		);
	}

	#[test]
	fn symbol_usages_can_roll_up_descendant_member_activity_explicitly() {
		let request = parse_query(
			"symbol.usages uri:\"symbol:1:2\" direction:incoming include_descendants:true",
		)
		.expect("owner rollup usage query");
		let Query::SymbolUsages(query) = request.query else {
			panic!("expected symbol usages query");
		};
		assert!(query.include_descendants);
		let capability = describe_query_capabilities(Some("symbol.usages"))
			.expect("symbol usages capability")
			.capabilities
			.pop()
			.expect("symbol usages descriptor");
		let field = capability
			.fields
			.iter()
			.find(|field| field.name == "include_descendants")
			.expect("descendant scope field");
		assert_eq!(field.value_type, "boolean");
		assert_eq!(field.default, "false");
	}

	#[test]
	fn unquoted_multi_value_fields_still_split_commas() {
		let request = parse_query("symbol.search path:src,tests shape:callable,type")
			.expect("unquoted multi-value fields");
		let Query::SymbolSearch(query) = request.query else {
			panic!("expected symbol search query");
		};
		assert_eq!(query.path, vec!["src", "tests"]);
		assert_eq!(query.shape, vec!["callable", "type"]);
	}

	#[test]
	fn identity_graph_accepts_path_scope_without_changing_identity_children() {
		let request = parse_query(
			"identity.graph prefix:\"lang:java/package:com/package:acme\" path:src/main/**,src/test/**",
		)
		.expect("path-scoped identity graph");
		let Query::IdentityGraph(query) = request.query else {
			panic!("expected identity graph query");
		};
		assert_eq!(query.path, vec!["src/main/**", "src/test/**"]);

		assert!(matches!(
			parse_query("identity.children path:src/main/**"),
			Err(QueryParseError::UnknownField { .. })
		));
	}

	#[test]
	fn identity_graph_declares_weight_filter_and_real_pagination() {
		let request = parse_query("identity.graph prefix:\"lang:rs/dir:src\" min_count:3 limit:2")
			.expect("filtered identity graph");
		let Query::IdentityGraph(query) = request.query else {
			panic!("expected identity graph query");
		};
		assert_eq!(query.min_count, 3);
		assert_eq!(request.page.limit, 2);
		assert!(
			query_capability_spec("identity.graph")
				.expect("identity graph capability")
				.paginated
		);
	}

	#[test]
	fn identity_graph_text_states_the_scope_once_and_groups_rows() {
		let node = |identity: &str, defs, has_children| IdentitySegmentDto {
			segment: String::new(),
			kind: String::new(),
			name: String::new(),
			identity: identity.to_string(),
			defs,
			has_children,
			symbol: None,
		};
		let edge = |source: &str, target: &str, count| IdentityGraphEdge {
			source: source.to_string(),
			target: target.to_string(),
			kinds: vec!["calls".to_string()],
			count,
		};
		let port = |identity: &str, kind: &str, count| IdentityGraphPort {
			identity: identity.to_string(),
			kinds: vec![kind.to_string()],
			count,
		};
		let mut out = String::new();
		format_identity_graph(
			&mut out,
			&IdentityGraphResult {
				prefix: "lang:ts/dir:src".to_string(),
				path: Vec::new(),
				min_count: 1,
				coverage: IdentityGraphCoverage {
					nodes_total: 2,
					nodes_emitted: 2,
					edges_total: 3,
					edges_matching: 2,
					edges_emitted: 2,
					..IdentityGraphCoverage::default()
				},
				nodes: vec![
					node("lang:ts/dir:src/dir:cli", 4, true),
					node("lang:ts/dir:src/module:`a/b`", 1, false),
				],
				edges: vec![
					edge("lang:ts/dir:src/dir:cli", "lang:ts/dir:src/dir:core", 2),
					edge("lang:ts/dir:src/dir:cli", "lang:ts/dir:src/module:`a/b`", 1),
				],
				ports_in: vec![
					port("lang:ts/dir:test/module:x", "reads", 3),
					port("lang:ts/dir:test/module:`y/z`", "calls", 5),
				],
				ports_out: Vec::new(),
				unlinked: UnlinkedRefsDto::default(),
			},
		);
		assert!(
			out.contains("edges 2/2 matching of 3 · ports_in 0/0"),
			"{out}"
		);
		assert!(
			out.contains("\n  dir:cli 4\n  module:`a/b` 1 leaf\n"),
			"{out}"
		);
		assert!(
			out.contains("\n  dir:cli -> dir:core 2 [calls], module:`a/b` 1 [calls]\n"),
			"{out}"
		);
		assert!(
			out.contains("\n  lang:ts/dir:test [calls,reads]: module:x 3, module:`y/z` 5\n"),
			"{out}"
		);
		assert_eq!(out.matches("lang:ts/dir:src").count(), 1, "{out}");
	}

	#[test]
	fn graph_cycles_defaults_to_files_and_rejects_invalid_values() {
		let request = parse_query("graph.cycles").expect("cycle query");
		assert_eq!(
			request.query,
			Query::GraphCycles(GraphCyclesQuery::default())
		);
		request.validate().expect("default cycle query");
		assert!(parse_query("graph.cycles scope:package").is_err());
		let request = parse_query("graph.cycles scope:symbol max_cycles:501").expect("query");
		assert_eq!(
			request.validate().expect_err("unbounded result").code,
			"invalid_result_limit"
		);
	}

	#[test]
	fn coupling_metrics_requires_explicit_scopes_and_accepts_relations() {
		let request = parse_query(
			"metrics.coupling from:\"lang:java/package:com/package:acme\" to:\"lang:java/package:com/package:storage\" relation:calls,imports_symbol snapshot:current export:true",
		)
		.expect("coupling metrics query");
		let Query::MetricsCoupling(query) = request.query else {
			panic!("expected coupling metrics query");
		};
		assert_eq!(query.from, "lang:java/package:com/package:acme");
		assert_eq!(query.to, "lang:java/package:com/package:storage");
		assert_eq!(query.relation, vec!["calls", "imports_symbol"]);
		assert_eq!(query.snapshot.as_deref(), Some("current"));
		assert!(query.export);
		let Query::MetricsCoupling(default_export) =
			parse_query("metrics.coupling from:\"lang:java\" to:\"lang:java/package:com\"")
				.expect("coupling metrics without export")
				.query
		else {
			panic!("expected coupling metrics query");
		};
		assert!(!default_export.export);
		assert!(matches!(
			parse_query("metrics.coupling from:\"lang:java\""),
			Err(QueryParseError::MissingRequired("to"))
		));
		assert!(
			!query_capability_spec("metrics.coupling")
				.expect("metrics capability")
				.paginated
		);
	}

	#[test]
	fn scalar_field_preserves_unquoted_regex_commas() {
		let request = parse_query("symbol.search name:^launch(Request){1,3}$").expect("name regex");
		let Query::SymbolSearch(query) = request.query else {
			panic!("expected symbol search query");
		};
		assert_eq!(query.name.as_deref(), Some("^launch(Request){1,3}$"));
	}

	#[test]
	fn parses_resolution_audit_positional_prefix() {
		let request = parse_query("resolution.audit java limit:7 cluster:resolution-abc")
			.expect("audit query");
		let Query::ResolutionAudit(query) = request.query else {
			panic!("expected resolution audit query");
		};
		assert_eq!(query.prefix, "java");
		assert_eq!(query.limit, 7);
		assert_eq!(query.cluster.as_deref(), Some("resolution-abc"));
	}

	#[test]
	fn resolution_audit_default_limit_matches_its_documented_contract() {
		let request = parse_query("resolution.audit python").expect("audit query");
		let Query::ResolutionAudit(query) = request.query else {
			panic!("expected resolution audit query");
		};
		assert_eq!(query.limit, 20);
	}

	#[test]
	fn formats_resolution_audit_explanation_metrics() {
		let response = QueryResponse {
			generation: None,
			result: QueryResult::ResolutionAudit(Box::new(ResolutionAuditResult {
				prefix: "lang:python".to_string(),
				totals: AuditTotalsDto {
					references: 10,
					resolved: 4,
					unique: 4,
					candidate: 2,
					external: 1,
					sdk: 1,
					dependency: 0,
					injected_external: 0,
					unknown_external: 0,
					dynamic: 1,
					blocked: 1,
					unresolved: 1,
					explained: 9,
					weak_or_unexplained: 3,
					name_match_resolved: 0,
					name_match_candidate: 2,
				},
				clusters: vec![AuditClusterDto {
					id: "resolution-abc".to_string(),
					pattern: "candidate name_match/method_call".to_string(),
					count: 2,
					samples: vec![
						AuditSampleDto {
							file: "src/a.py".to_string(),
							line_range: Some((10, 10)),
							snippet: "value.first()".to_string(),
							source: "module:a".to_string(),
							call_name: "first".to_string(),
							receiver: "value".to_string(),
							target: "method:first".to_string(),
							evidence: "name_match".to_string(),
							constraints: vec!["scope:global".to_string()],
							candidates: vec!["class:A/method:first".to_string()],
						},
						AuditSampleDto {
							file: "src/b.py".to_string(),
							line_range: Some((20, 21)),
							snippet: "other.second()".to_string(),
							source: "module:b".to_string(),
							call_name: "second".to_string(),
							receiver: "other".to_string(),
							target: "method:second".to_string(),
							evidence: "name_match".to_string(),
							constraints: Vec::new(),
							candidates: Vec::new(),
						},
					],
				}],
				zones: Vec::new(),
			})),
			next_cursor: None,
		};

		let formatted = format_query_response(&response);

		assert!(formatted.contains("unique: 4 candidate: 2"));
		assert!(formatted.contains("explained: 9 weak_or_unexplained: 3"));
		assert!(formatted.contains("name_match_candidate: 2"));
		assert!(formatted.contains("resolution-abc"));
		assert!(formatted.contains("first value"));
		assert!(formatted.contains("second other"));
		assert!(formatted.contains("src/a.py:10"));
		assert!(formatted.contains("src/b.py:20-21"));
		assert!(formatted.contains("constraints: scope:global"));
		assert!(formatted.contains("code: value.first()"));
	}

	#[test]
	fn rejects_unknown_projection_field_with_suggestion() {
		let error =
			parse_query("symbol.search name:App\nproject nme uri").expect_err("unknown projection");
		let message = error.to_string();
		assert!(
			message.contains("unknown projection field `nme`"),
			"{message}"
		);
		assert!(message.contains("did you mean `name`?"), "{message}");
	}

	#[test]
	fn projected_formatter_emits_only_requested_symbol_fields() {
		let response = QueryResponse {
			generation: Some(WorkspaceGeneration(3)),
			result: QueryResult::SymbolList(SymbolListResult {
				rows: vec![SymbolDto {
					root: ".".to_string(),
					uri: "code+moniker://./lang:rs/fn:run()".to_string(),
					id: "id".to_string(),
					name: "run".to_string(),
					kind: "fn".to_string(),
					visibility: "public".to_string(),
					signature: "run()".to_string(),
					file: "src/lib.rs".to_string(),
					language: "rs".to_string(),
					line_range: Some((4, 8)),
					navigable: true,
					score: None,
					match_reason: None,
					source: None,
				}],
				total: 1,
				hint: None,
			}),
			next_cursor: None,
		};
		let formatted =
			format_query_response_projected(&response, &["name".to_string(), "uri".to_string()]);
		assert!(
			formatted.contains("name=run uri=code+moniker://"),
			"{formatted}"
		);
		assert!(!formatted.contains("src/lib.rs"), "{formatted}");
		assert!(!formatted.contains("signature="), "{formatted}");
	}

	#[test]
	fn parses_human_symbol_search() {
		let query = parse_query(
			r#"symbol.search "SharedWorkspaceIndex"
  filter path:"crates/**" shape:type
  project name, kind, uri
  page limit:20 cursor:7:40"#,
		)
		.expect("query");
		assert_eq!(query.page.limit, 20);
		assert_eq!(
			query.page.cursor,
			Some(QueryCursor::new(40, Some(WorkspaceGeneration(7))))
		);
		match query.query {
			Query::SymbolSearch(search) => {
				assert_eq!(search.text.as_deref(), Some("SharedWorkspaceIndex"));
				assert_eq!(search.path, vec!["crates/**"]);
				assert_eq!(search.shape, vec!["type"]);
				assert_eq!(search.projection, vec!["name", "kind", "uri"]);
			}
			other => panic!("unexpected query {other:?}"),
		}
	}

	#[test]
	fn inline_rules_preserve_toml_and_old_query_compatibility() {
		let old: Query = serde_json::from_value(
			serde_json::json!({"op":"rules_check", "file":[], "report":true}),
		)
		.unwrap();
		let Query::RulesCheck(old) = old else {
			panic!("rules query")
		};
		assert!(old.inline_rules.is_empty());
		let fragment = "[[sql.index.where]]\nid = \"example\"\nexpr = \"name != 'a,b'\"";
		let query = RulesCheckQuery {
			inline_rules: vec![fragment.into(), "default_rules = false".into()],
			..RulesCheckQuery::default()
		};
		let encoded = serde_json::to_value(Query::RulesCheck(query.clone())).unwrap();
		assert_eq!(
			serde_json::from_value::<Query>(encoded).unwrap(),
			Query::RulesCheck(query)
		);
	}

	#[test]
	fn parses_rules_check_consistency() {
		let query = parse_query(
			r#"rules.check profile:"agent"
  consistency refresh-if-stale
  page limit:50"#,
		)
		.expect("query");
		assert_eq!(query.consistency, Consistency::RefreshIfStale);
		assert_eq!(query.page.limit, 50);
	}

	#[test]
	fn parses_graph_snapshot_and_rules_presets_contracts() {
		let snapshot = parse_query(
			"graph.snapshot path:\"src/**\" max_symbols:1000 max_edges:5000 include_non_navigable:false",
		)
		.expect("graph.snapshot query");
		match snapshot.query {
			Query::GraphSnapshot(query) => {
				assert_eq!(query.path, vec!["src/**"]);
				assert_eq!(query.max_symbols, 1000);
				assert_eq!(query.max_edges, 5000);
				assert!(!query.include_non_navigable);
			}
			other => panic!("unexpected query {other:?}"),
		}
		assert!(parse_query("graph.snapshot max_symbols:0").is_err());
		assert!(parse_query("graph.snapshot max_symbols:500001").is_err());
		assert!(parse_query("graph.snapshot max_edges:2000001").is_err());

		let mut with_cursor =
			QueryRequest::new(Query::GraphSnapshot(GraphSnapshotQuery::default()));
		with_cursor.page.cursor = Some(QueryCursor::new(1, None));
		assert_eq!(
			with_cursor.validate().unwrap_err().code,
			"graph_snapshot_not_paginated"
		);

		let mut with_client_page_limit =
			QueryRequest::new(Query::GraphSnapshot(GraphSnapshotQuery::default()));
		with_client_page_limit.page.limit = 200;
		assert!(with_client_page_limit.validate().is_ok());

		let defaults: Query =
			serde_json::from_value(serde_json::json!({ "op": "graph_snapshot" })).unwrap();
		assert_eq!(
			defaults,
			Query::GraphSnapshot(GraphSnapshotQuery {
				workspace: None,
				path: Vec::new(),
				max_symbols: DEFAULT_GRAPH_SNAPSHOT_SYMBOLS,
				max_edges: DEFAULT_GRAPH_SNAPSHOT_EDGES,
				include_non_navigable: true,
			})
		);

		let presets = parse_query("rules.presets").expect("rules.presets query");
		assert_eq!(presets.query, Query::RulesPresets);
		assert!(!presets.query.requires_workspace_snapshot());

		let listed =
			parse_query("rules.list presets:[modern-web:js,modern-web:perf] default_rules:false")
				.expect("rules.list presets");
		match listed.query {
			Query::RulesList(query) => {
				assert_eq!(query.presets, vec!["modern-web:js", "modern-web:perf"]);
				assert_eq!(query.default_rules, Some(false));
			}
			other => panic!("unexpected query {other:?}"),
		}

		let checked = parse_query("rules.check presets:modern-web:js default_rules:true")
			.expect("rules.check presets");
		match checked.query {
			Query::RulesCheck(query) => {
				assert_eq!(query.presets, vec!["modern-web:js"]);
				assert_eq!(query.default_rules, Some(true));
			}
			other => panic!("unexpected query {other:?}"),
		}
	}

	#[test]
	fn rejects_offset_only_human_cursor() {
		let error =
			parse_query("symbol.search Customer\npage cursor:40").expect_err("offset-only cursor");
		assert!(matches!(
			error,
			QueryParseError::InvalidValue { ref key, .. } if key == "cursor"
		));
	}

	#[test]
	fn parses_bracket_list_shape() {
		let query = parse_query("symbol.search shape:[callable,type] limit:5").expect("query");
		match query.query {
			Query::SymbolSearch(search) => assert_eq!(search.shape, vec!["callable", "type"]),
			other => panic!("unexpected query {other:?}"),
		}
	}

	#[test]
	fn rejects_unterminated_bracket_list() {
		let error = parse_query("symbol.search shape:[callable").expect_err("unterminated list");
		assert!(matches!(
			error,
			QueryParseError::InvalidValue { ref key, .. } if key == "shape"
		));
	}

	#[test]
	fn rejects_unknown_field_with_alias_suggestion() {
		let error = parse_query(r#"symbol.search text:"foo""#).expect_err("unknown field");
		let message = error.to_string();
		assert!(
			message.contains("unknown field `text` for `symbol.search`"),
			"{message}"
		);
		assert!(message.contains("did you mean `name`?"), "{message}");
	}

	#[test]
	fn rejects_typo_field_with_suggestion() {
		let error = parse_query("rules.check profil:agent").expect_err("typo field");
		let message = error.to_string();
		assert!(message.contains("did you mean `profile`?"), "{message}");
	}

	#[test]
	fn lists_valid_fields_without_close_match() {
		let error = parse_query("change.review foobarbaz:1").expect_err("unknown field");
		let message = error.to_string();
		assert!(
			message.contains("valid fields: consistency, workspace"),
			"{message}"
		);
	}

	#[test]
	fn rejects_unexpected_positional() {
		let error = parse_query("workspace.status extra").expect_err("positional");
		assert!(matches!(
			error,
			QueryParseError::UnexpectedArgument { ref value, .. } if value == "extra"
		));
	}

	#[test]
	fn rejects_projection_on_unsupported_verb() {
		let error = parse_query("rules.list\nproject name").expect_err("projection");
		assert!(matches!(
			error,
			QueryParseError::UnsupportedProjection { .. }
		));
	}

	#[test]
	fn parses_inline_consistency() {
		let query =
			parse_query("rules.check profile:agent consistency:refresh-if-stale").expect("query");
		assert_eq!(query.consistency, Consistency::RefreshIfStale);
	}

	#[test]
	fn formats_generation_aware_cursor() {
		let response = QueryResponse {
			generation: Some(WorkspaceGeneration(7)),
			result: QueryResult::SymbolList(SymbolListResult {
				rows: Vec::new(),
				total: 0,
				hint: None,
			}),
			next_cursor: Some(QueryCursor::new(40, Some(WorkspaceGeneration(7)))),
		};
		let formatted = format_query_response(&response);
		assert!(formatted.contains("next_cursor: 7:40"));
	}

	#[test]
	fn context_graph_internal_edges_join_member_names() {
		let member = |id: &str, name: &str| SymbolDto {
			root: String::new(),
			uri: format!("code+moniker://./module:m/fn:{name}"),
			id: id.to_string(),
			name: name.to_string(),
			kind: "fn".to_string(),
			visibility: "pub".to_string(),
			signature: String::new(),
			file: "src/lib.rs".to_string(),
			language: "rs".to_string(),
			line_range: None,
			navigable: true,
			score: None,
			match_reason: None,
			source: None,
		};
		let graph = SymbolGraphResult {
			focus: SymbolGraphFocus::File {
				path: "src/lib.rs".to_string(),
			},
			direction: UsageDirection::Both,
			coverage: SymbolGraphCoverage::default(),
			members: vec![
				member("symbol:40:2", "alpha()"),
				member("symbol:40:7", "beta()"),
			],
			internal_edges: vec![
				SymbolGraphEdge {
					source: "symbol:40:2".to_string(),
					target: "symbol:40:7".to_string(),
					kinds: vec!["calls".to_string()],
					count: 2,
				},
				SymbolGraphEdge {
					source: "symbol:40:2".to_string(),
					target: "symbol:99:9".to_string(),
					kinds: vec!["reads".to_string()],
					count: 1,
				},
				SymbolGraphEdge {
					source: "symbol:98:8".to_string(),
					target: "symbol:99:9".to_string(),
					kinds: vec!["calls".to_string()],
					count: 1,
				},
			],
			callers: Vec::new(),
			callees: Vec::new(),
			unlinked: UnlinkedRefsDto::default(),
		};
		let mut out = String::new();
		format_context_graph(&mut out, &graph);
		assert!(
			out.contains("- fn alpha() -> fn beta() x2 [calls]"),
			"internal edges must join member names, got:\n{out}"
		);
		assert!(
			out.contains("- fn alpha() -> unlisted internal member 2 x1 [reads]"),
			"bounded contexts must explain omitted endpoints, got:\n{out}"
		);
		assert!(
			out.contains("- unlisted internal member 1 -> unlisted internal member 2 x1 [calls]"),
			"distinct omitted members must preserve the graph topology, got:\n{out}"
		);
		assert!(
			!out.contains("symbol:98:8") && !out.contains("symbol:99:9"),
			"internal storage ordinals must not leak into agent output:\n{out}"
		);
	}
}

/// Umbrella over every root RPC type, used only to emit a single JSON Schema
/// document (`export-schema`) whose definitions cover the whole wire contract.
#[cfg(feature = "schema")]
#[derive(schemars::JsonSchema)]
#[allow(dead_code)]
pub struct DaemonProtocol {
	pub handshake: HandshakeResponse,
	pub registry_entry: DaemonRegistryEntry,
	pub workspace_config: DaemonWorkspaceConfig,
	pub query_request: QueryRequest,
	pub query: Query,
	pub query_response: QueryResponse,
	pub query_result: QueryResult,
	pub command_request: CommandRequest,
	pub command_response: CommandResponse,
	pub event: WorkspaceEventDto,
	pub error: QueryError,
}

#[cfg(test)]
mod contract_tests {
	//! Lock the serde wire shapes the JSON Schema (and every generated client)
	//! depends on. These guard the contract, not the Rust layout.
	use super::*;
	use serde_json::json;

	#[test]
	fn query_is_op_tagged() {
		let query = Query::SymbolSearch(SymbolSearchQuery {
			text: Some("widget".to_string()),
			..Default::default()
		});
		let value = serde_json::to_value(&query).unwrap();
		assert_eq!(value["op"], "symbol_search");
		assert_eq!(value["text"], "widget");
	}

	#[test]
	fn query_result_is_kind_and_data_tagged() {
		let result = QueryResult::SymbolList(SymbolListResult {
			rows: Vec::new(),
			total: 0,
			hint: None,
		});
		assert_eq!(
			serde_json::to_value(&result).unwrap(),
			json!({ "kind": "symbol_list", "data": { "rows": [], "total": 0, "hint": null } }),
		);
	}

	#[test]
	fn generation_serializes_as_scalar() {
		assert_eq!(
			serde_json::to_value(WorkspaceGeneration(7)).unwrap(),
			json!(7)
		);
	}

	#[test]
	fn line_range_is_a_two_element_array() {
		let range: Option<(u32, u32)> = Some((3, 9));
		assert_eq!(serde_json::to_value(range).unwrap(), json!([3, 9]));
		assert_eq!(
			serde_json::to_value(Option::<(u32, u32)>::None).unwrap(),
			json!(null)
		);
	}

	#[test]
	fn consistency_is_snake_case() {
		assert_eq!(
			serde_json::to_value(Consistency::RefreshIfStale).unwrap(),
			json!("refresh_if_stale"),
		);
	}

	#[test]
	fn event_kind_is_snake_case() {
		let event = WorkspaceEventDto {
			kind: WorkspaceEventKind::GitBase,
			generation: None,
			stale_summary: None,
		};
		assert_eq!(serde_json::to_value(&event).unwrap()["kind"], "git_base");
	}

	#[test]
	fn workspace_source_set_commands_are_op_tagged() {
		let replace = Command::WorkspaceSourceSetReplace {
			source_set: WorkspaceSourceSetDto {
				srcset: "database".to_string(),
				revision: Some("42".to_string()),
				documents: vec![WorkspaceSourceDocumentDto {
					uri: "schema/accounts.sql".to_string(),
					language: "sql".to_string(),
					content: "CREATE TABLE accounts (id bigint);".to_string(),
				}],
			},
		};
		assert_eq!(
			serde_json::to_value(replace).unwrap(),
			json!({
				"op": "workspace_source_set_replace",
				"source_set": {
					"srcset": "database",
					"revision": "42",
					"documents": [{
						"uri": "schema/accounts.sql",
						"language": "sql",
						"content": "CREATE TABLE accounts (id bigint);"
					}]
				}
			}),
		);

		assert_eq!(
			serde_json::to_value(Command::WorkspaceSourceSetRemove {
				srcset: "database".to_string(),
			})
			.unwrap(),
			json!({
				"op": "workspace_source_set_remove",
				"srcset": "database"
			}),
		);
		assert!(
			CapabilitySet::default()
				.commands
				.iter()
				.any(|command| command == "workspace.source_set.replace")
		);
		assert!(
			CapabilitySet::default()
				.queries
				.iter()
				.any(|query| query == "diff-impact.compare")
		);
		assert_eq!(PROTOCOL_VERSION, 24);
	}

	#[test]
	fn test_artifact_classification_covers_canonical_paths_kinds_and_modules() {
		for path in [
			"tests/service.rs",
			"benches/speed.rs",
			"fixtures/input.py",
			"testdata/schema.sql",
			"src/__tests__/service.ts",
		] {
			assert!(symbol_is_test_artifact("function", path, ""), "{path}");
		}
		assert!(symbol_is_test_artifact("test", "src/lib.rs", ""));
		assert!(symbol_is_test_artifact(
			"function",
			"src/lib.rs",
			"code+moniker://module:tests/function:works()"
		));
		assert!(!symbol_is_test_artifact("function", "src/lib.rs", ""));
	}
}
