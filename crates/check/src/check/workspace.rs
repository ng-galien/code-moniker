use std::collections::hash_map::Entry;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use code_moniker_core::lang::Lang;
use rayon::prelude::*;
use rustc_hash::FxHashMap;

use crate::check;
use code_moniker_workspace::environment::{
	self, IdentityResolver, IndexedSourceMaterial, ResourceCache,
};
use code_moniker_workspace::snapshot::{
	CodeIndex, LinkageSnapshot, ResourceGeneration, SymbolId, SymbolSet,
};

use crate::{RuleSetRequest, RuleSeverity};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkspaceCheckRunnerOptions {
	pub rules: PathBuf,
	pub profile: Option<String>,
	pub scheme: String,
}

impl WorkspaceCheckRunnerOptions {
	pub fn new(rules: PathBuf, profile: Option<String>, scheme: impl Into<String>) -> Self {
		Self {
			rules,
			profile,
			scheme: scheme.into(),
		}
	}
}

pub struct WorkspaceCheckRunner {
	options: WorkspaceCheckRunnerOptions,
	cache: ResourceCache,
	state: Option<WorkspaceEvaluationState>,
}

impl WorkspaceCheckRunner {
	pub fn new(options: WorkspaceCheckRunnerOptions, cache: ResourceCache) -> Self {
		Self {
			options,
			cache,
			state: None,
		}
	}

	pub fn run_check(
		&mut self,
		index: &CodeIndex,
		linkage: &LinkageSnapshot,
	) -> anyhow::Result<WorkspaceRuleDiagnostics> {
		if linkage.index_generation != index.generation {
			anyhow::bail!(
				"linkage snapshot targets index generation {}, current index is {}",
				linkage.index_generation.value(),
				index.generation.value()
			);
		}
		let material = environment::cached_index_material(&self.cache, index.generation)
			.ok_or_else(|| anyhow::anyhow!("code index material is unavailable"))?;
		let generation = environment::next_resource_generation(&self.cache);
		let collected = collect_diagnostics(
			&material,
			index,
			&self.options,
			&self.cache,
			linkage,
			self.state.as_ref(),
		)?;
		self.state = Some(collected.state);
		let mut diagnostics = WorkspaceRuleDiagnostics::with_diagnostics(
			generation,
			index.generation,
			collected.diagnostics,
			collected.reports,
		);
		diagnostics.evaluation = collected.metrics;
		Ok(diagnostics)
	}
}

struct WorkspaceEvaluationState {
	index_generation: ResourceGeneration,
	fingerprint: String,
	inventory: Arc<code_moniker_workspace::snapshot::SymbolInventoryIndex>,
	universe: SymbolSet,
	evaluation: crate::check::workspace_eval::WorkspaceEvaluation,
}

struct CollectedDiagnostics {
	diagnostics: Vec<WorkspaceRuleDiagnostic>,
	reports: Vec<crate::check::eval::RuleReport>,
	metrics: WorkspaceEvaluationMetrics,
	state: WorkspaceEvaluationState,
}

