use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::{
	Config, ConfigError, RuleSourceKind, expand_local_aliases, expand_multi_lang_rules,
	seed_rule_sources, validate,
};

/// One composable feature switch belonging to an optional built-in preset.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub struct PresetFeature {
	pub name: &'static str,
	pub summary: &'static str,
	pub default_enabled: bool,
	pub languages: &'static [&'static str],
	#[serde(skip)]
	pub toml: &'static str,
}

/// Metadata and modular feature packs for one optional built-in rule library.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub struct BuiltinPreset {
	pub name: &'static str,
	pub summary: &'static str,
	pub languages: &'static [&'static str],
	pub features: &'static [PresetFeature],
}

impl BuiltinPreset {
	pub fn feature(&self, name: &str) -> Option<&'static PresetFeature> {
		self.features.iter().find(|feature| feature.name == name)
	}

	pub fn available_feature_names(&self) -> String {
		self.features
			.iter()
			.map(|feature| feature.name)
			.collect::<Vec<_>>()
			.join(", ")
	}
}

/// Declarative per-preset feature switch configuration (`[preset.<name>]` in
/// `.code-moniker.toml` or `--rules-inline`).
#[derive(Debug, Default, Deserialize, Clone, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct PresetFeatureConfig {
	#[serde(default)]
	pub default_features: Option<bool>,
	#[serde(default)]
	pub all_features: bool,
	#[serde(default)]
	pub enable: Vec<String>,
	#[serde(default)]
	pub disable: Vec<String>,
}

/// One resolved built-in preset feature ready to load and merge.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ActivePresetFeature {
	pub preset: &'static BuiltinPreset,
	pub feature: &'static PresetFeature,
}

impl ActivePresetFeature {
	pub fn selector(&self) -> String {
		format!("{}:{}", self.preset.name, self.feature.name)
	}

	pub fn source_label(&self) -> String {
		format!("preset:{}:{}", self.preset.name, self.feature.name)
	}
}

const MODERN_WEB_FEATURES: &[PresetFeature] = &[
	PresetFeature {
		name: "security",
		summary: "CSP ('unsafe-eval'), target=_blank, CDN SRI, eval/new Function, postMessage origin, innerHTML/setHTML sinks, and UA-CH.",
		default_enabled: true,
		languages: &["html", "ts", "tsx", "js", "jsx"],
		toml: include_str!("presets/modern-web/security.toml"),
	},
	PresetFeature {
		name: "a11y",
		summary: "html lang, img alt, Forced Colors focus outlines, rem typography, motion-reduce, native dialog/progress/switch, and keyboard activation.",
		default_enabled: true,
		languages: &["html", "css", "tsx", "jsx"],
		toml: include_str!("presets/modern-web/a11y.toml"),
	},
	PresetFeature {
		name: "forms",
		summary: "IME-safe Enter submit, field-sizing: content, :user-invalid, password autocomplete, and native checkbox styling.",
		default_enabled: true,
		languages: &["html", "css", "ts", "tsx", "js", "jsx"],
		toml: include_str!("presets/modern-web/forms.toml"),
	},
	PresetFeature {
		name: "css",
		summary: "Standard scrollbars, @layer over !important, color-mix(in oklab), unprefixed mask/image-set, intrinsic sizing, and compositor transitions.",
		default_enabled: true,
		languages: &["css"],
		toml: include_str!("presets/modern-web/css.toml"),
	},
	PresetFeature {
		name: "js",
		summary: "Modern JS and Web Platform APIs (structuredClone, replaceChildren, Promise.withResolvers, AbortSignal.timeout, URL.parse, toSorted, :has(), legacy packages).",
		default_enabled: true,
		languages: &["ts", "tsx", "js", "jsx"],
		toml: include_str!("presets/modern-web/js.toml"),
	},
	PresetFeature {
		name: "perf",
		summary: "Core Web Vitals guardrails: render-blocking Google Fonts @import, will-change, inline styles, video dimensions, bounded fetch, and scroll/wheel storage writes.",
		default_enabled: true,
		languages: &["html", "css", "ts", "tsx", "js", "jsx"],
		toml: include_str!("presets/modern-web/perf.toml"),
	},
	PresetFeature {
		name: "http-server",
		summary: "Conditional switch for Node/Express/WebSocket servers: text/plain error responses, baseline HTTP security headers, WebSocket origin checks, and OAuth no-store.",
		default_enabled: false,
		languages: &["ts", "js"],
		toml: include_str!("presets/modern-web/http-server.toml"),
	},
	PresetFeature {
		name: "pwa",
		summary: "Conditional switch for PWAs: separate manifest maskable icons, viewport-fit=cover, themed theme-color, apple-mobile-web-app-capable, and SW update lifecycle.",
		default_enabled: false,
		languages: &["html", "json", "ts", "js"],
		toml: include_str!("presets/modern-web/pwa.toml"),
	},
	PresetFeature {
		name: "dark-mode",
		summary: "Conditional switch for light/dark themes: <meta name=\"color-scheme\">, CSS color-scheme with prefers-color-scheme, and semantic dark surfaces.",
		default_enabled: false,
		languages: &["html", "css", "tsx", "jsx"],
		toml: include_str!("presets/modern-web/dark-mode.toml"),
	},
];

