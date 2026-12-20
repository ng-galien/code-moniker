# Map — Desktop Application (`packages/desktop`)

Operational map for agents working under `packages/desktop/`. Product overview lives in `docs/desktop.md`.

## Boundaries

- `src/shared/`: pure TypeScript contracts, French nominal state lexicon (`status.ts`), `.code-moniker.toml` preset patcher (`tomlConfig.ts`), scenario Markdown parser (`scenario.ts`), rule report/overlay aggregator (`ruleReport.ts`), identity/usage/callable helpers. Zero Node or Electron imports.
- `src/main/`: Electron main process, `DaemonSession` (protocol guard + recycle-once + ownership), `FleetWatcher`, bulk `graph.snapshot` / fallback capture, `rules.presets` / `rules.check` runner, Shiki mineral highlighter, CLI wrapper (`agent`, `rules init`, `check --scenario`), catalog loader.
- `src/preload/`: minimal typed `contextBridge` exposing `window.codeMoniker`.
- `src/renderer/`: React 19 UI (`styles.css` mineral/slate palette, inline SVG sprite `icons.tsx`, custom listbox `CustomSelect`, zero raw `<select>`), embedding `@code-moniker/city-map/viewport` and `@xyflow/react`.

## Build and Verification

```sh
npm --prefix packages/desktop run typecheck
npm --prefix packages/desktop run build
npm --prefix packages/desktop test
npm --prefix packages/desktop run smoke
```

- Set `CODE_MONIKER_DESKTOP_WORKSPACE=<path>` to launch directly into a local workspace without native folder dialogs.
- Smoke test (`test/smoke-electron.mjs`) runs Electron offscreen with stubbed IPC so live machine daemons are never disturbed.
- Never hardcode local absolute paths, workshop identifiers, or raw `<select>` elements.
