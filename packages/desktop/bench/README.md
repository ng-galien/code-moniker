# Banc Continuous Test Bench (`@code-moniker/desktop`)

Adaptateur HTTP/SSE `same-origin` permettant de vérifier le vrai renderer buildé (`dist/renderer/`) relié au vrai `DesktopBackend` Node et au vrai démon `code-moniker`, sans fixture ni mock métier.

## Prérequis

- `npm run build` exécuté dans `packages/desktop` (produit `dist/renderer/`).
- Binaire `code-moniker` disponible (checkout `target/release/code-moniker`, `PATH` ou `~/.cargo/bin/code-moniker`).
- Continuous Test Bench (CTB) installé et disponible.

## Démarrage manuel

```bash
node bench/server.mjs --port 4476 --workspace ../..
```

Variables d'environnement reconnues : `PORT` (ou `APP_PORT`), `HOST` (défaut `127.0.0.1`), `CODE_MONIKER_DESKTOP_WORKSPACE` (défaut `process.cwd()`).

Routes exposées :

- `GET /health` : état d'initialisation (`200 { ok: true, workspace, ready: true }` une fois le backend initialisé, `503` avant).
- `GET /` et fichiers statiques de `dist/renderer/` (`index.html`, `app.js`, `app.css`, `app.js.map`).
- `GET /__bench/bridge.js` : adaptateur client `window.codeMoniker` injecté uniquement par le serveur de banc (respecte la CSP `script-src 'self'` et `connect-src 'self'`).
- `POST /api/ipc/:channel` : relais JSON vers les canaux IPC définis dans `src/shared/protocol.ts` (`openWorkspaceDialog` renvoie `null` sans boîte native).
- `GET /api/events` : flux SSE pour `stateUpdate` et `cityCapture`.

## Vérification via CTB

```bash
ctb config check packages/desktop
ctb display-check --project code-moniker-desktop
```

## Note sur les règles d'icônes

Les règles CTB `icon-weight`, `filled-icon`, `disclosure-chevron` et `unlabelled-create` s'appuient actuellement sur la lecture de `<path d="...">` inline dans chaque `<svg>`. L'interface `@code-moniker/desktop` utilise un sprite SVG (`<use href="#cm-ico-..." />`), elles ne sont donc pas activées ici afin d'éviter un faux vert.
