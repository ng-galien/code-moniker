use std::collections::{BTreeSet, HashMap};

use code_moniker_workspace::snapshot::{
	BoundedCycleRequest, BoundedPathEdge, BoundedPathEngine, CodeIndex, CycleScope, CycleWitness,
	LinkageSnapshot, SymbolOrdinal, SymbolSet,
};
use rustc_hash::FxHashMap;

use crate::check::config::{Config, ConfigError, WorkspaceCycleRuleEntry, WorkspaceCycleScope};
use crate::check::eval::{
	CompiledRuleSpec, RuleCoverage, RulePathReport, RulePathStep, RuleReport, RuleVerdict,
	Violation,
};
use crate::check::expr::{self, Node};

use super::{
	CompiledWorkspaceRules, WorkspaceEvaluation, WorkspaceSymbolViolation, classify_t1,
	render_template,
};

#[derive(Debug)]
pub(super) struct CompiledWorkspaceCycleRule {
	rule_id: String,
	members_raw: Option<String>,
	members_expanded: Option<String>,
	members: Option<Node>,
	scope: WorkspaceCycleScope,
	relation: Vec<String>,
	allow_self: bool,
	min_coverage: usize,
	max_cycles: usize,
	require_non_empty: bool,
	severity: crate::check::config::RuleSeverity,
	message: Option<String>,
	rationale: Option<String>,
	capabilities: Vec<String>,
}

pub(super) fn compile_cycles(
	cfg: &Config,
	scheme: &str,
	allowed_kinds: &[&str],
	aliases: &HashMap<String, String>,
) -> Result<Vec<CompiledWorkspaceCycleRule>, ConfigError> {
	let default_coverage = cfg.workspace.min_linkage_coverage.unwrap_or(100);
	cfg.workspace
		.cycle
		.iter()
		.enumerate()
		.map(|(index, entry)| {
			compile_cycle(
				entry,
				index,
				scheme,
				allowed_kinds,
				aliases,
				default_coverage,
			)
		})
		.collect()
}

fn compile_cycle(
	entry: &WorkspaceCycleRuleEntry,
	index: usize,
	scheme: &str,
	allowed_kinds: &[&str],
	aliases: &HashMap<String, String>,
	default_coverage: usize,
) -> Result<CompiledWorkspaceCycleRule, ConfigError> {
	let rule_id = format!("workspace.cycle.{}", entry.fallback_id(index));
	let (members, members_expanded, mut caps) = match entry.members.as_deref() {
		Some(raw) => {
			let at = format!("{rule_id}.members");
			let expanded = crate::check::config::substitute_aliases(raw, aliases, &at)?;
			let parsed = expr::parse(&expanded, scheme, allowed_kinds).map_err(|error| {
				ConfigError::InvalidExpr {
					at: at.clone(),
					error,
				}
			})?;
			let caps = classify_t1(&parsed.root, &at)?;
			(Some(parsed.root), Some(expanded), caps)
		}
		None => (None, None, Vec::new()),
	};
	caps.push("graph.cycle".to_string());
	let capabilities = caps
		.into_iter()
		.collect::<BTreeSet<_>>()
		.into_iter()
		.collect();
	Ok(CompiledWorkspaceCycleRule {
		rule_id,
		members_raw: entry.members.clone(),
		members_expanded,
		members,
		scope: entry.scope,
		relation: entry.effective_relations(),
		allow_self: entry.allow_self,
		min_coverage: entry.min_coverage.unwrap_or(default_coverage),
		max_cycles: entry.max_cycles,
		require_non_empty: entry.require_non_empty,
		severity: entry.severity,
		message: entry.message.clone(),
		rationale: entry.rationale.clone(),
		capabilities,
	})
}

pub(super) fn append_cycle_specs(
	compiled: &CompiledWorkspaceRules,
	specs: &mut Vec<CompiledRuleSpec>,
) {
	specs.extend(compiled.cycle.iter().map(|rule| {
		let scope = scope_name(rule.scope);
		let raw_members = rule.members_raw.as_deref().unwrap_or("*");
		let expanded_members = rule.members_expanded.as_deref().unwrap_or("*");
		CompiledRuleSpec {
			rule_id: rule.rule_id.clone(),
			severity: rule.severity,
			lang: "workspace".to_string(),
			root: "workspace".to_string(),
			subject: "cycle".to_string(),
			plan: "t2_linkage".to_string(),
			capabilities: rule.capabilities.clone(),
			group_by: Vec::new(),
			domain: "workspace cycles".to_string(),
			kind: None,
			expr: format!("acyclic({scope}: {raw_members})"),
			expanded_expr: format!("acyclic({scope}: {expanded_members})"),
			analysis_exprs: rule.members_raw.iter().cloned().collect(),
			message: rule.message.clone(),
			rationale: rule.rationale.clone(),
			require_doc_comment: None,
		}
	}));
}

