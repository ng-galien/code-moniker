use std::time::Instant;

use code_moniker_query::{GraphSnapshotQuery, GraphSnapshotResult, QueryError};
use code_moniker_workspace::snapshot::{
	ChangeOverlay, CodeIndex, LinkageEdge, LinkageReadIndexHandle, LinkageSnapshot, ReferenceId,
	ReferenceRecord, ResourceGeneration, SourceCatalog, SymbolId, SymbolInventoryIndex,
	SymbolRecord, WorkspaceSnapshot, WorkspaceTimings,
};

use super::*;

fn graph_snapshot_query(
	daemon: &mut WorkspaceDaemon,
	query: GraphSnapshotQuery,
) -> Result<(Option<WorkspaceGeneration>, GraphSnapshotResult), QueryError> {
	let response = daemon.handle_protocol(ProtocolRequest::Query(Box::new(QueryRequest::new(
		Query::GraphSnapshot(query),
	))));
	match response {
		ProtocolResponse::Query(response) => {
			let rendered = code_moniker_query::format_query_response(&response);
			assert!(rendered.contains("snapshot: nodes="), "{rendered}");
			let QueryResult::GraphSnapshot(result) = response.result else {
				panic!("expected graph snapshot result, got {:?}", response.result);
			};
			Ok((response.generation, *result))
		}
		ProtocolResponse::Error(error) => Err(error),
		other => panic!("unexpected protocol response: {other:?}"),
	}
}

#[test]
fn graph_snapshot_returns_compact_nodes_edges_and_scoping_provenance() {
	let mut fixture = graph_path_fixture();
	let (generation, full) =
		graph_snapshot_query(&mut fixture.daemon, GraphSnapshotQuery::default())
			.expect("full graph snapshot");
	assert!(generation.is_some());
	assert_eq!(full.provenance.symbols, full.nodes.len());
	assert_eq!(full.provenance.unmapped_sources, 0);
	assert_eq!(full.provenance.outside_scope, 0);
	let summed_edges: usize = full.edges.iter().map(|edge| edge.count as usize).sum();
	assert_eq!(summed_edges, full.provenance.resolved_references);
	assert!(!full.edges.is_empty());
	for edge in &full.edges {
		assert!((edge.source as usize) < full.nodes.len());
		assert!((edge.target as usize) < full.nodes.len());
		assert!(edge.count >= 1);
	}

	let (_, second) = graph_snapshot_query(&mut fixture.daemon, GraphSnapshotQuery::default())
		.expect("deterministic repeat snapshot");
	assert_eq!(full.edges, second.edges);

	let (_, excluded_only) = graph_snapshot_query(
		&mut fixture.daemon,
		GraphSnapshotQuery {
			path: vec!["src/excluded.rs".to_string()],
			..Default::default()
		},
	)
	.expect("scoped graph snapshot");
	assert!(
		excluded_only.provenance.outside_scope >= 1,
		"expected caller from src/lib.rs into src/excluded.rs to count as outside_scope: {:?}",
		excluded_only.provenance
	);

	let (_, nav_only) = graph_snapshot_query(
		&mut fixture.daemon,
		GraphSnapshotQuery {
			include_non_navigable: false,
			..Default::default()
		},
	)
	.expect("navigable-only snapshot");
	assert!(nav_only.nodes.len() <= full.nodes.len());
}

