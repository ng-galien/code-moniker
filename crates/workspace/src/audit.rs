use rustc_hash::{FxHashMap, FxHashSet};

use serde::{Deserialize, Serialize};

use crate::snapshot::{ReferenceRecord, WorkspaceSnapshot};

// Embedded resolution audit: every reference is partitioned by decision class;
// candidate, dynamic, and unresolved decisions are classified under mechanical
// pattern keys. Labels are facts about the reference, never guesses at a cause.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct ResolutionAudit {
	pub totals: AuditTotals,
	pub clusters: Vec<AuditCluster>,
	pub zones: Vec<AuditZone>,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
pub struct AuditTotals {
	pub references: usize,
	/// Compatibility alias for `unique`.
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
pub struct AuditCluster {
	pub id: String,
	pub pattern: AuditPattern,
	pub count: usize,
	pub samples: Vec<AuditSample>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Hash, Serialize, Deserialize)]
pub struct AuditPattern {
	pub status: String,
	pub reason: String,
	pub evidence: String,
	pub confidence: String,
	pub kind: String,
	pub receiver: String,
	pub target_shape: String,
	pub target_head: String,
	pub srcset: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct AuditSample {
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
pub struct AuditZone {
	pub zone: String,
	pub unresolved: usize,
	pub dominant_pattern: String,
}

#[derive(Clone, Debug)]
pub struct AuditOptions {
	pub cluster_limit: usize,
	pub sample_limit: usize,
	pub sample_offset: usize,
	pub zone_limit: usize,
	pub cluster: Option<String>,
}

impl Default for AuditOptions {
	fn default() -> Self {
		Self {
			cluster_limit: 20,
			sample_limit: 3,
			sample_offset: 0,
			zone_limit: 10,
			cluster: None,
		}
	}
}

struct AuditLookups<'a> {
	symbols: &'a crate::snapshot::RecordTable<crate::snapshot::SymbolRecord>,
	sources: &'a [crate::snapshot::SourceFileRecord],
	read_index: Option<&'a crate::snapshot::LinkageReadIndex>,
	resolved_fallback: Option<
		FxHashMap<
			crate::snapshot::ReferenceId,
			(
				crate::snapshot::ResolutionEvidence,
				crate::snapshot::SymbolId,
			),
		>,
	>,
	name_match_resolved: FxHashSet<crate::snapshot::ReferenceId>,
	decisions: ReferenceDecisions<'a>,
}

/// Decision recorded for a reference without a resolved target, by position in
/// the reference table. Payloads stay in the linkage lists they index.
struct ReferenceDecisions<'a> {
	linkage: &'a crate::snapshot::LinkageSnapshot,
	references: &'a crate::snapshot::RecordTable<ReferenceRecord>,
	by_position: Vec<ReferenceDecision>,
	unindexed: FxHashMap<crate::snapshot::ReferenceId, ReferenceDecision>,
}

#[derive(Clone, Copy, Default)]
enum ReferenceDecision {
	#[default]
	Missing,
	Unresolved(u32),
	Blocked(u32),
	ManifestBlocked(u32),
	Dynamic(u32),
	External(u32),
	Candidate(u32),
}

impl<'a> ReferenceDecisions<'a> {
	// Later assignments win, so the lists go from the weakest decision to the
	// strongest one.
	fn new(snapshot: &'a WorkspaceSnapshot) -> Self {
		let linkage = &snapshot.linkage;
		let references = &snapshot.index.references;
		let mut decisions = Self {
			linkage,
			references,
			by_position: vec![ReferenceDecision::Missing; references.len()],
			unindexed: FxHashMap::default(),
		};
		for (item, index) in linkage.unresolved.iter().zip(0..) {
			decisions.record(item.reference, ReferenceDecision::Unresolved(index));
		}
		for (item, index) in linkage.blocked.iter().zip(0..) {
			decisions.record(item.reference, ReferenceDecision::Blocked(index));
		}
		for (item, index) in linkage.manifest_blocked.iter().zip(0..) {
			decisions.record(item.reference, ReferenceDecision::ManifestBlocked(index));
		}
		for (item, index) in linkage.dynamic.iter().zip(0..) {
			decisions.record(item.reference, ReferenceDecision::Dynamic(index));
		}
		for (item, index) in linkage.external.iter().zip(0..) {
			decisions.record(item.reference, ReferenceDecision::External(index));
		}
		for (item, index) in linkage.candidates.iter().zip(0..) {
			decisions.record(item.reference, ReferenceDecision::Candidate(index));
		}
		decisions
	}