const FUNCTIONAL_FEATURES: &[PresetFeature] = &[
	PresetFeature {
		name: "immutability",
		summary: "Immutable const bindings, no reassignment/compound/update/delete mutation, no mutating array/Object/Map/Set/Date APIs, and readonly collection/interface types.",
		default_enabled: true,
		languages: &["ts", "tsx"],
		toml: include_str!("presets/functional/immutability.toml"),
	},
	PresetFeature {
		name: "expressions",
		summary: "Expression-oriented control flow: bans for, for..in, for..of, while, do..while, break, continue, labels, comma operator, and .forEach().",
		default_enabled: true,
		languages: &["ts", "tsx"],
		toml: include_str!("presets/functional/expressions.toml"),
	},
	PresetFeature {
		name: "no-oop",
		summary: "Pure data and functions: bans classes, abstract classes, class heritage (extends/implements), value-level this, super, set accessors, and prototype access.",
		default_enabled: true,
		languages: &["ts", "tsx"],
		toml: include_str!("presets/functional/no-oop.toml"),
	},
	PresetFeature {
		name: "purity",
		summary: "Referential transparency: bans module-level mutable state, ambient clocks, RNG/UUID calls, process/env globals, globalThis/window, Web Storage, console, fetch, and timers.",
		default_enabled: true,
		languages: &["ts", "tsx"],
		toml: include_str!("presets/functional/purity.toml"),
	},
	PresetFeature {
		name: "type-soundness",
		summary: "Zero escape hatches and closed declarations: bans any, as assertions (allows as const), non-null !, @ts-ignore/@ts-nocheck, weak types, eval, enum, namespace, interface merging, and augmentation.",
		default_enabled: true,
		languages: &["ts", "tsx"],
		toml: include_str!("presets/functional/type-soundness.toml"),
	},
	PresetFeature {
		name: "totality",
		summary: "Errors as values and total semantics: bans throw, try in pure code, empty catch, throwing stdlib calls, Promise.reject, null, loose ==/!=, parseInt without radix, unary +, and !!.",
		default_enabled: true,
		languages: &["ts", "tsx"],
		toml: include_str!("presets/functional/totality.toml"),
	},
	PresetFeature {
		name: "adt",
		summary: "Algebraic data type hygiene: warns on boolean-flag soup and optional-property soup in non-union types and interfaces.",
		default_enabled: true,
		languages: &["ts", "tsx"],
		toml: include_str!("presets/functional/adt.toml"),
	},
	PresetFeature {
		name: "functions",
		summary: "Total function discipline: explicit return types (via extracted signature), no void/Promise<void> in pure code, parameter/line/branch budgets, no nested ternaries, arguments, or mutable default params.",
		default_enabled: true,
		languages: &["ts", "tsx"],
		toml: include_str!("presets/functional/functions.toml"),
	},
	PresetFeature {
		name: "tsconfig",
		summary: "Strict tsconfig*.json compiler flags (strict, noUncheckedIndexedAccess, exactOptionalPropertyTypes, noImplicitReturns, noFallthroughCasesInSwitch, verbatimModuleSyntax, isolatedModules, erasableSyntaxOnly, and more).",
		default_enabled: true,
		languages: &["json"],
		toml: include_str!("presets/functional/tsconfig.toml"),
	},
	PresetFeature {
		name: "fcis",
		summary: "Functional Core / Imperative Shell boundaries, Node/DB/network package bans in core, barrel hygiene, full-DAG Tarjan SCC module cycle detection, transitive workspace.path guards, and module size budgets.",
		default_enabled: true,
		languages: &["ts", "tsx"],
		toml: include_str!("presets/functional/fcis.toml"),
	},
	PresetFeature {
		name: "ultra-strict",
		summary: "Opt-in maximalist FP rules: no new expressions, readonly tuples, explicit readonly on inline object type literals, no interface declarations, and no switch statements.",
		default_enabled: false,
		languages: &["ts", "tsx"],
		toml: include_str!("presets/functional/ultra-strict.toml"),
	},
];

pub const BUILTIN_PRESETS: &[BuiltinPreset] = &[
	BuiltinPreset {
		name: "modern-web",
		summary: "Modern Web Guidance guardrails with composable feature switches across HTML, CSS, JSON/PWA, JS/TS/JSX/TSX, HTTP servers, and legacy packages.",
		languages: &["html", "css", "json", "ts", "tsx", "js", "jsx"],
		features: MODERN_WEB_FEATURES,
	},
	BuiltinPreset {
		name: "functional",
		summary: "Strict functional programming guardrails for TypeScript, TSX, and tsconfig*.json covering immutability, expressions, no-OOP, purity, type soundness, totality, ADTs, function discipline, FCIS boundaries, and cycle detection.",
		languages: &["ts", "tsx", "json"],
		features: FUNCTIONAL_FEATURES,
	},
];

