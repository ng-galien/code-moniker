// code-moniker: ignore-file[smell-clone-reflex]
// Rule compilation builds owned executable specs from borrowed configuration entries.
use std::cell::{Cell, LazyCell, OnceCell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

mod collection;
pub(in crate::check) mod indexed;
mod layout;
mod local;
mod metrics;
mod pairs;
pub(in crate::check) mod stats;
mod value;

use crate::check::config::{Config, ConfigError, KindRules, RuleSeverity, config_section};
use crate::check::expr::{
	self, Atom, Domain, Lhs, LhsExpr, Node, NumberExpr, Op, QuantKind, Rhs, SegmentScope,
	VerticalLayout,
};
use code_moniker_core::core::code_graph::{CodeGraph, DefRecord, Position};
use code_moniker_core::core::kinds::{KIND_COMMENT, REF_CALLS, REF_METHOD_CALL};
use code_moniker_core::core::moniker::query::bare_callable_name;
use code_moniker_core::core::shape::Shape;
use code_moniker_core::core::uri::{UriConfig, to_uri};
use code_moniker_core::lang::{Lang, ParsedDocument};
use code_moniker_workspace::lines::line_range;
use rustc_hash::FxHashMap;

use collection::{collection_has_pair_binding, eval_collection_comparison, eval_collection_size};
use layout::eval_vertical_layout;
use local::{
	AggregateEval, AstScopeError, AstScopeIndex, DomainItem, ast_scope_index, domain_items,
	eval_aggregate, eval_ast_item, eval_domain_item_node, eval_entropy, eval_mode,
	project_def_lhs_value,
};
use metrics::eval_metric;
use pairs::{eval_pair_count, eval_pair_quantifier};
use value::{Operand, Value, apply_op, apply_op_values, number_expr_label};

type AstItemsByDef<'a> = RefCell<HashMap<usize, Result<Rc<AstScopeIndex<'a>>, AstScopeError>>>;

fn is_call_ref_kind(kind: &[u8]) -> bool {
	matches!(kind, REF_CALLS | REF_METHOD_CALL)
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Violation {
	pub rule_id: String,
	pub severity: RuleSeverity,
	pub moniker: String,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub srcset: Option<String>,
	pub kind: String,
	#[serde(serialize_with = "serialize_lines")]
	pub lines: (u32, u32),
	pub message: String,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub explanation: Option<String>,
}

fn serialize_lines<S: serde::Serializer>(v: &(u32, u32), s: S) -> Result<S::Ok, S::Error> {
	use serde::ser::SerializeTuple;
	let mut t = s.serialize_tuple(2)?;
	t.serialize_element(&v.0)?;
	t.serialize_element(&v.1)?;
	t.end()
}

#[cfg(test)]
pub(crate) fn evaluate(
	graph: &CodeGraph,
	source: &str,
	lang: Lang,
	cfg: &Config,
	scheme: &str,
) -> Result<Vec<Violation>, ConfigError> {
	let compiled = compile_rules(cfg, lang, scheme)?;
	Ok(evaluate_compiled(graph, source, lang, scheme, &compiled))
}

/// Build the compiled rule set for a single `lang`. Parses every rule
/// expression, resolves aliases. Call once per language and reuse across
/// many files of that language — the eval pipeline is shaped so the heavy
/// work happens here, not per-file.
pub fn compile_rules(cfg: &Config, lang: Lang, scheme: &str) -> Result<CompiledRules, ConfigError> {
	CompiledRules::for_lang(cfg, lang, scheme)
}

pub fn evaluate_compiled(
	graph: &CodeGraph,
	source: &str,
	lang: Lang,
	scheme: &str,
	compiled: &CompiledRules,
) -> Vec<Violation> {
	evaluate_compiled_with_requirements(graph, source, lang, scheme, compiled, None)
}

pub(in crate::check) trait RequirementResolver: Sync {
	fn exists(&self, pattern: &str, source: &DefRecord, scheme: &str) -> bool;
	fn descendant_defs<'a>(&'a self, _owner: &DefRecord, _inner: &Domain) -> Vec<&'a DefRecord> {
		Vec::new()
	}
}

pub(in crate::check) fn evaluate_compiled_with_requirements(
	graph: &CodeGraph,
	source: &str,
	lang: Lang,
	scheme: &str,
	compiled: &CompiledRules,
	requirements: Option<&dyn RequirementResolver>,
) -> Vec<Violation> {
	evaluate_and_report_compiled(CompiledEvaluationInput {
		graph,
		source,
		lang,
		scheme,
		compiled,
		requirements,
		parsed_document: None,
		include_report: false,
	})
	.0
}

pub(in crate::check) struct CompiledEvaluationInput<'a> {
	pub graph: &'a CodeGraph,
	pub source: &'a str,
	pub lang: Lang,
	pub scheme: &'a str,
	pub compiled: &'a CompiledRules,
	pub requirements: Option<&'a dyn RequirementResolver>,
	pub parsed_document: Option<&'a ParsedDocument>,
	pub include_report: bool,
}

pub(in crate::check) fn evaluate_and_report_compiled(
	input: CompiledEvaluationInput<'_>,
) -> (Vec<Violation>, Vec<RuleReport>) {
	with_eval_ctx(&input, |ctx| {
		if input.include_report {
			evaluate_and_report_with_ctx(input.graph, input.lang, input.compiled, ctx)
		} else {
			let violations = evaluate_with_ctx(input.graph, input.compiled, ctx);
			(violations, Vec::new())
		}
	})
}

fn with_eval_ctx<T>(
	input: &CompiledEvaluationInput<'_>,
	evaluate: impl FnOnce(&EvalCtx<'_, '_>) -> T,
) -> T {
	let owned_document = (input.compiled.uses_ast() && input.parsed_document.is_none())
		.then(|| input.lang.parse("", input.source));
	let ast_document = input.parsed_document.or(owned_document.as_ref());
	let need_doc_anchors = input.compiled.needs_doc_anchors();
	let (defs_by_kind, defs_by_shape) = if input.include_report {
		index_defs_by_kind_and_shape(input.graph)
	} else {
		(HashMap::new(), HashMap::new())
	};
	let ctx = EvalCtx {
		graph: input.graph,
		requirements: input.requirements,
		source: input.source,
		lang: input.lang,
		ast_document,
		uri_cfg: UriConfig {
			scheme: input.scheme,
		},
		parent_counts: on_demand(input.graph, parent_counts_by_kind),
		children_by_parent: on_demand(input.graph, children_by_parent),
		out_refs_by_source: on_demand(input.graph, out_refs_by_source),
		in_refs_by_target: on_demand(input.graph, in_refs_by_target),
		defs_by_kind,
		defs_by_shape,
		comment_ends: if need_doc_anchors {
			comment_end_bytes(input.graph)
		} else {
			Vec::new()
		},
		doc_anchors: if need_doc_anchors {
			doc_anchors_by_def(input.graph)
		} else {
			HashMap::new()
		},
		def_index: OnceCell::new(),
		ast_scope_error: Cell::new(None),
		ast_items_by_def: RefCell::new(HashMap::new()),
		ast_cached_nodes: Cell::new(0),
	};
	evaluate(&ctx)
}

type DefKindShapeIndexes<'g> = (
	HashMap<&'g [u8], Vec<usize>>,
	HashMap<&'static str, Vec<usize>>,
);

fn index_defs_by_kind_and_shape(graph: &CodeGraph) -> DefKindShapeIndexes<'_> {
	let mut by_kind: HashMap<&[u8], Vec<usize>> = HashMap::new();
	let mut by_shape: HashMap<&'static str, Vec<usize>> = HashMap::new();
	for (idx, def) in graph.defs().enumerate() {
		by_kind.entry(def.kind.as_ref()).or_default().push(idx);
		if let Some(shape) = def.shape() {
			by_shape.entry(shape.as_str()).or_default().push(idx);
		}
	}
	(by_kind, by_shape)
}

fn evaluate_with_ctx(
	graph: &CodeGraph,
	compiled: &CompiledRules,
	ctx: &EvalCtx<'_, '_>,
) -> Vec<Violation> {
	let mut out = Vec::new();

	for (idx, d) in graph.defs().enumerate() {
		let Ok(kind_str) = std::str::from_utf8(&d.kind) else {
			continue;
		};
		let kind_rules = compiled.for_kind(kind_str);
		if let Some(rules) = kind_rules {
			let target = RuleTarget {
				scope: DefScope { record: d, idx },
				kind: kind_str,
			};
			for rule in &rules.rules {
				eval_rule(rule, d, idx, kind_str, ctx, &mut out);
			}
			check_require_doc_comment(target, rules, ctx, &mut out);
		}
		if let Some(shape) = d.shape()
			&& let Some(rules) = compiled.for_shape(shape)
		{
			for rule in &rules.rules {
				if rule.explicit_id
					&& kind_rules
						.is_some_and(|kind_rules| kind_rules.has_explicit_rule_id(&rule.id))
				{
					continue;
				}
				eval_shape_rule(rule, d, idx, kind_str, ctx, &mut out);
			}
			if kind_rules.is_none_or(|kind_rules| kind_rules.require_doc_for_vis.is_none())
				&& let Some(rule_id) = &rules.require_doc_rule_id
			{
				let target = RuleTarget {
					scope: DefScope { record: d, idx },
					kind: kind_str,
				};
				check_require_doc_comment_with_id(target, rules, rule_id.clone(), ctx, &mut out);
			}
		}
	}

	for r in graph.refs() {
		for rule in &compiled.refs {
			eval_ref_rule(rule, r, graph, ctx, &mut out);
		}
	}

	out
}
#[derive(Debug, Clone, Copy, Eq, PartialEq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RuleVerdict {
	Pass,
	Fail,
	Inconclusive,
}