	fn record(&mut self, reference: crate::snapshot::ReferenceId, decision: ReferenceDecision) {
		match self.references.position(&reference) {
			Some(position) => self.by_position[position] = decision,
			None => {
				self.unindexed.insert(reference, decision);
			}
		}
	}

	fn decision(&self, reference: &crate::snapshot::ReferenceId) -> ReferenceDecision {
		self.references
			.position(reference)
			.map(|position| self.by_position[position])
			.or_else(|| self.unindexed.get(reference).copied())
			.unwrap_or_default()
	}
}

impl<'a> AuditLookups<'a> {
	fn new(snapshot: &'a WorkspaceSnapshot) -> Self {
		let read_index = snapshot.linkage.read_index.get();
		Self {
			symbols: &snapshot.index.symbols,
			sources: &snapshot.index.sources,
			read_index,
			resolved_fallback: read_index.is_none().then(|| {
				snapshot
					.linkage
					.resolved
					.iter()
					.map(|edge| (edge.reference, (edge.evidence, edge.target)))
					.collect()
			}),
			name_match_resolved: if read_index.is_some() {
				snapshot
					.linkage
					.resolved
					.iter()
					.filter(|edge| edge.evidence == crate::snapshot::ResolutionEvidence::NameMatch)
					.map(|edge| edge.reference)
					.collect()
			} else {
				FxHashSet::default()
			},
			decisions: ReferenceDecisions::new(snapshot),
		}
	}

	fn symbol_identity(&self, id: crate::snapshot::SymbolId) -> Option<&'a str> {
		self.symbols
			.file_records(id.file())
			.get(id.def())
			.map(|symbol| symbol.identity.as_ref())
	}

	fn source(
		&self,
		id: crate::snapshot::SourceId,
	) -> Option<&'a crate::snapshot::SourceFileRecord> {
		self.sources.get(id.file()).filter(|source| source.id == id)
	}

	fn resolved_target(
		&self,
		reference: crate::snapshot::ReferenceId,
	) -> Option<crate::snapshot::SymbolId> {
		self.read_index
			.and_then(|index| index.resolved_target(&reference))
			.or_else(|| {
				self.resolved_fallback
					.as_ref()
					.and_then(|resolved| resolved.get(&reference))
					.map(|(_, target)| *target)
			})
	}

	fn is_name_match_resolved(&self, reference: crate::snapshot::ReferenceId) -> bool {
		if self.read_index.is_some() {
			return self.name_match_resolved.contains(&reference);
		}
		self.resolved_fallback
			.as_ref()
			.and_then(|resolved| resolved.get(&reference))
			.is_some_and(|(evidence, _)| {
				*evidence == crate::snapshot::ResolutionEvidence::NameMatch
			})
	}
}

struct AuditClassification<'a> {
	status: &'static str,
	reason: &'static str,
	evidence: &'static str,
	scope: &'static str,
	candidate_targets: &'a [crate::snapshot::SymbolId],
}

/// Borrowed form of `AuditPattern`, compared for every audited reference.
#[derive(Clone, Copy, Eq, Hash, PartialEq)]
struct PatternKey<'a> {
	status: &'static str,
	reason: &'static str,
	evidence: &'static str,
	confidence: &'a str,
	kind: &'a str,
	receiver: &'static str,
	target_shape: u32,
	target_head: &'a str,
	srcset: &'a str,
}

struct ClusterTally {
	pattern: AuditPattern,
	id: String,
	label: String,
	selected: bool,
	count: usize,
	samples: Vec<AuditSample>,
}

#[derive(Default)]
struct ZoneTally {
	unresolved: usize,
	clusters: ClusterCounts,
}

/// Counts by cluster, in first-seen order.
#[derive(Default)]
struct ClusterCounts {
	slots: FxHashMap<usize, usize>,
	counts: Vec<(usize, usize)>,
}

impl ClusterCounts {
	fn bump(&mut self, key: usize) {
		let slot = *self.slots.entry(key).or_insert_with(|| {
			self.counts.push((key, 0));
			self.counts.len() - 1
		});
		self.counts[slot].1 += 1;
	}
}

#[derive(Default)]
struct TargetShapes {
	ids: FxHashMap<String, u32>,
	shape: String,
}

impl TargetShapes {
	fn id(&mut self, target: &str) -> u32 {
		self.shape.clear();
		write_target_shape(target, &mut self.shape);
		if let Some(id) = self.ids.get(self.shape.as_str()) {
			return *id;
		}
		let id = self.ids.len() as u32;
		self.ids.insert(self.shape.clone(), id);
		id
	}
}