fn collect_diagnostics(
	material: &IndexedSourceMaterial,
	index: &CodeIndex,
	options: &WorkspaceCheckRunnerOptions,
	cache: &ResourceCache,
	linkage: &LinkageSnapshot,
	previous: Option<&WorkspaceEvaluationState>,
) -> anyhow::Result<CollectedDiagnostics> {
	let cfg = load_config(options)?;
	let excludes = check::UriExclusionMatcher::new(&cfg.exclude.uris);
	let identity = IdentityResolver::new(options.scheme.clone());
	let symbol_by_identity = material
		.symbols()
		.map(|(id, moniker)| (identity.moniker_uri(moniker), id))
		.collect::<std::collections::BTreeMap<_, _>>();
	let mut compiled: FxHashMap<Lang, check::CompiledRules> = FxHashMap::default();
	let included_files = material
		.files
		.iter()
		.filter(|file| !excludes.matches_path(&file.path))
		.collect::<Vec<_>>();
	for file in &included_files {
		if let Entry::Vacant(entry) = compiled.entry(file.lang) {
			entry.insert(
				check::compile_rules(&cfg, file.lang, &options.scheme)
					.map_err(|err| anyhow::anyhow!(err.to_string()))?,
			);
		}
	}
	let scheme = &options.scheme;
	let per_file_diagnostics = included_files
		.par_iter()
		.map(|file| {
			let rules = &compiled[&file.lang];
			let parsed_document = rules
				.uses_ast()
				.then(|| file.lang.parse(&file.path.to_string_lossy(), &file.source));
			let (raw, _) =
				check::eval::evaluate_and_report_compiled(check::eval::CompiledEvaluationInput {
					graph: &file.graph,
					source: &file.source,
					lang: file.lang,
					scheme,
					compiled: rules,
					requirements: None,
					parsed_document: parsed_document.as_ref(),
					include_report: false,
				});
			let violations = check::apply_suppressions(&file.graph, &file.source, raw);
			violations
				.into_iter()
				.map(|violation| diagnostic_from_violation(violation, None, &symbol_by_identity))
				.collect::<Vec<_>>()
		})
		.collect::<Vec<_>>();
	let mut diagnostics = Vec::new();
	for file_diagnostics in per_file_diagnostics {
		diagnostics.extend(file_diagnostics);
	}
	let workspace_rules =
		crate::check::workspace_eval::compile_workspace_rules(&cfg, &options.scheme)?;
	let included_symbols = included_workspace_symbols(index, &excludes);
	let fingerprint = workspace_fingerprint(&workspace_rules, &cfg);
	let (mut workspace_evaluation, metrics) =
		evaluate_workspace_snapshot(WorkspaceSnapshotEvaluationInput {
			index,
			universe: &included_symbols,
			compiled: &workspace_rules,
			fingerprint: &fingerprint,
			cache,
			linkage,
			previous,
		});
	let mut reports = std::mem::take(&mut workspace_evaluation.reports);
	let mut workspace_by_source = std::collections::BTreeMap::<
		usize,
		Vec<crate::check::workspace_eval::WorkspaceSymbolViolation>,
	>::new();
	for violation in workspace_evaluation.violations.iter().cloned() {
		workspace_by_source
			.entry(violation.source.file())
			.or_default()
			.push(violation);
	}
	for (source, workspace_violations) in workspace_by_source {
		let Some(file) = material.files.get(source) else {
			continue;
		};
		let primary_symbols = workspace_violations
			.iter()
			.filter_map(|workspace_violation| {
				Some((
					(
						workspace_violation.violation.rule_id.clone(),
						workspace_violation.violation.moniker.clone(),
					),
					workspace_violation.symbol?,
				))
			})
			.collect::<std::collections::BTreeMap<_, _>>();
		let (suppressible, violations): (Vec<_>, Vec<_>) = workspace_violations
			.into_iter()
			.partition(|violation| violation.source_suppression);
		let mut violations = violations
			.into_iter()
			.map(|violation| violation.violation)
			.collect::<Vec<_>>();
		violations.extend(check::apply_suppressions(
			&file.graph,
			&file.source,
			suppressible
				.into_iter()
				.map(|violation| violation.violation)
				.collect(),
		));
		diagnostics.extend(violations.into_iter().map(|violation| {
			let primary = primary_symbols
				.get(&(violation.rule_id.clone(), violation.moniker.clone()))
				.copied();
			diagnostic_from_violation(violation, primary, &symbol_by_identity)
		}));
	}
	realign_workspace_reports(&mut reports, &diagnostics);
	Ok(CollectedDiagnostics {
		diagnostics,
		reports,
		metrics,
		state: WorkspaceEvaluationState {
			index_generation: index.generation,
			fingerprint,
			inventory: Arc::clone(&index.inventory),
			universe: included_symbols,
			evaluation: workspace_evaluation,
		},
	})
}