#[derive(Debug, Clone, Eq, PartialEq, serde::Serialize)]
pub struct RuleCoverage {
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

#[derive(Debug, Clone, Eq, PartialEq, serde::Serialize)]
pub struct RulePathStep {
	pub source: String,
	pub target: String,
	pub relation: String,
	pub reference: String,
	pub file: String,
	pub line_range: Option<(u32, u32)>,
}

#[derive(Debug, Clone, Eq, PartialEq, serde::Serialize)]
pub struct RulePathReport {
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
	pub witness: Vec<RulePathStep>,
}

#[derive(Debug, Clone, Eq, PartialEq, serde::Serialize)]
pub struct RuleReport {
	pub rule_id: String,
	pub severity: RuleSeverity,
	pub domain: String,
	pub evaluated: usize,
	pub matches: usize,
	pub violations: usize,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub antecedent_matches: Option<usize>,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub warning: Option<String>,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub inconclusive: Option<usize>,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub verdict: Option<RuleVerdict>,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub coverage: Option<RuleCoverage>,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub path: Option<RulePathReport>,
}

pub fn rule_report_compiled(
	graph: &CodeGraph,
	source: &str,
	lang: Lang,
	scheme: &str,
	compiled: &CompiledRules,
) -> Vec<RuleReport> {
	rule_report_compiled_with_requirements(graph, source, lang, scheme, compiled, None)
}

pub(in crate::check) fn rule_report_compiled_with_requirements(
	graph: &CodeGraph,
	source: &str,
	lang: Lang,
	scheme: &str,
	compiled: &CompiledRules,
	requirements: Option<&dyn RequirementResolver>,
) -> Vec<RuleReport> {
	evaluate_and_report_compiled(CompiledEvaluationInput {
		graph,
		source,
		lang,
		scheme,
		compiled,
		requirements,
		parsed_document: None,
		include_report: true,
	})
	.1
}

fn evaluate_and_report_with_ctx(
	graph: &CodeGraph,
	lang: Lang,
	compiled: &CompiledRules,
	ctx: &EvalCtx<'_, '_>,
) -> (Vec<Violation>, Vec<RuleReport>) {
	let mut violations = Vec::new();
	let mut reports = Vec::new();
	eval_and_report_kind_rules(&mut violations, &mut reports, graph, lang, ctx, compiled);
	eval_and_report_shape_rules(&mut violations, &mut reports, graph, ctx, compiled);
	eval_and_report_ref_rules(&mut violations, &mut reports, graph, ctx, compiled);
	reports.sort_by(|a, b| a.rule_id.cmp(&b.rule_id));
	(violations, reports)
}

fn eval_and_report_kind_rules(
	violations: &mut Vec<Violation>,
	reports: &mut Vec<RuleReport>,
	graph: &CodeGraph,
	lang: Lang,
	ctx: &EvalCtx<'_, '_>,
	compiled: &CompiledRules,
) {
	for (kind, rules) in &compiled.by_kind {
		let def_idxs = ctx
			.defs_by_kind
			.get(kind.as_bytes())
			.map(Vec::as_slice)
			.unwrap_or(&[]);
		for rule in &rules.rules {
			let full_id = rule_id(lang, kind, &rule.id);
			let mut report = RuleReport::new(full_id.clone(), kind.clone(), rule);
			for &idx in def_idxs {
				let d = graph.def_at(idx);
				report.evaluated += 1;
				let target = RuleTarget {
					scope: DefScope { record: d, idx },
					kind,
				};
				eval_single_def_rule(rule, target, &full_id, ctx, &mut report, violations);
			}
			if rule.ast_kind_names.is_some() && report.evaluated == 0 {
				report.warning = Some("AST rule subject population is empty".to_string());
			}
			reports.push(report);
		}
		if rules.require_doc_for_vis.is_some() {
			let full_id = rule_id(lang, kind, "require_doc_comment");
			let mut report = RuleReport::new_require_doc(full_id.clone(), kind.clone());
			for &idx in def_idxs {
				let d = graph.def_at(idx);
				report.evaluated += 1;
				let target = RuleTarget {
					scope: DefScope { record: d, idx },
					kind,
				};
				let outcome = eval_require_doc_comment(d, idx, rules, ctx).map_or(
					NodeOutcome::NotApplicable,
					|has_doc| {
						if has_doc {
							NodeOutcome::Pass
						} else {
							NodeOutcome::Fail(Failure {
								atom_raw: "require_doc_comment".to_string(),
								lhs_label: "doc_comment".to_string(),
								actual: "missing".to_string(),
								expected: "present".to_string(),
								def_idx: None,
								position: None,
								details: None,
							})
						}
					},
				);
				if matches!(outcome, NodeOutcome::Fail(_)) {
					check_require_doc_comment_with_id(
						target,
						rules,
						full_id.clone(),
						ctx,
						violations,
					);
				}
				report.record(outcome, None);
			}
			reports.push(report);
		}
	}
}

fn eval_and_report_shape_rules(
	violations: &mut Vec<Violation>,
	reports: &mut Vec<RuleReport>,
	graph: &CodeGraph,
	ctx: &EvalCtx<'_, '_>,
	compiled: &CompiledRules,
) {
	for (shape, rules) in &compiled.by_shape {
		let def_idxs = ctx
			.defs_by_shape
			.get(shape.as_str())
			.map(Vec::as_slice)
			.unwrap_or(&[]);
		for rule in &rules.rules {
			let mut report =
				RuleReport::new(rule.rule_id.clone(), format!("shape:{shape} defs"), rule);
			for &idx in def_idxs {
				let d = graph.def_at(idx);
				let Ok(kind_str) = std::str::from_utf8(&d.kind) else {
					continue;
				};
				if compiled.for_kind(kind_str).is_some_and(|kind_rules| {
					rule.explicit_id && kind_rules.has_explicit_rule_id(&rule.id)
				}) {
					continue;
				}
				report.evaluated += 1;
				let target = RuleTarget {
					scope: DefScope { record: d, idx },
					kind: kind_str,
				};
				eval_single_def_rule(rule, target, &rule.rule_id, ctx, &mut report, violations);
			}
			if rule.ast_kind_names.is_some() && report.evaluated == 0 {
				report.warning = Some("AST rule subject population is empty".to_string());
			}
			reports.push(report);
		}
		if let Some(rule_id) = &rules.require_doc_rule_id {
			let mut report =
				RuleReport::new_require_doc(rule_id.clone(), format!("shape:{shape} defs"));
			for &idx in def_idxs {
				let d = graph.def_at(idx);
				let Ok(kind_str) = std::str::from_utf8(&d.kind) else {
					continue;
				};
				if compiled
					.for_kind(kind_str)
					.is_some_and(|kind_rules| kind_rules.require_doc_for_vis.is_some())
				{
					continue;
				}
				report.evaluated += 1;
				let target = RuleTarget {
					scope: DefScope { record: d, idx },
					kind: kind_str,
				};
				let outcome = eval_require_doc_comment(d, idx, rules, ctx).map_or(
					NodeOutcome::NotApplicable,
					|has_doc| {
						if has_doc {
							NodeOutcome::Pass
						} else {
							NodeOutcome::Fail(Failure {
								atom_raw: "require_doc_comment".to_string(),
								lhs_label: "doc_comment".to_string(),
								actual: "missing".to_string(),
								expected: "present".to_string(),
								def_idx: None,
								position: None,
								details: None,
							})
						}
					},
				);
				if matches!(outcome, NodeOutcome::Fail(_)) {
					check_require_doc_comment_with_id(
						target,
						rules,
						rule_id.clone(),
						ctx,
						violations,
					);
				}
				report.record(outcome, None);
			}
			reports.push(report);
		}
	}
}

fn eval_and_report_ref_rules(
	violations: &mut Vec<Violation>,
	reports: &mut Vec<RuleReport>,
	graph: &CodeGraph,
	ctx: &EvalCtx<'_, '_>,
	compiled: &CompiledRules,
) {
	for rule in &compiled.refs {
		let mut report = RuleReport::new(rule.rule_id.clone(), "refs".to_string(), rule);
		for r in graph.refs() {
			report.evaluated += 1;
			let (outcome, premise) = eval_ref_rule_with_premise(&rule.root, r, ctx);
			if let NodeOutcome::Fail(f) = &outcome {
				violations.push(build_ref_violation(rule, r, f, graph, ctx));
			}
			report.record(outcome, premise);
		}
		reports.push(report);
	}
}

fn eval_single_def_rule(
	rule: &CompiledRule,
	target: RuleTarget<'_>,
	rule_id: &str,
	ctx: &EvalCtx<'_, '_>,
	report: &mut RuleReport,
	violations: &mut Vec<Violation>,
) {
	let (result, premise) =
		eval_compiled_rule_with_premise(rule, target.scope.record, target.scope.idx, ctx);
	if matches!(premise, Some(Truth::Pass)) {
		report.antecedent_matches = Some(report.antecedent_matches.unwrap_or(0) + 1);
	}
	match result {
		Ok(NodeOutcome::Pass) => {
			if premise.is_none() || matches!(premise, Some(Truth::Pass)) {
				report.matches += 1;
			}
		}
		Ok(NodeOutcome::NotApplicable) => {}
		Ok(NodeOutcome::Fail(failure)) => {
			report.violations += 1;
			violations.push(build_def_violation(
				rule,
				target,
				rule_id.to_string(),
				failure,
				ctx,
			));
		}
		Err(error) => {
			report.record_inconclusive(&format!("AST evaluation is inconclusive: {error}"));
			let failure = ast_scope_failure(rule, target.scope.record, error);
			violations.push(build_def_violation(
				rule,
				target,
				rule_id.to_string(),
				failure,
				ctx,
			));
		}
	}
}

impl RuleReport {
	fn new(rule_id: String, domain: String, rule: &CompiledRule) -> Self {
		Self {
			rule_id,
			severity: rule.severity,
			domain,
			evaluated: 0,
			matches: 0,
			violations: 0,
			antecedent_matches: implication_premise(rule).map(|_| 0),
			warning: None,
			inconclusive: None,
			verdict: None,
			coverage: None,
			path: None,
		}
	}

	fn new_require_doc(rule_id: String, domain: String) -> Self {
		Self {
			rule_id,
			severity: RuleSeverity::Error,
			domain,
			evaluated: 0,
			matches: 0,
			violations: 0,
			antecedent_matches: None,
			warning: None,
			inconclusive: None,
			verdict: None,
			coverage: None,
			path: None,
		}
	}

	fn record(&mut self, outcome: NodeOutcome, premise: Option<Truth>) {
		if matches!(premise, Some(Truth::Pass)) {
			self.antecedent_matches = Some(self.antecedent_matches.unwrap_or(0) + 1);
		}
		match outcome {
			NodeOutcome::Pass => {
				if premise.is_none() || matches!(premise, Some(Truth::Pass)) {
					self.matches += 1;
				}
			}
			NodeOutcome::Fail(_) => self.violations += 1,
			NodeOutcome::NotApplicable => {}
		}
	}

	fn record_inconclusive(&mut self, warning: &str) {
		self.inconclusive = Some(self.inconclusive.unwrap_or_default() + 1);
		self.warning.get_or_insert_with(|| warning.to_string());
	}
}

fn implication_premise(rule: &CompiledRule) -> Option<&Node> {
	match &rule.root {
		Node::Implies(premise, _) => Some(premise),
		_ => None,
	}
}

/// Graph index built by the first rule that reads it, if any does.
type OnDemand<'g, T> = LazyCell<T, Box<dyn FnOnce() -> T + 'g>>;

fn on_demand<'g, T>(graph: &'g CodeGraph, build: fn(&'g CodeGraph) -> T) -> OnDemand<'g, T>
where
	T: 'g,
{
	LazyCell::new(Box::new(move || build(graph)))
}

struct EvalCtx<'g, 'src> {
	graph: &'g CodeGraph,
	requirements: Option<&'g dyn RequirementResolver>,
	source: &'src str,
	lang: Lang,
	ast_document: Option<&'src ParsedDocument>,
	uri_cfg: UriConfig<'src>,
	parent_counts: OnDemand<'g, FxHashMap<(usize, &'g [u8]), u32>>,
	children_by_parent: OnDemand<'g, FxHashMap<usize, Vec<usize>>>,
	out_refs_by_source: OnDemand<'g, FxHashMap<usize, Vec<usize>>>,
	in_refs_by_target: OnDemand<'g, FxHashMap<&'g [u8], Vec<usize>>>,
	defs_by_kind: HashMap<&'g [u8], Vec<usize>>,
	defs_by_shape: HashMap<&'static str, Vec<usize>>,
	comment_ends: Vec<u32>,
	doc_anchors: HashMap<usize, u32>,
	def_index: OnceCell<HashMap<Vec<u8>, usize>>,
	ast_scope_error: Cell<Option<AstScopeError>>,
	ast_items_by_def: AstItemsByDef<'src>,
	ast_cached_nodes: Cell<usize>,
}

#[derive(Debug)]
struct CompiledRule {
	id: String,
	explicit_id: bool,
	rule_id: String,
	raw_expr: String,
	expanded_expr: String,
	root: Node,
	ast_kind_names: Option<Vec<String>>,
	severity: RuleSeverity,
	message: Option<String>,
	rationale: Option<String>,
}

#[derive(Default)]
struct CompiledKindRules {
	rules: Vec<CompiledRule>,
	require_doc_for_vis: Option<String>,
	require_doc_rule_id: Option<String>,
}

pub struct CompiledRules {
	by_kind: HashMap<String, CompiledKindRules>,
	by_shape: HashMap<String, CompiledKindRules>,
	refs: Vec<CompiledRule>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct CompiledRuleSpec {
	pub rule_id: String,
	pub severity: RuleSeverity,
	pub lang: String,
	pub root: String,
	pub subject: String,
	pub plan: String,
	pub capabilities: Vec<String>,
	pub group_by: Vec<String>,
	pub domain: String,
	pub kind: Option<String>,
	pub expr: String,
	pub expanded_expr: String,
	#[serde(skip)]
	pub analysis_exprs: Vec<String>,
	pub message: Option<String>,
	#[serde(skip_serializing_if = "Option::is_none")]
	pub rationale: Option<String>,
	pub require_doc_comment: Option<String>,
}

impl CompiledRules {
	fn for_lang(cfg: &Config, lang: Lang, scheme: &str) -> Result<Self, ConfigError> {
		compile_rules_for_lang(cfg, lang, scheme)
	}

	fn for_kind(&self, kind: &str) -> Option<&CompiledKindRules> {
		self.by_kind.get(kind)
	}

	fn for_shape(&self, shape: Shape) -> Option<&CompiledKindRules> {
		self.by_shape.get(shape.as_str())
	}

	pub fn specs(&self, lang: Lang) -> Vec<CompiledRuleSpec> {
		compiled_rule_specs(self, lang)
	}

	pub(in crate::check) fn uses_ast(&self) -> bool {
		self.by_kind
			.values()
			.chain(self.by_shape.values())
			.flat_map(|rules| &rules.rules)
			.chain(&self.refs)
			.any(|rule| rule.ast_kind_names.is_some())
	}

