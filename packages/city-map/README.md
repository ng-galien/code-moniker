# Code Moniker City Map

Node/TypeScript package for automatic software communities and a Three.js preview.
It consumes the existing `@code-moniker/client`. No Project View is required.

## Run

From this directory, after the sibling client has been built:

```sh
npm install
npm test
npm run analyze -- --root ../.. --max-symbols 150000 --output ../../work/research/city-map-repository.json
npm run dev
```

The preview URL is printed by Vite. Its default port is 5183; it selects another
port when occupied. `CITY_MAP_DATA` selects another captured analysis JSON file.
Source changes and changes to that JSON trigger reloads. The capture is explicit;
the preview does not subscribe to daemon changes or automatically refresh the index.

`--path` is an optional test scope, not an architectural configuration. Omitting
it captures the whole indexed project, subject to a 20,000-symbol safety budget.
`--max-symbols` changes that budget. Exceeding a budget fails without publishing a
partial result. `--binary` selects a local Code Moniker executable for a newly
owned daemon. Existing daemons are reused through `NodeDaemonRuntime` and never
stopped by this package. Daemons launched by this package stop after capture.

```sh
npm run analyze -- --input ../../work/research/city-map-client.json --threshold 0.4 --resolution 0.8 --output ../../work/research/city-map-comparison.json
```

## Public entry points

- `@code-moniker/city-map`: `buildTopology(graph, lens?, resolution?)`,
  `projectComponents(graph)`, `analyze(graph)` and `layoutCity(analysis, algorithm)`.
- `@code-moniker/city-map/node`: `captureIndex(client)` for an existing connection,
  or `captureProject(root)` using the existing client's daemon lifecycle.
- `@code-moniker/city-map/three`: `createCityScene(analysis, algorithm, layout?)`.
  Returns the group, instanced building mesh, picking identities, and `dispose()`.

The package is private pending wider validation. `npm run build` produces ESM and
declarations. `npm run build:preview` produces browser assets in `preview-dist`;
serving that build requires supplying `/data.json` separately.

## Analysis contract

The input contains all selected symbols, including non-navigable symbols, and
direct resolved incoming references. Capture pages both inventories and usages,
checks the generation on every response, excludes indirect alias expansions, and
records outside-scope references and ambiguous source identities. It uses the
resolved query target, never a guessed name match. All selected symbols remain
in the result, even if no edge is observed.

The default preview projects **files** and groups them by the deepest observed
Cargo/npm manifest. Unknown ownership remains a visible unassigned district.
Files without inter-file edges stay in their package, not in a detached island.
The optional communities mode derives districts from the weighted graph.
Neither mode requires a Project View. The original semantic component projection
remains available through the API:

1. **Containment.** Members fold into the outermost indexed semantic owner in
   the same source root and file. URI ancestor boundaries determine containment;
   a unique indexed module is the fallback. Ambiguous owners stay separate.
   Every raw ID remains in `members` and in the `owner` lookup.
2. **Projection.** References aggregate by source owner, target owner and kind.
   Direction and occurrence weights are conserved, including internal references.
   Containment never creates a dependency. Raw evidence remains in the capture.
3. **Communities.** Connected components provide a connectivity baseline;
   deterministic multilevel Louvain creates districts on an undirected weighted
   projection. The three resolution settings change granularity, not ownership.
4. **Cycles.** Directed strongly connected components are computed independently.
   These cycles concern the aggregate graph: aggregation can introduce cycles
   absent at raw-symbol level. They are not evidence of recursive execution.

The four relation lenses retain all components: all relations; calls, method
calls and instantiations; type usage and inheritance; reads and writes. Unknown
relation kinds remain visible in **Ensemble**, not guessed into another family.
Disconnected components and components disconnected only by the current filter
are separate inventories. Neither is a dead-code diagnosis.

The independent `analyze(graph)` API retains five experimental baselines on the
raw graph. Repeated occurrences add weight; self-references remain as evidence
but do not affect community detection:

1. Connected components: connectivity baseline, not architectural communities.
2. Closed-neighborhood Jaccard followed by single linkage on existing edges.
3. Deterministic asynchronous weighted label propagation.
4. Single-level modularity local moves.
5. Graphology Louvain, with random traversal disabled and disconnected groups split.

The local-move implementation is not full Louvain. Strongly connected components
are computed separately on the directed graph. Modularity shown for comparison
uses resolution 1, even when the optimizer is tested at another resolution.

Jaccard currently uses JavaScript sets as a correctness baseline. This package
does not expose or benchmark Rust Roaring operations. Roaring stays in the
existing Rust index; a future bulk analysis query should reuse that owner and the
existing client. No new binding or transport has been added.

## Geographic projection

