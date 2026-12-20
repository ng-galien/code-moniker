use std::fs;
use std::path::Path;

use code_moniker_check::{
	CheckRequest, DefaultRulesSelection, RuleReport, RuleSetRequest, RuleVerdict, Violation,
};

const SCHEME: &str = "code+moniker://";
const MODULE_RULE: &str = "workspace.cycle.no-module-cycles";
const SYMBOL_RULE: &str = "workspace.cycle.no-symbol-cycles";

fn write(root: &Path, path: &str, source: &str) {
	let target = root.join(path);
	fs::create_dir_all(target.parent().expect("fixture parent")).expect("fixture dir");
	fs::write(target, source).expect("fixture source");
}

struct RunResult {
	reports: Vec<RuleReport>,
	violations: Vec<Violation>,
}

fn check(root: &Path, rules_toml: &str) -> RunResult {
	let rules_path = root.join(".code-moniker.toml");
	fs::write(&rules_path, rules_toml).expect("write rules");
	let run = CheckRequest::new(
		root,
		RuleSetRequest::with_rules(&rules_path, SCHEME)
			.with_default_rules(DefaultRulesSelection::Disabled),
	)
	.with_report(true)
	.run()
	.expect("check succeeds");
	let reports = run
		.reports
		.iter()
		.flat_map(|file| file.rule_reports.iter().cloned())
		.collect();
	let violations = run
		.reports
		.iter()
		.flat_map(|file| file.violations.iter().cloned())
		.collect();
	RunResult {
		reports,
		violations,
	}
}

fn cycle_report<'a>(report: &'a RunResult, rule_id: &str) -> &'a RuleReport {
	report
		.reports
		.iter()
		.find(|entry| entry.rule_id == rule_id)
		.expect("cycle rule report")
}

#[test]
fn detects_imports_symbol_two_cycle_with_file_and_line_witness() {
	let dir = tempfile::tempdir().expect("tempdir");
	write(
		dir.path(),
		"src/a.ts",
		"import { b } from './b';\nexport function a(): number { return b(); }\n",
	);
	write(
		dir.path(),
		"src/b.ts",
		"import { a } from './a';\nexport function b(): number { return a(); }\n",
	);
	let rules = r#"
default_rules = false

[[workspace.cycle]]
id = "no-module-cycles"
severity = "error"
scope = "module"
min_coverage = 100
message = "Module cycle ({length}): {cycle}"
"#;
	let result = check(dir.path(), rules);
	let entry = cycle_report(&result, MODULE_RULE);
	assert_eq!(entry.verdict, Some(RuleVerdict::Fail));
	assert_eq!(entry.violations, 1);
	let path = entry.path.as_ref().expect("cycle witness metadata");
	assert_eq!(path.expectation, "acyclic");
	assert_eq!(path.witness.len(), 2);
	assert!(
		path.witness
			.iter()
			.all(|step| step.line_range == Some((1, 1)))
	);
	let violation = result
		.violations
		.iter()
		.find(|v| v.rule_id == MODULE_RULE)
		.expect("cycle violation");
	let explanation = violation.explanation.as_deref().unwrap_or_default();
	assert!(explanation.contains("Module cycle (2):"), "{explanation}");
	assert!(explanation.contains("a.ts"), "{explanation}");
	assert!(explanation.contains("b.ts"), "{explanation}");
}

#[test]
fn detects_imports_module_two_cycle_even_with_module_members_selector() {
	let dir = tempfile::tempdir().expect("tempdir");
	write(
		dir.path(),
		"src/a.ts",
		"import * as b from './b';\nexport const a = b;\n",
	);
	write(
		dir.path(),
		"src/b.ts",
		"import * as a from './a';\nexport const b = a;\n",
	);
	let rules = r#"
default_rules = false

[[workspace.cycle]]
id = "no-module-cycles"
members = "kind = 'module'"
scope = "module"
min_coverage = 100
"#;
	let result = check(dir.path(), rules);
	let entry = cycle_report(&result, MODULE_RULE);
	assert_eq!(entry.verdict, Some(RuleVerdict::Fail));
	assert_eq!(entry.path.as_ref().map(|p| p.witness.len()), Some(2));
}

#[test]
fn detects_three_node_module_cycle_and_allows_bare_local_reexport() {
	let dir = tempfile::tempdir().expect("tempdir");
	write(
		dir.path(),
		"src/a.ts",
		"import { b } from './b';\nconst localA = 1;\nexport { localA };\nexport function a(): number { return b(); }\n",
	);
	write(
		dir.path(),
		"src/b.ts",
		"import { c } from './c';\nexport function b(): number { return c(); }\n",
	);
	write(
		dir.path(),
		"src/c.ts",
		"import { a } from './a';\nexport function c(): number { return a(); }\n",
	);
	write(
		dir.path(),
		"src/clean.ts",
		"const onlyLocal = 42;\nexport { onlyLocal };\n",
	);
	let rules = r#"
default_rules = false

[[workspace.cycle]]
id = "no-module-cycles"
scope = "module"
min_coverage = 100
"#;
	let result = check(dir.path(), rules);
	let entry = cycle_report(&result, MODULE_RULE);
	assert_eq!(entry.verdict, Some(RuleVerdict::Fail));
	assert_eq!(entry.violations, 1);
	assert_eq!(entry.path.as_ref().map(|p| p.witness.len()), Some(3));
}