pub(super) fn evaluate_cycle_rules(
	index: &CodeIndex,
	linkage: &LinkageSnapshot,
	universe: &SymbolSet,
	compiled: &CompiledWorkspaceRules,
	report: bool,
	evaluation: &mut WorkspaceEvaluation,
) {
	if compiled.cycle.is_empty() {
		return;
	}
	let engine = BoundedPathEngine::new(index, linkage);
	let mut atom_cache = FxHashMap::default();
	for rule in &compiled.cycle {
		let selected = match &rule.members {
			Some(node) => super::eval_node(node, &index.inventory, universe, &mut atom_cache),
			None => universe.clone(),
		};
		let mut violation_set = SymbolSet::new();
		if selected.is_empty() {
			let verdict = if rule.require_non_empty {
				RuleVerdict::Fail
			} else {
				RuleVerdict::Inconclusive
			};
			if verdict == RuleVerdict::Fail
				&& let Some(anchor) = universe.iter().next()
			{
				violation_set.insert(anchor);
				append_empty_violation(evaluation, index, rule, anchor);
			}
			evaluation
				.violation_sets
				.insert(rule.rule_id.clone(), violation_set);
			if report {
				evaluation.reports.push(RuleReport {
					rule_id: rule.rule_id.clone(),
					severity: rule.severity,
					domain: "workspace cycles".to_string(),
					evaluated: 0,
					matches: 0,
					violations: usize::from(verdict == RuleVerdict::Fail),
					antecedent_matches: None,
					warning: (verdict == RuleVerdict::Inconclusive).then(|| {
						"workspace cycle result is inconclusive: empty_member_selector".to_string()
					}),
					inconclusive: Some(usize::from(verdict == RuleVerdict::Inconclusive)),
					verdict: Some(verdict),
					coverage: Some(RuleCoverage {
						total: 0,
						decided: 0,
						resolved: 0,
						external: 0,
						candidate: 0,
						dynamic: 0,
						blocked: 0,
						unresolved: 0,
						percent: 100,
						min_percent: rule.min_coverage,
					}),
					path: Some(RulePathReport {
						expectation: "acyclic".to_string(),
						relation: rule.relation.clone(),
						max_depth: 0,
						max_symbols: 0,
						max_edges: 0,
						max_pairs: 0,
						min_coverage: rule.min_coverage,
						source_symbols: 0,
						target_symbols: 0,
						via_symbols: 0,
						evaluated_pairs: 0,
						explored_symbols: 0,
						explored_edges: 0,
						depth_limit_reached: false,
						symbol_limit_reached: false,
						edge_limit_reached: false,
						pair_limit_reached: false,
						reasons: vec!["empty_member_selector".to_string()],
						witness: Vec::new(),
					}),
				});
			}
			continue;
		}
		let Some(engine) = engine.as_ref() else {
			evaluation
				.violation_sets
				.insert(rule.rule_id.clone(), violation_set);
			if report {
				evaluation
					.reports
					.push(unavailable_report(rule, selected.len()));
			}
			continue;
		};
		let Some(search) = engine.cycles(BoundedCycleRequest {
			members: &selected,
			relations: &rule.relation,
			scope: match rule.scope {
				WorkspaceCycleScope::Module => CycleScope::Module,
				WorkspaceCycleScope::Symbol => CycleScope::Symbol,
			},
			allow_self: rule.allow_self,
			max_cycles: rule.max_cycles,
		}) else {
			evaluation
				.violation_sets
				.insert(rule.rule_id.clone(), violation_set);
			if report {
				evaluation
					.reports
					.push(unavailable_report(rule, selected.len()));
			}
			continue;
		};

		let mut first_witness = Vec::new();
		for (cycle_idx, witness) in search.cycles.iter().enumerate() {
			let steps = witness_steps(index, witness);
			if cycle_idx == 0 {
				first_witness = steps.clone();
			}
			if let Some(anchor) = append_cycle_violation(evaluation, index, rule, witness, &steps) {
				violation_set.insert(anchor);
			}
		}

		let coverage_percent = search.coverage.percent();
		let mut reasons = Vec::new();
		if search.truncated {
			reasons.push("cycle_limit".to_string());
		}
		let verdict = if !search.cycles.is_empty() {
			RuleVerdict::Fail
		} else if coverage_percent < rule.min_coverage {
			reasons.push("coverage_below_threshold".to_string());
			RuleVerdict::Inconclusive
		} else {
			RuleVerdict::Pass
		};

		evaluation
			.violation_sets
			.insert(rule.rule_id.clone(), violation_set);
		if report {
			let coverage = RuleCoverage {
				total: search.coverage.total,
				decided: search.coverage.decided,
				resolved: search.coverage.resolved,
				external: search.coverage.external,
				candidate: search.coverage.candidate,
				dynamic: search.coverage.dynamic,
				blocked: search.coverage.manifest_blocked,
				unresolved: search.coverage.unresolved,
				percent: coverage_percent,
				min_percent: rule.min_coverage,
			};
			evaluation.reports.push(RuleReport {
				rule_id: rule.rule_id.clone(),
				severity: rule.severity,
				domain: "workspace cycles".to_string(),
				evaluated: search.explored_nodes,
				matches: usize::from(verdict == RuleVerdict::Pass),
				violations: search.cycles.len(),
				antecedent_matches: None,
				warning: (verdict == RuleVerdict::Inconclusive).then(|| {
					format!(
						"workspace cycle result is inconclusive: {}",
						reasons.join(", ")
					)
				}),
				inconclusive: Some(usize::from(verdict == RuleVerdict::Inconclusive)),
				verdict: Some(verdict),
				coverage: Some(coverage),
				path: Some(RulePathReport {
					expectation: "acyclic".to_string(),
					relation: rule.relation.clone(),
					max_depth: 0,
					max_symbols: 0,
					max_edges: 0,
					max_pairs: 0,
					min_coverage: rule.min_coverage,
					source_symbols: selected.len(),
					target_symbols: selected.len(),
					via_symbols: 0,
					evaluated_pairs: search.total_scc_count,
					explored_symbols: search.explored_nodes,
					explored_edges: search.explored_edges,
					depth_limit_reached: false,
					symbol_limit_reached: false,
					edge_limit_reached: false,
					pair_limit_reached: search.truncated,
					reasons,
					witness: first_witness,
				}),
			});
		}
	}
}