pub fn resolution_audit(
	snapshot: &WorkspaceSnapshot,
	prefix: &str,
	options: AuditOptions,
) -> ResolutionAudit {
	let lookups = AuditLookups::new(snapshot);
	let mut totals = AuditTotals::default();
	let mut shapes = TargetShapes::default();
	let mut cluster_slots: FxHashMap<PatternKey<'_>, usize> = FxHashMap::default();
	let mut clusters: Vec<ClusterTally> = Vec::new();
	let mut zone_slots: FxHashMap<&str, usize> = FxHashMap::default();
	let mut zone_names: FxHashMap<String, usize> = FxHashMap::default();
	let mut zones: Vec<ZoneTally> = Vec::new();

	for reference in snapshot.index.references.iter() {
		let source = lookups
			.symbol_identity(reference.source_symbol)
			.unwrap_or_default();
		if !prefix.is_empty() && !source.contains(prefix) {
			continue;
		}
		totals.references += 1;
		let Some(classification) = classify_reference(&lookups, reference, &mut totals) else {
			continue;
		};

		let key = pattern_key(&classification, reference, source, &mut shapes);
		let slot = *cluster_slots.entry(key).or_insert_with(|| {
			clusters.push(ClusterTally::new(&key, reference, &options));
			clusters.len() - 1
		});
		let cluster = &mut clusters[slot];
		if !cluster.selected {
			continue;
		}
		let sample_index = cluster.count;
		cluster.count += 1;
		if sample_index >= options.sample_offset && cluster.samples.len() < options.sample_limit {
			let record = lookups.source(reference.source);
			let sample = sample_for(
				reference,
				source,
				record.map_or("", |source| source.rel_path.as_str()),
				record.map_or("", |source| source.text.as_str()),
				&classification,
				&lookups,
			);
			cluster.samples.push(sample);
		}
		if classification.status == "unresolved" {
			let zone = *zone_slots
				.entry(module_prefix(source).unwrap_or(source))
				.or_insert_with(|| {
					*zone_names.entry(zone_of(source)).or_insert_with(|| {
						zones.push(ZoneTally::default());
						zones.len() - 1
					})
				});
			zones[zone].unresolved += 1;
			zones[zone].clusters.bump(slot);
		}
	}
	totals.resolved = totals.unique;
	debug_assert_eq!(
		totals.external,
		totals.sdk + totals.dependency + totals.injected_external + totals.unknown_external,
		"external compatibility total must equal its provenance buckets"
	);
	totals.explained = totals.unique
		+ totals.candidate
		+ totals.sdk
		+ totals.dependency
		+ totals.injected_external
		+ totals.dynamic
		+ totals.blocked;
	totals.weak_or_unexplained = totals.candidate + totals.unknown_external + totals.unresolved;
	debug_assert_eq!(
		totals.references,
		totals.explained + totals.unknown_external + totals.unresolved,
		"resolution audit categories must partition every reference"
	);

	let zones = dominant_patterns(zone_names, zones, &clusters);
	let mut clusters = ranked_clusters(clusters);
	clusters.truncate(options.cluster_limit);

	let mut zones = zones;
	zones.sort_by_key(|zone| std::cmp::Reverse(zone.unresolved));
	zones.truncate(options.zone_limit);

	ResolutionAudit {
		totals,
		clusters,
		zones,
	}
}

impl ClusterTally {
	fn new(key: &PatternKey<'_>, reference: &ReferenceRecord, options: &AuditOptions) -> Self {
		let pattern = AuditPattern {
			status: key.status.to_string(),
			reason: key.reason.to_string(),
			evidence: key.evidence.to_string(),
			confidence: key.confidence.to_string(),
			kind: key.kind.to_string(),
			receiver: key.receiver.to_string(),
			target_shape: target_shape(reference.target_identity.as_ref()),
			target_head: key.target_head.to_string(),
			srcset: key.srcset.to_string(),
		};
		let label = pattern_label(&pattern);
		let id = label_id(&label);
		let selected = options
			.cluster
			.as_deref()
			.is_none_or(|expected| expected == id);
		Self {
			pattern,
			id,
			label,
			selected,
			count: 0,
			samples: Vec::new(),
		}
	}
}