#[test]
fn graph_snapshot_rejects_budget_limits_and_cursor_without_partial_result() {
	let mut fixture = graph_path_fixture();
	let (_, full) = graph_snapshot_query(&mut fixture.daemon, GraphSnapshotQuery::default())
		.expect("full snapshot");
	assert!(full.nodes.len() >= 2);
	assert!(full.edges.len() >= 2);

	let sym_err = graph_snapshot_query(
		&mut fixture.daemon,
		GraphSnapshotQuery {
			max_symbols: 1,
			..Default::default()
		},
	)
	.expect_err("symbol budget error");
	assert_eq!(sym_err.code, "graph_snapshot_symbol_budget_exceeded");

	let edge_err = graph_snapshot_query(
		&mut fixture.daemon,
		GraphSnapshotQuery {
			max_edges: 1,
			..Default::default()
		},
	)
	.expect_err("edge budget error");
	assert_eq!(edge_err.code, "graph_snapshot_edge_budget_exceeded");

	let invalid = graph_snapshot_query(
		&mut fixture.daemon,
		GraphSnapshotQuery {
			max_symbols: code_moniker_query::MAX_GRAPH_SNAPSHOT_SYMBOLS + 1,
			..Default::default()
		},
	)
	.expect_err("invalid limit");
	assert_eq!(invalid.code, "invalid_graph_limits");

	let cursor_resp = fixture
		.daemon
		.handle_protocol(ProtocolRequest::Query(Box::new(QueryRequest {
			query: Query::GraphSnapshot(GraphSnapshotQuery::default()),
			consistency: Consistency::Current,
			page: Page {
				cursor: Some(QueryCursor::new(1, None)),
				limit: 80,
			},
		})));
	let ProtocolResponse::Error(cursor_err) = cursor_resp else {
		panic!("expected cursor rejection, got {cursor_resp:?}");
	};
	assert_eq!(cursor_err.code, "graph_snapshot_not_paginated");
}

#[test]
fn graph_snapshot_tracks_indirect_aliases_ambiguous_sources_and_deduplicates_edges() {
	let source_id = SourceId::at(0);
	let generation = ResourceGeneration::new(3);
	let root = PathBuf::from("/workspace/synthetic");
	let source = SourceFileRecord {
		id: source_id,
		uri: "file:///workspace/synthetic/src/app.ts".to_string(),
		source_root: 0,
		path: "/workspace/synthetic/src/app.ts".to_string(),
		rel_path: "src/app.ts".to_string(),
		anchor: "src/app.ts".to_string(),
		language: "ts".to_string(),
		text: String::new(),
	};
	let mut target = SymbolRecord::new(SymbolId::at(0, 0), source_id, "Base", "type");
	target.identity = Arc::from("code+moniker://./src/app.ts/type:Base");
	target.navigable = true;
	let mut alias = SymbolRecord::new(SymbolId::at(0, 1), source_id, "Alias", "type");
	alias.identity = Arc::from("code+moniker://./src/app.ts/type:Alias");
	alias.navigable = true;
	let mut caller = SymbolRecord::new(SymbolId::at(0, 2), source_id, "run", "fn");
	caller.identity = Arc::from("code+moniker://./src/app.ts/fn:run");
	caller.navigable = true;
	let mut dup_a = SymbolRecord::new(SymbolId::at(0, 3), source_id, "dup", "fn");
	dup_a.identity = Arc::from("code+moniker://./src/app.ts/fn:dup");
	dup_a.navigable = true;
	let mut dup_b = SymbolRecord::new(SymbolId::at(0, 4), source_id, "dup", "fn");
	dup_b.identity = Arc::from("code+moniker://./src/app.ts/fn:dup");
	dup_b.navigable = true;

	let ref_alias_to_base = ReferenceRecord::new(
		ReferenceId::at(0, 0),
		source_id,
		alias.id,
		target.identity.clone(),
		"uses_type",
		Some((2, 2)),
	);
	let ref_caller_to_alias = ReferenceRecord::new(
		ReferenceId::at(0, 1),
		source_id,
		caller.id,
		alias.identity.clone(),
		"uses_type",
		Some((3, 3)),
	);
	let ref_dup_to_base = ReferenceRecord::new(
		ReferenceId::at(0, 2),
		source_id,
		dup_a.id,
		target.identity.clone(),
		"uses_type",
		Some((4, 4)),
	);
	let mut index = CodeIndex::with_references(
		generation,
		generation,
		vec![target.clone(), alias.clone(), caller.clone(), dup_a, dup_b],
		vec![ref_alias_to_base, ref_caller_to_alias, ref_dup_to_base],
	);
	index.sources = vec![source];
	index.inventory = Arc::new(SymbolInventoryIndex::build(
		generation,
		&index.sources,
		&index.symbols,
	));
	let mut linkage = LinkageSnapshot::new(generation, generation, 3, 0);
	linkage.resolved = vec![
		LinkageEdge::new(ReferenceId::at(0, 0), target.id),
		LinkageEdge::new(ReferenceId::at(0, 0), target.id),
		LinkageEdge::new(ReferenceId::at(0, 1), alias.id),
		LinkageEdge::new(ReferenceId::at(0, 2), target.id),
	];
	linkage.read_index = LinkageReadIndexHandle::from_edges(&linkage.resolved);
	let snapshot = WorkspaceSnapshot {
		generation,
		catalog: SourceCatalog::new(generation, Vec::new()),
		index,
		linkage,
		changes: ChangeOverlay::new(generation, generation, generation, Vec::new()),
		timings: WorkspaceTimings::default(),
	};

	let response = crate::query::graph_snapshot_response(
		&snapshot,
		std::slice::from_ref(&root),
		GraphSnapshotQuery::default(),
		Some(WorkspaceGeneration(3)),
	)
	.expect("synthetic snapshot");
	let QueryResult::GraphSnapshot(result) = response.result else {
		panic!("expected graph snapshot");
	};
	assert_eq!(result.provenance.symbols, 5);
	assert_eq!(result.provenance.resolved_references, 2);
	assert_eq!(result.provenance.unmapped_sources, 1);
	assert_eq!(result.provenance.outside_scope, 0);
	assert_eq!(result.provenance.indirect_references_excluded, 1);
	assert_eq!(result.edges.len(), 2);
}

