import {
  createCityViewport,
  type CityBuildingSelection,
  type CityConnectionSelection,
  type CityDistrictSummary,
  type CityViewportSnapshot,
} from "../src/viewport.js";
import type { Lens } from "../src/index.js";
import "./style.css";

const el = (id: string) => document.getElementById(id)!;
const number = (n: number) => n.toLocaleString("fr-FR");
const short = (s: string) =>
  s.replace(/\(.*$/, "").replace(/^__cb_/, "callback ");
const text = (tag: string, value: string, className = "") => {
  const e = document.createElement(tag);
  e.textContent = value;
  e.className = className;
  return e;
};
const pressed = (selector: string, attribute: string, value: string) =>
  document
    .querySelectorAll<HTMLButtonElement>(selector)
    .forEach((b) =>
      b.setAttribute(
        "aria-pressed",
        String(b.getAttribute(attribute) === value),
      ),
    );

async function main() {
  const response = await fetch("/data.json");
  if (!response.ok) throw new Error((await response.json()).error);
  const capture = await response.json();
  const graph = capture.graph;
  if (!graph?.nodes || !graph?.edges)
    throw new Error("La capture ne contient pas de graphe exploitable.");
  const provenance = capture.provenance ?? {};
  const packages = new Map<string, { id: string; name: string; manifest: string }>(
    (graph.packages ?? []).map(
      (p: { id: string; name: string; manifest: string }) => [p.id, p],
    ),
  );
  if (capture.pending || !packages.size) {
    (el("grouping") as HTMLSelectElement).value = "communities";
  }

  let lens: Lens = "all";
  let activeTab = "districts";
  let detailTab = "relations";
  let districtFocus: string | undefined;
  let listLimit = 30;
  let currentBuilding: CityBuildingSelection | null = null;
  let currentConnection: CityConnectionSelection | null = null;
  let currentDistrict: CityDistrictSummary | null = null;
  let annotationTarget: { moniker: string; title: string } | undefined;
  let annotationRequest = 0;
  const drafts = new Map<string, { title: string; body: string }>();

  const container = el("viewport");
  document
    .querySelector("header")!
    .append(document.querySelector(".search-wrap")!);
  const panel = document.querySelector("aside")!;
  panel.hidden = true;
  const expandPanel = (expanded: boolean) => {
    panel.classList.toggle("expanded", expanded);
    el("panel-expand").setAttribute("aria-expanded", String(expanded));
    el("panel-expand").textContent = expanded
      ? "Réduire la fiche"
      : "Détails & annotations";
  };
  const showPanel = (expanded = false) => {
    expandPanel(expanded);
    panel.hidden = false;
  };
  const layers = el("map-layers");
  const setLayers = (open: boolean) => {
    layers.hidden = !open;
    el("layers-toggle").setAttribute("aria-expanded", String(open));
  };
  el("layers-toggle").onclick = () => setLayers(layers.hidden);

  function stats(target: string, rows: Array<[string, number | string]>) {
    el(target).replaceChildren(
      ...rows.map(([label, value]) => {
        const row = text("div", "", "stat");
        row.append(
          text("strong", typeof value === "number" ? number(value) : value),
          text("small", label),
        );
        return row;
      }),
    );
  }
  function row(
    title: string,
    subtitle: string,
    count: number | string,
    action: () => void,
    index?: number,
  ) {
    const button = document.createElement("button");
    button.className = "inventory-row";
    if (index !== undefined)
      button.append(
        text("span", String(index + 1).padStart(2, "0"), "row-number"),
      );
    const copy = text("span", "", "row-copy");
    copy.append(text("strong", title), text("small", subtitle));
    button.append(copy, text("span", String(count), "row-weight"));
    button.onclick = action;
    return button;
  }
  function more(target: HTMLElement, total: number, refresh: () => void) {
    if (total > listLimit) {
      const b = text(
        "button",
        `Afficher la suite (${total - listLimit})`,
        "more-button",
      );
      b.onclick = () => {
        listLimit += 30;
        refresh();
      };
      target.append(b);
    }
  }

  const noteTitle = el("annotation-title") as HTMLInputElement;
  const noteBody = el("annotation-body") as HTMLTextAreaElement;
  function annotation(key?: unknown, title = "") {
    if (annotationTarget)
      drafts.set(annotationTarget.moniker, {
        title: noteTitle.value,
        body: noteBody.value,
      });
    annotationTarget = key
      ? {
          moniker: `code+moniker://workspace/navigation/${encodeURIComponent("city-map:" + JSON.stringify(key))}`,
          title,
        }
      : undefined;
    el("annotation-target").textContent =
      title || "Sélectionner un fichier, une dalle ou un lien pour commenter.";
    el("annotation-form").hidden = !annotationTarget;
    const draft = annotationTarget && drafts.get(annotationTarget.moniker);
    noteTitle.value = draft?.title ?? "";
    noteBody.value = draft?.body ?? "";
    el("annotation-list").replaceChildren();
    el("annotation-status").textContent =
      "Conservées dans les notes Code Moniker du dépôt.";
    annotationRequest++;
  }
  async function loadNotes(all = false) {
    const request = ++annotationRequest;
    const moniker = annotationTarget?.moniker;
    el("annotation-status").textContent = "Lecture des notes du dépôt…";
    try {
      const res = await fetch("/api/notes");
      const result = await res.json();
      if (!res.ok) throw new Error(result.error);
      if (request !== annotationRequest) return;
      const notes = result.rows.filter(
        (n: { moniker: string }) => all || n.moniker === moniker,
      );
      el("annotation-list").replaceChildren(
        ...notes.map(
          (n: { title: string; body: string; moniker: string; id: string }) => {
            const item = text("article", "", "annotation-item");
            item.append(
              text("strong", n.title),
              text("p", n.body),
              text(
                "small",
                `${n.id} · ${decodeURIComponent(n.moniker.split("/navigation/")[1] ?? n.moniker)}`,
              ),
            );
            return item;
          },
        ),
      );
      el("annotation-status").textContent =
        `${notes.length} annotation(s) · ${result.storage}`;
    } catch (error) {
      if (request === annotationRequest)
        el("annotation-status").textContent =
          `Lecture impossible : ${String(error)}`;
    }
  }
  el("annotation-all").onclick = () => void loadNotes(true);
  el("annotation-form").onsubmit = async (e) => {
    e.preventDefault();
    if (!annotationTarget) return;
    const target = annotationTarget;
    const submit = el("annotation-form").querySelector("button")!;
    submit.disabled = true;
    el("annotation-status").textContent =
      "Enregistrement dans les notes Code Moniker…";
    try {
      const res = await fetch("/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          moniker: target.moniker,
          title: noteTitle.value,
          body: `${noteBody.value}\n\nCible City Map : ${target.title}\nCapture : ${provenance.capturedAt ?? "inconnue"} · filtre : ${lens}`,
        }),
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error);
      drafts.delete(target.moniker);
      if (annotationTarget?.moniker === target.moniker) {
        noteTitle.value = "";
        noteBody.value = "";
        await loadNotes();
      }
    } catch (error) {
      el("annotation-status").textContent = `Non enregistré : ${String(error)}`;
    } finally {
      submit.disabled = false;
    }
  };

  function updateCirculationUi(state: CityViewportSnapshot) {
    el("circulation-controls").hidden = !currentBuilding && !currentConnection;
    const button = el("circulation-toggle") as HTMLButtonElement;
    button.disabled = !state.circulation.available;
    button.setAttribute("aria-pressed", String(state.circulation.active));
    button.textContent = state.circulation.active
      ? "Arrêter la circulation"
      : "Animer les liens";
    el("circulation-status").textContent = state.circulation.active
      ? `${state.circulation.shown} tracés animés${state.circulation.omitted ? ` · ${state.circulation.omitted} hors budget` : ""} · illustration, sans télémétrie.`
      : state.circulation.available
        ? `${state.circulation.available} tracés dirigés · animation illustrative.`
        : "Aucun tracé avec une direction attestée pour cette sélection.";
  }

  function renderInventory() {
    const state = viewport.getState();
    const target = el("inventory");
    target.replaceChildren();
    if (activeTab === "districts") {
      const districts = viewport.getDistricts();
      const focused = districts.find((d) => d.id === districtFocus);
      if (focused) {
        el("inventory-note").textContent =
          `${focused.name} · ${focused.members.length} fichiers`;
        target.append(
          row("← Tous les quartiers", "Retour à la liste", "", () => {
            districtFocus = undefined;
            renderInventory();
            viewport.resetView();
          }),
        );
        for (const id of focused.members.slice(0, listLimit)) {
          const u = viewport.getComponent(id);
          if (!u) continue;
          target.append(
            row(short(u.label), u.kind ?? "fichier", u.members.length, () =>
              viewport.selectBuilding(id, true),
            ),
          );
        }
        more(target, focused.members.length, renderInventory);
      } else {
        el("inventory-note").textContent =
          state.options.grouping === "packages"
            ? "Noms des manifestes Cargo/npm. Tous leurs fichiers sont conservés."
            : "Communautés calculées sur le graphe des relations observées.";
        const maxCount = Math.max(1, districts[0]?.members.length ?? 1);
        districts.forEach((d) => {
          const b = row(
            d.name,
            `${d.members.length} fichiers · ${d.directory ?? "composition calculée"}`,
            "↗",
            () => {
              districtFocus = d.id;
              viewport.selectDistrict(d.id, true);
              showPanel();
              renderInventory();
            },
          );
          const bar = text("i", "", "row-bar");
          bar.style.width = `${(100 * d.members.length) / maxCount}%`;
          b.querySelector(".row-copy")!.append(bar);
          target.append(b);
        });
      }
    } else if (activeTab === "isolates") {
      const inv = viewport.getIsolateInventory();
      const ids = [...inv.disconnected, ...inv.filteredOnly];
      const filteredSet = new Set(inv.filteredOnly.map((u) => u.id));
      el("inventory-note").textContent =
        `${inv.disconnected.length} sans connexion intercomposant · ${inv.filteredOnly.length} déconnectés par ce filtre.`;
      for (const u of ids.slice(0, listLimit)) {
        target.append(
          row(
            short(u.label),
            filteredSet.has(u.id)
              ? "Connexions exclues par le filtre"
              : `${u.internalReferences} références internes`,
            u.members.length,
            () => viewport.selectBuilding(u.id, true),
          ),
        );
      }
      more(target, ids.length, renderInventory);
      if (!ids.length)
        target.append(
          text("p", "Tous les composants ont une connexion observée.", "empty"),
        );
    } else {
      const cycles = viewport.getCycles();
      el("inventory-note").textContent =
        "Groupes mutuellement atteignables dans le graphe agrégé.";
      cycles.forEach((cycle, i) =>
        target.append(
          row(
            cycle
              .slice(0, 2)
              .map((id) => short(viewport.getComponent(id)?.label ?? id))
              .join(" ↔ "),
            `${cycle.length} composants mutuellement atteignables`,
            "↗",
            () => viewport.selectCycle(cycle),
            i,
          ),
        ),
      );
      if (!cycles.length)
        target.append(
          text("p", "Aucun cycle intercomposant dans ce filtre.", "empty"),
        );
    }
  }

  function renderSelection() {
    el("connection-choices").replaceChildren();
    if (currentConnection) {
      const routes = currentConnection.routes;
      el("selected").textContent =
        routes.length === 1
          ? `${routes[0]!.sourceLabel} ${routes[0]!.kind === "selection" ? "→" : "—"} ${routes[0]!.targetLabel}`
          : `${routes.length} tracés superposés`;
      el("selected-kind").textContent =
        routes.length === 1 && routes[0]!.kind === "artery"
          ? "ARTÈRE AGRÉGÉE"
          : "RELATIONS OBSERVÉES";
      el("selected-file").textContent =
        "Source et cible repérées sur la carte.";
      const edges = routes.flatMap((r) => r.edges);
      stats("selection-stats", [
        ["tracés", routes.length],
        ["relations", edges.length],
        ["occurrences", currentConnection.totalOccurrences],
      ]);
      el("selection-note").textContent =
        "Une artère agrège les relations entre deux quartiers. Une superposition ne crée pas de dépendance.";
      el("focus").hidden = false;
      el("focus").textContent = "Voir les extrémités";
      document.querySelector<HTMLElement>(
        "[aria-label='Détail du composant']",
      )!.hidden = true;
      const target = el("relations");
      target.replaceChildren(
        ...edges
          .slice(0, listLimit)
          .map((e) =>
            row(
              `${viewport.getComponent(e.source)?.file ?? e.source} → ${viewport.getComponent(e.target)?.file ?? e.target}`,
              e.kind,
              e.weight,
              () => viewport.selectBuilding(e.source, true),
            ),
          ),
      );
      more(target, edges.length, renderSelection);
      return;
    }
    if (!currentBuilding) return;
    const b = currentBuilding;
    el("focus").hidden = false;
    el("focus").textContent = "Centrer le bâtiment";
    document.querySelector<HTMLElement>(
      "[aria-label='Détail du composant']",
    )!.hidden = false;
    el("selected").textContent = short(b.component.label);
    el("selected-kind").textContent =
      `${b.component.generated ? "Généré · " : ""}${b.package?.name ?? "Sans manifeste"}`;
    el("selected-file").textContent =
      b.component.file ?? "Source non renseignée";
    stats("selection-stats", [
      ["membres", b.members.length],
      ["voisins", b.relations.length],
      ["entrantes", b.inbound],
      ["sortantes", b.outbound],
      ["hors package", b.externalNeighbors],
      ["publics", b.publicSymbols],
    ]);
    el("selection-note").textContent = b.disconnected
      ? `Pas de connexion intercomposant dans cette capture (${b.component.internalReferences} références internes).`
      : b.filteredOnly
        ? "Aucune connexion dans ce filtre. Revenir à Ensemble pour les afficher."
        : `Bleu : sortant → · ardoise : entrant ←. ${b.component.internalReferences} références internes.`;
    const target = el("relations");
    target.replaceChildren();
    if (detailTab === "members") {
      for (const n of b.members.slice(0, listLimit)) {
        target.append(
          row(n.label, n.kind ?? "symbole", "", () => {
            el("selection-note").textContent =
              `${n.label} · ${n.kind ?? "symbole"} · ${n.uri ?? n.file ?? ""}`;
          }),
        );
      }
      more(target, b.members.length, renderSelection);
    } else {
      for (const r of b.relations.slice(0, listLimit)) {
        target.append(
          row(
            r.label,
            `${r.incoming ? `← ${r.incoming}  ` : ""}${r.outgoing ? `→ ${r.outgoing}` : ""} · ${r.kinds.join(", ")}`,
            r.incoming + r.outgoing,
            () => viewport.selectBuilding(r.id),
          ),
        );
      }
      if (!b.relations.length)
        target.append(text("p", "Aucune relation dans ce filtre.", "empty"));
      more(target, b.relations.length, renderSelection);
    }
  }

  const viewport = createCityViewport(container, {
    capture,
    grouping: (el("grouping") as HTMLSelectElement).value as
      | "packages"
      | "communities",
    lens,
    resolution: Number((el("resolution") as HTMLSelectElement).value),
    showRoutes: (el("routes") as HTMLInputElement).checked,
    showEnvironment: (el("environment") as HTMLInputElement).checked,
    workerFactory: () =>
      new Worker(new URL("./topology.worker.ts", import.meta.url), {
        type: "module",
      }),
    onStateChange(state) {
      el("loading").hidden = state.status !== "computing";
      if (state.status === "error") {
        el("error").hidden = false;
        el("error").textContent = state.error ?? "Erreur de calcul.";
      } else {
        el("error").hidden = true;
      }
      const named = state.options.grouping === "packages";
      (el("resolution") as HTMLSelectElement).disabled = named;
      el("resolution-label").hidden = named;
      el("mode-pan").setAttribute(
        "aria-pressed",
        String(state.options.gestureMode === "pan"),
      );
      el("mode-rotate").setAttribute(
        "aria-pressed",
        String(state.options.gestureMode === "rotate"),
      );
      el("plan").setAttribute(
        "aria-pressed",
        String(state.options.viewMode === "plan"),
      );
      el("navigation-help").textContent =
        `${state.options.gestureMode === "pan" ? "Glisser pour déplacer" : "Glisser pour tourner"} · molette : zoom`;
      stats("metrics", [
        ["fichiers", state.stats.files],
        ["quartiers", state.stats.districts],
        ["sans lien", state.stats.disconnected + state.stats.filteredOnly],
        ["cycles", state.stats.cycles],
      ]);
      el("map-summary").textContent =
        `${number(state.stats.symbols)} symboles → ${state.stats.files} fichiers · ${number(state.stats.retainedReferences)} références`;
      el("evidence").textContent =
        `${number(state.stats.symbols)} symboles · ${state.stats.foldedSymbols} regroupés · ${number(state.stats.totalReferences - state.stats.retainedReferences)} hors filtre`;
      el("render-status").textContent =
        `${state.stats.roadsShown}/${state.stats.roadsTotal} artères · ${state.stats.streetsShown} voies · ${state.stats.unrouted} échecs`;
      updateCirculationUi(state);
      if (state.status === "ready" && !currentBuilding && !currentConnection) {
        renderInventory();
      }
    },
    onSelectBuilding(sel) {
      currentBuilding = sel;
      currentConnection = null;
      if (!sel) {
        if (!currentDistrict) {
          el("overview").hidden = false;
          el("selection").hidden = true;
          el("clear").hidden = true;
          el("inspector-label").textContent = "EXPLORER";
          annotation();
        }
        return;
      }
      currentDistrict = null;
      listLimit = 30;
      showPanel();
      annotation(
        ["file", sel.component.root ?? provenance.root, sel.component.file ?? sel.id],
        sel.component.file ?? sel.component.label,
      );
      panel.scrollTop = 0;
      el("overview").hidden = true;
      el("selection").hidden = false;
      el("clear").hidden = false;
      el("inspector-label").textContent = "COMPOSANT";
      renderSelection();
    },
    onSelectConnection(sel) {
      currentConnection = sel;
      if (!sel) return;
      currentBuilding = null;
      currentDistrict = null;
      listLimit = 30;
      showPanel();
      annotation(
        [
          "relations",
          provenance.root,
          sel.routes.map((r) => [r.kind, r.source, r.target]),
        ],
        sel.routes.map((r) => `${r.sourceLabel} → ${r.targetLabel}`).join(" ; "),
      );
      el("overview").hidden = true;
      el("selection").hidden = false;
      el("clear").hidden = false;
      el("inspector-label").textContent = "VOIES ET LIENS";
      renderSelection();
    },
    onSelectDistrict(dist) {
      currentDistrict = dist;
      if (!dist) return;
      districtFocus = dist.id;
      showPanel();
      annotation(["package", provenance.root, dist.id], dist.name);
      el("overview").hidden = false;
      el("selection").hidden = true;
      el("clear").hidden = false;
      el("inspector-label").textContent = "QUARTIER";
      renderInventory();
    },
  });

  el("explorer").onclick = () => {
    viewport.clearSelection();
    panel.hidden = false;
    expandPanel(true);
    renderInventory();
  };
  el("panel-expand").onclick = () =>
    expandPanel(!panel.classList.contains("expanded"));
  el("panel-close").onclick = () => {
    viewport.setCirculation(false);
    panel.hidden = true;
  };
  el("mode-pan").onclick = () => viewport.setOptions({ gestureMode: "pan" });
  el("mode-rotate").onclick = () =>
    viewport.setOptions({ gestureMode: "rotate" });
  el("zoom-in").onclick = () => viewport.zoomBy(1.3);
  el("zoom-out").onclick = () => viewport.zoomBy(1 / 1.3);
  el("reset").onclick = () => {
    districtFocus = undefined;
    viewport.resetView();
  };
  el("plan").onclick = () => {
    const mode =
      viewport.getState().options.viewMode === "plan" ? "3d" : "plan";
    viewport.setOptions({ viewMode: mode });
  };
  el("routes").onchange = () =>
    viewport.setOptions({
      showRoutes: (el("routes") as HTMLInputElement).checked,
    });
  el("environment").onchange = () =>
    viewport.setOptions({
      showEnvironment: (el("environment") as HTMLInputElement).checked,
    });
  el("clear").onclick = () => viewport.clearSelection();
  el("focus").onclick = () => {
    if (currentConnection) {
      const ids = [
        ...new Set(
          currentConnection.routes.flatMap((r) =>
            r.edges.flatMap((e) => [e.source, e.target]),
          ),
        ),
      ];
      viewport.focusIds(ids);
    } else if (currentBuilding) {
      viewport.focusIds([currentBuilding.id]);
    }
  };
  el("circulation-toggle").onclick = () =>
    viewport.setCirculation(!viewport.getState().circulation.active);

  document.querySelectorAll<HTMLButtonElement>("[data-lens]").forEach((b) => {
    b.onclick = () => {
      lens = b.dataset.lens as Lens;
      pressed("[data-lens]", "data-lens", lens);
      viewport.setOptions({ lens });
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((b) => {
    b.onclick = () => {
      activeTab = b.dataset.tab!;
      listLimit = 30;
      districtFocus = undefined;
      pressed("[data-tab]", "data-tab", activeTab);
      renderInventory();
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-detail]").forEach((b) => {
    b.onclick = () => {
      detailTab = b.dataset.detail!;
      listLimit = 30;
      pressed("[data-detail]", "data-detail", detailTab);
      renderSelection();
    };
  });
  el("resolution").onchange = () =>
    viewport.setOptions({
      resolution: Number((el("resolution") as HTMLSelectElement).value),
    });
  el("grouping").onchange = () =>
    viewport.setOptions({
      grouping: (el("grouping") as HTMLSelectElement).value as
        | "packages"
        | "communities",
    });

  const search = el("search") as HTMLInputElement;
  search.oninput = () => {
    const q = search.value.trim();
    const target = el("search-results");
    target.replaceChildren();
    if (!q) {
      target.hidden = true;
      return;
    }
    const results = viewport.search(q, 30);
    target.hidden = false;
    target.append(text("p", `${results.length} résultat(s)`, "note"));
    for (const item of results) {
      const b = text("button", "", "search-result");
      b.append(
        text("strong", item.label),
        text(
          "small",
          item.isMemberMatch
            ? `Membre : ${item.matchLabel}`
            : (item.file ?? ""),
        ),
      );
      b.onclick = () => {
        viewport.selectBuilding(item.id, true);
        target.hidden = true;
        search.value = "";
      };
      target.append(b);
    }
  };
  search.addEventListener("keydown", (e) => {
    if (e.key === "Enter")
      (
        el("search-results").querySelector("button") as HTMLButtonElement | null
      )?.click();
  });

  const coverage = el("coverage") as HTMLDialogElement;
  el("coverage-button").onclick = el("explain").onclick = () =>
    coverage.open ? coverage.close() : coverage.show();
  el("close-coverage").onclick = () => coverage.close();
  const dl = document.createElement("dl");
  for (const [k, v] of [
    ["Périmètre", provenance.path?.join(", ") || "Dépôt indexé"],
    [
      "Capture",
      provenance.capturedAt
        ? new Date(provenance.capturedAt).toLocaleString("fr-FR")
        : "Inconnue",
    ],
    ["Génération", String(provenance.generation ?? "inconnue")],
    [
      "Références",
      String(provenance.resolvedReferences ?? graph.edges.length),
    ],
    ["Indirectes exclues", String(provenance.indirectReferencesExcluded ?? "—")],
    ["Hors périmètre", String(provenance.outsideScope ?? "—")],
    ["Sources ambiguës", String(provenance.unmappedSources ?? "—")],
  ]) {
    dl.append(text("dt", k!), text("dd", v!));
  }
  el("coverage-content").append(dl);
  el("scope").textContent = provenance.path?.length
    ? `Périmètre : ${provenance.path.join(", ")}`
    : `Dépôt indexé · ${packages.size} manifestes`;

  document.addEventListener("pointerdown", (e) => {
    if (!(e.target as HTMLElement).closest(".search-wrap"))
      el("search-results").hidden = true;
    if (!(e.target as HTMLElement).closest("#map-layers, #layers-toggle"))
      setLayers(false);
    if (
      coverage.open &&
      !(e.target as HTMLElement).closest(
        "#coverage, #coverage-button, #explain",
      )
    )
      coverage.close();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      setLayers(false);
      coverage.close();
      el("search-results").hidden = true;
      viewport.clearSelection();
    }
    if (
      e.key === "/" &&
      !(e.target instanceof HTMLInputElement) &&
      !(e.target instanceof HTMLTextAreaElement)
    ) {
      e.preventDefault();
      search.focus();
    }
  });

  import.meta.hot?.dispose(() => viewport.dispose());
}

main().catch((error) => {
  el("loading").hidden = true;
  el("error").hidden = false;
  el("error").textContent =
    error instanceof Error ? error.message : String(error);
});