// Equal counts keep the iteration order of the pattern map, which published
// audits already expose.
fn ranked_clusters(clusters: Vec<ClusterTally>) -> Vec<AuditCluster> {
	let mut by_pattern: FxHashMap<AuditPattern, (String, usize, Vec<AuditSample>)> =
		FxHashMap::default();
	for cluster in clusters.into_iter().filter(|cluster| cluster.count > 0) {
		by_pattern.insert(
			cluster.pattern,
			(cluster.id, cluster.count, cluster.samples),
		);
	}
	let mut clusters: Vec<AuditCluster> = by_pattern
		.into_iter()
		.map(|(pattern, (id, count, samples))| AuditCluster {
			id,
			pattern,
			count,
			samples,
		})
		.collect();
	clusters.sort_by_key(|cluster| std::cmp::Reverse(cluster.count));
	clusters
}

fn dominant_patterns(
	names: FxHashMap<String, usize>,
	zones: Vec<ZoneTally>,
	clusters: &[ClusterTally],
) -> Vec<AuditZone> {
	names
		.into_iter()
		.map(|(zone, slot)| {
			let tally = &zones[slot];
			let mut patterns: FxHashMap<&str, usize> = FxHashMap::default();
			for (cluster, count) in &tally.clusters.counts {
				*patterns
					.entry(clusters[*cluster].label.as_str())
					.or_default() += count;
			}
			AuditZone {
				zone,
				unresolved: tally.unresolved,
				dominant_pattern: patterns
					.into_iter()
					.max_by_key(|(_, count)| *count)
					.map(|(label, _)| label.to_string())
					.unwrap_or_default(),
			}
		})
		.collect()
}

fn classify_reference<'a>(
	lookups: &AuditLookups<'a>,
	reference: &ReferenceRecord,
	totals: &mut AuditTotals,
) -> Option<AuditClassification<'a>> {
	if let Some(target) = lookups.resolved_target(reference.id) {
		if lookups.symbol_identity(target).is_none() {
			totals.unresolved += 1;
			return Some(AuditClassification {
				status: "unresolved",
				reason: "dangling_binding",
				evidence: "linkage",
				scope: "unknown",
				candidate_targets: &[],
			});
		}
		if !lookups.is_name_match_resolved(reference.id) {
			totals.unique += 1;
			return None;
		}
		totals.candidate += 1;
		totals.name_match_candidate += 1;
		return Some(AuditClassification {
			status: "candidate",
			reason: "weak_name_match",
			evidence: crate::snapshot::ResolutionEvidence::NameMatch.as_str(),
			scope: "unknown",
			candidate_targets: &[],
		});
	}
	let linkage = lookups.decisions.linkage;
	let blocked_reason = match lookups.decisions.decision(&reference.id) {
		ReferenceDecision::Candidate(index) => {
			let candidate = &linkage.candidates[index as usize];
			totals.candidate += 1;
			if candidate.reason == crate::snapshot::CandidateReason::WeakNameMatch {
				totals.name_match_candidate += 1;
			}
			return Some(AuditClassification {
				status: "candidate",
				reason: candidate.reason.as_str(),
				evidence: candidate.evidence.as_str(),
				scope: candidate.scope.as_str(),
				candidate_targets: &candidate.targets,
			});
		}
		ReferenceDecision::External(index) => {
			return classify_external(linkage.external[index as usize].origin, totals);
		}
		ReferenceDecision::Dynamic(index) => {
			let dynamic = &linkage.dynamic[index as usize];
			totals.dynamic += 1;
			return Some(AuditClassification {
				status: "dynamic",
				reason: dynamic.reason.as_str(),
				evidence: "runtime",
				scope: "runtime",
				candidate_targets: &dynamic.candidates,
			});
		}
		ReferenceDecision::Unresolved(index) => {
			return Some(unresolved(
				linkage.unresolved[index as usize].reason.as_str(),
				totals,
			));
		}
		ReferenceDecision::Missing => return Some(unresolved("missing_decision", totals)),
		ReferenceDecision::Blocked(index) => linkage.blocked[index as usize].reason,
		ReferenceDecision::ManifestBlocked(index) => {
			linkage.manifest_blocked[index as usize].reason
		}
	};
	totals.blocked += 1;
	Some(AuditClassification {
		status: "blocked",
		reason: blocked_reason.as_str(),
		evidence: "policy",
		scope: "policy",
		candidate_targets: &[],
	})
}

fn classify_external(
	origin: crate::snapshot::ExternalReferenceOrigin,
	totals: &mut AuditTotals,
) -> Option<AuditClassification<'static>> {
	totals.external += 1;
	match origin {
		crate::snapshot::ExternalReferenceOrigin::Sdk => totals.sdk += 1,
		crate::snapshot::ExternalReferenceOrigin::Dependency => totals.dependency += 1,
		crate::snapshot::ExternalReferenceOrigin::Injected => totals.injected_external += 1,
		crate::snapshot::ExternalReferenceOrigin::UnknownExternal => {
			totals.unknown_external += 1;
			return Some(AuditClassification {
				status: "unknown_external",
				reason: origin.label(),
				evidence: "extractor",
				scope: "external",
				candidate_targets: &[],
			});
		}
	}
	None
}

