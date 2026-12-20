# City Map — quinze sites, huit familles géographiques

Étude de conception · 29 septembre 2026. Statut : comparaison documentée et propositions, pas quinze générateurs implémentés ni un benchmark d’urbanisme.

## Résultat

Il faut comparer **vallée ramifiée, confluence et baie à plusieurs anses** sur le même graphe. Ces trois familles imposent des contraintes différentes et permettent de vérifier si le terrain aide réellement à comprendre le logiciel. Une lagune est un quatrième candidat intéressant, mais plus risqué : elle peut faire passer des ensembles très couplés pour des îles autonomes.

Le paysage côtier de la preview reste un prototype décoratif : aujourd’hui le graphe est placé, puis le terrain l’entoure. Une côte plus jolie ne résout pas cette inversion. La prochaine étape géographique devra réserver des zones constructibles, des passages et des emprises **avant** de placer les fichiers et de tracer les voies. Aucun scénario de cette étude n’est déclaré définitif.

Le contrat nominal demandé est indépendant du scénario : **dépôt → packages/crates réellement déclarés → fichiers → symboles et monikers**. Les communautés calculées complètent cette lecture, elles ne remplacent pas les noms des packages par ceux des symboles les plus volumineux. Il ne s’agit pas de recentrer artificiellement la scène sur Rust ou d’effacer le client Node.

## Méthode et limites

Les observations ci-dessous proviennent de notices patrimoniales primaires, principalement du Centre du patrimoine mondial de l’UNESCO. Elles portent sur les contraintes et la morphologie décrites, pas sur un relevé cadastral ou une analyse de modèle numérique de terrain. La sélection couvre Europe, Afrique, Asie et Amériques ; elle n’est pas un échantillon statistique des villes du monde.

Les colonnes « observation » sont des faits sourcés. Les colonnes « transposition » et les algorithmes proposés sont **nos hypothèses de conception**. Aucune source d’urbanisme ne démontre qu’une rivière signifie un flux d’appels ou qu’un bâtiment dominant représente une API. La culture, les usages, l’histoire et les plans d’aménagement façonnent aussi les villes : tout expliquer par le relief serait faux.

## 1. Quinze références comparées