pub fn builtin_presets() -> &'static [BuiltinPreset] {
	BUILTIN_PRESETS
}

pub fn builtin_preset(name: &str) -> Option<&'static BuiltinPreset> {
	BUILTIN_PRESETS.iter().find(|preset| preset.name == name)
}

pub fn available_preset_names() -> String {
	BUILTIN_PRESETS
		.iter()
		.map(|preset| preset.name)
		.collect::<Vec<_>>()
		.join(", ")
}

#[derive(Default)]
struct FeatureSelection {
	order: Vec<&'static BuiltinPreset>,
	selected: HashMap<&'static str, HashSet<&'static str>>,
}

impl FeatureSelection {
	fn ensure_preset(&mut self, name: &str) -> Result<&'static BuiltinPreset, ConfigError> {
		let Some(preset) = builtin_preset(name) else {
			return Err(ConfigError::UnknownPreset {
				name: name.to_string(),
				available: available_preset_names(),
			});
		};
		if !self.selected.contains_key(preset.name) {
			self.order.push(preset);
			self.selected.insert(preset.name, HashSet::new());
		}
		Ok(preset)
	}

	fn enable_defaults(&mut self, preset: &'static BuiltinPreset) {
		let set = self.selected.entry(preset.name).or_default();
		for feature in preset.features.iter().filter(|f| f.default_enabled) {
			set.insert(feature.name);
		}
	}

	fn enable_all(&mut self, preset: &'static BuiltinPreset) {
		let set = self.selected.entry(preset.name).or_default();
		for feature in preset.features {
			set.insert(feature.name);
		}
	}

	fn validate_feature(
		preset: &'static BuiltinPreset,
		feature_name: &str,
	) -> Result<&'static str, ConfigError> {
		preset
			.feature(feature_name)
			.map(|feature| feature.name)
			.ok_or_else(|| ConfigError::UnknownPresetFeature {
				preset: preset.name.to_string(),
				feature: feature_name.to_string(),
				available: preset.available_feature_names(),
			})
	}

	fn apply_spec(&mut self, spec: &str) -> Result<(), ConfigError> {
		let trimmed = spec.trim();
		let (preset_name, feature_expr) = match trimmed.split_once(':') {
			Some((name, expr)) => (name.trim(), Some(expr.trim())),
			None => (trimmed, None),
		};
		let preset = self.ensure_preset(preset_name)?;
		let Some(expr) = feature_expr.filter(|expr| !expr.is_empty()) else {
			self.enable_defaults(preset);
			return Ok(());
		};
		for token in expr.split(',').map(str::trim).filter(|s| !s.is_empty()) {
			match token {
				"default" => self.enable_defaults(preset),
				"all" => self.enable_all(preset),
				token if let Some(feat) = token.strip_prefix('+') => {
					let feat = Self::validate_feature(preset, feat)?;
					if self.selected[preset.name].is_empty() {
						self.enable_defaults(preset);
					}
					self.selected.entry(preset.name).or_default().insert(feat);
				}
				token if let Some(feat) = token.strip_prefix('-') => {
					let feat = Self::validate_feature(preset, feat)?;
					if self.selected[preset.name].is_empty() {
						self.enable_defaults(preset);
					}
					self.selected.entry(preset.name).or_default().remove(feat);
				}
				feat => {
					let feat = Self::validate_feature(preset, feat)?;
					self.selected.entry(preset.name).or_default().insert(feat);
				}
			}
		}
		Ok(())
	}

	fn apply_table(
		&mut self,
		preset_name: &str,
		cfg: &PresetFeatureConfig,
	) -> Result<(), ConfigError> {
		let preset = self.ensure_preset(preset_name)?;
		if cfg.all_features {
			self.enable_all(preset);
		} else if cfg.default_features.unwrap_or(true) {
			self.enable_defaults(preset);
		}
		for feat in &cfg.enable {
			let feat = Self::validate_feature(preset, feat.trim())?;
			self.selected.entry(preset.name).or_default().insert(feat);
		}
		for feat in &cfg.disable {
			let feat = Self::validate_feature(preset, feat.trim())?;
			self.selected.entry(preset.name).or_default().remove(feat);
		}
		Ok(())
	}

	fn finish(self) -> Vec<ActivePresetFeature> {
		let mut out = Vec::new();
		for preset in self.order {
			let Some(active) = self.selected.get(preset.name) else {
				continue;
			};
			for feature in preset.features {
				if active.contains(feature.name) {
					out.push(ActivePresetFeature { preset, feature });
				}
			}
		}
		out
	}
}