fn unresolved(reason: &'static str, totals: &mut AuditTotals) -> AuditClassification<'static> {
	totals.unresolved += 1;
	AuditClassification {
		status: "unresolved",
		reason,
		evidence: "",
		scope: "",
		candidate_targets: &[],
	}
}

pub fn pattern_id(pattern: &AuditPattern) -> String {
	label_id(&pattern_label(pattern))
}

fn label_id(label: &str) -> String {
	let mut hash = 0xcbf29ce484222325u64;
	for byte in label.bytes() {
		hash ^= u64::from(byte);
		hash = hash.wrapping_mul(0x100000001b3);
	}
	format!("resolution-{hash:016x}")
}

pub fn pattern_label(pattern: &AuditPattern) -> String {
	let mut label = format!("{} {}/{}", pattern.status, pattern.confidence, pattern.kind);
	if !pattern.reason.is_empty() {
		label.push_str(&format!(" reason:{}", pattern.reason));
	}
	if !pattern.evidence.is_empty() {
		label.push_str(&format!(" evidence:{}", pattern.evidence));
	}
	if !pattern.receiver.is_empty() {
		label.push_str(&format!(" recv:{}", pattern.receiver));
	}
	if !pattern.target_shape.is_empty() {
		label.push_str(&format!(" shape:{}", pattern.target_shape));
	}
	if !pattern.target_head.is_empty() {
		label.push_str(&format!(" head:{}", pattern.target_head));
	}
	if !pattern.srcset.is_empty() {
		label.push_str(&format!(" srcset:{}", pattern.srcset));
	}
	label
}

fn pattern_key<'a>(
	classification: &AuditClassification<'_>,
	reference: &'a ReferenceRecord,
	source: &str,
	shapes: &mut TargetShapes,
) -> PatternKey<'a> {
	let target = reference.target_identity.as_ref();
	PatternKey {
		status: classification.status,
		reason: classification.reason,
		evidence: classification.evidence,
		confidence: reference.confidence.as_deref().unwrap_or_default(),
		kind: &reference.kind,
		receiver: receiver_class(reference),
		target_shape: shapes.id(target),
		target_head: target_head(target, source),
		srcset: segment_value(target, "srcset:"),
	}
}

fn sample_for(
	reference: &ReferenceRecord,
	source: &str,
	file: &str,
	source_text: &str,
	classification: &AuditClassification<'_>,
	lookups: &AuditLookups<'_>,
) -> AuditSample {
	AuditSample {
		file: file.to_string(),
		line_range: reference.line_range,
		snippet: source_excerpt(source_text, reference.line_range),
		source: identity_tail(source, 4),
		call_name: reference.call_name.clone().unwrap_or_default(),
		receiver: reference.receiver.clone().unwrap_or_default(),
		target: identity_tail(reference.target_identity.as_ref(), 5),
		evidence: classification.evidence.to_string(),
		constraints: sample_constraints(
			reference,
			classification.reason,
			classification.evidence,
			classification.scope,
		),
		candidates: candidate_identities(classification.candidate_targets, lookups),
	}
}

fn source_excerpt(source: &str, line_range: Option<(u32, u32)>) -> String {
	let Some((start, end)) = line_range else {
		return String::new();
	};
	let line_count = end.saturating_sub(start).saturating_add(1).min(3) as usize;
	let excerpt = source
		.lines()
		.skip(start.saturating_sub(1) as usize)
		.take(line_count)
		.map(str::trim)
		.filter(|line| !line.is_empty())
		.collect::<Vec<_>>()
		.join(" ");
	excerpt.chars().take(240).collect()
}

fn sample_constraints(
	reference: &ReferenceRecord,
	reason: &str,
	evidence: &str,
	scope: &str,
) -> Vec<String> {
	let mut constraints = vec![format!("kind:{}", reference.kind)];
	for (label, value) in [
		("reason", Some(reason)),
		("evidence", Some(evidence)),
		("scope", Some(scope)),
		("confidence", reference.confidence.as_deref()),
	] {
		if let Some(value) = value.filter(|value| !value.is_empty()) {
			constraints.push(format!("{label}:{value}"));
		}
	}
	if let Some(arity) = reference.call_arity {
		constraints.push(format!("arity:{arity}"));
	}
	constraints
}