	fn needs_doc_anchors(&self) -> bool {
		self.by_kind
			.values()
			.chain(self.by_shape.values())
			.any(|rules| rules.require_doc_for_vis.is_some())
	}
}

fn compile_rules_for_lang(
	cfg: &Config,
	lang: Lang,
	scheme: &str,
) -> Result<CompiledRules, ConfigError> {
	let section = config_section(lang);
	let allowed = crate::check::config::allowed_kinds_for(lang);
	let aliases = crate::check::config::resolve_aliases(&cfg.aliases)?;
	let mut by_kind: HashMap<String, CompiledKindRules> = HashMap::new();
	let mut by_shape: HashMap<String, CompiledKindRules> = HashMap::new();
	let mut per_lang_refs: Vec<&crate::check::config::RuleEntry> = Vec::new();
	for (kind, rules) in cfg.for_lang(lang).kinds.iter() {
		if kind == "refs" {
			per_lang_refs.extend(rules.rules.iter());
			continue;
		}
		by_kind.insert(
			kind.clone(),
			compile(rules, section, kind, scheme, &allowed, &aliases)?,
		);
	}
	for (kind, rules) in cfg.default.kinds.iter() {
		if kind == "refs" {
			continue;
		}
		if !allowed.contains(&kind.as_str()) {
			continue;
		}
		if !by_kind.contains_key(kind.as_str()) {
			by_kind.insert(
				kind.clone(),
				compile(rules, "default", kind, scheme, &allowed, &aliases)?,
			);
		}
	}
	compile_shape_rules_into(
		&mut by_shape,
		&cfg.shape,
		"shape",
		scheme,
		&allowed,
		&aliases,
	)?;
	compile_shape_rules_into(
		&mut by_shape,
		&cfg.for_lang(lang).shape,
		&format!("{section}.shape"),
		scheme,
		&allowed,
		&aliases,
	)?;
	let mut refs = Vec::with_capacity(cfg.refs.rules.len() + per_lang_refs.len());
	for (idx, entry) in cfg.refs.rules.iter().enumerate() {
		let id = entry.fallback_id(idx);
		let at = format!("refs.{id}");
		refs.push(compile_rule_entry(
			entry, id, at, scheme, &allowed, &aliases,
		)?);
	}
	for (idx, entry) in per_lang_refs.iter().enumerate() {
		let id = entry.fallback_id(idx);
		let at = format!("{section}.refs.{id}");
		refs.push(compile_rule_entry(
			entry, id, at, scheme, &allowed, &aliases,
		)?);
	}
	let compiled = CompiledRules {
		by_kind,
		by_shape,
		refs,
	};
	validate_ast_kind_names(&compiled, lang)?;
	Ok(compiled)
}

fn validate_ast_kind_names(rules: &CompiledRules, lang: Lang) -> Result<(), ConfigError> {
	if let Some(rule) = rules.refs.iter().find(|rule| rule.ast_kind_names.is_some()) {
		return Err(ConfigError::InvalidExpr {
			at: rule.rule_id.clone(),
			error: expr::ParseError::BadExpr {
				expr: rule.expanded_expr.clone(),
				msg: "the ast domain requires a definition subject, not a reference".to_string(),
			},
		});
	}
	let document = lang.parse("", "");
	let language = document.primary().language();
	let frontmatter = (lang == Lang::Astro).then(|| Lang::Ts.parse("", ""));
	let frontmatter_language = frontmatter.as_ref().map(|doc| doc.primary().language());
	for rule in rules
		.by_kind
		.values()
		.chain(rules.by_shape.values())
		.flat_map(|rules| &rules.rules)
	{
		let Some(kind) = rule.ast_kind_names.as_ref().and_then(|kinds| {
			kinds.iter().find(|kind| {
				!language_has_named_kind(&language, kind)
					&& !frontmatter_language
						.as_ref()
						.is_some_and(|language| language_has_named_kind(language, kind))
			})
		}) else {
			continue;
		};
		return Err(ConfigError::InvalidExpr {
			at: rule.rule_id.clone(),
			error: expr::ParseError::BadExpr {
				expr: rule.expanded_expr.clone(),
				msg: format!("unknown AST kind `{kind}` for `{}`", lang.tag()),
			},
		});
	}
	Ok(())
}

fn language_has_named_kind(language: &tree_sitter::Language, expected: &str) -> bool {
	(0..language.node_kind_count()).any(|id| {
		let Ok(id) = u16::try_from(id) else {
			return false;
		};
		language.node_kind_is_named(id) && language.node_kind_for_id(id) == Some(expected)
	})
}

fn compiled_rule_specs(rules: &CompiledRules, lang: Lang) -> Vec<CompiledRuleSpec> {
	let mut out = Vec::new();
	for (kind, rules) in &rules.by_kind {
		for rule in &rules.rules {
			out.push(CompiledRuleSpec {
				rule_id: rule_id(lang, kind, &rule.id),
				lang: lang.tag().to_string(),
				root: "local".to_string(),
				subject: "symbol".to_string(),
				plan: "t0_local".to_string(),
				capabilities: rule_capabilities(rule),
				group_by: Vec::new(),
				domain: format!("{kind} defs"),
				kind: Some(kind.clone()),
				expr: rule.raw_expr.clone(),
				expanded_expr: rule.expanded_expr.clone(),
				analysis_exprs: vec![rule.raw_expr.clone()],
				message: rule.message.clone(),
				severity: rule.severity,
				rationale: rule.rationale.clone(),
				require_doc_comment: None,
			});
		}
		if let Some(value) = &rules.require_doc_for_vis {
			out.push(CompiledRuleSpec {
				rule_id: rule_id(lang, kind, "require_doc_comment"),
				lang: lang.tag().to_string(),
				root: "local".to_string(),
				subject: "symbol".to_string(),
				plan: "t0_local".to_string(),
				capabilities: vec!["doc_comment".to_string()],
				group_by: Vec::new(),
				domain: format!("{kind} defs"),
				kind: Some(kind.clone()),
				expr: format!("require_doc_comment = \"{value}\""),
				expanded_expr: format!("require_doc_comment = \"{value}\""),
				analysis_exprs: Vec::new(),
				message: None,
				severity: RuleSeverity::Error,
				rationale: None,
				require_doc_comment: Some(value.clone()),
			});
		}
	}
	for (shape, rules) in &rules.by_shape {
		for rule in &rules.rules {
			out.push(CompiledRuleSpec {
				rule_id: rule.rule_id.clone(),
				lang: lang.tag().to_string(),
				root: "local".to_string(),
				subject: "symbol".to_string(),
				plan: "t0_local".to_string(),
				capabilities: rule_capabilities(rule),
				group_by: Vec::new(),
				domain: format!("shape:{shape} defs"),
				kind: None,
				expr: rule.raw_expr.clone(),
				expanded_expr: rule.expanded_expr.clone(),
				analysis_exprs: vec![rule.raw_expr.clone()],
				message: rule.message.clone(),
				severity: rule.severity,
				rationale: rule.rationale.clone(),
				require_doc_comment: None,
			});
		}
		if let (Some(value), Some(rule_id)) =
			(&rules.require_doc_for_vis, &rules.require_doc_rule_id)
		{
			out.push(CompiledRuleSpec {
				rule_id: rule_id.clone(),
				lang: lang.tag().to_string(),
				root: "local".to_string(),
				subject: "symbol".to_string(),
				plan: "t0_local".to_string(),
				capabilities: vec!["doc_comment".to_string()],
				group_by: Vec::new(),
				domain: format!("shape:{shape} defs"),
				kind: None,
				expr: format!("require_doc_comment = \"{value}\""),
				expanded_expr: format!("require_doc_comment = \"{value}\""),
				analysis_exprs: Vec::new(),
				message: None,
				severity: RuleSeverity::Error,
				rationale: None,
				require_doc_comment: Some(value.clone()),
			});
		}
	}
	for rule in &rules.refs {
		out.push(CompiledRuleSpec {
			rule_id: rule.rule_id.clone(),
			lang: lang.tag().to_string(),
			root: "local".to_string(),
			subject: "reference".to_string(),
			plan: "t0_local".to_string(),
			capabilities: rule_capabilities(rule),
			group_by: Vec::new(),
			domain: "refs".to_string(),
			kind: None,
			expr: rule.raw_expr.clone(),
			expanded_expr: rule.expanded_expr.clone(),
			analysis_exprs: vec![rule.raw_expr.clone()],
			message: rule.message.clone(),
			severity: rule.severity,
			rationale: rule.rationale.clone(),
			require_doc_comment: None,
		});
	}
	out.sort_by(|a, b| a.rule_id.cmp(&b.rule_id));
	out
}

fn rule_capabilities(rule: &CompiledRule) -> Vec<String> {
	if rule.ast_kind_names.is_some() {
		vec!["ast".to_string()]
	} else {
		Vec::new()
	}
}

fn compile_rule_entry(
	entry: &crate::check::config::RuleEntry,
	id: String,
	at: String,
	scheme: &str,
	allowed_kinds: &[&str],
	aliases: &HashMap<String, String>,
) -> Result<CompiledRule, ConfigError> {
	let expanded = crate::check::config::substitute_aliases(&entry.expr, aliases, &at)?;
	let parsed = expr::parse(&expanded, scheme, allowed_kinds).map_err(|error| {
		ConfigError::InvalidExpr {
			at: at.clone(),
			error,
		}
	})?;
	let ast_kind_names = compile_ast_analysis(&parsed.root, &at, &expanded)?;
	Ok(CompiledRule {
		id,
		explicit_id: entry.id.is_some(),
		rule_id: at,
		raw_expr: entry.expr.clone(),
		expanded_expr: expanded,
		root: parsed.root,
		ast_kind_names,
		message: entry.message.clone(),
		severity: entry.severity,
		rationale: entry.rationale.clone(),
	})
}

fn compile(
	rules: &KindRules,
	section: &str,
	kind: &str,
	scheme: &str,
	allowed_kinds: &[&str],
	aliases: &HashMap<String, String>,
) -> Result<CompiledKindRules, ConfigError> {
	let mut compiled = Vec::with_capacity(rules.rules.len());
	for (idx, entry) in rules.rules.iter().enumerate() {
		let id = entry.fallback_id(idx);
		let at = format!("{section}.{kind}.{id}");
		let expanded = crate::check::config::substitute_aliases(&entry.expr, aliases, &at)?;
		let parsed = expr::parse(&expanded, scheme, allowed_kinds).map_err(|error| {
			ConfigError::InvalidExpr {
				at: at.clone(),
				error,
			}
		})?;
		let ast_kind_names = compile_ast_analysis(&parsed.root, &at, &expanded)?;
		compiled.push(CompiledRule {
			id,
			explicit_id: entry.id.is_some(),
			rule_id: at,
			raw_expr: entry.expr.clone(),
			expanded_expr: expanded,
			root: parsed.root,
			ast_kind_names,
			message: entry.message.clone(),
			severity: entry.severity,
			rationale: entry.rationale.clone(),
		});
	}
	Ok(CompiledKindRules {
		rules: compiled,
		require_doc_for_vis: rules.require_doc_comment.clone(),
		require_doc_rule_id: rules
			.require_doc_comment
			.as_ref()
			.map(|_| format!("{section}.{kind}.require_doc_comment")),
	})
}

fn compile_ast_analysis(
	root: &Node,
	at: &str,
	expression: &str,
) -> Result<Option<Vec<String>>, ConfigError> {
	root.ast_kind_names()
		.map_err(|reason| ConfigError::InvalidExpr {
			at: at.to_string(),
			error: expr::ParseError::BadExpr {
				expr: expression.to_string(),
				msg: reason.to_string(),
			},
		})
}

fn compile_shape_rules_into(
	dst: &mut HashMap<String, CompiledKindRules>,
	src: &HashMap<String, KindRules>,
	section: &str,
	scheme: &str,
	allowed_kinds: &[&str],
	aliases: &HashMap<String, String>,
) -> Result<(), ConfigError> {
	for (shape, rules) in src {
		let compiled = compile(rules, section, shape, scheme, allowed_kinds, aliases)?;
		match dst.get_mut(shape) {
			Some(existing) => merge_compiled_kind_rules(existing, compiled),
			None => {
				dst.insert(shape.clone(), compiled);
			}
		}
	}
	Ok(())
}

fn merge_compiled_kind_rules(base: &mut CompiledKindRules, ov: CompiledKindRules) {
	for rule in ov.rules {
		match rule
			.explicit_id
			.then(|| {
				base.rules
					.iter()
					.position(|r| r.explicit_id && r.id == rule.id)
			})
			.flatten()
		{
			Some(idx) => base.rules[idx] = rule,
			None => base.rules.push(rule),
		}
	}
	if ov.require_doc_for_vis.is_some() {
		base.require_doc_for_vis = ov.require_doc_for_vis;
		base.require_doc_rule_id = ov.require_doc_rule_id;
	}
}

impl CompiledKindRules {
	fn has_explicit_rule_id(&self, id: &str) -> bool {
		self.rules
			.iter()
			.any(|rule| rule.explicit_id && rule.id == id)
	}
}

fn rule_id(lang: Lang, kind: &str, rule: &str) -> String {
	format!("{}.{}.{}", config_section(lang), kind, rule)
}

fn lines_of(d: &DefRecord, source: &str) -> (u32, u32) {
	match d.position {
		Some((s, e)) => line_range(source, s, e),
		None => (0, 0),
	}
}

fn def_name(d: &DefRecord) -> Option<String> {
	let last = d.moniker.as_view().segments().last()?;
	let bare = bare_callable_name(last.name);
	std::str::from_utf8(bare).ok().map(|s| s.to_string())
}

fn render_template(tpl: &str, vars: &[(&str, &str)]) -> String {
	let mut out = tpl.to_string();
	for (k, v) in vars {
		let placeholder = format!("{{{k}}}");
		if out.contains(&placeholder) {
			out = out.replace(&placeholder, v);
		}
	}
	out
}

#[derive(Clone, Copy)]
struct DefScope<'a> {
	record: &'a DefRecord,
	idx: usize,
}

#[derive(Clone, Copy)]
struct RuleTarget<'a> {
	scope: DefScope<'a>,
	kind: &'a str,
}

fn eval_rule(
	rule: &CompiledRule,
	d: &DefRecord,
	def_idx: usize,
	kind: &str,
	ctx: &EvalCtx<'_, '_>,
	out: &mut Vec<Violation>,
) {
	let target = RuleTarget {
		scope: DefScope {
			record: d,
			idx: def_idx,
		},
		kind,
	};
	eval_rule_with_id(rule, target, rule_id(ctx.lang, kind, &rule.id), ctx, out);
}

fn eval_shape_rule(
	rule: &CompiledRule,
	d: &DefRecord,
	def_idx: usize,
	kind: &str,
	ctx: &EvalCtx<'_, '_>,
	out: &mut Vec<Violation>,
) {
	let target = RuleTarget {
		scope: DefScope {
			record: d,
			idx: def_idx,
		},
		kind,
	};
	eval_rule_with_id(rule, target, rule.rule_id.clone(), ctx, out);
}

fn eval_rule_with_id(
	rule: &CompiledRule,
	target: RuleTarget<'_>,
	rule_id: String,
	ctx: &EvalCtx<'_, '_>,
	out: &mut Vec<Violation>,
) {
	let failure = match eval_compiled_rule(rule, target.scope.record, target.scope.idx, ctx) {
		Ok(NodeOutcome::Pass | NodeOutcome::NotApplicable) => return,
		Ok(NodeOutcome::Fail(f)) => f,
		Err(error) => ast_scope_failure(rule, target.scope.record, error),
	};
	out.push(build_def_violation(rule, target, rule_id, failure, ctx));
}

