use serde::Serialize;

use super::{Config, ConfigError, RuleSourceKind, seed_rule_sources, validate};

/// Metadata and embedded TOML source for one optional built-in rule library.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub struct BuiltinPreset {
	pub name: &'static str,
	pub summary: &'static str,
	pub languages: &'static [&'static str],
	#[serde(skip)]
	pub toml: &'static str,
}

const MODERN_WEB_TOML: &str = include_str!("presets/modern-web.toml");

pub const BUILTIN_PRESETS: &[BuiltinPreset] = &[BuiltinPreset {
	name: "modern-web",
	summary: "Modern Web Guidance static guardrails for HTML, CSS, JS/TS/JSX/TSX, and legacy browser packages.",
	languages: &["html", "css", "ts", "tsx", "js", "jsx"],
	toml: MODERN_WEB_TOML,
}];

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

pub(crate) fn load_builtin_preset(name: &str) -> Result<Config, ConfigError> {
	let Some(preset) = builtin_preset(name) else {
		return Err(ConfigError::UnknownPreset {
			name: name.to_string(),
			available: available_preset_names(),
		});
	};
	let source_label = format!("preset:{}", preset.name);
	let mut cfg: Config =
		toml::from_str(preset.toml).map_err(|error| ConfigError::EmbeddedPresetInvalid {
			name: preset.name.to_string(),
			error,
		})?;
	validate(&cfg, &source_label)?;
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

	use super::{BUILTIN_PRESETS, ConfigError, builtin_preset, builtin_presets};

	#[test]
	fn every_builtin_preset_loads_and_compiles_for_all_languages() {
		assert!(!builtin_presets().is_empty());
		for preset in BUILTIN_PRESETS {
			assert_eq!(builtin_preset(preset.name), Some(preset));
			let request = RuleSetRequest::new(None, "code+moniker://")
				.with_default_rules(DefaultRulesSelection::Disabled)
				.with_presets(vec![preset.name.to_string()]);
			let cfg = request
				.load_config()
				.unwrap_or_else(|err| panic!("preset `{}` failed to load: {err}", preset.name));
			assert_eq!(cfg.presets, vec![preset.name.to_string()]);
			let specs =
				compiled_specs_with_config(&cfg, Lang::ALL.iter().copied(), "code+moniker://")
					.unwrap_or_else(|err| {
						panic!("preset `{}` failed to compile: {err}", preset.name)
					});
			assert!(
				!specs.is_empty(),
				"preset `{}` should compile at least one rule",
				preset.name
			);
			let corpus = compiled_rule_corpus(&request, Lang::ALL.iter().copied())
				.expect("preset corpus builds");
			assert!(corpus.iter().all(|entry| {
				entry.origin.kind == RuleOriginKind::EmbeddedPreset
					&& entry.origin.source.as_deref()
						== Some(format!("preset:{}", preset.name).as_str())
			}));
		}
	}

	#[test]
	fn unknown_preset_returns_clear_error_with_available_names() {
		let err = super::load_builtin_preset("does-not-exist").unwrap_err();
		match err {
			ConfigError::UnknownPreset { name, available } => {
				assert_eq!(name, "does-not-exist");
				assert!(available.contains("modern-web"), "{available}");
			}
			other => panic!("unexpected error: {other}"),
		}
	}

	#[test]
	fn project_rules_override_preset_rules_and_deduplicate_preset_names() {
		let dir = tempfile::tempdir().unwrap();
		let config_path = dir.path().join(".code-moniker.toml");
		std::fs::write(
			&config_path,
			r#"
			default_rules = false
			presets = ["modern-web"]

			[[html.element.where]]
			id = "img-has-alt"
			severity = "warn"
			expr = "name =~ ^img(~[0-9]+)?$ => any(attribute, name = 'alt')"
			message = "Project override for img alt."

			[profiles.strict]
			disable = ["no-inline-style"]
			"#,
		)
		.unwrap();
		let request = RuleSetRequest::with_rules(&config_path, "code+moniker://")
			.with_project_root(dir.path())
			.with_presets(vec!["modern-web".to_string()])
			.with_profile(Some("strict".to_string()));
		let cfg = request.load_config().unwrap();
		assert_eq!(cfg.presets, vec!["modern-web".to_string()]);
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
				.any(|entry| entry.rule.rule_id == "html.attribute.no-inline-style"),
			"profile should disable preset rule"
		);
	}

	fn check_modern_web(source: &str, filename: &str, lang: Lang) -> Vec<String> {
		let request = RuleSetRequest::new(None, "code+moniker://")
			.with_default_rules(DefaultRulesSelection::Disabled)
			.with_presets(vec!["modern-web".to_string()]);
		let report = request
			.check_source(source, Path::new(filename), lang, false)
			.unwrap();
		report.violations.into_iter().map(|v| v.rule_id).collect()
	}

	#[test]
	fn modern_web_preset_flags_html_and_css_violations_and_accepts_modern_code() {
		let bad_html = concat!(
			"<!doctype html><html><head>",
			"<meta http-equiv=\"Content-Security-Policy\" content=\"script-src 'self' 'unsafe-eval'\">",
			"<meta name=\"apple-mobile-web-app-capable\" content=\"yes\">",
			"</head><body>",
			"<img src=\"logo.png\"><a href=\"https://example.com\" target=\"_blank\" style=\"color:red\">ext</a>",
			"</body></html>\n",
		);
		let html_hits = check_modern_web(bad_html, "index.html", Lang::Html);
		for expected in [
			"html.element.html-has-lang",
			"html.element.img-has-alt",
			"html.element.no-target-blank-without-noopener",
			"html.attribute.no-unsafe-eval-csp",
			"html.module.no-deprecated-apple-webapp-meta",
			"html.attribute.no-inline-style",
		] {
			assert!(
				html_hits.iter().any(|id| id == expected),
				"expected {expected} in {html_hits:?}"
			);
		}

		let clean_html = concat!(
			"<!doctype html><html lang=\"fr\"><head>",
			"<meta http-equiv=\"Content-Security-Policy\" content=\"script-src 'self'\">",
			"</head><body>",
			"<img src=\"logo.png\" alt=\"\"><a href=\"https://example.com\" target=\"_blank\" rel=\"noopener noreferrer\">ext</a>",
			"</body></html>\n",
		);
		assert!(check_modern_web(clean_html, "index.html", Lang::Html).is_empty());

		let bad_css = concat!(
			"@import url('https://fonts.googleapis.com/css2?family=Inter');\n",
			"body { font-size: 14px !important; scrollbar-width: thin; }\n",
			"button:focus { outline: none; color: color-mix(in srgb, red 50%, blue); }\n",
			"::-webkit-scrollbar { width: 8px; }\n",
		);
		let css_hits = check_modern_web(bad_css, "index.css", Lang::Css);
		for expected in [
			"css.at_rule.no-google-fonts-css-import",
			"css.rule.no-webkit-scrollbar",
			"css.rule.no-important",
			"css.property.no-scrollbar-width-thin",
			"css.property.no-px-font-size",
			"css.property.no-outline-none",
			"css.property.no-color-mix-srgb",
		] {
			assert!(
				css_hits.iter().any(|id| id == expected),
				"expected {expected} in {css_hits:?}"
			);
		}

		let clean_css = concat!(
			"@layer base {\n",
			"  body { font-size: 1rem; scrollbar-width: auto; }\n",
			"  button:focus-visible { outline: 2px solid transparent; color: color-mix(in oklab, red 50%, blue); }\n",
			"}\n",
		);
		assert!(check_modern_web(clean_css, "index.css", Lang::Css).is_empty());
	}

	#[test]
	fn modern_web_preset_flags_js_tsx_and_legacy_packages_and_accepts_modern_code() {
		let bad_ts = concat!(
			"import tippy from 'tippy.js';\n",
			"export function run(el: HTMLElement, iframe: Window) {\n",
			"  eval('1 + 1');\n",
			"  iframe.postMessage({ ok: true }, '*');\n",
			"  document.createEvent('Event');\n",
			"  el.innerHTML = '';\n",
			"  window.confirm('sure?');\n",
			"  el.style.height = `${el.scrollHeight}px`;\n",
			"  return tippy;\n",
			"}\n",
		);
		let ts_hits = check_modern_web(bad_ts, "legacy.ts", Lang::Ts);
		for expected in [
			"ts.module.no-eval-or-new-function",
			"ts.module.no-wildcard-postmessage",
			"ts.module.no-document-create-event",
			"ts.module.no-innerhtml-empty-clear",
			"ts.module.no-window-prompt-or-confirm",
			"ts.module.no-imperative-scrollheight-autosize",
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
			"    <div role=\"dialog\" className=\"outline-none text-[13px] animate-spin\">Hi</div>\n",
			"  );\n",
			"}\n",
		);
		let tsx_hits = check_modern_web(bad_tsx, "Modal.tsx", Lang::Tsx);
		for expected in [
			"tsx.module.no-role-dialog-jsx",
			"tsx.module.no-outline-none-class",
			"tsx.module.no-px-text-class",
			"tsx.module.no-unguarded-motion-class",
		] {
			assert!(
				tsx_hits.iter().any(|id| id == expected),
				"expected {expected} in {tsx_hits:?}"
			);
		}

		let clean_tsx = concat!(
			"export function Modal() {\n",
			"  return (\n",
			"    <dialog className=\"outline-none outline-transparent text-sm animate-spin motion-reduce:animate-none\">Hi</dialog>\n",
			"  );\n",
			"}\n",
		);
		assert!(check_modern_web(clean_tsx, "Modal.tsx", Lang::Tsx).is_empty());
	}
}
