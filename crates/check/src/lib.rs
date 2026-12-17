//! Rules engine for code-moniker. Owns the rule DSL, rule configuration and
//! profiles, evaluation over the symbol graph, suppression, and the file/project
//! scan pipeline. Produces structured [`FileReport`]/[`FileError`] values; it
//! does not render output or own process exit codes — that is the CLI's job.

mod check;
pub mod scenario;

pub use check::command::{
	CheckRequest, CheckRun, CheckSkipReason, CheckSummary, DefaultRulesSelection,
	FailedRuleSummary, FileError, FileReport, FsCheckWorkspace, IndexedCheckWorkspace,
	MemoryCheckWorkspace, RuleSetRequest, SourceReport, ViolationCounts, check_graph_with_config,
	check_one_file, check_project, check_project_files, check_project_files_workspace,
	check_project_workspace, check_source_with_config, compiled_rule_corpus,
	compiled_specs_with_config,
};
pub use check::config::{
	ActivePresetFeature, BuiltinPreset, Config, PresetFeature, PresetFeatureConfig, RuleSeverity,
	RuleTaxonomy, available_preset_names, builtin_preset, builtin_presets,
	load_with_cli_default_rules, load_with_overrides, resolve_preset_specs,
};
pub use check::corpus::{
	RuleAliasUsage, RuleClassification, RuleClassificationStatus, RuleCorpusAnalysis,
	RuleCorpusDiagnostic, RuleCorpusDiagnosticCategory, RuleCorpusDiagnosticCode,
	RuleCorpusDiagnosticLevel, RuleCorpusEntry, RuleOrigin, RuleOriginKind, classify_rule_id,
};
pub use check::eval::{
	CompiledRuleSpec, CompiledRules, RuleCoverage, RulePathReport, RulePathStep, RuleReport,
	RuleVerdict, Violation, compile_rules, evaluate_compiled, rule_report_compiled,
};
pub use check::exclude::UriExclusionMatcher;
pub use check::suppress::apply as apply_suppressions;
pub use check::workspace_eval::{
	CompiledWorkspaceRules, ScopeKey, WorkspaceEvaluation, WorkspaceGroupResult,
	WorkspaceLinkageError, WorkspaceSymbolViolation, compile_workspace_rules,
	evaluate_workspace_rules, evaluate_workspace_rules_linked, evaluate_workspace_rules_linked_in,
};

pub use check::workspace;