The community graph drives a deterministic D3 force simulation. Within each
community, relationships attract their endpoints; normalized internal degree
adds central attraction. This is a degree-based heuristic, not betweenness or
an assertion about semantic importance. Cross-community connections orient
gateway attraction using the first district layout. Final district repacking can
change that orientation; it is not a constrained boundary-port solution.

Parcel width is `1.4 + min(6, 1.1 * sqrt(log2(1 + symbol count)))`; depth is
`width * (0.65 + min(0.4, 0.06 * log2(1 + unique neighbors)))`.
A deterministic clearance pass prevents parcel overlap. District spacing
uses their actual occupied radius, with another non-overlap pass. Ground shapes
are convex parcel hulls, not circular plates. In communities mode unconnected components occupy a
separate inventory area without invented roads or community membership. They
are hidden from the default scene framing, but remain searchable and are
revealed when selected in the inventory.

Inter-community arteries attach near a pair of actually related symbols. The
displayed endpoints are representative witnesses, not all boundary symbols.
Local streets use a maximum-weight spanning forest of observed relations: cycles
remain in the graph, but are not all drawn. A bounded A* search avoids occupied
parcel cells; conservative line-of-sight simplification removes staircase paths.
Previously routed cells have a lower cost, encouraging shared corridors without
inventing additional connections. Tiny enclosed free-cell pockets are excluded
as access points. Unroutable paths
are counted, not replaced with lines through buildings. Crossings do not create
new graph connections. There is no claim that these static dependencies represent
execution traffic, or that all geometric access points are application entry points.

Three.js uses instanced bodies, podiums, roofs and compound footprints. Observed
symbol kinds select conservative role families: test-only evidence gives a blue
civic courtyard, mixed code keeps its building with a blue test annex; interface/
trait contracts use a portico; tables/views use a hall. Documentation has its own
palette and unknown roles remain neutral. Names alone never establish a test,
exported API, or business role. Presence of tests does not imply passing tests.
Decorative details are not additional metrics. Height is
`1.4 + 1.5 * log2(1 + incoming reference occurrences)`, excluding internal
references. All aggregate arteries and spanning-forest streets are attempted;
failed routes are counted explicitly. Artery arrows retain both directions.
Selection draws directed links to at most 80 neighbors (displayed/total counts
are explicit), while every neighbor remains available in the paginated inspector.
Hover displays the component, kind, source file, member count and connections.
Search includes raw members; selection provides the complete member inventory.

The map defaults to pan; rotation is an explicit mode. Menus fold away and the
selection card is compact until details/annotations are requested. Connections
use an eight-CSS-pixel picking corridor, endpoint labels and visible direction
arrows. Superposed traces are kept distinct; selecting an artery still describes
an aggregate, not a single dependency. Buildings remain selectable at endpoints.
On request, circulation follows the displayed curves in observed directions.
Its constant speed and fixed marker count are illustrative, not runtime traffic.
Animation stops on deselection, changed selection, explicit stop or card closure.

The geographic IR is version 3 and contains no Three.js dependency. The adapter
only renders it. Analysis and routing run in a worker in the preview; old captures
are projected from their raw graph rather than reusing saved obsolete layouts.

The same ordered input is reproducible. Layout continuity across code revisions,
optimal road routing, globally optimized shared corridors, semantic zoom and calibrated
distances are not implemented. A high modularity score alone does not establish useful
architecture. Isolated nodes are isolated in the observed selected resolved
graph; they are not established dead code.

## Current scale and next measurements

Capture uses one paginated incoming-usage request per symbol. This is sufficient
for the first scoped experiments but is not a bulk export API. A complete large
workspace needs performance measurement and probably an existing-client query
extension exposing a generation-bound graph projection.

The current preview supports relation-family filters, community resolution controls,
district exploration, directed cycles, component/member search, explicit isolate
inventory, selection links, plan view and a scope/omission dialog. Its default
development input is `work/research/city-map-repository.json`, a stored capture
of the entire indexed repository, not a live subscription. Without that local
file, the old client sample is an explicitly labelled fallback. Neither capture
is shipped as package data.
Next measurements should quantify sensitivity to code edits, compare semantic
ownership across languages, and evaluate real navigation tasks. Neither
modularity nor polished geometry establishes recovered architecture.

Algorithm references: [Graphology Louvain](https://graphology.github.io/standard-library/communities-louvain.html),
[D3 force simulation](https://d3js.org/d3-force/simulation),
[Three.js screen-space line width](https://threejs.org/docs/pages/LineMaterial.html).

The editable Maket atlas, **City Map — Atlas des représentations 3D**, documents
the roles, mixed cases, dimensional formulas, examples and remaining proposals.
The current preview is a first implementation of that vocabulary, not every
variant in the atlas.