fn build_def_violation(
	rule: &CompiledRule,
	target: RuleTarget<'_>,
	rule_id: String,
	failure: Failure,
	ctx: &EvalCtx<'_, '_>,
) -> Violation {
	let Failure {
		atom_raw,
		lhs_label,
		actual,
		expected,
		def_idx,
		position,
		details,
	} = failure;
	let diagnostic = def_idx
		.map(|idx| ctx.graph.def_at(idx))
		.unwrap_or(target.scope.record);
	let diagnostic_kind = std::str::from_utf8(&diagnostic.kind).unwrap_or(target.kind);
	let name = def_name(diagnostic).unwrap_or_default();
	let name_snake = to_snake_case(&name);
	let moniker = to_uri(&diagnostic.moniker, &ctx.uri_cfg);
	let (start_line, end_line) = position
		.map(|(start, end)| line_range(ctx.source, start, end))
		.unwrap_or_else(|| lines_of(diagnostic, ctx.source));
	let message = format!(
		"{diagnostic_kind} `{name}` fails `{atom_raw}` ({lhs_label} = {actual}, expected {expected})",
	);
	let explanation = rule
		.message
		.as_ref()
		.map(|tpl| {
			let mut rendered = render_template(
				tpl,
				&[
					("name", &name),
					("name.snake", &name_snake),
					("kind", diagnostic_kind),
					("moniker", &moniker),
					("expr", &rule.raw_expr),
					("actual", &actual),
					("value", &actual),
					("expected", &expected),
					("pattern", &expected),
					("lines", &actual),
					("limit", &expected),
					("count", &actual),
				],
			);
			if let Some(details) = &details {
				if !rendered.is_empty() {
					rendered.push('\n');
				}
				rendered.push_str(details);
			}
			rendered
		})
		.or(details);
	Violation {
		rule_id,
		severity: rule.severity,
		moniker,
		srcset: non_empty(first_segment_name(&target.scope.record.moniker, b"srcset")),
		kind: diagnostic_kind.to_string(),
		lines: (start_line, end_line),
		message,
		explanation,
	}
}

fn eval_compiled_rule_with_premise(
	rule: &CompiledRule,
	d: &DefRecord,
	def_idx: usize,
	ctx: &EvalCtx<'_, '_>,
) -> (Result<NodeOutcome, AstScopeError>, Option<Truth>) {
	ctx.ast_scope_error.set(None);
	let (outcome, premise) = match &rule.root {
		Node::Implies(premise, consequent) => {
			let premise_outcome: Truth = eval_node(premise, d, def_idx, ctx);
			let overall = match premise_outcome {
				Truth::Pass => eval_node(consequent, d, def_idx, ctx),
				Truth::Fail => NodeOutcome::Pass,
				Truth::NotApplicable => NodeOutcome::NotApplicable,
			};
			(overall, Some(premise_outcome))
		}
		_ => (eval_node(&rule.root, d, def_idx, ctx), None),
	};
	let ast_scope_error = ctx.ast_scope_error.take();
	let result = if matches!(outcome, NodeOutcome::NotApplicable)
		&& let Some(error) = ast_scope_error
	{
		Err(error)
	} else {
		Ok(outcome)
	};
	(result, premise)
}

fn eval_compiled_rule(
	rule: &CompiledRule,
	d: &DefRecord,
	def_idx: usize,
	ctx: &EvalCtx<'_, '_>,
) -> Result<NodeOutcome, AstScopeError> {
	ctx.ast_scope_error.set(None);
	let outcome = eval_node(&rule.root, d, def_idx, ctx);
	let ast_scope_error = ctx.ast_scope_error.take();
	if matches!(outcome, NodeOutcome::NotApplicable)
		&& let Some(error) = ast_scope_error
	{
		return Err(error);
	}
	Ok(outcome)
}

fn record_ast_scope_error(ctx: &EvalCtx<'_, '_>, error: AstScopeError) {
	if ctx.ast_scope_error.get().is_none() {
		ctx.ast_scope_error.set(Some(error));
	}
}

fn ast_scope_failure(rule: &CompiledRule, d: &DefRecord, error: AstScopeError) -> Failure {
	Failure {
		atom_raw: rule.raw_expr.clone(),
		lhs_label: "ast".to_string(),
		actual: error.to_string(),
		expected: "analyzable AST scope".to_string(),
		def_idx: None,
		position: d.position,
		details: Some(format!("AST evaluation is unavailable: {error}")),
	}
}

fn eval_ref_rule(
	rule: &CompiledRule,
	r: &code_moniker_core::core::code_graph::RefRecord,
	graph: &CodeGraph,
	ctx: &EvalCtx<'_, '_>,
	out: &mut Vec<Violation>,
) {
	let NodeOutcome::Fail(failure) = eval_ref_node(&rule.root, r, ctx) else {
		return;
	};
	out.push(build_ref_violation(rule, r, &failure, graph, ctx));
}

fn eval_ref_rule_with_premise(
	root: &Node,
	r: &code_moniker_core::core::code_graph::RefRecord,
	ctx: &EvalCtx<'_, '_>,
) -> (NodeOutcome, Option<Truth>) {
	match root {
		Node::Implies(premise, consequent) => {
			let premise_outcome: Truth = eval_ref_node(premise, r, ctx);
			let overall = match premise_outcome {
				Truth::Pass => eval_ref_node(consequent, r, ctx),
				Truth::Fail => NodeOutcome::Pass,
				Truth::NotApplicable => NodeOutcome::NotApplicable,
			};
			(overall, Some(premise_outcome))
		}
		_ => (eval_ref_node(root, r, ctx), None),
	}
}

fn build_ref_violation(
	rule: &CompiledRule,
	r: &code_moniker_core::core::code_graph::RefRecord,
	failure: &Failure,
	graph: &CodeGraph,
	ctx: &EvalCtx<'_, '_>,
) -> Violation {
	let Failure {
		atom_raw,
		lhs_label,
		actual,
		expected,
		def_idx: _,
		position: _,
		details,
	} = failure;
	let source_def = graph.def_at(r.source);
	let source_uri = to_uri(&source_def.moniker, &ctx.uri_cfg);
	let target_uri = to_uri(&r.target, &ctx.uri_cfg);
	let ref_kind = std::str::from_utf8(&r.kind).unwrap_or_default();
	let (start_line, end_line) = match r.position {
		Some((s, e)) => line_range(ctx.source, s, e),
		None => (0, 0),
	};
	let message = format!(
		"ref {ref_kind} {source_uri} → {target_uri} fails `{atom_raw}` ({lhs_label} = {actual}, expected {expected})"
	);
	let source_name = name_of(&source_def.moniker).unwrap_or_default();
	let source_kind = last_segment_kind(&source_def.moniker).unwrap_or_default();
	let source_shape = shape_name_of_last_segment(&source_def.moniker);
	let target_name = name_of(&r.target).unwrap_or_default();
	let target_kind = last_segment_kind(&r.target).unwrap_or_default();
	let target_shape = shape_name_of_last_segment(&r.target);
	let explanation = rule
		.message
		.as_ref()
		.map(|tpl| {
			let mut rendered = render_template(
				tpl,
				&[
					("kind", ref_kind),
					("source.name", &source_name),
					("source.kind", &source_kind),
					("source.shape", &source_shape),
					("source.moniker", &source_uri),
					("target.name", &target_name),
					("target.kind", &target_kind),
					("target.shape", &target_shape),
					("target.moniker", &target_uri),
					("atom", atom_raw),
					("actual", actual),
					("expected", expected),
				],
			);
			if let Some(details) = details {
				if !rendered.is_empty() {
					rendered.push('\n');
				}
				rendered.push_str(details);
			}
			rendered
		})
		.or_else(|| details.clone());
	Violation {
		rule_id: rule.rule_id.clone(),
		severity: rule.severity,
		moniker: target_uri,
		srcset: non_empty(first_segment_name(
			&graph.def_at(r.source).moniker,
			b"srcset",
		)),
		kind: ref_kind.to_string(),
		lines: (start_line, end_line),
		message,
		explanation,
	}
}

fn eval_ref_node<O: Verdict>(
	node: &Node,
	r: &code_moniker_core::core::code_graph::RefRecord,
	ctx: &EvalCtx<'_, '_>,
) -> O {
	eval_ref_node_with_current(node, r, r, ctx)
}

fn eval_ref_node_with_current<O: Verdict>(
	node: &Node,
	r: &code_moniker_core::core::code_graph::RefRecord,
	current: &code_moniker_core::core::code_graph::RefRecord,
	ctx: &EvalCtx<'_, '_>,
) -> O {
	walk_node(
		node,
		&|a| eval_ref_atom(a, r, current, ctx),
		&|kind, domain, filter| eval_quantifier_ref(kind, domain, filter, r, ctx),
		&|_| NodeOutcome::NotApplicable,
		&|_| NodeOutcome::NotApplicable,
	)
}

fn eval_ref_atom(
	atom: &Atom,
	r: &code_moniker_core::core::code_graph::RefRecord,
	current: &code_moniker_core::core::code_graph::RefRecord,
	ctx: &EvalCtx<'_, '_>,
) -> AtomOutcome {
	if let (LhsExpr::Collection(left), Op::Subset | Op::Prefix, Rhs::Collection(right)) =
		(&atom.lhs, atom.op, &atom.rhs)
	{
		if collection_has_pair_binding(left) || collection_has_pair_binding(right) {
			return AtomOutcome::NotApplicable;
		}
		return if eval_collection_comparison(
			left,
			right,
			r.source,
			current.source,
			ctx,
			atom.op == Op::Prefix,
		) {
			AtomOutcome::Pass
		} else {
			AtomOutcome::Fail {
				actual: Operand::Text("collection mismatch".to_string()),
				expected: Operand::Text(format!("{:?}", atom.op)),
				position: None,
			}
		};
	}
	let Some(value) = eval_ref_lhs_expr_value(&atom.lhs, r, ctx) else {
		return AtomOutcome::NotApplicable;
	};
	if let Rhs::Projection(other) = &atom.rhs {
		let Some(rhs_val) = resolve_ref_lhs(*other, r, ctx) else {
			return AtomOutcome::NotApplicable;
		};
		return apply_op_values(value, atom.op, rhs_val);
	}
	if let Rhs::CurrentProjection(other) = &atom.rhs {
		let Some(rhs_val) = resolve_ref_lhs(*other, current, ctx) else {
			return AtomOutcome::NotApplicable;
		};
		return apply_op_values(value, atom.op, rhs_val);
	}
	if let Rhs::Number(expr) = &atom.rhs {
		let Some(rhs_val) = eval_number_expr_ref(expr, r, ctx).map(Value::Number) else {
			return AtomOutcome::NotApplicable;
		};
		return apply_op_values(value, atom.op, rhs_val);
	}
	apply_op(value, atom)
}

fn eval_ref_lhs_expr_value(
	lhs: &LhsExpr,
	r: &code_moniker_core::core::code_graph::RefRecord,
	ctx: &EvalCtx<'_, '_>,
) -> Option<Value> {
	match lhs {
		LhsExpr::Attr(lhs) => resolve_ref_lhs(*lhs, r, ctx),
		LhsExpr::SegmentOf { scope, kind } => match scope {
			SegmentScope::Def => None,
			SegmentScope::Source => {
				let source_def = ctx.graph.def_at(r.source);
				Some(Value::Str(first_segment_name(
					&source_def.moniker,
					kind.as_bytes(),
				)))
			}
			SegmentScope::Target => {
				Some(Value::Str(first_segment_name(&r.target, kind.as_bytes())))
			}
		},
		LhsExpr::Number(expr) => eval_number_expr_ref(expr, r, ctx).map(Value::Number),
		LhsExpr::Collection(_) | LhsExpr::Mode(_) | LhsExpr::PairProjection(_) => None,
	}
}

fn eval_quantifier_ref(
	kind: QuantKind,
	domain: &Domain,
	filter: &Node,
	r: &code_moniker_core::core::code_graph::RefRecord,
	ctx: &EvalCtx<'_, '_>,
) -> NodeOutcome {
	let items = ref_domain_items(domain, r, ctx);
	if items.is_empty() {
		return match kind {
			QuantKind::All | QuantKind::None => NodeOutcome::Pass,
			QuantKind::Any => NodeOutcome::Fail(Failure {
				atom_raw: format!("any({})", domain_debug_label(domain)),
				lhs_label: "any".to_string(),
				actual: "0 matches".to_string(),
				expected: "at least one".to_string(),
				def_idx: None,
				position: None,
				details: None,
			}),
		};
	}
	let mut matched = 0usize;
	for item in items {
		let outcome = match item {
			DomainItem::Ast { .. } => NodeOutcome::NotApplicable,
			DomainItem::Ref { record } => eval_ref_node_with_current(filter, record, r, ctx),
			DomainItem::Def {
				idx: Some(idx),
				def,
			} => eval_node_with_self(filter, def, idx, r.source, ctx),
			DomainItem::Def { idx: None, def } => eval_external_def_node(filter, def, ctx),
			DomainItem::Segment { kind, name } => eval_node_segment(filter, kind, name),
		};
		if matches!(outcome, NodeOutcome::Pass) {
			matched += 1;
			if kind == QuantKind::Any {
				return NodeOutcome::Pass;
			}
		} else if matches!(outcome, NodeOutcome::Fail(_)) && kind == QuantKind::All {
			return outcome;
		}
	}
	match kind {
		QuantKind::Any => NodeOutcome::Fail(Failure {
			atom_raw: format!("any({})", domain_debug_label(domain)),
			lhs_label: "any".to_string(),
			actual: format!("{matched} matches"),
			expected: "at least one".to_string(),
			def_idx: None,
			position: None,
			details: None,
		}),
		QuantKind::All => NodeOutcome::Pass,
		QuantKind::None if matched == 0 => NodeOutcome::Pass,
		QuantKind::None => NodeOutcome::Fail(Failure {
			atom_raw: format!("none({})", domain_debug_label(domain)),
			lhs_label: "none".to_string(),
			actual: format!("{matched} matches"),
			expected: "0 matches".to_string(),
			def_idx: None,
			position: None,
			details: None,
		}),
	}
}