/// Resolve a list of preset specs (for CLI inspection or standalone loading).
pub fn resolve_preset_specs(specs: &[String]) -> Result<Vec<ActivePresetFeature>, ConfigError> {
	let mut selection = FeatureSelection::default();
	for spec in specs {
		selection.apply_spec(spec)?;
	}
	Ok(selection.finish())
}

pub(crate) fn resolve_active_preset_features<'a>(
	project_specs: &[String],
	project_tables: &HashMap<String, PresetFeatureConfig>,
	cli_specs: &[String],
	inline_layers: impl IntoIterator<Item = (&'a [String], &'a HashMap<String, PresetFeatureConfig>)>,
) -> Result<Vec<ActivePresetFeature>, ConfigError> {
	let mut selection = FeatureSelection::default();
	for spec in project_specs {
		selection.apply_spec(spec)?;
	}
	apply_sorted_tables(&mut selection, project_tables)?;
	for spec in cli_specs {
		selection.apply_spec(spec)?;
	}
	for (specs, tables) in inline_layers {
		for spec in specs {
			selection.apply_spec(spec)?;
		}
		apply_sorted_tables(&mut selection, tables)?;
	}
	Ok(selection.finish())
}

fn apply_sorted_tables(
	selection: &mut FeatureSelection,
	tables: &HashMap<String, PresetFeatureConfig>,
) -> Result<(), ConfigError> {
	let mut names = tables.keys().collect::<Vec<_>>();
	names.sort();
	for name in names {
		selection.apply_table(name, &tables[name])?;
	}
	Ok(())
}

pub(crate) fn load_preset_feature(active: ActivePresetFeature) -> Result<Config, ConfigError> {
	let source_label = active.source_label();
	let mut cfg: Config = toml::from_str(active.feature.toml).map_err(|error| {
		ConfigError::EmbeddedPresetInvalid {
			name: active.selector(),
			error,
		}
	})?;
	expand_multi_lang_rules(&mut cfg, &source_label)?;
	validate(&cfg, &source_label)?;
	expand_local_aliases(&mut cfg, &source_label)?;
	seed_rule_sources(
		&mut cfg,
		RuleSourceKind::EmbeddedPreset,
		Some(source_label),
		None,
	);
	Ok(cfg)
}

#[cfg(test)]
mod tests {
	use std::path::Path;

	use code_moniker_core::lang::Lang;

	use crate::{
		DefaultRulesSelection, RuleOriginKind, RuleSetRequest, compiled_rule_corpus,
		compiled_specs_with_config,
	};

	use super::{
		BUILTIN_PRESETS, ConfigError, builtin_preset, builtin_presets, resolve_preset_specs,
	};

	#[test]
	fn every_builtin_preset_feature_loads_and_compiles_for_all_languages() {
		assert!(!builtin_presets().is_empty());
		for preset in BUILTIN_PRESETS {
			assert_eq!(builtin_preset(preset.name), Some(preset));
			assert!(!preset.features.is_empty());
			for feature in preset.features {
				let selector = format!("{}:{}", preset.name, feature.name);
				let request = RuleSetRequest::new(None, "code+moniker://")
					.with_default_rules(DefaultRulesSelection::Disabled)
					.with_presets(vec![selector.clone()]);
				let cfg = request
					.load_config()
					.unwrap_or_else(|err| panic!("preset `{selector}` failed to load: {err}"));
				assert_eq!(cfg.presets, vec![selector.clone()]);
				let specs =
					compiled_specs_with_config(&cfg, Lang::ALL.iter().copied(), "code+moniker://")
						.unwrap_or_else(|err| {
							panic!("preset `{selector}` failed to compile: {err}")
						});
				assert!(
					!specs.is_empty(),
					"preset `{selector}` should compile at least one rule"
				);
				let corpus = compiled_rule_corpus(&request, Lang::ALL.iter().copied())
					.expect("preset corpus builds");
				let expected_source = format!("preset:{}:{}", preset.name, feature.name);
				assert!(corpus.iter().all(|entry| {
					entry.origin.kind == RuleOriginKind::EmbeddedPreset
						&& entry.origin.source.as_deref() == Some(expected_source.as_str())
				}));
			}
		}
	}