| Site et source primaire | Observation géographique et urbaine | Transposition à tester dans City Map | Risque à surveiller |
|---|---|---|---|
| **Hallstatt, Autriche** — [dossier UNESCO](https://whc.unesco.org/document/154323) | Implantation sur une bande étroite entre le versant du Salzberg et le lac ; une avancée artificielle provient de matériaux miniers. | Quartiers répartis sur une rive, avec poches plus larges pour les ensembles volumineux et voies longitudinales. | Une simple succession de packages impose un ordre que le graphe ne possède peut-être pas. Ne pas fabriquer un anneau complet. |
| **Guanajuato, Mexique** — [UNESCO](https://whc.unesco.org/en/list/482/) | Une vallée étroite et sinueuse guide une implantation qui diffère des plans coloniaux en damier ; rues, places et constructions s’adaptent au relief. | Vallée principale et branches latérales ; petites places aux échanges observés, ensembles remplissant des poches de terrain. | Un graphe dense avec beaucoup de relations transversales ferait multiplier les tunnels ou les détours. |
| **Berne, Suisse** — [UNESCO](https://whc.unesco.org/en/list/267/) | Une colline entourée par l’Aar accueille une organisation urbaine cohérente ; larges rues de marché et parcelles étroites et profondes. | Méandre, axe interne lisible, franchissements entre rives choisis selon les relations à rendre visibles. | Le coude du fleuve ne doit pas créer artificiellement un point de passage unique ou une hiérarchie centrale. |
| **Lyon, France** — [UNESCO](https://whc.unesco.org/en/list/872/) | Confluence Rhône–Saône, reliefs et presqu’île ; différentes phases urbaines restent lisibles dans des secteurs distincts. | Trois ensembles de zones constructibles et des connexions entre rives ; bonne référence pour comparer des interfaces de plusieurs packages. | Ne pas assimiler automatiquement trois rives à présentation, domaine et infrastructure. Leur existence ne prouve aucune couche logicielle. |
| **Québec, Canada** — [UNESCO](https://whc.unesco.org/en/list/300/) | Haute-Ville au sommet du Cap Diamant et Basse-Ville autour du port et de Place Royale, avec ouvrages défensifs. | Deux niveaux de terrain reliés par des passages explicites ; façades plus horizontales sur le front bas. | La hauteur du sol peut être confondue avec la hauteur métrique des bâtiments. Forte occlusion possible. |
| **Hoi An, Vietnam** — [UNESCO](https://whc.unesco.org/en/list/948/) | Port près de l’embouchure du Thu Bon ; rues parallèles et perpendiculaires à la rivière, maisons tournées vers la rue et accessibles par l’arrière côté eau. | Front d’échanges et réseau interne distincts ; plusieurs points de liaison sur la bordure d’un package, plutôt qu’un seul symbole dominant. | Un quai n’est pas la preuve d’un point d’entrée public ; une circulation dessinée n’est pas du trafic mesuré. |
| **Luang Prabang, Laos** — [UNESCO](https://whc.unesco.org/en/list/479/) | Presqu’île entre Mékong et Nam Khan, entourée de montagnes ; tissu de villages conservé et superposé à des aménagements ultérieurs. | Confluence plus diffuse, îlots et espaces verts entre ensembles, réserves d’extension hors des voies principales. | Ne pas convertir la succession historique ou les centralités religieuses en métriques de code. |
| **Lamu, Kenya** — [UNESCO](https://whc.unesco.org/en/list/1055/) | Ville insulaire, façade maritime relativement unifiée, rues étroites et sinueuses, groupes d’habitations ; le parcellaire relève aussi de traditions sociales. | Cour intérieure, îlots compacts à porosité contrôlée, front maritime lisible et chemins locaux secondaires. | Copier le labyrinthe nuirait à la sélection et au suivi des liens. L’irrégularité n’est pas une qualité en soi. |
| **Essaouira, Maroc** — [UNESCO](https://whc.unesco.org/en/list/753/) | Port fortifié planifié, marqué par des principes militaires européens adaptés à un contexte nord-africain ; relation avec l’archipel voisin. | Contre-exemple utile : combiner axes réguliers et côte irrégulière. Une ville crédible n’exige pas que toutes les rues serpentent. | Un rempart peut être lu comme une frontière de sécurité ou d’encapsulation inexistante. |
| **Valparaíso, Chili** — [UNESCO](https://whc.unesco.org/en/list/959/) | Baie, étroite plaine côtière et collines entaillées de ravins forment un amphithéâtre ; réseau adapté aux pentes et équipements de liaison verticale. | Anses et terrasses, voie côtière principale, branches vers des zones en retrait ; mix de petites emprises et grands ensembles. | Éviter de remettre tous les packages en cercle. Les terrasses doivent offrir des surfaces réellement utilisables. |
| **Rio de Janeiro, Brésil** — [UNESCO](https://whc.unesco.org/en/list/1100/) | Reliefs abrupts, mer, baie et espaces végétalisés ; urbanisation dense dans les bandes disponibles entre montagnes et eau. | Plusieurs bassins urbains séparés par des reliefs, reliés par des passages réservés ; bon modèle d’agglomération plutôt que d’une ville unique. | Les montagnes peuvent cacher des liens ou transformer une séparation graphique en séparation architecturale supposée. |
| **Venise, Italie** — [UNESCO](https://whc.unesco.org/en/list/394/) | Système urbain construit sur des îlots de lagune, progressivement consolidés ; canaux structurant les espaces et les circulations. | Archipel de zones constructibles, passages explicites et espaces non constructibles réellement pris en compte. | « Île » ne doit pas signifier « module indépendant » sans mesure ; toutes les connexions ne doivent pas être réduites à quelques ponts décoratifs. |
| **Amsterdam, Pays-Bas** — [UNESCO](https://whc.unesco.org/en/list/1349/) | Extension planifiée par assèchement et réseau de canaux en arcs concentriques, avec axes radiaux et alignements bâtis. | Parcelles allongées, bandes constructibles et quelques traversées ; bon test d’un remplissage régulier dans une enveloppe non rectangulaire. | Les anneaux pourraient suggérer des couches de dépendance qui n’existent pas. Il faut pouvoir rejeter ce scénario. |
| **Matera, Italie** — [UNESCO](https://whc.unesco.org/en/list/670/) | Plateau calcaire, ravins et cavités ; constructions étroitement intégrées au relief et quartiers différenciés. | Emprises composées, retraits, cours et terrasses plutôt qu’un cube par élément. | Les volumes encastrés et les niveaux superposés sont beaux mais peuvent rendre les métriques incomparables et les éléments impossibles à cliquer. |
| **Mont-Saint-Michel, France** — [UNESCO](https://whc.unesco.org/en/list/80/) | Îlot rocheux, grèves soumises aux marées, implantation contrainte et liaison actuelle par une passerelle après rétablissement du caractère maritime. | Scénario spécialisé : enclave et accès limité, uniquement si les échanges observés justifient une telle mise en scène. | Le monument central induit immédiatement une importance exceptionnelle. Mauvais modèle par défaut et fausse preuve de goulet d’étranglement. |

## 2. Huit scénarios de projection

Les affinités ci-dessous sont des hypothèses à tester, pas des scores mesurés.

| Scénario | Terrain qui organise réellement l’implantation | Réseau à construire | Quand l’essayer | Quand le rejeter |
|---|---|---|---|---|
| **Vallée ramifiée** | Bande centrale et poches latérales de capacités variables ; pentes non constructibles. | Axe principal puis liaisons latérales attestées ; boucles conservées dans les données. | Graphe allongé ou plusieurs groupes reliés par une ossature claire. | Nombre excessif de traversées entre vallées ; trop de détour pour les liens forts. |
| **Rive lacustre** | Ruban asymétrique, renflements et retraits, eau interdite aux parcelles. | Voies de rive et quelques accès en profondeur. | Petit ou moyen ensemble avec voisinages localisés. | Graphe quasi complet ; étirement qui écrase tous les détails. |
| **Méandre / confluence** | Rives et presqu’île ; zones de croissance propres à chaque rive. | Franchissements localisés et identifiés, capacité d’agréger plusieurs relations sans les confondre. | Plusieurs ensembles nominalement distincts avec échanges identifiables. | Nombre ou poids de traversées rendant la rivière purement gênante. |
| **Estuaire / port** | Une ouverture large, front d’échanges et tissu interne en retrait. | Plusieurs accès de bordure ; voies internes séparées des liaisons vers les autres packages. | Exploration des points de liaison d’un package. | Confusion entre dépendances observées, exports et trafic d’exécution. |
| **Baie à plusieurs anses** | Plusieurs poches constructibles, relief en arrière, terrasses modestes. | Artère côtière discontinue si aucun lien ne la justifie ; liaisons transversales selon le graphe. | Agglomération hétérogène, tailles de packages très différentes. | Retour à des disques posés en rond ; axe côtier inventant une connexion globale. |
| **Lagune / canaux** | Îlots ou bandes séparés par de l’eau ; réserves constructibles explicites. | Franchissements choisis sous contraintes ; inspection de chaque agrégation. | Comparaison de zones relativement peu couplées. | Autonomie suggérée malgré couplage dense ; multiplication des ponts illisibles. |
| **Ravin / terrasses** | Banquettes constructibles et falaises ; altitude indépendante des mesures du bâtiment. | Traversées et rampes, lisibles aussi en plan. | Gros contraste d’emprise et besoin de niveaux de zoom. | Bâtiments cachés, confusion hauteur/altitude, routes impossibles à suivre. |
| **Rocher / passage étroit** | Enclave compacte et col ou passage réservé. | Accès rares seulement si la structure des échanges le permet. | Cas particulier d’interface étroite réellement observée. | Un « ambassadeur » unique fabriqué ou mise en scène arbitraire du « cœur ». |

## 3. Ce qu’il faut calculer, concrètement

### 3.1 Ne pas modifier le graphe pour satisfaire le paysage

La capture complète est l’inventaire de référence. Les IDs, symboles, fichiers, packages et références restent conservés. Les relations non résolues, externes ou absentes de l’index ne deviennent pas des routes déduites de la proximité. Un ensemble sans connexion observée garde son appartenance nominale au package ; il n’est ni supprimé, ni présenté comme du code mort.

Les poids d’occurrences, la diversité des voisins et le nombre de symboles sont trois mesures différentes. Le rôle métier n’est aucune de ces trois mesures. Les fichiers générés et les fixtures restent visibles, avec une qualification factuelle. Une vue filtrée doit annoncer les éléments et les références exclus.

### 3.2 Une chaîne de placement contrainte

1. **Inventaire nominal.** Lire les manifestes et le moniker des éléments. Créer les zones de packages, puis les unités fichiers. Une communauté calculée peut être superposée ou comparée, sans renommer le package.
2. **Terrain candidat.** Produire une hauteur `h(x,z)`, un masque d’eau, une pente, des zones constructibles et une réserve de croissance. Le terrain a une graine et une version stables. Le bruit fractal ne sert qu’au détail local : il ne décide pas de la structure du graphe.
3. **Affectation des zones.** Associer packages et surfaces disponibles sous contrainte de capacité. Minimiser distance pondérée des relations et déplacement par rapport à la carte précédente. Un seul package peut occuper plusieurs îlots reliés et explicitement identifiés, sans être scindé en faux packages.
4. **Points d’échange.** Mesurer séparément relations internes et interpackages. Placer plusieurs points de liaison sur les bordures tournées vers leurs interlocuteurs. Une déclaration `public` atteste une visibilité, pas à elle seule un export de package. Le terme « ambassade » est une métaphore à réserver à une interface effectivement établie ; sinon afficher « point de liaison observé ».
5. **Îlots et parcelles.** Réserver d’abord les corridors et espaces d’accès. Remplir les zones restantes par subdivisions contraintes, rectangles orientés, unions en L/U ou cours. Employer une variation reproductible fondée sur l’identité, avec gabarits bornés par la parcelle et densité maximale. Les cours, retraits et vides servent à rendre les éléments sélectionnables.
6. **Routage.** Calculer les chemins sur une grille adaptative ou un maillage navigable. Coût : longueur, pente, détour, franchissement et encombrement ; eau interdite hors passages autorisés. Regrouper les segments compatibles sans confondre les relations qu’ils transportent. Un passage partagé garde une liste de preuves.
7. **Rendu.** Appliquer matériaux et petits détails après les contraintes géométriques. Dessiner le nom sur un repère attaché à la dalle, conserver les identités de sélection entre tous les volumes d’un fichier. La légende et les survols expliquent dimensions et conventions.

Il faut une réponse explicite à l’infaisabilité : augmenter une réserve de terrain, changer l’affectation ou déclarer que le scénario ne convient pas. Ne jamais supprimer une référence, passer à travers un bâtiment ou ajouter une liaison inventée pour sauver l’image.

### 3.3 Objectif d’optimisation proposé

Comparer plusieurs objectifs plutôt qu’un « score de beauté » unique :

- longueur pondérée des routes et rapport détour/distance directe ;
- nombre de passages difficiles, routes non trouvées et chevauchements de parcelles ;
- ambiguïté des croisements et segments partagés ;
- surface nécessaire, densité et part d’éléments masqués en perspective ;
- déplacement des identités conservées entre deux captures ;
- temps de calcul et coût de navigation sur machine réelle.

Contraintes dures : inventaire conservé, extrémités attestées, aucune parcelle dans l’eau ou sur une pente interdite, aucune collision de bâtiments, aucune connexion implicite créée par un croisement. La modularité n’est qu’un diagnostic d’une partition ; elle ne valide ni les noms ni l’architecture retrouvée.

### 3.4 Stabilité : trois problèmes différents

**Reproductibilité.** Mêmes données, paramètres, version et graine donnent le même résultat. Trier les entrées avant tout parcours, départager les égalités par identité et supprimer l’aléatoire global non semé.

**Continuité entre révisions.** Réutiliser les ancres des packages et les parcelles des fichiers inchangés ; réserver de la place ; déplacer localement avant de recalculer tout le paysage. Apparier les communautés par recouvrement de membres si ce mode est utilisé, mais ne pas prétendre qu’un hash de communauté reste stable après une scission.

**Identité des commentaires.** Attacher une note à la cible nominale ou au moniker, jamais à l’index d’instance Three.js, au numéro du quartier ou à une coordonnée. Si un fichier change de chemin, signaler la cible à réconcilier plutôt que déplacer silencieusement son commentaire sur un autre fichier.

La preview actuelle est reproductible à entrée identique ; elle ne garantit pas encore cette continuité entre révisions. C’est une limite à traiter avant une véritable vue « ville en travaux ».

## 4. Emprises, hauteur et formes

La largeur doit participer à la lecture du volume ; tout traduire en tours produit une silhouette trompeuse. Proposition : budget de parcelle fondé sur le nombre de symboles ou une mesure de taille explicitement choisie, hauteur fondée sur une autre mesure. Les échelles compressées doivent être affichées : aucune dimension en pixels n’est une proportion brute implicite.

La preview emploie une largeur liée au nombre de symboles, un rapport largeur/profondeur lié au nombre de voisins et une hauteur logarithmique liée aux occurrences entrantes. Ce sont des conventions, pas une importance métier. Les formes décoratives varient selon l’identité ; le gabarit réservé, et non la surface exacte de la cour ou de chaque aile, porte la mesure. Deux fichiers de même mesure peuvent donc avoir des silhouettes différentes sans changer leur classement.

Les six familles de volumes incluent corps simple, socle avec partie haute, aile décalée et emprises concaves. À poursuivre : subdivision de parcelles et orientation cohérente aux voies, texture des façades des formes concaves, espaces publics et sols moins uniformes. Une variation pseudo-aléatoire non contrainte ne doit pas disperser au hasard les fichiers reliés.

## 5. Interaction cartographique et annotations

La carte doit rester la surface principale. Recherche et filtres sont accessibles directement ; l’explorateur et les fiches apparaissent sur demande. Chaque dalle garde son nom nominal, ancré spatialement. Le nom d’un symbole dominant n’est pas un nom de quartier intelligible.

Toute voie affichée doit expliquer ses extrémités, son sens, ses types, ses occurrences et son niveau d’agrégation. Au survol d’un corridor partagé ou d’un croisement, montrer plusieurs tracés plutôt que d’attribuer tout le segment à un seul lien. Le clic ouvre la liste complète ; les liens sélectionnés restent distincts des voies d’ossature.

Les commentaires sont conservés par le propriétaire existant **Code Moniker notes**, via `@code-moniker/client`, dans `.code-moniker/notes.toml`. La preview ne crée ni base parallèle, ni Plan TRUST, ni message automatique à un agent. Le lecteur humain peut consulter les notes ; un agent peut les reprendre via la surface notes existante. Le corps conserve le périmètre, la date de capture et le filtre de l’observation.

## 6. Ville en travaux : vision conservée, pas implémentée

L’index décrit l’état observé ; le diff fournit des changements constatés. Le client expose déjà `DiffImpactClient.compare`, avec changements de symboles et de références. Un mode futur pourra distinguer :

- bâtiment ajouté, modifié ou supprimé, avec états avant/après ;
- liaison ajoutée ou supprimée, sans confondre suppression et filtre ;
- voisinage potentiellement affecté, présenté comme propagation calculée et non comme fait du diff ;
- animations d’exploration de dépendances, sans les présenter comme des véhicules mesurant l’exécution réelle.

Ce mode dépend d’identités et d’un placement continu entre révisions. Il ne justifie pas de lancer maintenant une simulation de trafic ni de reconstruire la ville aléatoirement à chaque changement.

## 7. Protocole pour choisir la suite

Comparer vallée, confluence et baie sur **la même capture et les mêmes regroupements nominaux**, avec une vue neutre en plan comme témoin. Ne pas comparer trois belles images reposant sur trois graphes différents.

Tâches : retrouver un package nommé ; comprendre pourquoi un fichier y appartient ; distinguer un fichier généré volumineux d’une interface ; suivre une relation interpackage ; identifier plusieurs relations sous une route partagée ; retrouver et annoter un élément sans relation ; revenir sur le même élément après une petite évolution.

Mesurer réussite, temps, erreurs d’interprétation, visibilité des cibles et déplacements entre versions. Ajouter des cas adverses : chaîne longue, cycle, graphe biparti dense, énorme fichier généré, beaucoup de fichiers sans relations résolues et plusieurs packages homonymes. Les seuils d’acceptation doivent être fixés avant de comparer les scénarios ; aucun chiffre de performance utilisateur n’a été inventé ici.

Ordre recommandé :

1. Verrouiller l’inventaire et les identités ; exposer les limites de couverture.
2. Achever inspection, noms, commentaires et sélection avant davantage de décor.
3. Séparer explicitement terrain, zones constructibles et placement dans l’IR.
4. Prototyper les trois familles contrastées, à effort comparable.
5. Choisir sur les tâches et les contraintes, pas sur la seule ressemblance à une photo aérienne.

## Sources procédurales à prolonger

La littérature sur la génération urbaine propose de séparer réseau viaire, îlots, parcelles et bâtiments. Pour City Map, l’entrée doit rester le graphe réel et ses contraintes : un générateur de décor de jeu ne remplace pas l’analyse logicielle. Les pistes d’implémentation de cette étude sont des propositions à évaluer ; les quinze références ci-dessus n’en constituent pas une validation expérimentale.