fn unavailable_report(rule: &CompiledWorkspaceCycleRule, selected: usize) -> RuleReport {
	RuleReport {
		rule_id: rule.rule_id.clone(),
		severity: rule.severity,
		domain: "workspace cycles".to_string(),
		evaluated: 0,
		matches: 0,
		violations: 0,
		antecedent_matches: None,
		warning: Some(
			"workspace cycle result is inconclusive: cycle_index_unavailable".to_string(),
		),
		inconclusive: Some(1),
		verdict: Some(RuleVerdict::Inconclusive),
		coverage: None,
		path: Some(RulePathReport {
			expectation: "acyclic".to_string(),
			relation: rule.relation.clone(),
			max_depth: 0,
			max_symbols: 0,
			max_edges: 0,
			max_pairs: 0,
			min_coverage: rule.min_coverage,
			source_symbols: selected,
			target_symbols: selected,
			via_symbols: 0,
			evaluated_pairs: 0,
			explored_symbols: 0,
			explored_edges: 0,
			depth_limit_reached: false,
			symbol_limit_reached: false,
			edge_limit_reached: false,
			pair_limit_reached: false,
			reasons: vec!["cycle_index_unavailable".to_string()],
			witness: Vec::new(),
		}),
	}
}

fn append_empty_violation(
	evaluation: &mut WorkspaceEvaluation,
	index: &CodeIndex,
	rule: &CompiledWorkspaceCycleRule,
	anchor: SymbolOrdinal,
) {
	let Some(record) = index.inventory.record(anchor) else {
		return;
	};
	let scope = scope_name(rule.scope);
	let explanation = rule.message.as_deref().map(|message| {
		render_template(
			message,
			&[("cycle", "no witness"), ("length", "0"), ("scope", scope)],
		)
	});
	evaluation.violations.push(WorkspaceSymbolViolation {
		source: record.source,
		symbol: Some(record.id),
		source_suppression: true,
		violation: Violation {
			rule_id: rule.rule_id.clone(),
			severity: rule.severity,
			moniker: record.identity.to_string(),
			srcset: (!record.srcset.is_empty()).then(|| record.srcset.to_string()),
			kind: record.kind.to_string(),
			lines: record.line_range.unwrap_or((0, 0)),
			message: "workspace cycle rule failed: empty_member_selector".to_string(),
			explanation,
		},
	});
}