	#[test]
	fn preset_selector_grammar_supports_defaults_all_add_remove_and_errors() {
		let defaults = resolve_preset_specs(&["modern-web".to_string()]).unwrap();
		assert!(defaults.iter().any(|f| f.feature.name == "security"));
		assert!(!defaults.iter().any(|f| f.feature.name == "http-server"));

		let all = resolve_preset_specs(&["modern-web:all".to_string()]).unwrap();
		assert_eq!(
			all.len(),
			builtin_preset("modern-web").unwrap().features.len()
		);

		let added = resolve_preset_specs(&["modern-web:+http-server,-perf".to_string()]).unwrap();
		assert!(added.iter().any(|f| f.feature.name == "http-server"));
		assert!(added.iter().any(|f| f.feature.name == "security"));
		assert!(!added.iter().any(|f| f.feature.name == "perf"));

		let only = resolve_preset_specs(&["modern-web:pwa".to_string()]).unwrap();
		assert_eq!(only.len(), 1);
		assert_eq!(only[0].feature.name, "pwa");

		let unknown_preset = resolve_preset_specs(&["does-not-exist".to_string()]).unwrap_err();
		assert!(matches!(unknown_preset, ConfigError::UnknownPreset { .. }));

		let unknown_feature = resolve_preset_specs(&["modern-web:bogus".to_string()]).unwrap_err();
		match unknown_feature {
			ConfigError::UnknownPresetFeature {
				preset,
				feature,
				available,
			} => {
				assert_eq!(preset, "modern-web");
				assert_eq!(feature, "bogus");
				assert!(available.contains("http-server"), "{available}");
			}
			other => panic!("unexpected error: {other}"),
		}
	}

	#[test]
	fn declarative_preset_table_and_project_override_compose_cleanly() {
		let dir = tempfile::tempdir().unwrap();
		let config_path = dir.path().join(".code-moniker.toml");
		std::fs::write(
			&config_path,
			r#"
			default_rules = false

			[preset.modern-web]
			enable = ["http-server", "pwa"]
			disable = ["perf"]

			[[html.element.where]]
			id = "img-has-alt"
			severity = "warn"
			expr = "name =~ ^img(~[0-9]+)?$ => any(attribute, name = 'alt')"
			message = "Project override for img alt."

			[profiles.strict]
			disable = ["no-role-progressbar"]
			"#,
		)
		.unwrap();
		let request = RuleSetRequest::with_rules(&config_path, "code+moniker://")
			.with_project_root(dir.path())
			.with_profile(Some("strict".to_string()));
		let cfg = request.load_config().unwrap();
		assert!(cfg.presets.contains(&"modern-web:http-server".to_string()));
		assert!(cfg.presets.contains(&"modern-web:pwa".to_string()));
		assert!(!cfg.presets.contains(&"modern-web:perf".to_string()));

		let corpus = compiled_rule_corpus(&request, [Lang::Html]).unwrap();
		let img_rule = corpus
			.iter()
			.find(|entry| entry.rule.rule_id == "html.element.img-has-alt")
			.expect("img-has-alt rule present");
		assert_eq!(img_rule.origin.kind, RuleOriginKind::Project);
		assert_eq!(img_rule.rule.severity.as_str(), "warn");
		assert!(
			!corpus
				.iter()
				.any(|entry| entry.rule.rule_id == "html.attribute.no-role-progressbar"),
			"profile should disable preset rule"
		);
	}

	fn check_with_preset(preset: &str, source: &str, filename: &str, lang: Lang) -> Vec<String> {
		let request = RuleSetRequest::new(None, "code+moniker://")
			.with_default_rules(DefaultRulesSelection::Disabled)
			.with_presets(vec![preset.to_string()]);
		let report = request
			.check_source(source, Path::new(filename), lang, false)
			.unwrap();
		report.violations.into_iter().map(|v| v.rule_id).collect()
	}