fn realign_workspace_reports(
	reports: &mut [crate::check::eval::RuleReport],
	diagnostics: &[WorkspaceRuleDiagnostic],
) {
	for report in reports.iter_mut().filter(|report| report.verdict.is_some()) {
		report.violations = diagnostics
			.iter()
			.filter(|diagnostic| diagnostic.rule_id == report.rule_id)
			.count();
		report.verdict = Some(if report.violations > 0 {
			crate::check::eval::RuleVerdict::Fail
		} else if report.inconclusive.unwrap_or_default() > 0 {
			crate::check::eval::RuleVerdict::Inconclusive
		} else {
			crate::check::eval::RuleVerdict::Pass
		});
	}
}

fn included_workspace_symbols(
	index: &CodeIndex,
	excludes: &check::UriExclusionMatcher,
) -> SymbolSet {
	index
		.inventory
		.all_symbols()
		.iter()
		.filter(|ordinal| {
			index.inventory.record(*ordinal).is_some_and(|record| {
				!excludes.matches_path(Path::new(record.source_path.as_ref()))
			})
		})
		.collect()
}

fn workspace_fingerprint(
	compiled: &crate::check::workspace_eval::CompiledWorkspaceRules,
	cfg: &check::Config,
) -> String {
	format!(
		"{:?}|workspace={:?}|exclude={:?}",
		compiled.specs(),
		cfg.workspace,
		cfg.exclude.uris
	)
}

struct WorkspaceSnapshotEvaluationInput<'a> {
	index: &'a CodeIndex,
	universe: &'a SymbolSet,
	compiled: &'a crate::check::workspace_eval::CompiledWorkspaceRules,
	fingerprint: &'a str,
	cache: &'a ResourceCache,
	linkage: &'a LinkageSnapshot,
	previous: Option<&'a WorkspaceEvaluationState>,
}

fn evaluate_workspace_snapshot(
	input: WorkspaceSnapshotEvaluationInput<'_>,
) -> (
	crate::check::workspace_eval::WorkspaceEvaluation,
	WorkspaceEvaluationMetrics,
) {
	let WorkspaceSnapshotEvaluationInput {
		index,
		universe,
		compiled,
		fingerprint,
		cache,
		linkage,
		previous,
	} = input;
	if compiled.has_linkage_rules() {
		return evaluate_workspace_full(index, linkage, universe, compiled);
	}
	let Some(previous) = previous.filter(|state| state.fingerprint == fingerprint) else {
		return evaluate_workspace_full(index, linkage, universe, compiled);
	};
	if previous.index_generation == index.generation {
		return (
			previous.evaluation.clone(),
			WorkspaceEvaluationMetrics {
				mode: WorkspaceEvaluationMode::Incremental,
				dirty_symbols: 0,
				evaluated_symbols: 0,
				affected_groups: 0,
			},
		);
	}
	let Some((diff_base, diff)) = environment::cached_index_diff(cache, index.generation) else {
		return evaluate_workspace_full(index, linkage, universe, compiled);
	};
	if diff_base != previous.index_generation {
		return evaluate_workspace_full(index, linkage, universe, compiled);
	}
	let incremental = crate::check::workspace_eval::evaluate_workspace_rules_incremental(
		crate::check::workspace_eval::WorkspaceIncrementalInput {
			previous_inventory: &previous.inventory,
			current_inventory: &index.inventory,
			previous_universe: &previous.universe,
			current_universe: universe,
			diff: &diff,
			compiled,
			previous: &previous.evaluation,
		},
	);
	(
		incremental.evaluation,
		WorkspaceEvaluationMetrics {
			mode: WorkspaceEvaluationMode::Incremental,
			dirty_symbols: incremental.dirty_symbols,
			evaluated_symbols: incremental.evaluated_symbols,
			affected_groups: incremental.affected_groups,
		},
	)
}