#[test]
fn diamond_dag_passes_with_zero_violations() {
	let dir = tempfile::tempdir().expect("tempdir");
	write(
		dir.path(),
		"src/entry.ts",
		"import { left } from './left';\nimport { right } from './right';\nexport function entry(): number { return left() + right(); }\n",
	);
	write(
		dir.path(),
		"src/left.ts",
		"import { leaf } from './leaf';\nexport function left(): number { return leaf() + 1; }\n",
	);
	write(
		dir.path(),
		"src/right.ts",
		"import { leaf } from './leaf';\nexport function right(): number { return leaf() + 2; }\n",
	);
	write(
		dir.path(),
		"src/leaf.ts",
		"const v = 1;\nexport { v };\nexport function leaf(): number { return v; }\n",
	);
	let rules = r#"
default_rules = false

[[workspace.cycle]]
id = "no-module-cycles"
scope = "module"
min_coverage = 100
"#;
	let result = check(dir.path(), rules);
	let entry = cycle_report(&result, MODULE_RULE);
	assert_eq!(entry.verdict, Some(RuleVerdict::Pass));
	assert_eq!(entry.violations, 0);
}

#[test]
fn symbol_scope_handles_self_recursion_and_mutual_recursion() {
	let dir = tempfile::tempdir().expect("tempdir");
	write(
		dir.path(),
		"src/math.ts",
		"export function fact(n: number): number { return n <= 1 ? 1 : n * fact(n - 1); }\n",
	);
	let strict_rules = r#"
default_rules = false

[[workspace.cycle]]
id = "no-symbol-cycles"
scope = "symbol"
allow_self = false
min_coverage = 100
"#;
	let strict_res = check(dir.path(), strict_rules);
	let strict_entry = cycle_report(&strict_res, SYMBOL_RULE);
	assert_eq!(strict_entry.verdict, Some(RuleVerdict::Fail));
	assert_eq!(strict_entry.path.as_ref().map(|p| p.witness.len()), Some(1));

	let allow_self_rules = r#"
default_rules = false

[[workspace.cycle]]
id = "no-symbol-cycles"
scope = "symbol"
allow_self = true
min_coverage = 100
"#;
	let allow_res = check(dir.path(), allow_self_rules);
	let allow_entry = cycle_report(&allow_res, SYMBOL_RULE);
	assert_eq!(allow_entry.verdict, Some(RuleVerdict::Pass));
	assert_eq!(allow_entry.violations, 0);

	write(
		dir.path(),
		"src/math.ts",
		"export function ping(n: number): number { return n <= 0 ? 0 : pong(n - 1); }\nexport function pong(n: number): number { return ping(n - 1); }\n",
	);
	let mutual_res = check(dir.path(), allow_self_rules);
	let mutual_entry = cycle_report(&mutual_res, SYMBOL_RULE);
	assert_eq!(mutual_entry.verdict, Some(RuleVerdict::Fail));
	assert_eq!(mutual_entry.path.as_ref().map(|p| p.witness.len()), Some(2));
}

#[test]
fn unresolved_import_marks_cycle_rule_inconclusive_under_min_coverage() {
	let dir = tempfile::tempdir().expect("tempdir");
	write(
		dir.path(),
		"src/a.ts",
		"import { missing } from './does-not-exist';\nexport function a(): unknown { return missing; }\n",
	);
	let rules = r#"
default_rules = false

[[workspace.cycle]]
id = "no-module-cycles"
scope = "module"
min_coverage = 100
"#;
	let result = check(dir.path(), rules);
	let entry = cycle_report(&result, MODULE_RULE);
	assert_eq!(entry.verdict, Some(RuleVerdict::Inconclusive));
	assert_eq!(entry.violations, 0);
	assert!(
		entry.coverage.as_ref().is_some_and(|cov| cov.percent < 100),
		"coverage should drop below 100: {entry:?}"
	);
}

#[test]
fn inline_and_file_suppressions_silence_cycle_violations() {
	let dir = tempfile::tempdir().expect("tempdir");
	write(
		dir.path(),
		"src/a.ts",
		"// code-moniker: ignore[no-module-cycles]\nimport { b } from './b';\nexport function a(): number { return b(); }\n",
	);
	write(
		dir.path(),
		"src/b.ts",
		"import { a } from './a';\nexport function b(): number { return a(); }\n",
	);
	let rules = r#"
default_rules = false

[[workspace.cycle]]
id = "no-module-cycles"
scope = "module"
min_coverage = 100
"#;
	let inline_res = check(dir.path(), rules);
	assert!(
		inline_res
			.violations
			.iter()
			.all(|v| v.rule_id != MODULE_RULE),
		"inline ignore should suppress line-anchored cycle violation: {:?}",
		inline_res.violations
	);

	write(
		dir.path(),
		"src/a.ts",
		"// code-moniker: ignore-file[no-module-cycles]\nimport { b } from './b';\nexport function a(): number { return b(); }\n",
	);
	let file_res = check(dir.path(), rules);
	assert!(
		file_res.violations.iter().all(|v| v.rule_id != MODULE_RULE),
		"ignore-file should suppress cycle violation: {:?}",
		file_res.violations
	);
}