fn candidate_identities(
	candidates: &[crate::snapshot::SymbolId],
	lookups: &AuditLookups<'_>,
) -> Vec<String> {
	candidates
		.iter()
		.filter_map(|candidate| lookups.symbol_identity(*candidate))
		.take(8)
		.map(|identity| identity_tail(identity, 5))
		.collect()
}

fn receiver_class(reference: &ReferenceRecord) -> &'static str {
	match reference.receiver.as_deref() {
		None | Some("") => "",
		Some("call") => "call",
		Some("self" | "cls" | "this") => "self",
		Some(_) => "named",
	}
}

// Collapsed chain of segment kinds, consecutive repeats folded with `+`:
// `srcset/lang/package+/module/path/method` reads as a target shape.
fn target_shape(target: &str) -> String {
	let mut shape = String::new();
	write_target_shape(target, &mut shape);
	shape
}

fn write_target_shape(target: &str, shape: &mut String) {
	let mut last = None;
	let mut repeated = false;
	for segment in target.split('/') {
		let Some((kind, _)) = segment.split_once(':') else {
			continue;
		};
		if kind.contains('+') || kind.is_empty() {
			continue;
		}
		if last == Some(kind) {
			if !repeated {
				shape.push('+');
				repeated = true;
			}
			continue;
		}
		if last.is_some() {
			shape.push('/');
		}
		shape.push_str(kind);
		last = Some(kind);
		repeated = false;
	}
}

fn target_head<'a>(target: &'a str, source: &str) -> &'a str {
	if let Some(package) = target
		.split('/')
		.find(|segment| segment.starts_with("external_pkg:"))
	{
		return package;
	}
	if let (Some(source_module), Some(target_module)) =
		(module_prefix(source), module_prefix(target))
		&& source_module == target_module
	{
		return "own_module";
	}
	""
}

fn module_prefix(identity: &str) -> Option<&str> {
	let idx = identity.find("/module:")?;
	let rest = &identity[idx + 1..];
	let end = rest
		.find('/')
		.map(|i| idx + 1 + i)
		.unwrap_or(identity.len());
	Some(&identity[..end])
}

fn segment_value<'a>(identity: &'a str, prefix: &str) -> &'a str {
	identity
		.split('/')
		.find_map(|segment| segment.strip_prefix(prefix))
		.unwrap_or_default()
}

fn zone_of(source: &str) -> String {
	match module_prefix(source) {
		Some(module) => identity_tail(module, 4),
		None => identity_tail(source, 3),
	}
}

fn identity_tail(identity: &str, segments: usize) -> String {
	let parts: Vec<&str> = identity
		.split('/')
		.filter(|part| !part.is_empty())
		.collect();
	let start = parts.len().saturating_sub(segments);
	parts[start..].join("/")
}

#[cfg(test)]
mod tests {
	use std::sync::Arc;

	use super::*;
	use crate::snapshot::{
		CandidateReason, CandidateReference, CandidateScope, ChangeOverlay, CodeIndex,
		DynamicReason, DynamicReference, ExternalReference, ExternalReferenceOrigin, LinkageEdge,
		LinkageReadIndexHandle, LinkageSnapshot, ReferenceId, ResourceGeneration, SourceCatalog,
		SourceFileRecord, SourceId, SymbolId, SymbolRecord, UnresolvedReason, UnresolvedReference,
		WorkspaceSnapshot, WorkspaceTimings,
	};