fn evaluate_workspace_full(
	index: &CodeIndex,
	linkage: &LinkageSnapshot,
	universe: &SymbolSet,
	compiled: &crate::check::workspace_eval::CompiledWorkspaceRules,
) -> (
	crate::check::workspace_eval::WorkspaceEvaluation,
	WorkspaceEvaluationMetrics,
) {
	let evaluation = crate::check::workspace_eval::evaluate_workspace_rules_linked_in_current(
		index,
		linkage,
		universe,
		compiled,
		compiled.has_linkage_rules(),
	);
	let metrics = WorkspaceEvaluationMetrics {
		mode: WorkspaceEvaluationMode::Full,
		dirty_symbols: universe.len(),
		evaluated_symbols: universe.len(),
		affected_groups: evaluation.groups.len(),
	};
	(evaluation, metrics)
}

fn load_config(options: &WorkspaceCheckRunnerOptions) -> anyhow::Result<check::Config> {
	RuleSetRequest::with_rules(options.rules.clone(), options.scheme.clone())
		.with_profile(options.profile.clone())
		.load_config()
}

fn diagnostic_from_violation(
	violation: check::Violation,
	primary: Option<SymbolId>,
	symbol_by_identity: &std::collections::BTreeMap<String, SymbolId>,
) -> WorkspaceRuleDiagnostic {
	WorkspaceRuleDiagnostic::new(
		violation.rule_id,
		violation.severity,
		primary.or_else(|| symbol_by_identity.get(&violation.moniker).copied()),
		violation.message,
	)
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkspaceRuleDiagnostics {
	pub generation: ResourceGeneration,
	pub index_generation: ResourceGeneration,
	pub evaluation: WorkspaceEvaluationMetrics,
	pub reports: Vec<crate::check::eval::RuleReport>,
	pub errors: usize,
	pub warnings: usize,
	pub diagnostics: Vec<WorkspaceRuleDiagnostic>,
}

impl WorkspaceRuleDiagnostics {
	pub fn with_diagnostics(
		generation: ResourceGeneration,
		index_generation: ResourceGeneration,
		diagnostics: Vec<WorkspaceRuleDiagnostic>,
		reports: Vec<crate::check::eval::RuleReport>,
	) -> Self {
		let errors = diagnostics
			.iter()
			.filter(|diagnostic| diagnostic.severity.is_error())
			.count();
		let warnings = diagnostics
			.iter()
			.filter(|diagnostic| diagnostic.severity.is_warn())
			.count();
		Self {
			generation,
			index_generation,
			evaluation: WorkspaceEvaluationMetrics::full(),
			reports,
			errors,
			warnings,
			diagnostics,
		}
	}
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WorkspaceEvaluationMode {
	Full,
	Incremental,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkspaceEvaluationMetrics {
	pub mode: WorkspaceEvaluationMode,
	pub dirty_symbols: usize,
	pub evaluated_symbols: usize,
	pub affected_groups: usize,
}

impl WorkspaceEvaluationMetrics {
	fn full() -> Self {
		Self {
			mode: WorkspaceEvaluationMode::Full,
			dirty_symbols: 0,
			evaluated_symbols: 0,
			affected_groups: 0,
		}
	}
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkspaceRuleDiagnostic {
	pub rule_id: String,
	pub severity: RuleSeverity,
	pub symbol: Option<SymbolId>,
	pub message: String,
}

impl WorkspaceRuleDiagnostic {
	pub fn new(
		rule_id: impl Into<String>,
		severity: RuleSeverity,
		symbol: Option<SymbolId>,
		message: impl Into<String>,
	) -> Self {
		Self {
			rule_id: rule_id.into(),
			severity,
			symbol,
			message: message.into(),
		}
	}
}