#[test]
fn graph_snapshot_handles_large_synthetic_graph_quickly() {
	let source_id = SourceId::at(0);
	let generation = ResourceGeneration::new(1);
	let root = PathBuf::from("/workspace/bench");
	let source = SourceFileRecord {
		id: source_id,
		uri: "file:///workspace/bench/src/big.ts".to_string(),
		source_root: 0,
		path: "/workspace/bench/src/big.ts".to_string(),
		rel_path: "src/big.ts".to_string(),
		anchor: "src/big.ts".to_string(),
		language: "ts".to_string(),
		text: String::new(),
	};
	let count = 5_000usize;
	let mut symbols = Vec::with_capacity(count);
	let mut references = Vec::with_capacity(count * 2);
	let mut edges = Vec::with_capacity(count * 2);
	for i in 0..count {
		let mut sym = SymbolRecord::new(SymbolId::at(0, i), source_id, format!("f{i}"), "fn");
		sym.identity = Arc::from(format!("code+moniker://./src/big.ts/fn:f{i}"));
		sym.navigable = true;
		symbols.push(sym);
		for step in [1usize, 7usize] {
			let target = (i + step) % count;
			let ref_idx = i * 2 + usize::from(step == 7);
			references.push(ReferenceRecord::new(
				ReferenceId::at(0, ref_idx),
				source_id,
				SymbolId::at(0, i),
				format!("code+moniker://./src/big.ts/fn:f{target}"),
				"calls",
				Some((i as u32 + 1, i as u32 + 1)),
			));
			edges.push(LinkageEdge::new(
				ReferenceId::at(0, ref_idx),
				SymbolId::at(0, target),
			));
		}
	}
	let mut index = CodeIndex::with_references(generation, generation, symbols, references);
	index.sources = vec![source];
	let mut linkage = LinkageSnapshot::new(generation, generation, edges.len(), 0);
	linkage.resolved = edges;
	let snapshot = WorkspaceSnapshot {
		generation,
		catalog: SourceCatalog::new(generation, Vec::new()),
		index,
		linkage,
		changes: ChangeOverlay::new(generation, generation, generation, Vec::new()),
		timings: WorkspaceTimings::default(),
	};
	let start = Instant::now();
	let response = crate::query::graph_snapshot_response(
		&snapshot,
		std::slice::from_ref(&root),
		GraphSnapshotQuery::default(),
		Some(WorkspaceGeneration(1)),
	)
	.expect("bench snapshot");
	let elapsed = start.elapsed();
	let QueryResult::GraphSnapshot(result) = response.result else {
		panic!("expected graph snapshot");
	};
	assert_eq!(result.nodes.len(), count);
	assert_eq!(result.edges.len(), count * 2);
	assert_eq!(result.provenance.resolved_references, count * 2);
	eprintln!(
		"graph_snapshot 5000 nodes / 10000 edges completed in {:.2}ms",
		elapsed.as_secs_f64() * 1000.0
	);
}