	#[test]
	fn dangling_resolved_binding_is_counted_unresolved_not_unique() {
		let generation = ResourceGeneration::new(1);
		let source = SourceId::at(0);
		let source_symbol = SymbolId::at(0, 0);
		let missing_target = SymbolId::at(9, 9);
		let mut source_record = SymbolRecord::new(source_symbol, source, "run", "function");
		source_record.identity =
			Arc::from("code+moniker://./lang:python/module:sample/function:run");
		let reference = ReferenceRecord::new(
			ReferenceId::at(0, 0),
			source,
			source_symbol,
			"code+moniker://./lang:python/module:sample/method:work",
			"method_call",
			Some((10, 10)),
		);
		let resolved = vec![LinkageEdge::new(ReferenceId::at(0, 0), missing_target)];
		let linkage = LinkageSnapshot {
			generation,
			index_generation: generation,
			resolved_refs: 1,
			candidate_refs: 0,
			external_refs: 0,
			dynamic_refs: 0,
			blocked_refs: 0,
			manifest_blocked_refs: 0,
			unresolved_refs: 0,
			ambiguous_refs: 0,
			read_index: LinkageReadIndexHandle::from_edges(&resolved),
			resolved,
			candidates: Vec::new(),
			external: Vec::new(),
			dynamic: Vec::new(),
			blocked: Vec::new(),
			manifest_blocked: Vec::new(),
			unresolved: Vec::new(),
		};
		let mut index = CodeIndex::with_references(
			generation,
			generation,
			vec![source_record],
			vec![reference],
		);
		index.sources.push(SourceFileRecord {
			id: source,
			uri: "file://sample.py".to_string(),
			source_root: 0,
			path: "sample.py".to_string(),
			rel_path: "src/sample.py".to_string(),
			anchor: "sample.py".to_string(),
			language: "python".to_string(),
			text: (0..20).map(|_| "value.work()\n").collect(),
		});
		let snapshot = WorkspaceSnapshot {
			generation,
			catalog: SourceCatalog::new(generation, Vec::new()),
			index,
			linkage,
			changes: ChangeOverlay::new(generation, generation, generation, Vec::new()),
			timings: WorkspaceTimings::default(),
		};

		let audit = resolution_audit(&snapshot, "lang:python", AuditOptions::default());

		assert_eq!(
			audit.totals.unique, 0,
			"a binding to a symbol absent from the index must not count unique"
		);
		assert_eq!(audit.totals.unresolved, 1, "{:?}", audit.totals);
		assert!(
			audit
				.clusters
				.iter()
				.any(|cluster| cluster.pattern.reason == "dangling_binding"),
			"the dangling binding must cluster under its own reason: {:?}",
			audit.clusters
		);
	}

	#[test]
	fn totals_partition_unique_candidate_external_dynamic_blocked_and_unresolved() {
		let generation = ResourceGeneration::new(1);
		let source = SourceId::at(0);
		let source_symbol = SymbolId::at(0, 0);
		let candidate_target = SymbolId::at(0, 1);
		let mut source_record = SymbolRecord::new(source_symbol, source, "run", "function");
		source_record.identity =
			Arc::from("code+moniker://./lang:python/module:sample/function:run");
		let mut target_record = SymbolRecord::new(candidate_target, source, "Target", "class");
		target_record.identity =
			Arc::from("code+moniker://./lang:python/module:sample/class:Target");
		let references = (0..9)
			.map(|idx| {
				ReferenceRecord::new(
					ReferenceId::at(0, idx),
					source,
					source_symbol,
					"code+moniker://./lang:python/module:sample/method:work",
					"method_call",
					Some((10 + idx as u32, 10 + idx as u32)),
				)
				.with_metadata(
					Some("resolved".to_string()),
					Some("value".to_string()),
					None,
				)
			})
			.collect::<Vec<_>>();
		let linkage = fixture_linkage(generation, candidate_target);
		let mut index = CodeIndex::with_references(
			generation,
			generation,
			vec![source_record, target_record],
			references,
		);
		index.sources.push(SourceFileRecord {
			id: source,
			uri: "file://sample.py".to_string(),
			source_root: 0,
			path: "sample.py".to_string(),
			rel_path: "src/sample.py".to_string(),
			anchor: "sample.py".to_string(),
			language: "python".to_string(),
			text: (0..20).map(|_| "value.work()\n").collect(),
		});
		let snapshot = WorkspaceSnapshot {
			generation,
			catalog: SourceCatalog::new(generation, Vec::new()),
			index,
			linkage,
			changes: ChangeOverlay::new(generation, generation, generation, Vec::new()),
			timings: WorkspaceTimings::default(),
		};

		let audit = resolution_audit(&snapshot, "lang:python", AuditOptions::default());

		assert_eq!(audit.totals.references, 9);
		assert_eq!(audit.totals.unique, 1);
		assert_eq!(audit.totals.candidate, 1);
		assert_eq!(audit.totals.external, 4);
		assert_eq!(audit.totals.sdk, 1);
		assert_eq!(audit.totals.dependency, 1);
		assert_eq!(audit.totals.injected_external, 1);
		assert_eq!(audit.totals.unknown_external, 1);
		assert_eq!(audit.totals.dynamic, 1);
		assert_eq!(audit.totals.blocked, 1);
		assert_eq!(audit.totals.unresolved, 1);
		assert_eq!(audit.totals.explained, 7);
		assert_eq!(audit.totals.weak_or_unexplained, 3);
		assert_audit_clusters(&audit);
		let mut without_read_index = snapshot.clone();
		without_read_index.linkage.read_index = LinkageReadIndexHandle::default();
		let fallback =
			resolution_audit(&without_read_index, "lang:python", AuditOptions::default());
		assert_eq!(fallback.totals.unique, audit.totals.unique);
		assert_eq!(fallback.totals.candidate, audit.totals.candidate);
		assert_eq!(fallback.totals.unresolved, audit.totals.unresolved);
		let candidate_cluster = audit
			.clusters
			.iter()
			.find(|cluster| cluster.pattern.status == "candidate")
			.expect("candidate cluster");
		let drill_down = resolution_audit(
			&snapshot,
			"lang:python",
			AuditOptions {
				cluster: Some(candidate_cluster.id.clone()),
				sample_offset: 0,
				sample_limit: 1,
				..AuditOptions::default()
			},
		);
		assert_eq!(drill_down.clusters.len(), 1);
		assert_eq!(drill_down.clusters[0].id, candidate_cluster.id);
		assert_eq!(drill_down.clusters[0].samples.len(), 1);
	}