fn ref_domain_items<'a>(
	domain: &Domain,
	r: &code_moniker_core::core::code_graph::RefRecord,
	ctx: &'a EvalCtx<'_, '_>,
) -> Vec<DomainItem<'a>> {
	match domain {
		Domain::Ast => Vec::new(),
		Domain::SourceOutRefs | Domain::OutRefs => ctx
			.out_refs_by_source
			.get(&r.source)
			.into_iter()
			.flatten()
			.map(|idx| DomainItem::Ref {
				record: ctx.graph.ref_at(*idx),
			})
			.collect(),
		Domain::SourceInRefs | Domain::InRefs => {
			let source = ctx.graph.def_at(r.source);
			let key = source.moniker.as_encoded();
			ctx.in_refs_by_target
				.get(key)
				.into_iter()
				.flatten()
				.map(|idx| DomainItem::Ref {
					record: ctx.graph.ref_at(*idx),
				})
				.collect()
		}
		Domain::TargetOutRefs => {
			let Some(target_idx) = local_def_index(&r.target, ctx) else {
				return Vec::new();
			};
			ctx.out_refs_by_source
				.get(&target_idx)
				.into_iter()
				.flatten()
				.map(|idx| DomainItem::Ref {
					record: ctx.graph.ref_at(*idx),
				})
				.collect()
		}
		Domain::TargetInRefs => {
			if local_def_index(&r.target, ctx).is_none() {
				return Vec::new();
			}
			ctx.in_refs_by_target
				.get(r.target.as_encoded())
				.into_iter()
				.flatten()
				.map(|idx| DomainItem::Ref {
					record: ctx.graph.ref_at(*idx),
				})
				.collect()
		}
		Domain::SourceAncestorOutRefs => ancestor_ref_items(r.source, ctx, true),
		Domain::SourceAncestorInRefs => ancestor_ref_items(r.source, ctx, false),
		Domain::Segments => ctx
			.graph
			.def_at(r.source)
			.moniker
			.as_view()
			.segments()
			.map(|seg| DomainItem::Segment {
				kind: seg.kind,
				name: seg.name,
			})
			.collect(),
		Domain::Children(_) | Domain::ChildrenByShape(_) | Domain::Descendants(_) => {
			domain_items(domain, r.source, ctx)
		}
		Domain::Pairs(_) => Vec::new(),
	}
}

fn domain_debug_label(domain: &Domain) -> &'static str {
	match domain {
		Domain::Ast => "ast",
		Domain::Children(_) => "children",
		Domain::ChildrenByShape(_) => "shape",
		Domain::Descendants(_) => "descendants",
		Domain::Pairs(_) => "pairs",
		Domain::Segments => "segment",
		Domain::OutRefs => "out_refs",
		Domain::InRefs => "in_refs",
		Domain::SourceOutRefs => "source.out_refs",
		Domain::SourceInRefs => "source.in_refs",
		Domain::TargetOutRefs => "target.out_refs",
		Domain::TargetInRefs => "target.in_refs",
		Domain::SourceAncestorOutRefs => "source.ancestors.out_refs",
		Domain::SourceAncestorInRefs => "source.ancestors.in_refs",
	}
}

fn ancestor_ref_items<'a>(
	def_idx: usize,
	ctx: &'a EvalCtx<'_, '_>,
	outgoing: bool,
) -> Vec<DomainItem<'a>> {
	ancestor_ref_indexes(def_idx, ctx, outgoing)
		.into_iter()
		.map(|ref_idx| DomainItem::Ref {
			record: ctx.graph.ref_at(ref_idx),
		})
		.collect()
}

fn ancestor_ref_indexes(def_idx: usize, ctx: &EvalCtx<'_, '_>, outgoing: bool) -> Vec<usize> {
	let mut items = Vec::new();
	let mut parent = ctx.graph.def_at(def_idx).parent;
	while let Some(idx) = parent {
		if outgoing {
			if let Some(refs) = ctx.out_refs_by_source.get(&idx) {
				items.extend(refs.iter().copied());
			}
		} else {
			let key = ctx.graph.def_at(idx).moniker.as_encoded();
			if let Some(refs) = ctx.in_refs_by_target.get(key) {
				items.extend(refs.iter().copied());
			}
		}
		parent = ctx.graph.def_at(idx).parent;
	}
	items
}

fn resolve_ref_lhs(
	lhs: Lhs,
	r: &code_moniker_core::core::code_graph::RefRecord,
	ctx: &EvalCtx<'_, '_>,
) -> Option<Value> {
	let graph = ctx.graph;
	let source_def = graph.def_at(r.source);
	Some(match lhs {
		Lhs::Kind => Value::Str(std::str::from_utf8(&r.kind).ok()?.to_string()),
		Lhs::Confidence => Value::Str(std::str::from_utf8(&r.confidence).ok()?.to_string()),
		Lhs::StartLine => {
			let (s, e) = r.position?;
			let (sl, _) = line_range(ctx.source, s, e);
			Value::Number(sl as f64)
		}
		Lhs::EndLine => {
			let (s, e) = r.position?;
			let (_, el) = line_range(ctx.source, s, e);
			Value::Number(el as f64)
		}
		Lhs::StartByte => {
			let (s, _) = r.position?;
			Value::Number(s as f64)
		}
		Lhs::EndByte => {
			let (_, e) = r.position?;
			Value::Number(e as f64)
		}
		Lhs::Text => Value::Str(ref_text(r, ctx)?),
		Lhs::Moniker | Lhs::SourceMoniker => Value::Moniker(source_def.moniker.clone()),
		Lhs::ParentMoniker => Value::Moniker(source_def.moniker.parent()?),
		Lhs::SourceParentMoniker => Value::Moniker(source_def.moniker.parent()?),
		Lhs::ParentName => Value::Str(name_of(&source_def.moniker.parent()?)?),
		Lhs::ParentKind => Value::Str(last_segment_kind(&source_def.moniker.parent()?)?),
		Lhs::TargetMoniker => Value::Moniker(r.target.clone()),
		Lhs::TargetParentMoniker => Value::Moniker(r.target.parent()?),
		Lhs::Signature | Lhs::SourceSignature => {
			Value::Str(String::from_utf8_lossy(&source_def.signature).into_owned())
		}
		Lhs::TargetSignature => Value::Str(
			String::from_utf8_lossy(&ctx.graph.def_at(local_def_index(&r.target, ctx)?).signature)
				.into_owned(),
		),
		Lhs::SourceName => Value::Str(name_of(&source_def.moniker)?),
		Lhs::TargetName => Value::Str(name_of(&r.target)?),
		Lhs::SourceKind => Value::Str(last_segment_kind(&source_def.moniker)?),
		Lhs::TargetKind => Value::Str(last_segment_kind(&r.target)?),
		Lhs::Shape | Lhs::SourceShape => Value::Str(
			shape_of_last_segment(&source_def.moniker)?
				.as_str()
				.to_string(),
		),
		Lhs::TargetShape => Value::Str(shape_of_last_segment(&r.target)?.as_str().to_string()),
		Lhs::Srcset | Lhs::SourceSrcset => {
			Value::Str(first_segment_name(&source_def.moniker, b"srcset"))
		}
		Lhs::TargetSrcset => Value::Str(first_segment_name(&r.target, b"srcset")),
		Lhs::ParentShape => {
			let segs: Vec<_> = source_def.moniker.as_view().segments().collect();
			if segs.len() < 2 {
				return None;
			}
			let parent_kind = segs[segs.len() - 2].kind;
			Value::Str(
				code_moniker_core::core::shape::shape_of(parent_kind)?
					.as_str()
					.to_string(),
			)
		}
		Lhs::SourceVisibility => Value::Str(
			std::str::from_utf8(&source_def.visibility)
				.ok()?
				.to_string(),
		),
		Lhs::TargetVisibility => {
			let def = resolve_local_def(graph, &r.target)?;
			Value::Str(std::str::from_utf8(&def.visibility).ok()?.to_string())
		}
		Lhs::Name
		| Lhs::Visibility
		| Lhs::Lines
		| Lhs::Depth
		| Lhs::Operator
		| Lhs::Field
		| Lhs::Ancestors
		| Lhs::Children
		| Lhs::SegmentName
		| Lhs::SegmentKind => return None,
	})
}

fn ref_text(
	r: &code_moniker_core::core::code_graph::RefRecord,
	ctx: &EvalCtx<'_, '_>,
) -> Option<String> {
	let (start, end) = r.position?;
	ctx.source
		.get(start as usize..end as usize)
		.map(ToString::to_string)
}

fn name_of(m: &code_moniker_core::core::moniker::Moniker) -> Option<String> {
	let last = m.as_view().segments().last()?;
	let bare = code_moniker_core::core::moniker::query::bare_callable_name(last.name);
	std::str::from_utf8(bare).ok().map(|s| s.to_string())
}

fn first_segment_name(m: &code_moniker_core::core::moniker::Moniker, kind: &[u8]) -> String {
	for seg in m.as_view().segments() {
		if seg.kind == kind {
			return std::str::from_utf8(seg.name)
				.unwrap_or_default()
				.to_string();
		}
	}
	String::new()
}

fn non_empty(value: String) -> Option<String> {
	(!value.is_empty()).then_some(value)
}

fn last_segment_kind(m: &code_moniker_core::core::moniker::Moniker) -> Option<String> {
	let last = m.as_view().segments().last()?;
	std::str::from_utf8(last.kind).ok().map(|s| s.to_string())
}

fn shape_of_last_segment(
	m: &code_moniker_core::core::moniker::Moniker,
) -> Option<code_moniker_core::core::shape::Shape> {
	let last = m.as_view().segments().last()?;
	code_moniker_core::core::shape::shape_of(last.kind)
}

fn shape_name_of_last_segment(m: &code_moniker_core::core::moniker::Moniker) -> String {
	shape_of_last_segment(m)
		.map(|shape| shape.as_str().to_string())
		.unwrap_or_default()
}

fn resolve_local_def<'g>(
	graph: &'g CodeGraph,
	m: &code_moniker_core::core::moniker::Moniker,
) -> Option<&'g DefRecord> {
	graph.defs().find(|d| d.moniker == *m)
}

fn local_def_index(
	m: &code_moniker_core::core::moniker::Moniker,
	ctx: &EvalCtx<'_, '_>,
) -> Option<usize> {
	ctx.def_index
		.get_or_init(|| {
			ctx.graph
				.defs()
				.enumerate()
				.map(|(idx, def)| (def.moniker.as_encoded().to_vec(), idx))
				.collect()
		})
		.get(m.as_encoded())
		.copied()
}

fn describe_node(node: &Node) -> String {
	match node {
		Node::Atom(atom) => atom.raw.clone(),
		Node::And(nodes) => join_nodes(nodes, " AND "),
		Node::Or(nodes) => join_nodes(nodes, " OR "),
		Node::Not(inner) => format!("NOT ({})", describe_node(inner)),
		Node::Implies(premise, consequent) => {
			format!(
				"{} => {}",
				describe_node(premise),
				describe_node(consequent)
			)
		}
		Node::Require(pattern) => format!("require(\"{pattern}\")"),
		Node::VerticalLayout(layout) => layout.raw.clone(),
		Node::Quantifier { kind, domain, .. } => {
			let kind = match kind {
				QuantKind::Any => "any",
				QuantKind::All => "all",
				QuantKind::None => "none",
			};
			format!("{kind}({})", domain_debug_label(domain))
		}
	}
}

fn join_nodes(nodes: &[Node], separator: &str) -> String {
	nodes
		.iter()
		.map(describe_node)
		.collect::<Vec<_>>()
		.join(separator)
}

fn describe_lhs(lhs: &LhsExpr) -> &str {
	match lhs {
		LhsExpr::Attr(a) => a.as_str(),
		LhsExpr::Number(n) => number_expr_label(n),
		LhsExpr::Collection(_) => "collection",
		LhsExpr::Mode(_) => "mode",
		LhsExpr::PairProjection(_) => "pair",
		LhsExpr::SegmentOf { .. } => "segment",
	}
}

#[derive(Debug)]
struct Failure {
	atom_raw: String,
	lhs_label: String,
	actual: String,
	expected: String,
	def_idx: Option<usize>,
	position: Option<Position>,
	details: Option<String>,
}

#[derive(Debug)]
enum NodeOutcome {
	Pass,
	Fail(Failure),
	NotApplicable,
}

enum AtomOutcome {
	Pass,
	Fail {
		actual: Operand,
		expected: Operand,
		position: Option<Position>,
	},
	NotApplicable,
}

/// Bare verdict of a node, for the callers that never report the failure.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Truth {
	Pass,
	Fail,
	NotApplicable,
}

/// What a node evaluation yields: a full outcome with its failure, or the
/// verdict alone.
trait Verdict: Sized {
	const PASS: Self;
	const NOT_APPLICABLE: Self;

	fn truth(&self) -> Truth;
	fn from_atom(atom: &Atom, outcome: AtomOutcome) -> Self;
	fn from_outcome(outcome: NodeOutcome) -> Self;
	fn negated_pass(inner: &Node) -> Self;
}

impl Verdict for Truth {
	const PASS: Self = Self::Pass;
	const NOT_APPLICABLE: Self = Self::NotApplicable;

	fn truth(&self) -> Truth {
		*self
	}

	fn from_atom(_: &Atom, outcome: AtomOutcome) -> Self {
		match outcome {
			AtomOutcome::Pass => Self::Pass,
			AtomOutcome::Fail { .. } => Self::Fail,
			AtomOutcome::NotApplicable => Self::NotApplicable,
		}
	}

