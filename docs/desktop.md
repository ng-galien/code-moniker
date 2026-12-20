# Application de bureau Code Moniker

`@code-moniker/desktop` (`packages/desktop`) remplace l'extension VS Code non publiée par une application Electron autonome reliée directement au démon résident Code Moniker via `@code-moniker/client`.

## Fonctions principales

- **Flotte des index** : découverte temps réel de tous les démons actifs inscrits dans `$TMPDIR/code-moniker-daemons/*.json` (ou `CODE_MONIKER_REGISTRY_DIR`), bascule instantanée, lancement sur dossier local, arrêt et configuration du binaire `code-moniker`.
- **Carte urbaine 3D et Plan 2D** : intégration temps réel de `@code-moniker/city-map/viewport` avec superposition des erreurs, avertissements et cycles issus de `rules.check`, recherche, inventaire des isolats et ouverture directe des symboles ou du graphe 2D.
- **Règles, presets et bac à sable DSL** : lecture de `rules.presets` (`modern-web`, `functional`), activation/désactivation des commutateurs individuels avec prévisualisation du diff `.code-moniker.toml`, exécution de `rules.check --report`, témoins `workspace.path` / `workspace.cycle` et bac à sable inline sur extrait isolé ou dépôt actif.
- **Symboles, graphe relationnel 2D et code** : arbre hiérarchique des monikers (`identity_children`, limite 80), recherche et répartition par sorte/langage, graphe ego directionnel `@xyflow/react` (`symbol_graph`, limite 40), code coloré Shiki, usages groupés, règles applicables et inspecteur AST (`syntax.tree`).
- **Impact Git, agents et scénarios `.cm.md`** : calcul du rayon d'impact via `diffImpactGit`, état et installation des intégrations CLI (`claude`, `codex`, `gemini`) et catalogue exécutable des scénarios d'apprentissage (`crates/cli/assets/learn/*.cm.md` et `samples/catalog/*.cm.md`).

## Sécurité et protocole

- `BrowserWindow` s'exécute avec `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` et une CSP stricte.
- La poignée de main avec le démon applique la garde de protocole directionnelle : un démon plus ancien est recyclé une fois, un démon plus récent est laissé actif avec un diagnostic explicite.
- Les requêtes ajoutées (`graph.snapshot`, `rules.presets`) sont vérifiées via `client.supportsQuery(...)` avec repli automatique pour les démons antérieurs.

## Commandes de développement

```sh
npm --prefix packages/desktop run typecheck
npm --prefix packages/desktop run build
npm --prefix packages/desktop test
npm --prefix packages/desktop run smoke
npm --prefix packages/desktop start
```

Variable d'environnement utile pour les vérifications automatisées :

- `CODE_MONIKER_DESKTOP_WORKSPACE=<chemin>` : ouvre directement un dépôt local au démarrage.
- `CODE_MONIKER_BINARY=<chemin>` : force le binaire `code-moniker` utilisé par le processus principal.
- `CODE_MONIKER_REGISTRY_DIR=<chemin>` : redirige le répertoire de découverte des démons.