	fn fixture_linkage(
		generation: ResourceGeneration,
		candidate_target: SymbolId,
	) -> LinkageSnapshot {
		let resolved = vec![LinkageEdge::new(ReferenceId::at(0, 0), candidate_target)];
		let manifest_blocked = UnresolvedReference::new(
			ReferenceId::at(0, 4),
			"code+moniker://./lang:python/module:sample/method:work",
			UnresolvedReason::ManifestBlocked,
		);
		LinkageSnapshot {
			generation,
			index_generation: generation,
			resolved_refs: 1,
			candidate_refs: 1,
			external_refs: 4,
			dynamic_refs: 1,
			blocked_refs: 1,
			manifest_blocked_refs: 1,
			unresolved_refs: 1,
			ambiguous_refs: 1,
			read_index: LinkageReadIndexHandle::from_edges(&resolved),
			resolved,
			candidates: vec![CandidateReference::new(
				ReferenceId::at(0, 1),
				vec![candidate_target],
				CandidateReason::WeakNameMatch,
				CandidateScope::Global,
				crate::snapshot::ResolutionEvidence::NameMatch,
			)],
			external: vec![
				ExternalReference::new(
					ReferenceId::at(0, 2),
					"code+moniker://./external_pkg:sample/path:work",
					ExternalReferenceOrigin::Dependency,
				),
				ExternalReference::new(
					ReferenceId::at(0, 6),
					"code+moniker://./sdk:python/path:builtins/path:print",
					ExternalReferenceOrigin::Sdk,
				),
				ExternalReference::new(
					ReferenceId::at(0, 7),
					"code+moniker://./external_pkg:generated/path:work",
					ExternalReferenceOrigin::Injected,
				),
				ExternalReference::new(
					ReferenceId::at(0, 8),
					"code+moniker://./external_pkg:unknown/path:work",
					ExternalReferenceOrigin::UnknownExternal,
				),
			],
			dynamic: vec![DynamicReference::new(
				ReferenceId::at(0, 3),
				"code+moniker://./lang:python/module:sample/method:work",
				DynamicReason::DynamicAttribute,
				Vec::new(),
			)],
			blocked: vec![manifest_blocked.clone()],
			manifest_blocked: vec![manifest_blocked],
			unresolved: vec![UnresolvedReference::new(
				ReferenceId::at(0, 5),
				"code+moniker://./lang:python/module:sample/method:work",
				UnresolvedReason::NoCandidate,
			)],
		}
	}

	fn assert_audit_clusters(audit: &ResolutionAudit) {
		assert!(audit.clusters.iter().any(|cluster| {
			cluster.pattern.status == "candidate"
				&& cluster.pattern.reason == "weak_name_match"
				&& cluster.pattern.evidence == "name_match"
				&& cluster.samples.iter().any(|sample| {
					sample.file == "src/sample.py"
						&& sample.line_range == Some((11, 11))
						&& sample.snippet == "value.work()"
						&& sample.constraints.contains(&"scope:global".to_string())
						&& sample
							.candidates
							.iter()
							.any(|candidate| candidate.ends_with("class:Target"))
				})
		}));
		assert!(audit.clusters.iter().any(|cluster| {
			cluster.pattern.status == "dynamic" && cluster.pattern.reason == "dynamic_attribute"
		}));
		assert!(audit.clusters.iter().any(|cluster| {
			cluster.pattern.status == "blocked"
				&& cluster.pattern.reason == "manifest_blocked"
				&& cluster.pattern.evidence == "policy"
		}));
		assert!(audit.clusters.iter().any(|cluster| {
			cluster.pattern.status == "unknown_external"
				&& cluster.pattern.reason == "unknown_external"
				&& cluster.pattern.evidence == "extractor"
		}));
	}
}