fn append_cycle_violation(
	evaluation: &mut WorkspaceEvaluation,
	index: &CodeIndex,
	rule: &CompiledWorkspaceCycleRule,
	witness: &CycleWitness,
	steps: &[RulePathStep],
) -> Option<SymbolOrdinal> {
	let first_edge = witness.edges.first()?;
	let anchor = index.inventory.catalog().ordinal(&first_edge.source)?;
	let record = index.inventory.record(anchor)?;
	let label = cycle_label(rule.scope, index, witness, steps);
	let length = witness.edges.len().to_string();
	let scope = scope_name(rule.scope);
	let explanation = rule.message.as_deref().map(|message| {
		render_template(
			message,
			&[("cycle", &label), ("length", &length), ("scope", scope)],
		)
	});
	let lines = steps
		.first()
		.and_then(|step| step.line_range)
		.or(record.line_range)
		.unwrap_or((0, 0));
	evaluation.violations.push(WorkspaceSymbolViolation {
		source: record.source,
		symbol: Some(record.id),
		source_suppression: true,
		violation: Violation {
			rule_id: rule.rule_id.clone(),
			severity: rule.severity,
			moniker: record.identity.to_string(),
			srcset: (!record.srcset.is_empty()).then(|| record.srcset.to_string()),
			kind: record.kind.to_string(),
			lines,
			message: format!("workspace cycle detected ({scope}, length {length}): {label}"),
			explanation,
		},
	});
	Some(anchor)
}

fn witness_steps(index: &CodeIndex, witness: &CycleWitness) -> Vec<RulePathStep> {
	witness
		.edges
		.iter()
		.filter_map(|edge: &BoundedPathEdge| {
			let source_ordinal = index.inventory.catalog().ordinal(&edge.source)?;
			let target_ordinal = index.inventory.catalog().ordinal(&edge.target)?;
			let source = index.inventory.record(source_ordinal)?;
			let target = index.inventory.record(target_ordinal)?;
			let reference = index
				.references
				.file_records(edge.reference.file())
				.get(edge.reference.reference())
				.filter(|reference| reference.id == edge.reference)?;
			Some(RulePathStep {
				source: source.identity.to_string(),
				target: target.identity.to_string(),
				relation: reference.kind.to_string(),
				reference: reference.id.to_string(),
				file: source.source_path.to_string(),
				line_range: reference.line_range,
			})
		})
		.collect()
}

fn cycle_label(
	scope: WorkspaceCycleScope,
	index: &CodeIndex,
	witness: &CycleWitness,
	steps: &[RulePathStep],
) -> String {
	if witness.edges.is_empty() {
		return "no witness".to_string();
	}
	match scope {
		WorkspaceCycleScope::Module => {
			let mut labels = Vec::with_capacity(witness.edges.len() + 1);
			for edge in &witness.edges {
				let source = index
					.inventory
					.catalog()
					.ordinal(&edge.source)
					.and_then(|ord| index.inventory.record(ord))
					.map(|rec| rec.source_path.to_string())
					.unwrap_or_else(|| edge.source.to_string());
				labels.push(source);
			}
			let closing = index
				.inventory
				.catalog()
				.ordinal(&witness.edges[0].source)
				.and_then(|ord| index.inventory.record(ord))
				.map(|rec| rec.source_path.to_string())
				.unwrap_or_else(|| witness.edges[0].source.to_string());
			labels.push(closing);
			labels.join(" -> ")
		}
		WorkspaceCycleScope::Symbol => {
			if steps.is_empty() {
				return "no witness".to_string();
			}
			let mut labels = Vec::with_capacity(steps.len() + 1);
			labels.push(steps[0].source.clone());
			labels.extend(steps.iter().map(|step| step.target.clone()));
			labels.join(" -> ")
		}
	}
}

fn scope_name(scope: WorkspaceCycleScope) -> &'static str {
	match scope {
		WorkspaceCycleScope::Module => "module",
		WorkspaceCycleScope::Symbol => "symbol",
	}
}
