export type IconName =
	| "fleet"
	| "city"
	| "rules"
	| "symbols"
	| "impact"
	| "folder"
	| "refresh"
	| "reconnect"
	| "stop"
	| "search"
	| "check"
	| "error"
	| "warn"
	| "info"
	| "chevron-down"
	| "chevron-right"
	| "close"
	| "play"
	| "code"
	| "graph"
	| "settings"
	| "layers"
	| "compass"
	| "filter"
	| "book"
	| "terminal"
	| "save"
	| "plus"
	| "minus"
	| "target"
	| "cycle"
	| "shield"
	| "help"
	| "arrow-left"
	| "arrow-right"
	| "arrow-up"
	| "arrow-down"
	| "copy"
	| "wrap"
	| "panel-right"
	| "collapse-all"
	| "locate"
	| "file";

export function IconSprite() {
	return (
		<svg className="svg-sprite" aria-hidden="true" focusable="false">
			<defs>
				<symbol id="cm-ico-fleet" viewBox="0 0 16 16">
					<rect x="2" y="2.5" width="12" height="3.5" rx="1" />
					<rect x="2" y="7" width="12" height="3.5" rx="1" />
					<rect x="2" y="11.5" width="7" height="2.5" rx="0.8" />
					<circle cx="12.5" cy="12.75" r="1" />
				</symbol>
				<symbol id="cm-ico-city" viewBox="0 0 16 16">
					<path d="M2 13.5V6l3-1.5V13.5M6 13.5V3l4 1.5V13.5M11 13.5V7l3-1v7.5M1 13.5h14" />
				</symbol>
				<symbol id="cm-ico-rules" viewBox="0 0 16 16">
					<path d="M8 1.8l5 2v4.3c0 3-2.1 5.1-5 6.1-2.9-1-5-3.1-5-6.1V3.8l5-2z" />
					<path d="M5.7 8.1l1.6 1.6 3.1-3.3" />
				</symbol>
				<symbol id="cm-ico-symbols" viewBox="0 0 16 16">
					<circle cx="4" cy="4" r="1.7" />
					<circle cx="12" cy="4" r="1.7" />
					<circle cx="8" cy="12" r="1.7" />
					<path d="M5.5 4.9L7.1 10.4M10.5 4.9L8.9 10.4M5.7 4h4.6" />
				</symbol>
				<symbol id="cm-ico-impact" viewBox="0 0 16 16">
					<circle cx="4" cy="4" r="1.7" />
					<circle cx="4" cy="12" r="1.7" />
					<circle cx="12" cy="12" r="1.7" />
					<path d="M4 5.7v4.6M5.7 12h4.6M5.5 4.8l4.8 5.5" />
				</symbol>
				<symbol id="cm-ico-folder" viewBox="0 0 16 16">
					<path d="M2 4a1 1 0 011-1h3.2l1.4 1.5H13a1 1 0 011 1V12a1 1 0 01-1 1H3a1 1 0 01-1-1V4z" />
				</symbol>
				<symbol id="cm-ico-refresh" viewBox="0 0 16 16">
					<path d="M13 8a5 5 0 11-1.3-3.4M13 2.5V5h-2.5" />
				</symbol>
				<symbol id="cm-ico-reconnect" viewBox="0 0 16 16">
					<path d="M6.2 9.8l3.6-3.6M4.8 11.2L3.5 12.5a1.8 1.8 0 01-2.5-2.5l1.3-1.3M11.2 4.8l1.3-1.3a1.8 1.8 0 012.5 2.5l-1.3 1.3" />
					<path d="M2.5 2.5l2 2M11.5 11.5l2 2" />
				</symbol>
				<symbol id="cm-ico-stop" viewBox="0 0 16 16">
					<rect x="3.5" y="3.5" width="9" height="9" rx="1.2" />
				</symbol>
				<symbol id="cm-ico-search" viewBox="0 0 16 16">
					<circle cx="7" cy="7" r="4.2" />
					<path d="M10.2 10.2l3.3 3.3" />
				</symbol>
				<symbol id="cm-ico-check" viewBox="0 0 16 16">
					<circle cx="8" cy="8" r="5.8" />
					<path d="M5.4 8.1l1.8 1.8 3.5-3.6" />
				</symbol>
				<symbol id="cm-ico-error" viewBox="0 0 16 16">
					<circle cx="8" cy="8" r="5.8" />
					<path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" />
				</symbol>
				<symbol id="cm-ico-warn" viewBox="0 0 16 16">
					<path d="M8 2.4L14 13H2L8 2.4z" />
					<path d="M8 6.4v3.1M8 11.2h.01" />
				</symbol>
				<symbol id="cm-ico-info" viewBox="0 0 16 16">
					<circle cx="8" cy="8" r="5.8" />
					<path d="M8 7.2v3.6M8 5h.01" />
				</symbol>
				<symbol id="cm-ico-chevron-down" viewBox="0 0 16 16">
					<path d="M4 6.2l4 4 4-4" />
				</symbol>
				<symbol id="cm-ico-chevron-right" viewBox="0 0 16 16">
					<path d="M6.2 4l4 4-4 4" />
				</symbol>
				<symbol id="cm-ico-close" viewBox="0 0 16 16">
					<path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" />
				</symbol>
				<symbol id="cm-ico-play" viewBox="0 0 16 16">
					<path d="M4.5 3l8 5-8 5V3z" />
				</symbol>
				<symbol id="cm-ico-code" viewBox="0 0 16 16">
					<path d="M5.5 4.5L2.2 8l3.3 3.5M10.5 4.5L13.8 8l-3.3 3.5M9 3l-2 10" />
				</symbol>
				<symbol id="cm-ico-graph" viewBox="0 0 16 16">
					<rect x="1.8" y="6" width="3.5" height="4" rx="0.6" />
					<rect x="10.7" y="2.2" width="3.5" height="4" rx="0.6" />
					<rect x="10.7" y="9.8" width="3.5" height="4" rx="0.6" />
					<path d="M5.3 7.5L10.7 4.2M5.3 8.5l5.4 3.3" />
				</symbol>
				<symbol id="cm-ico-settings" viewBox="0 0 16 16">
					<circle cx="8" cy="8" r="2.3" />
					<path d="M8 2v1.6M8 12.4V14M2 8h1.6M12.4 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1" />
				</symbol>
				<symbol id="cm-ico-layers" viewBox="0 0 16 16">
					<path d="M8 2.2l6 3.1-6 3.1-6-3.1 6-3.1zM2 8.2l6 3.1 6-3.1M2 11.1l6 3.1 6-3.1" />
				</symbol>
				<symbol id="cm-ico-compass" viewBox="0 0 16 16">
					<circle cx="8" cy="8" r="5.8" />
					<path d="M10.4 5.6L9.1 9.1 5.6 10.4 6.9 6.9l3.5-1.3z" />
				</symbol>
				<symbol id="cm-ico-filter" viewBox="0 0 16 16">
					<path d="M2.2 3.5h11.6L9.4 8.2v4.3l-2.8-1.4V8.2L2.2 3.5z" />
				</symbol>
				<symbol id="cm-ico-book" viewBox="0 0 16 16">
					<path d="M3 2.5h8.5a1.5 1.5 0 011.5 1.5v9.5H4.5A1.5 1.5 0 013 12V2.5zM3 11.5h10" />
				</symbol>
				<symbol id="cm-ico-terminal" viewBox="0 0 16 16">
					<rect x="2" y="2.8" width="12" height="10.4" rx="1.2" />
					<path d="M4.8 6.2L7 8l-2.2 1.8M8.2 10h3" />
				</symbol>
				<symbol id="cm-ico-save" viewBox="0 0 16 16">
					<path d="M3 2.5h8l2 2v9H3v-11zM5.2 2.5v3.2h4.6V2.5M5.2 13.5v-4h5.6v4" />
				</symbol>
				<symbol id="cm-ico-plus" viewBox="0 0 16 16">
					<path d="M8 3.2v9.6M3.2 8h9.6" />
				</symbol>
				<symbol id="cm-ico-minus" viewBox="0 0 16 16">
					<path d="M3.2 8h9.6" />
				</symbol>
				<symbol id="cm-ico-target" viewBox="0 0 16 16">
					<circle cx="8" cy="8" r="5" />
					<circle cx="8" cy="8" r="1.5" />
					<path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2" />
				</symbol>
				<symbol id="cm-ico-cycle" viewBox="0 0 16 16">
					<path d="M12.4 5.5A5 5 0 003.4 6M3.6 10.5A5 5 0 0012.6 10M3 3.4V6h2.6M13 12.6V10h-2.6" />
				</symbol>
				<symbol id="cm-ico-shield" viewBox="0 0 16 16">
					<path d="M8 1.8l5 2v4.3c0 3-2.1 5.1-5 6.1-2.9-1-5-3.1-5-6.1V3.8l5-2z" />
				</symbol>
				<symbol id="cm-ico-help" viewBox="0 0 16 16">
					<circle cx="8" cy="8" r="5.8" />
					<path d="M6.4 6.2a1.6 1.6 0 112.9 1c-.6.6-1.3.9-1.3 1.8M8 11.4h.01" />
				</symbol>
				<symbol id="cm-ico-arrow-left" viewBox="0 0 16 16">
					<path d="M12.5 8H3.8M7.3 4.5L3.8 8l3.5 3.5" />
				</symbol>
				<symbol id="cm-ico-arrow-right" viewBox="0 0 16 16">
					<path d="M3.5 8h8.7M8.7 4.5L12.2 8l-3.5 3.5" />
				</symbol>
				<symbol id="cm-ico-arrow-up" viewBox="0 0 16 16">
					<path d="M8 12.5V3.8M4.5 7.3L8 3.8l3.5 3.5" />
				</symbol>
				<symbol id="cm-ico-arrow-down" viewBox="0 0 16 16">
					<path d="M8 3.5v8.7M4.5 8.7L8 12.2l3.5-3.5" />
				</symbol>
				<symbol id="cm-ico-copy" viewBox="0 0 16 16">
					<rect x="5.5" y="5.5" width="7.5" height="8" rx="1" />
					<path d="M10.5 5.5V3.5a1 1 0 00-1-1h-6a1 1 0 00-1 1v7a1 1 0 001 1h2" />
				</symbol>
				<symbol id="cm-ico-wrap" viewBox="0 0 16 16">
					<path d="M2.5 4h11M2.5 8h8.5a2 2 0 110 4H8.5M10 10.5L8.2 12l1.8 1.5M2.5 12h3.5" />
				</symbol>
				<symbol id="cm-ico-panel-right" viewBox="0 0 16 16">
					<rect x="2" y="2.5" width="12" height="11" rx="1.2" />
					<path d="M10 2.5v11" />
				</symbol>
				<symbol id="cm-ico-collapse-all" viewBox="0 0 16 16">
					<path d="M4.5 5.8L8 2.5l3.5 3.3M4.5 10.2L8 13.5l3.5-3.3M2.5 8h11" />
				</symbol>
				<symbol id="cm-ico-locate" viewBox="0 0 16 16">
					<circle cx="8" cy="8" r="3" />
					<path d="M8 1.5v2.2M8 12.3v2.2M1.5 8h2.2M12.3 8h2.2" />
				</symbol>
				<symbol id="cm-ico-file" viewBox="0 0 16 16">
					<path d="M3.5 2h6l3 3v9h-9V2zM9.5 2v3h3" />
				</symbol>
			</defs>
		</svg>
	);
}

export function Icon({ name, size = 16, className = "" }: { name: IconName; size?: number; className?: string }) {
	const renderedSize = Math.max(16, size);
	return (
		<svg
			width={renderedSize}
			height={renderedSize}
			className={className ? `cm-ico ${className}` : "cm-ico"}
			aria-hidden="true"
			focusable="false"
		>
			<use href={`#cm-ico-${name}`} />
		</svg>
	);
}