	fn from_outcome(outcome: NodeOutcome) -> Self {
		outcome.truth()
	}

	fn negated_pass(_: &Node) -> Self {
		Self::Fail
	}
}

impl Verdict for NodeOutcome {
	const PASS: Self = Self::Pass;
	const NOT_APPLICABLE: Self = Self::NotApplicable;

	fn truth(&self) -> Truth {
		match self {
			Self::Pass => Truth::Pass,
			Self::Fail(_) => Truth::Fail,
			Self::NotApplicable => Truth::NotApplicable,
		}
	}

	fn from_atom(atom: &Atom, outcome: AtomOutcome) -> Self {
		match outcome {
			AtomOutcome::Pass => Self::Pass,
			AtomOutcome::Fail {
				actual,
				expected,
				position,
			} => Self::Fail(Failure {
				atom_raw: atom.raw.clone(),
				lhs_label: describe_lhs(&atom.lhs).to_string(),
				actual: actual.render(atom),
				expected: expected.render(atom),
				def_idx: None,
				position,
				details: None,
			}),
			AtomOutcome::NotApplicable => Self::NotApplicable,
		}
	}

	fn from_outcome(outcome: NodeOutcome) -> Self {
		outcome
	}

	fn negated_pass(inner: &Node) -> Self {
		Self::Fail(Failure {
			atom_raw: format!("NOT ({})", describe_node(inner)),
			lhs_label: "NOT".to_string(),
			actual: "true".to_string(),
			expected: "false".to_string(),
			def_idx: None,
			position: None,
			details: None,
		})
	}
}

/// Trivalent-logic walker shared by def/ref/segment evaluators. `atom_eval`
/// produces the atom leaf outcome; `quant_eval` handles `Node::Quantifier`
/// (scopes that can't iterate, like ref and segment, return NotApplicable).
fn walk_node<O, A, Q, R, L>(
	node: &Node,
	atom_eval: &A,
	quant_eval: &Q,
	require_eval: &R,
	layout_eval: &L,
) -> O
where
	O: Verdict,
	A: Fn(&Atom) -> AtomOutcome,
	Q: Fn(QuantKind, &Domain, &Node) -> NodeOutcome,
	R: Fn(&str) -> NodeOutcome,
	L: Fn(&VerticalLayout) -> NodeOutcome,
{
	match node {
		Node::Atom(atom) => O::from_atom(atom, atom_eval(atom)),
		Node::And(children) => {
			let mut na = false;
			for c in children {
				let outcome: O = walk_node(c, atom_eval, quant_eval, require_eval, layout_eval);
				match outcome.truth() {
					Truth::Pass => {}
					Truth::Fail => return outcome,
					Truth::NotApplicable => na = true,
				}
			}
			if na { O::NOT_APPLICABLE } else { O::PASS }
		}
		Node::Or(children) => {
			let mut last_fail: Option<O> = None;
			let mut na = false;
			for c in children {
				let outcome: O = walk_node(c, atom_eval, quant_eval, require_eval, layout_eval);
				match outcome.truth() {
					Truth::Pass => return O::PASS,
					Truth::Fail => last_fail = Some(outcome),
					Truth::NotApplicable => na = true,
				}
			}
			last_fail.filter(|_| !na).unwrap_or(O::NOT_APPLICABLE)
		}
		Node::Not(inner) => {
			match walk_node(inner, atom_eval, quant_eval, require_eval, layout_eval) {
				Truth::Pass => O::negated_pass(inner),
				Truth::Fail => O::PASS,
				Truth::NotApplicable => O::NOT_APPLICABLE,
			}
		}
		Node::Implies(prem, cons) => {
			match walk_node(prem, atom_eval, quant_eval, require_eval, layout_eval) {
				Truth::Pass => walk_node(cons, atom_eval, quant_eval, require_eval, layout_eval),
				Truth::Fail => O::PASS,
				Truth::NotApplicable => O::NOT_APPLICABLE,
			}
		}
		Node::Require(pattern) => O::from_outcome(require_eval(pattern)),
		Node::VerticalLayout(layout) => O::from_outcome(layout_eval(layout)),
		Node::Quantifier {
			kind,
			domain,
			filter,
		} => O::from_outcome(quant_eval(*kind, domain, filter)),
	}
}

fn eval_node<O: Verdict>(node: &Node, d: &DefRecord, def_idx: usize, ctx: &EvalCtx<'_, '_>) -> O {
	eval_node_with_self(node, d, def_idx, def_idx, ctx)
}

fn eval_node_with_self<O: Verdict>(
	node: &Node,
	d: &DefRecord,
	def_idx: usize,
	self_idx: usize,
	ctx: &EvalCtx<'_, '_>,
) -> O {
	walk_node(
		node,
		&|a| eval_atom(a, d, def_idx, self_idx, ctx),
		&|kind, domain, filter| {
			eval_quantifier_def(
				kind,
				domain,
				filter,
				DefScope {
					record: d,
					idx: def_idx,
				},
				self_idx,
				ctx,
			)
		},
		&|pattern| eval_require(pattern, d, ctx),
		&|layout| eval_vertical_layout(layout, d, def_idx, ctx),
	)
}

fn eval_require(pattern: &str, d: &DefRecord, ctx: &EvalCtx<'_, '_>) -> NodeOutcome {
	let Some(rendered) = render_requirement_pattern(pattern, d) else {
		return NodeOutcome::NotApplicable;
	};
	if local_requirement_exists(&rendered, ctx)
		|| ctx
			.requirements
			.is_some_and(|resolver| resolver.exists(&rendered, d, ctx.uri_cfg.scheme))
	{
		return NodeOutcome::Pass;
	}
	NodeOutcome::Fail(Failure {
		atom_raw: format!("require(\"{pattern}\")"),
		lhs_label: "require".to_string(),
		actual: "missing".to_string(),
		expected: rendered,
		def_idx: None,
		position: None,
		details: None,
	})
}

fn local_requirement_exists(pattern: &str, ctx: &EvalCtx<'_, '_>) -> bool {
	let Ok(pattern) = crate::check::path::parse(pattern) else {
		return false;
	};
	ctx.graph
		.defs()
		.any(|def| crate::check::path::matches(&pattern, &def.moniker))
}

fn render_requirement_pattern(pattern: &str, d: &DefRecord) -> Option<String> {
	let name = def_name(d)?;
	Some(
		pattern
			.replace("{name}", &name)
			.replace("{name.snake}", &to_snake_case(&name)),
	)
}

fn to_snake_case(name: &str) -> String {
	let mut out = String::new();
	for (idx, ch) in name.chars().enumerate() {
		if ch.is_ascii_uppercase() {
			if idx > 0 {
				out.push('_');
			}
			out.push(ch.to_ascii_lowercase());
		} else {
			out.push(ch);
		}
	}
	out
}

fn resolve_def_lhs(lhs: Lhs, d: &DefRecord, ctx: &EvalCtx<'_, '_>) -> Option<Value> {
	let source = ctx.source;
	let value = match lhs {
		Lhs::Signature | Lhs::SourceSignature => {
			Value::Str(String::from_utf8_lossy(&d.signature).into_owned())
		}
		Lhs::TargetSignature => return None,
		Lhs::Name => Value::Str(def_name(d)?),
		Lhs::Kind => Value::Str(std::str::from_utf8(&d.kind).ok()?.to_string()),
		Lhs::Visibility => Value::Str(std::str::from_utf8(&d.visibility).ok()?.to_string()),
		Lhs::Lines => {
			let (s, e) = d.position?;
			let (sl, el) = line_range(source, s, e);
			Value::Number((el - sl + 1) as f64)
		}
		Lhs::StartLine => {
			let (s, e) = d.position?;
			let (sl, _) = line_range(source, s, e);
			Value::Number(sl as f64)
		}
		Lhs::EndLine => {
			let (s, e) = d.position?;
			let (_, el) = line_range(source, s, e);
			Value::Number(el as f64)
		}
		Lhs::StartByte => {
			let (s, _) = d.position?;
			Value::Number(s as f64)
		}
		Lhs::EndByte => {
			let (_, e) = d.position?;
			Value::Number(e as f64)
		}
		Lhs::Text => {
			let (s, e) = d.position?;
			Value::Str(source.get(s as usize..e as usize).unwrap_or("").to_string())
		}
		Lhs::Moniker => Value::Moniker(d.moniker.clone()),
		Lhs::ParentMoniker => Value::Moniker(d.moniker.parent()?),
		Lhs::Depth => Value::Number(d.moniker.as_view().segments().count() as f64),
		Lhs::ParentName => {
			let segs: Vec<_> = d.moniker.as_view().segments().collect();
			if segs.len() < 2 {
				return None;
			}
			let p = &segs[segs.len() - 2];
			let bare = bare_callable_name(p.name);
			Value::Str(std::str::from_utf8(bare).ok()?.to_string())
		}
		Lhs::ParentKind => {
			let segs: Vec<_> = d.moniker.as_view().segments().collect();
			if segs.len() < 2 {
				return None;
			}
			let p = &segs[segs.len() - 2];
			Value::Str(std::str::from_utf8(p.kind).ok()?.to_string())
		}
		Lhs::Shape => Value::Str(d.shape()?.as_str().to_string()),
		Lhs::Srcset => Value::Str(first_segment_name(&d.moniker, b"srcset")),
		Lhs::ParentShape => {
			let segs: Vec<_> = d.moniker.as_view().segments().collect();
			if segs.len() < 2 {
				return None;
			}
			let parent_kind = segs[segs.len() - 2].kind;
			Value::Str(
				code_moniker_core::core::shape::shape_of(parent_kind)?
					.as_str()
					.to_string(),
			)
		}
		Lhs::SourceName => Value::Str(def_name(d)?),
		Lhs::SourceKind => Value::Str(std::str::from_utf8(&d.kind).ok()?.to_string()),
		Lhs::SourceShape => Value::Str(d.shape()?.as_str().to_string()),
		Lhs::SourceVisibility => Value::Str(std::str::from_utf8(&d.visibility).ok()?.to_string()),
		Lhs::SourceSrcset => Value::Str(first_segment_name(&d.moniker, b"srcset")),
		Lhs::SourceMoniker => Value::Moniker(d.moniker.clone()),
		Lhs::SourceParentMoniker => Value::Moniker(d.moniker.parent()?),
		Lhs::Confidence
		| Lhs::Operator
		| Lhs::Field
		| Lhs::Ancestors
		| Lhs::Children
		| Lhs::TargetName
		| Lhs::TargetKind
		| Lhs::TargetShape
		| Lhs::TargetVisibility
		| Lhs::TargetSrcset
		| Lhs::TargetMoniker
		| Lhs::TargetParentMoniker
		| Lhs::SegmentName
		| Lhs::SegmentKind => return None,
	};
	Some(value)
}

/// `count(<domain>, <filter>?)` evaluated in def scope. Counts items in
/// the domain for which `filter` evaluates to Pass.
fn eval_count(
	domain: &Domain,
	filter: Option<&Node>,
	d: &DefRecord,
	def_idx: usize,
	self_idx: usize,
	ctx: &EvalCtx<'_, '_>,
) -> Option<u32> {
	match domain {
		Domain::Ast => {
			let index = match ast_scope_index(def_idx, ctx) {
				Ok(index) => index,
				Err(error) => {
					record_ast_scope_error(ctx, error);
					return None;
				}
			};
			let Some(node) = filter else {
				return Some(index.items.len() as u32);
			};
			if let Some(candidates) = index.candidate_indices(node) {
				let bare_kind = matches!(
					node,
					Node::Atom(atom)
						if matches!(
							(&atom.lhs, atom.op, &atom.rhs),
							(LhsExpr::Attr(Lhs::Kind), Op::Eq, Rhs::Str(_))
						)
				);
				let count = if bare_kind {
					candidates.len() as u32
				} else {
					candidates
						.into_iter()
						.filter(|&item_idx| {
							matches!(
								eval_ast_item(node, &index, item_idx as usize, ctx),
								NodeOutcome::Pass
							)
						})
						.count() as u32
				};
				return Some(count);
			}
			let count = (0..index.items.len())
				.filter(|&item_idx| {
					matches!(
						eval_ast_item(node, &index, item_idx, ctx),
						NodeOutcome::Pass
					)
				})
				.count() as u32;
			Some(count)
		}
		Domain::Children(kind) => match filter {
			None => Some(
				ctx.parent_counts
					.get(&(def_idx, kind.as_bytes()))
					.copied()
					.unwrap_or(0),
			),
			Some(node) => Some(count_children_filtered(
				d, def_idx, self_idx, kind, node, ctx,
			)),
		},
		Domain::ChildrenByShape(shape) => Some(count_children_by_shape(
			def_idx, self_idx, shape, filter, ctx,
		)),
		Domain::Descendants(_) => Some(count_domain_items(domain, filter, def_idx, self_idx, ctx)),
		Domain::Pairs(inner) => Some(eval_pair_count(inner, filter, def_idx, self_idx, ctx)),
		Domain::Segments => Some(count_segments(d, filter)),
		Domain::OutRefs | Domain::SourceOutRefs => Some(count_out_refs(d, def_idx, filter, ctx)),
		Domain::InRefs | Domain::SourceInRefs => Some(count_in_refs(d, filter, ctx)),
		Domain::TargetOutRefs | Domain::TargetInRefs => Some(0),
		Domain::SourceAncestorOutRefs | Domain::SourceAncestorInRefs => {
			Some(count_domain_items(domain, filter, def_idx, self_idx, ctx))
		}
	}
}