	#[test]
	fn modern_web_all_flags_html_css_json_js_tsx_and_http_server_patterns() {
		let bad_html = concat!(
			"<!doctype html><html><head>",
			"<meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">",
			"<meta name=\"theme-color\" content=\"#111111\">",
			"<meta http-equiv=\"Content-Security-Policy\" content=\"script-src 'self' 'unsafe-eval'\">",
			"<meta name=\"apple-mobile-web-app-capable\" content=\"yes\">",
			"<script src=\"https://cdn.jsdelivr.net/npm/foo@1/dist/foo.min.js\"></script>",
			"</head><body>",
			"<img src=\"logo.png\"><video src=\"demo.mp4\"></video>",
			"<a href=\"https://example.com\" target=\"_blank\" style=\"color:red\">ext</a>",
			"</body></html>\n",
		);
		let html_hits = check_with_preset("modern-web:all", bad_html, "index.html", Lang::Html);
		for expected in [
			"html.element.html-has-lang",
			"html.element.img-has-alt",
			"html.element.no-target-blank-without-noopener",
			"html.element.subresource-integrity-cdn",
			"html.element.video-has-dimensions",
			"html.attribute.no-unsafe-eval-csp",
			"html.attribute.no-inline-style",
			"html.module.no-deprecated-apple-webapp-meta",
			"html.element.html-viewport-fit-cover",
			"html.element.html-theme-color-media",
			"html.module.html-color-scheme-meta",
		] {
			assert!(
				html_hits.iter().any(|id| id == expected),
				"expected {expected} in {html_hits:?}"
			);
		}

		let bad_manifest = "{\"icons\":[{\"src\":\"/icon.png\",\"purpose\":\"any maskable\"}]}\n";
		let manifest_hits = check_with_preset(
			"modern-web:pwa",
			bad_manifest,
			"manifest.webmanifest",
			Lang::Json,
		);
		assert!(
			manifest_hits
				.iter()
				.any(|id| id == "json.key.manifest-separate-maskable-purpose"),
			"expected manifest-separate-maskable-purpose in {manifest_hits:?}"
		);

		let bad_server = concat!(
			"import express from 'express';\n",
			"export function createApp() {\n",
			"  const app = express();\n",
			"  app.get('/print', (req, res) => {\n",
			"    res.status(400).send(`Missing ${req.query.name}`);\n",
			"  });\n",
			"  return app;\n",
			"}\n",
		);
		let server_hits =
			check_with_preset("modern-web:http-server", bad_server, "server.ts", Lang::Ts);
		for expected in [
			"ts.module.no-express-html-error-send",
			"ts.module.server-sets-security-headers",
		] {
			assert!(
				server_hits.iter().any(|id| id == expected),
				"expected {expected} in {server_hits:?}"
			);
		}

		let bad_ts = concat!(
			"import tippy from 'tippy.js';\n",
			"export function run(el: HTMLElement, iframe: Window, items: string[], raw: string) {\n",
			"  eval('1 + 1');\n",
			"  iframe.postMessage({ ok: true }, '*');\n",
			"  document.createEvent('Event');\n",
			"  el.innerHTML = '';\n",
			"  window.confirm('sure?');\n",
			"  el.style.height = `${el.scrollHeight}px`;\n",
			"  const copy = JSON.parse(JSON.stringify(items));\n",
			"  const sorted = [...items].sort();\n",
			"  try { new URL(raw); } catch {}\n",
			"  let resolveFn: () => void;\n",
			"  const p = new Promise<void>((resolve) => { resolveFn = resolve; });\n",
			"  const c = new AbortController();\n",
			"  setTimeout(() => c.abort(), 1000);\n",
			"  if (raw === 'Enter' || (el as any).key === 'Enter') { fetch(raw); }\n",
			"  return [tippy, copy, sorted, p, resolveFn];\n",
			"}\n",
		);
		let ts_hits = check_with_preset("modern-web", bad_ts, "legacy.ts", Lang::Ts);
		for expected in [
			"ts.module.no-eval-or-new-function",
			"ts.module.no-wildcard-postmessage",
			"ts.module.no-document-create-event",
			"ts.module.no-innerhtml-empty-clear",
			"ts.module.no-window-prompt-or-confirm",
			"ts.module.no-imperative-scrollheight-autosize",
			"ts.module.no-json-parse-stringify-clone",
			"ts.module.no-copying-array-sort-reverse",
			"ts.module.no-try-new-url-parse",
			"ts.module.no-deferred-promise-pattern",
			"ts.module.no-manual-abort-timeout",
			"ts.module.ime-safe-enter-submit",
			"ts.module.no-unbounded-fetch",
			"refs.no-legacy-web-packages",
		] {
			assert!(
				ts_hits.iter().any(|id| id == expected),
				"expected {expected} in {ts_hits:?}"
			);
		}

		let bad_tsx = concat!(
			"export function Modal() {\n",
			"  return (\n",
			"    <div role=\"dialog\" className=\"outline-none text-[13px] animate-spin bg-[#111111]\">\n",
			"      <button onPointerDown={() => {}}>Delete</button>\n",
			"    </div>\n",
			"  );\n",
			"}\n",
		);
		let tsx_hits = check_with_preset("modern-web:all", bad_tsx, "Modal.tsx", Lang::Tsx);
		for expected in [
			"tsx.module.no-role-dialog-jsx",
			"tsx.module.no-outline-none-class",
			"tsx.module.no-px-text-class",
			"tsx.module.no-unguarded-motion-class",
			"tsx.module.no-pointer-only-button",
			"tsx.module.no-hardcoded-dark-bg-class",
		] {
			assert!(
				tsx_hits.iter().any(|id| id == expected),
				"expected {expected} in {tsx_hits:?}"
			);
		}
	}

