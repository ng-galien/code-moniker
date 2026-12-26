use super::*;

fn cycles(daemon: &mut WorkspaceDaemon, query: &str) -> (GraphCyclesResult, String) {
	let request = code_moniker_query::parse_query(query).expect("cycle query");
	let response = daemon.handle_protocol(ProtocolRequest::Query(Box::new(request)));
	let ProtocolResponse::Query(response) = response else {
		panic!("expected cycle response, got {response:?}");
	};
	let text = code_moniker_query::format_query_response(&response);
	let QueryResult::GraphCycles(result) = response.result else {
		panic!("expected cycle result, got {:?}", response.result);
	};
	(*result, text)
}

#[test]
fn graph_cycles_lists_one_shortest_cycle_per_group_of_files() {
	let temp = tempfile::tempdir().expect("tempdir");
	for (path, source) in [
		(
			"a.ts",
			"import { b } from './b';\nexport const a = () => b;\n",
		),
		(
			"b.ts",
			"import { a } from './a';\nimport { c } from './c';\nexport const b = () => [a, c];\n",
		),
		(
			"c.ts",
			"import { a } from './a';\nexport const c = () => a;\n",
		),
		(
			"alone.ts",
			"import { a } from './a';\nexport const alone = () => a;\n",
		),
	] {
		fs::write(temp.path().join(path), source).expect("write source");
	}
	let mut daemon = WorkspaceDaemon::new_with_config(DaemonWorkspaceConfig {
		roots: vec![temp.path().display().to_string()],
		project: None,
		cache_dir: None,
		live_refresh: None,
	})
	.expect("daemon");
	let refreshed = daemon.handle_protocol(ProtocolRequest::Command(CommandRequest {
		command: Command::WorkspaceRefresh,
	}));
	assert!(matches!(refreshed, ProtocolResponse::Command(_)));

	let (all, text) = cycles(&mut daemon, "graph.cycles");
	assert_eq!(all.total, 1, "{all:?}");
	assert!(!all.truncated, "{all:?}");
	assert_eq!(all.nodes, 4, "{all:?}");
	assert_eq!(all.cycles[0].group_size, 3, "{all:?}");
	assert!(
		text.contains("1. group of 3 files: a.ts:1 -> b.ts:1 -> a.ts\n"),
		"{text}"
	);

	let (acyclic, text) = cycles(&mut daemon, "graph.cycles path:a.ts,c.ts,alone.ts");
	assert_eq!(acyclic.nodes, 3, "{acyclic:?}");
	assert_eq!(acyclic.total, 0, "{acyclic:?}");
	assert!(text.contains("cycles: 0/0 among 3 files"), "{text}");
}

#[test]
fn graph_cycles_follows_calls_between_symbols() {
	let mut fixture = graph_path_fixture();
	let (result, text) = cycles(&mut fixture.daemon, "graph.cycles scope:symbol");
	assert_eq!(result.total, 1, "{result:?}");
	assert_eq!(result.cycles[0].steps.len(), 2, "{result:?}");
	assert!(text.contains("group of 2 symbols: cycle_a"), "{text}");
}

#[test]
fn graph_cycles_names_a_recursive_symbol_once() {
	let temp = tempfile::tempdir().expect("tempdir");
	fs::write(
		temp.path().join("count.ts"),
		"export function count(n: number): number { return n ? count(n - 1) : 0; }\n",
	)
	.expect("write source");
	let mut daemon = WorkspaceDaemon::new_with_config(DaemonWorkspaceConfig {
		roots: vec![temp.path().display().to_string()],
		project: None,
		cache_dir: None,
		live_refresh: None,
	})
	.expect("daemon");
	let refreshed = daemon.handle_protocol(ProtocolRequest::Command(CommandRequest {
		command: Command::WorkspaceRefresh,
	}));
	assert!(matches!(refreshed, ProtocolResponse::Command(_)));
	let (result, text) = cycles(&mut daemon, "graph.cycles scope:symbol");
	assert_eq!(result.total, 1, "{result:?}");
	assert!(
		text.contains("1. to itself: count(n:number) count.ts:1\n"),
		"{text}"
	);
}