fn count_domain_items(
	domain: &Domain,
	filter: Option<&Node>,
	def_idx: usize,
	self_idx: usize,
	ctx: &EvalCtx<'_, '_>,
) -> u32 {
	count_items(domain_items(domain, def_idx, ctx), filter, self_idx, ctx)
}

fn count_items<'a>(
	items: impl IntoIterator<Item = DomainItem<'a>>,
	filter: Option<&Node>,
	self_idx: usize,
	ctx: &EvalCtx<'_, '_>,
) -> u32 {
	let items = items.into_iter();
	let Some(node) = filter else {
		return items.count() as u32;
	};
	items
		.filter(|item| {
			matches!(
				eval_domain_item_node(*item, node, self_idx, ctx),
				NodeOutcome::Pass
			)
		})
		.count() as u32
}

fn eval_number_expr_def(
	expr: &NumberExpr,
	d: &DefRecord,
	def_idx: usize,
	self_idx: usize,
	ctx: &EvalCtx<'_, '_>,
) -> Option<f64> {
	match expr {
		NumberExpr::Literal(n) => Some(*n),
		NumberExpr::Projection(lhs) => match resolve_def_lhs(*lhs, d, ctx)? {
			Value::Number(n) => Some(n),
			_ => None,
		},
		NumberExpr::Count { domain, filter } => {
			eval_count(domain, filter.as_deref(), d, def_idx, self_idx, ctx).map(|n| n as f64)
		}
		NumberExpr::Aggregate {
			kind,
			domain,
			expr,
			percentile,
		} => eval_aggregate(
			AggregateEval {
				kind: *kind,
				domain,
				expr,
				percentile: *percentile,
				def_idx,
				self_idx,
			},
			ctx,
		),
		NumberExpr::Metric { kind, binding } => {
			eval_metric(*kind, *binding, def_idx, self_idx, ctx)
		}
		NumberExpr::Entropy(collection) => eval_entropy(collection, def_idx, self_idx, ctx),
		NumberExpr::Size(collection) => {
			if collection_has_pair_binding(collection) {
				return None;
			}
			Some(eval_collection_size(collection, def_idx, self_idx, ctx) as f64)
		}
	}
}

fn eval_number_expr_ref(
	expr: &NumberExpr,
	r: &code_moniker_core::core::code_graph::RefRecord,
	ctx: &EvalCtx<'_, '_>,
) -> Option<f64> {
	match expr {
		NumberExpr::Literal(n) => Some(*n),
		NumberExpr::Projection(lhs) => match resolve_ref_lhs(*lhs, r, ctx)? {
			Value::Number(n) => Some(n),
			_ => None,
		},
		NumberExpr::Count { domain, filter } => {
			Some(eval_count_ref(domain, filter.as_deref(), r, ctx) as f64)
		}
		NumberExpr::Aggregate { .. }
		| NumberExpr::Metric { .. }
		| NumberExpr::Entropy(_)
		| NumberExpr::Size(_) => None,
	}
}

fn eval_count_ref(
	domain: &Domain,
	filter: Option<&Node>,
	r: &code_moniker_core::core::code_graph::RefRecord,
	ctx: &EvalCtx<'_, '_>,
) -> u32 {
	ref_domain_items(domain, r, ctx)
		.into_iter()
		.filter(|item| {
			let Some(filter) = filter else {
				return true;
			};
			match item {
				DomainItem::Ast { .. } => false,
				DomainItem::Ref { record } => {
					matches!(
						eval_ref_node_with_current(filter, record, r, ctx),
						Truth::Pass
					)
				}
				DomainItem::Def {
					idx: Some(idx),
					def,
				} => matches!(
					eval_node_with_self(filter, def, *idx, r.source, ctx),
					Truth::Pass
				),
				DomainItem::Def { idx: None, def } => {
					matches!(eval_external_def_node(filter, def, ctx), Truth::Pass)
				}
				DomainItem::Segment { kind, name } => {
					matches!(eval_node_segment(filter, kind, name), Truth::Pass)
				}
			}
		})
		.count() as u32
}

fn eval_number_expr_segment(expr: &NumberExpr) -> Option<f64> {
	match expr {
		NumberExpr::Literal(n) => Some(*n),
		NumberExpr::Projection(_)
		| NumberExpr::Count { .. }
		| NumberExpr::Aggregate { .. }
		| NumberExpr::Metric { .. }
		| NumberExpr::Entropy(_)
		| NumberExpr::Size(_) => None,
	}
}

fn count_children_filtered(
	_d: &DefRecord,
	def_idx: usize,
	self_idx: usize,
	kind: &str,
	filter: &Node,
	ctx: &EvalCtx<'_, '_>,
) -> u32 {
	let Some(child_idxs) = ctx.children_by_parent.get(&def_idx) else {
		return 0;
	};
	let mut n = 0;
	for &ci in child_idxs {
		let cd = ctx.graph.def_at(ci);
		if cd.kind.as_ref() != kind.as_bytes() {
			continue;
		}
		if matches!(
			eval_node_with_self(filter, cd, ci, self_idx, ctx),
			Truth::Pass
		) {
			n += 1;
		}
	}
	n
}

fn count_children_by_shape(
	def_idx: usize,
	self_idx: usize,
	shape: &str,
	filter: Option<&Node>,
	ctx: &EvalCtx<'_, '_>,
) -> u32 {
	let Some(child_idxs) = ctx.children_by_parent.get(&def_idx) else {
		return 0;
	};
	let mut n = 0;
	for &ci in child_idxs {
		let cd = ctx.graph.def_at(ci);
		if !def_has_shape(cd, shape) {
			continue;
		}
		match filter {
			None => n += 1,
			Some(node) => {
				if matches!(
					eval_node_with_self(node, cd, ci, self_idx, ctx),
					Truth::Pass
				) {
					n += 1;
				}
			}
		}
	}
	n
}

fn def_has_shape(d: &DefRecord, shape: &str) -> bool {
	d.shape().is_some_and(|actual| actual.as_str() == shape)
}

fn count_segments(d: &DefRecord, filter: Option<&Node>) -> u32 {
	let mut n = 0;
	for seg in d.moniker.as_view().segments() {
		match filter {
			None => n += 1,
			Some(node) => {
				if matches!(eval_node_segment(node, seg.kind, seg.name), Truth::Pass) {
					n += 1;
				}
			}
		}
	}
	n
}

fn count_out_refs(
	_d: &DefRecord,
	def_idx: usize,
	filter: Option<&Node>,
	ctx: &EvalCtx<'_, '_>,
) -> u32 {
	let Some(ref_idxs) = ctx.out_refs_by_source.get(&def_idx) else {
		return 0;
	};
	let mut n = 0;
	for &ri in ref_idxs {
		let r = ctx.graph.ref_at(ri);
		match filter {
			None => n += 1,
			Some(node) => {
				if matches!(eval_ref_node(node, r, ctx), Truth::Pass) {
					n += 1;
				}
			}
		}
	}
	n
}

fn count_in_refs(d: &DefRecord, filter: Option<&Node>, ctx: &EvalCtx<'_, '_>) -> u32 {
	let key = d.moniker.as_encoded();
	let Some(ref_idxs) = ctx.in_refs_by_target.get(key) else {
		return 0;
	};
	let mut n = 0;
	for &ri in ref_idxs {
		let r = ctx.graph.ref_at(ri);
		match filter {
			None => n += 1,
			Some(node) => {
				if matches!(eval_ref_node(node, r, ctx), Truth::Pass) {
					n += 1;
				}
			}
		}
	}
	n
}

/// Quantifier evaluation in def scope.
fn eval_quantifier_def(
	kind: QuantKind,
	domain: &Domain,
	filter: &Node,
	scope: DefScope<'_>,
	self_idx: usize,
	ctx: &EvalCtx<'_, '_>,
) -> NodeOutcome {
	let mut total = 0u32;
	let mut passes = 0u32;
	match domain {
		Domain::Ast | Domain::Children(_) | Domain::ChildrenByShape(_) | Domain::Descendants(_) => {
			match eval_def_domain_quantifier(kind, domain, filter, scope.idx, self_idx, ctx) {
				Ok((domain_total, domain_passes)) => {
					total = domain_total;
					passes = domain_passes;
				}
				Err(outcome) => return *outcome,
			}
		}
		Domain::Pairs(inner) => {
			return eval_pair_quantifier(kind, inner, filter, scope.idx, self_idx, ctx);
		}
		Domain::Segments => {
			for seg in scope.record.moniker.as_view().segments() {
				total += 1;
				if matches!(eval_node_segment(filter, seg.kind, seg.name), Truth::Pass) {
					passes += 1;
				}
			}
		}
		Domain::OutRefs | Domain::SourceOutRefs | Domain::SourceAncestorOutRefs => {
			let empty = Vec::new();
			let ancestor_refs;
			let ref_idxs: &[usize] = if matches!(domain, Domain::SourceAncestorOutRefs) {
				ancestor_refs = ancestor_ref_indexes(scope.idx, ctx, true);
				&ancestor_refs
			} else {
				ctx.out_refs_by_source.get(&scope.idx).unwrap_or(&empty)
			};
			for &ri in ref_idxs {
				let r = ctx.graph.ref_at(ri);
				total += 1;
				if matches!(eval_ref_node(filter, r, ctx), Truth::Pass) {
					passes += 1;
				}
			}
		}
		Domain::InRefs | Domain::SourceInRefs | Domain::SourceAncestorInRefs => {
			let empty = Vec::new();
			let ancestor_refs;
			let ref_idxs: &[usize] = if matches!(domain, Domain::SourceAncestorInRefs) {
				ancestor_refs = ancestor_ref_indexes(scope.idx, ctx, false);
				&ancestor_refs
			} else {
				let key = scope.record.moniker.as_encoded();
				ctx.in_refs_by_target.get(key).unwrap_or(&empty)
			};
			for &ri in ref_idxs {
				let r = ctx.graph.ref_at(ri);
				total += 1;
				if matches!(eval_ref_node(filter, r, ctx), Truth::Pass) {
					passes += 1;
				}
			}
		}
		Domain::TargetOutRefs | Domain::TargetInRefs => {}
	}
	let label = match kind {
		QuantKind::Any => "any",
		QuantKind::All => "all",
		QuantKind::None => "none",
	};
	let ok = match kind {
		QuantKind::Any => passes > 0,
		QuantKind::All => total == 0 || passes == total,
		QuantKind::None => passes == 0,
	};
	if ok {
		NodeOutcome::Pass
	} else {
		NodeOutcome::Fail(Failure {
			atom_raw: format!("{label}(...)"),
			lhs_label: label.to_string(),
			actual: format!("{passes}/{total}"),
			expected: match kind {
				QuantKind::Any => "≥ 1 match".to_string(),
				QuantKind::All => "all match".to_string(),
				QuantKind::None => "zero matches".to_string(),
			},
			def_idx: None,
			position: None,
			details: None,
		})
	}
}

fn eval_def_domain_quantifier(
	kind: QuantKind,
	domain: &Domain,
	filter: &Node,
	def_idx: usize,
	self_idx: usize,
	ctx: &EvalCtx<'_, '_>,
) -> Result<(u32, u32), Box<NodeOutcome>> {
	let evaluate = |items: &[DomainItem<'_>]| {
		let mut total = 0u32;
		let mut passes = 0u32;
		let mut first_match = None;
		for &item in items {
			total += 1;
			let outcome = eval_domain_item_node(item, filter, self_idx, ctx);
			match outcome {
				NodeOutcome::Pass => {
					passes += 1;
					if *domain == Domain::Ast {
						first_match.get_or_insert(item);
					}
				}
				NodeOutcome::Fail(mut failure) if kind == QuantKind::All => {
					if let Some(idx) = item.def_idx() {
						failure.def_idx.get_or_insert(idx);
					}
					failure.position = failure.position.or_else(|| item.position());
					return Err(Box::new(NodeOutcome::Fail(failure)));
				}
				NodeOutcome::Fail(_) | NodeOutcome::NotApplicable => {}
			}
		}
		if *domain == Domain::Ast && kind == QuantKind::None && passes > 0 {
			let item = first_match.expect("a positive pass count has a witness item");
			return Err(Box::new(NodeOutcome::Fail(Failure {
				atom_raw: format!("none({})", domain_debug_label(domain)),
				lhs_label: "none".to_string(),
				actual: format!("{passes}/{total}"),
				expected: "zero matches".to_string(),
				def_idx: item.def_idx(),
				position: item.position(),
				details: None,
			})));
		}
		Ok((total, passes))
	};
	if *domain == Domain::Ast {
		let index = match ast_scope_index(def_idx, ctx) {
			Ok(index) => index,
			Err(error) => {
				record_ast_scope_error(ctx, error);
				return Err(Box::new(NodeOutcome::NotApplicable));
			}
		};
		let total = index.items.len() as u32;
		let candidates = (kind != QuantKind::All)
			.then(|| index.candidate_indices(filter))
			.flatten();
		let mut passes = 0u32;
		let mut first_match: Option<usize> = None;
		let mut visit = |item_idx: usize| -> Result<(), Box<NodeOutcome>> {
			match eval_ast_item(filter, &index, item_idx, ctx) {
				NodeOutcome::Pass => {
					passes += 1;
					first_match.get_or_insert(item_idx);
					if kind == QuantKind::Any {
						return Err(Box::new(NodeOutcome::Pass));
					}
				}
				NodeOutcome::Fail(mut failure) if kind == QuantKind::All => {
					failure.position = failure
						.position
						.or_else(|| Some(index.items[item_idx].position()));
					return Err(Box::new(NodeOutcome::Fail(failure)));
				}
				NodeOutcome::Fail(_) | NodeOutcome::NotApplicable => {}
			}
			Ok(())
		};
		let visit_result = match candidates {
			Some(indices) => indices.into_iter().try_for_each(|idx| visit(idx as usize)),
			None => (0..index.items.len()).try_for_each(&mut visit),
		};
		if let Err(outcome) = visit_result {
			if matches!(outcome.as_ref(), NodeOutcome::Pass) {
				return Ok((total, 1));
			}
			return Err(outcome);
		}
		if kind == QuantKind::None && passes > 0 {
			let item_idx = first_match.expect("a positive pass count has a witness item");
			return Err(Box::new(NodeOutcome::Fail(Failure {
				atom_raw: format!("none({})", domain_debug_label(domain)),
				lhs_label: "none".to_string(),
				actual: format!("{passes}/{total}"),
				expected: "zero matches".to_string(),
				def_idx: None,
				position: Some(index.items[item_idx].position()),
				details: None,
			})));
		}
		Ok((total, passes))
	} else {
		let items = domain_items(domain, def_idx, ctx);
		evaluate(&items)
	}
}