	#[test]
	fn functional_preset_compiles_with_defaults_and_modern_web_without_collisions() {
		let defaults = resolve_preset_specs(&["functional".to_string()]).unwrap();
		assert!(defaults.iter().any(|f| f.feature.name == "immutability"));
		assert!(defaults.iter().any(|f| f.feature.name == "fcis"));
		assert!(!defaults.iter().any(|f| f.feature.name == "ultra-strict"));

		let all = resolve_preset_specs(&["functional:all".to_string()]).unwrap();
		assert_eq!(
			all.len(),
			builtin_preset("functional").unwrap().features.len()
		);

		let functional_only = RuleSetRequest::new(None, "code+moniker://")
			.with_default_rules(DefaultRulesSelection::Disabled)
			.with_presets(vec!["functional:all".to_string()]);
		let functional_corpus =
			compiled_rule_corpus(&functional_only, [Lang::Ts, Lang::Tsx, Lang::Json]).unwrap();
		let mut seen_ids = std::collections::HashSet::new();
		for entry in &functional_corpus {
			assert!(
				seen_ids.insert((entry.rule.lang.as_str(), entry.effective_id.as_str())),
				"duplicate rule row in functional:all: {:?} {}",
				entry.rule.lang,
				entry.effective_id
			);
		}
		assert!(
			functional_corpus
				.iter()
				.any(|entry| entry.rule.rule_id == "workspace.cycle.fcis-no-module-cycles"),
			"expected workspace.cycle.fcis-no-module-cycles in compiled corpus"
		);

		let baseline = RuleSetRequest::new(None, "code+moniker://")
			.with_default_rules(DefaultRulesSelection::Enabled)
			.with_presets(vec!["modern-web:all".to_string()]);
		let baseline_corpus = compiled_rule_corpus(&baseline, Lang::ALL.iter().copied()).unwrap();
		let baseline_ids: std::collections::HashSet<_> = baseline_corpus
			.iter()
			.map(|entry| entry.effective_id.as_str())
			.collect();
		let functional_ids: std::collections::HashSet<_> = functional_corpus
			.iter()
			.map(|entry| entry.effective_id.as_str())
			.collect();
		let collisions: Vec<_> = baseline_ids
			.intersection(&functional_ids)
			.copied()
			.collect();
		assert!(
			collisions.is_empty(),
			"rule id collisions with default + modern-web:all: {collisions:?}"
		);

		let combined = RuleSetRequest::new(None, "code+moniker://")
			.with_default_rules(DefaultRulesSelection::Enabled)
			.with_presets(vec![
				"modern-web:all".to_string(),
				"functional:all".to_string(),
			]);
		let combined_corpus = compiled_rule_corpus(&combined, Lang::ALL.iter().copied()).unwrap();
		assert!(combined_corpus.len() > baseline_corpus.len());
		let mut combined_ids = std::collections::HashSet::new();
		for entry in &combined_corpus {
			assert!(
				combined_ids.insert((entry.rule.lang.as_str(), entry.effective_id.as_str())),
				"duplicate rule row when merging default + modern-web:all + functional:all: {:?} {}",
				entry.rule.lang,
				entry.effective_id
			);
		}
	}

