import { buildTopology, layoutCity } from "../src/index.js";
import type { CityGraph, CityLayout, Lens } from "../src/index.js";

self.onmessage = ({
  data,
}: MessageEvent<{
  graph: CityGraph;
  lens: Lens;
  resolution: number;
  grouping: "packages" | "communities";
  previousLayout?: CityLayout;
}>) => {
  try {
    const start = performance.now();
    const topology = buildTopology(data.graph, data.lens, data.resolution, {
      level: "files",
      grouping: data.grouping,
    });
    const layout = layoutCity(
      topology.analysis,
      data.grouping === "packages" ? "packages" : "louvain",
      { previousLayout: data.previousLayout },
    );
    self.postMessage({ topology, layout, elapsed: performance.now() - start });
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