fn eval_external_def_node<O: Verdict>(node: &Node, def: &DefRecord, ctx: &EvalCtx<'_, '_>) -> O {
	walk_node(
		node,
		&|atom| eval_external_def_atom(atom, def, ctx),
		&|_, _, _| NodeOutcome::NotApplicable,
		&|_| NodeOutcome::NotApplicable,
		&|_| NodeOutcome::NotApplicable,
	)
}

fn eval_external_def_atom(atom: &Atom, def: &DefRecord, ctx: &EvalCtx<'_, '_>) -> AtomOutcome {
	let LhsExpr::Attr(lhs) = &atom.lhs else {
		return AtomOutcome::NotApplicable;
	};
	let Some(value) = project_def_lhs_value(None, def, *lhs, ctx) else {
		return AtomOutcome::NotApplicable;
	};
	if let Rhs::Projection(rhs) = &atom.rhs
		&& let Some(rhs_value) = project_def_lhs_value(None, def, *rhs, ctx)
	{
		return apply_op_values(value, atom.op, rhs_value);
	}
	apply_op(value, atom)
}

fn eval_node_segment<O: Verdict>(node: &Node, seg_kind: &[u8], seg_name: &[u8]) -> O {
	walk_node(
		node,
		&|a| eval_atom_segment(a, seg_kind, seg_name),
		&|_, _, _| NodeOutcome::NotApplicable,
		&|_| NodeOutcome::NotApplicable,
		&|_| NodeOutcome::NotApplicable,
	)
}

fn eval_atom_segment(atom: &Atom, seg_kind: &[u8], seg_name: &[u8]) -> AtomOutcome {
	let value: Value = match &atom.lhs {
		LhsExpr::Attr(Lhs::SegmentKind) => Value::Str(
			std::str::from_utf8(seg_kind)
				.unwrap_or_default()
				.to_string(),
		),
		LhsExpr::Attr(Lhs::SegmentName) => Value::Str(
			std::str::from_utf8(seg_name)
				.unwrap_or_default()
				.to_string(),
		),
		_ => return AtomOutcome::NotApplicable,
	};
	if let Rhs::Projection(other) = &atom.rhs {
		let rhs_val = match other {
			Lhs::SegmentKind => Value::Str(
				std::str::from_utf8(seg_kind)
					.unwrap_or_default()
					.to_string(),
			),
			Lhs::SegmentName => Value::Str(
				std::str::from_utf8(seg_name)
					.unwrap_or_default()
					.to_string(),
			),
			_ => return AtomOutcome::NotApplicable,
		};
		return apply_op_values(value, atom.op, rhs_val);
	}
	if let Rhs::Number(expr) = &atom.rhs {
		let Some(rhs_val) = eval_number_expr_segment(expr).map(Value::Number) else {
			return AtomOutcome::NotApplicable;
		};
		return apply_op_values(value, atom.op, rhs_val);
	}
	apply_op(value, atom)
}

fn eval_atom(
	atom: &Atom,
	d: &DefRecord,
	def_idx: usize,
	self_idx: usize,
	ctx: &EvalCtx<'_, '_>,
) -> AtomOutcome {
	if let (LhsExpr::Collection(left), Op::Subset | Op::Prefix, Rhs::Collection(right)) =
		(&atom.lhs, atom.op, &atom.rhs)
	{
		if collection_has_pair_binding(left) || collection_has_pair_binding(right) {
			return AtomOutcome::NotApplicable;
		}
		return if eval_collection_comparison(
			left,
			right,
			def_idx,
			self_idx,
			ctx,
			atom.op == Op::Prefix,
		) {
			AtomOutcome::Pass
		} else {
			AtomOutcome::Fail {
				actual: Operand::Text("collection mismatch".to_string()),
				expected: Operand::Text(format!("{:?}", atom.op).to_ascii_lowercase()),
				position: None,
			}
		};
	}
	let value: Value = match &atom.lhs {
		LhsExpr::Attr(lhs) => {
			let Some(value) = resolve_def_lhs(*lhs, d, ctx) else {
				return AtomOutcome::NotApplicable;
			};
			value
		}
		LhsExpr::Number(expr) => {
			let Some(n) = eval_number_expr_def(expr, d, def_idx, self_idx, ctx) else {
				return AtomOutcome::NotApplicable;
			};
			Value::Number(n)
		}
		LhsExpr::Mode(collection) => {
			let Some(value) = eval_mode(collection, def_idx, self_idx, ctx) else {
				return AtomOutcome::NotApplicable;
			};
			value
		}
		LhsExpr::PairProjection(_) => return AtomOutcome::NotApplicable,
		LhsExpr::SegmentOf { scope, kind } => match scope {
			SegmentScope::Def => Value::Str(first_segment_name(&d.moniker, kind.as_bytes())),
			SegmentScope::Source | SegmentScope::Target => {
				return AtomOutcome::NotApplicable;
			}
		},
		LhsExpr::Collection(_) => return AtomOutcome::NotApplicable,
	};
	if let Rhs::Projection(other) = &atom.rhs {
		let Some(rhs_val) = resolve_def_lhs(*other, d, ctx) else {
			return AtomOutcome::NotApplicable;
		};
		return apply_op_values(value, atom.op, rhs_val);
	}
	if let Rhs::CurrentProjection(other) = &atom.rhs {
		let Some(rhs_val) = resolve_def_lhs(*other, ctx.graph.def_at(self_idx), ctx) else {
			return AtomOutcome::NotApplicable;
		};
		return apply_op_values(value, atom.op, rhs_val);
	}
	let mut outcome = if let Rhs::Number(expr) = &atom.rhs {
		let Some(rhs_val) =
			eval_number_expr_def(expr, d, def_idx, self_idx, ctx).map(Value::Number)
		else {
			return AtomOutcome::NotApplicable;
		};
		apply_op_values(value, atom.op, rhs_val)
	} else {
		apply_op(value, atom)
	};
	if matches!(outcome, AtomOutcome::Fail { .. })
		&& let LhsExpr::Number(NumberExpr::Count {
			domain: Domain::Ast,
			filter,
		}) = &atom.lhs
		&& let Some(position) = ast_count_failure_position(
			filter.as_deref(),
			atom.op,
			&atom.rhs,
			def_idx,
			self_idx,
			ctx,
		) && let AtomOutcome::Fail {
		position: failure_position,
		..
	} = &mut outcome
	{
		*failure_position = Some(position);
	}
	outcome
}

fn ast_count_failure_position(
	filter: Option<&Node>,
	op: Op,
	rhs: &Rhs,
	def_idx: usize,
	_self_idx: usize,
	ctx: &EvalCtx<'_, '_>,
) -> Option<Position> {
	let Rhs::Number(NumberExpr::Literal(limit)) = rhs else {
		return None;
	};
	let witness_index = match op {
		Op::Le | Op::Eq if *limit >= 0.0 && limit.fract() == 0.0 => *limit as usize,
		Op::Lt if *limit > 0.0 && limit.fract() == 0.0 => *limit as usize - 1,
		_ => return None,
	};
	let index = ast_scope_index(def_idx, ctx).ok()?;
	let Some(node) = filter else {
		return index.items.get(witness_index).map(|item| item.position());
	};
	if let Some(candidates) = index.candidate_indices(node) {
		return candidates
			.into_iter()
			.filter(|&item_idx| {
				matches!(
					eval_ast_item(node, &index, item_idx as usize, ctx),
					NodeOutcome::Pass
				)
			})
			.nth(witness_index)
			.map(|item_idx| index.items[item_idx as usize].position());
	}
	(0..index.items.len())
		.filter(|&item_idx| {
			matches!(
				eval_ast_item(node, &index, item_idx, ctx),
				NodeOutcome::Pass
			)
		})
		.nth(witness_index)
		.map(|item_idx| index.items[item_idx].position())
}

fn children_by_parent(graph: &CodeGraph) -> FxHashMap<usize, Vec<usize>> {
	let mut m: FxHashMap<usize, Vec<usize>> = FxHashMap::default();
	for (idx, d) in graph.defs().enumerate() {
		if let Some(p) = d.parent {
			m.entry(p).or_default().push(idx);
		}
	}
	m
}

fn out_refs_by_source(graph: &CodeGraph) -> FxHashMap<usize, Vec<usize>> {
	let mut m: FxHashMap<usize, Vec<usize>> = FxHashMap::default();
	for (idx, r) in graph.refs().enumerate() {
		m.entry(r.source).or_default().push(idx);
	}
	m
}

fn in_refs_by_target(graph: &CodeGraph) -> FxHashMap<&[u8], Vec<usize>> {
	let mut m: FxHashMap<&[u8], Vec<usize>> = FxHashMap::default();
	for (idx, r) in graph.refs().enumerate() {
		m.entry(r.target.as_encoded()).or_default().push(idx);
	}
	m
}

fn parent_counts_by_kind(graph: &CodeGraph) -> FxHashMap<(usize, &[u8]), u32> {
	let mut m: FxHashMap<(usize, &[u8]), u32> = FxHashMap::default();
	for d in graph.defs() {
		if let Some(p) = d.parent {
			*m.entry((p, d.kind.as_ref())).or_insert(0) += 1;
		}
	}
	m
}

fn comment_end_bytes(graph: &CodeGraph) -> Vec<u32> {
	let mut v: Vec<u32> = graph
		.defs()
		.filter(|d| d.kind.as_ref() == KIND_COMMENT)
		.filter_map(|d| d.position.map(|(_, e)| e))
		.collect();
	v.sort_unstable();
	v
}

/// One pass over `graph.refs()` to bucket the earliest `annotates`-ref start
/// per annotated def. Saves the O(D × R) per-def filter that the old
/// `doc_anchor_byte` performed.
fn doc_anchors_by_def(graph: &CodeGraph) -> HashMap<usize, u32> {
	let mut m: HashMap<usize, u32> = HashMap::new();
	for r in graph.refs() {
		if r.kind != b"annotates" {
			continue;
		}
		let Some((start, _)) = r.position else {
			continue;
		};
		m.entry(r.source)
			.and_modify(|cur| {
				if start < *cur {
					*cur = start;
				}
			})
			.or_insert(start);
	}
	m
}

fn comment_attaches_to(source: &str, comment_end: u32, header_start: u32) -> bool {
	if comment_end > header_start {
		return false;
	}
	let last_comment_byte = comment_end.saturating_sub(1);
	let (cl, _) = line_range(source, last_comment_byte, last_comment_byte + 1);
	let (hl, _) = line_range(source, header_start, header_start + 1);
	hl == cl || hl == cl + 1
}

fn check_require_doc_comment(
	target: RuleTarget<'_>,
	rules: &CompiledKindRules,
	ctx: &EvalCtx<'_, '_>,
	out: &mut Vec<Violation>,
) {
	check_require_doc_comment_with_id(
		target,
		rules,
		rule_id(ctx.lang, target.kind, "require_doc_comment"),
		ctx,
		out,
	);
}

fn check_require_doc_comment_with_id(
	target: RuleTarget<'_>,
	rules: &CompiledKindRules,
	rule_id: String,
	ctx: &EvalCtx<'_, '_>,
	out: &mut Vec<Violation>,
) {
	if eval_require_doc_comment(target.scope.record, target.scope.idx, rules, ctx) != Some(false) {
		return;
	}

	let moniker = to_uri(&target.scope.record.moniker, &ctx.uri_cfg);
	let name = def_name(target.scope.record).unwrap_or_default();
	let (start_line, end_line) = lines_of(target.scope.record, ctx.source);
	out.push(Violation {
		rule_id,
		severity: RuleSeverity::Error,
		moniker,
		srcset: non_empty(first_segment_name(&target.scope.record.moniker, b"srcset")),
		kind: target.kind.to_string(),
		lines: (start_line, end_line),
		message: format!(
			"{} `{name}` is missing a doc comment immediately before it",
			target.kind
		),
		explanation: None,
	});
}

fn eval_require_doc_comment(
	d: &DefRecord,
	def_idx: usize,
	rules: &CompiledKindRules,
	ctx: &EvalCtx<'_, '_>,
) -> Option<bool> {
	let filter = rules.require_doc_for_vis.as_ref()?;
	let vis = std::str::from_utf8(&d.visibility).unwrap_or("");
	if filter != "any" && filter != vis {
		return None;
	}
	let (def_start, _) = d.position?;
	let header_start = ctx
		.doc_anchors
		.get(&def_idx)
		.copied()
		.map(|anc| anc.min(def_start))
		.unwrap_or(def_start);

	let idx = ctx.comment_ends.partition_point(|&end| end <= header_start);
	let has_doc =
		idx > 0 && comment_attaches_to(ctx.source, ctx.comment_ends[idx - 1], header_start);
	Some(has_doc)
}

#[cfg(test)]
mod tests;