	#[test]
	fn functional_preset_enforces_structural_rules_and_keeps_clean_fp_green() {
		let clean_ts = concat!(
			"declare var ambientGlobal: number;\n",
			"declare let ambientFlag: boolean;\n",
			"export interface User {\n",
			"  readonly id: string;\n",
			"  readonly tags: readonly string[];\n",
			"  readonly meta: Readonly<Record<string, string>>;\n",
			"  readonly scores: ReadonlyMap<string, number>;\n",
			"  readonly pair: readonly [string, number];\n",
			"  readonly [key: string]: unknown;\n",
			"}\n",
			"export const NOTES = [\"never write x as unknown as string\"] as const;\n",
			"export const withDefault = (this: void, n: number): number => n + 1;\n",
			"export const typedArrow: (x: number) => number = (x) => x + 1;\n",
			"export const clone = (a: User, b: Partial<User>): User => Object.assign(/* copy */ {}, a, b);\n",
			"export const strictRegex = (a: string, b: number): boolean => /==/.test(a) && a === String(b);\n",
			"export const checkTemplate = (a: string, b: number): boolean => `${a}` === String(b);\n",
			"export const pureUtc = (): number => Date.UTC(2026, 0, 1);\n",
			"export const sorted = (xs: readonly number[]): readonly number[] => xs.toSorted();\n",
		);
		let clean_hits = check_with_preset("functional", clean_ts, "src/domain/user.ts", Lang::Ts);
		assert!(
			clean_hits.is_empty(),
			"expected 0 default-enabled violations on clean FP TS, got {clean_hits:?}"
		);

		let clean_tsx = concat!(
			"export interface CardProps {\n",
			"  readonly title: string;\n",
			"  readonly items: readonly string[];\n",
			"}\n",
			"export const Card = ({ title, items }: CardProps): unknown => (\n",
			"  <section><h1>{title}</h1><ul>{items.map((t) => <li key={t}>{t}</li>)}</ul></section>\n",
			");\n",
		);
		let clean_tsx_hits =
			check_with_preset("functional", clean_tsx, "src/ui/Card.tsx", Lang::Tsx);
		assert!(
			clean_tsx_hits.is_empty(),
			"expected 0 default-enabled violations on clean FP TSX, got {clean_tsx_hits:?}"
		);

		let arrow_probe = concat!(
			"let typedLetArrow = (x: number): number => x + 1;\n",
			"const typedConstArrow: (x: number) => number = (x) => x + 1;\n",
			"const untypedArrow = (x: number) => x + 1;\n",
			"export const arr = [typedLetArrow, typedConstArrow, untypedArrow];\n",
		);
		let arrow_request = RuleSetRequest::new(None, "code+moniker://")
			.with_default_rules(DefaultRulesSelection::Disabled)
			.with_presets(vec!["functional:functions".to_string()]);
		let arrow_report = arrow_request
			.check_source(
				arrow_probe,
				Path::new("src/domain/arrows.ts"),
				Lang::Ts,
				false,
			)
			.unwrap();
		let ret_hits: Vec<String> = arrow_report
			.violations
			.into_iter()
			.filter(|v| v.rule_id == "ts.function.explicit-return-type")
			.map(|v| v.moniker)
			.collect();
		assert_eq!(
			ret_hits.len(),
			1,
			"expected only untypedArrow to fail: {ret_hits:?}"
		);
		assert!(
			ret_hits[0].contains("untypedArrow"),
			"unexpected target for explicit-return-type: {ret_hits:?}"
		);

		let bad_ts = concat!(
			"var a = 1;\n",
			"let b = 2;\n",
			"delete ({} as { k?: number }).k;\n",
			"export const eq = (x: unknown, y: unknown): boolean => `${x}` == String(y);\n",
			"export const plus = (s: string): number => +s;\n",
			"export const dbl = (x: unknown): unknown => x as unknown as string;\n",
			"export const ev = (s: string): unknown => globalThis?.eval(s);\n",
			"export const defThis = function (x = this): unknown { return x; };\n",
			"export interface Merged { readonly a: number; }\n",
			"export interface Merged { readonly b: string; }\n",
			"export namespace Ns { export const v = 1; }\n",
			"export class Box {\n",
			"  public set\n",
			"  value(v: number) { return v; }\n",
			"}\n",
			"export function badVoid(): void {}\n",
		);
		let bad_hits = check_with_preset("functional:all", bad_ts, "src/domain/bad.ts", Lang::Ts);
		for expected in [
			"ts.module.no-var",
			"ts.module.no-let",
			"ts.module.no-delete-operator",
			"ts.module.no-loose-equality",
			"ts.module.no-unary-plus-coercion",
			"ts.module.no-double-type-assertion",
			"ts.module.no-global-eval-member",
			"ts.module.no-this",
			"ts.interface.no-interface-merging",
			"ts.namespace.no-namespace",
			"ts.module.no-namespace-syntax",
			"ts.module.no-class",
			"ts.module.no-interface",
			"ts.module.no-void-return-in-pure",
		] {
			assert!(
				bad_hits.iter().any(|id| id == expected),
				"expected {expected} in {bad_hits:?}"
			);
		}
		// Document multiline class setter grammar quirk separately if tree-sitter still misparses it.
		let single_line_setter_hits = check_with_preset(
			"functional:no-oop",
			"export class Box { public set value(v: number) { void v; } }\n",
			"src/domain/setter.ts",
			Lang::Ts,
		);
		assert!(
			single_line_setter_hits
				.iter()
				.any(|id| id == "ts.module.no-setter-accessor"),
			"expected no-setter-accessor on single-line setter in {single_line_setter_hits:?}"
		);

		let good_tsconfig = concat!(
			"{\n",
			"  // JSONC comment and trailing comma\n",
			"  \"compilerOptions\": {\n",
			"    \"strict\": true,\n",
			"    \"noUncheckedIndexedAccess\": true,\n",
			"    \"exactOptionalPropertyTypes\": true,\n",
			"    \"noImplicitReturns\": true,\n",
			"    \"noFallthroughCasesInSwitch\": true,\n",
			"    \"noPropertyAccessFromIndexSignature\": true,\n",
			"    \"noImplicitOverride\": true,\n",
			"    \"useUnknownInCatchVariables\": true,\n",
			"    \"erasableSyntaxOnly\": true,\n",
			"    \"verbatimModuleSyntax\": true,\n",
			"    \"isolatedModules\": true,\n",
			"  },\n",
			"}\n",
		);
		let tsconfig_good_hits = check_with_preset(
			"functional:tsconfig",
			good_tsconfig,
			"tsconfig.json",
			Lang::Json,
		);
		assert!(
			tsconfig_good_hits.is_empty(),
			"expected 0 violations on strict tsconfig.json, got {tsconfig_good_hits:?}"
		);

		let tsconfig_bad_hits = check_with_preset(
			"functional:tsconfig",
			"{\"compilerOptions\":{\"strict\":false}}\n",
			"tsconfig.json",
			Lang::Json,
		);
		assert!(
			tsconfig_bad_hits
				.iter()
				.any(|id| id == "json.key.tsconfig-no-false-strict"),
			"expected tsconfig-no-false-strict in {tsconfig_bad_hits:?}"
		);
		assert!(
			tsconfig_bad_hits
				.iter()
				.any(|id| id == "json.module.tsconfig-require-no-unchecked-indexed-access"),
			"expected tsconfig-require-no-unchecked-indexed-access in {tsconfig_bad_hits:?}"
		);
	}
}
