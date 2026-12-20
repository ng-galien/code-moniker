import { defineConfig } from "vite";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { notesMiddleware } from "./preview/notes-server.mjs";

export default defineConfig({
  server: { watch: { usePolling: true, interval: 500 } },
  build: { outDir: "preview-dist" },
  plugins: [
    {
      name: "city-map-local-capture",
      configureServer(server) {
        server.middlewares.use(
          "/api/notes",
          notesMiddleware(server, resolve("../..")),
        );
        const path = resolve(
          process.env.CITY_MAP_DATA ??
            "../../work/research/city-map-repository.json",
        );
        server.watcher.add(path);
        server.watcher.on("change", (changed) => {
          if (resolve(changed) === path)
            server.ws.send({ type: "full-reload" });
        });
        server.middlewares.use("/data.json", async (_req, res) => {
          try {
            res.setHeader("Content-Type", "application/json");
            let capture,
              pending = false;
            try {
              capture = JSON.parse(await readFile(path, "utf8"));
            } catch (error) {
              if (process.env.CITY_MAP_DATA || error.code !== "ENOENT")
                throw error;
              capture = JSON.parse(
                await readFile(
                  resolve("../../work/research/city-map-client.json"),
                  "utf8",
                ),
              );
              pending = true;
            }
            // Historical captures also contain large, obsolete precomputed layouts.
            // Ship only evidence; the worker builds the current topology locally.
            res.setHeader("Cache-Control", "no-store");
            res.end(
              JSON.stringify({
                graph: capture.graph ?? capture.analysis?.graph,
                provenance: capture.provenance,
                pending,
              }),
            );
          } catch {
            res.statusCode = 404;
            res.end(
              JSON.stringify({
                error:
                  "Capture absente. Exécuter la commande analyze avec --output avant de lancer la prévisualisation.",
              }),
            );
          }
        });
      },
    },
  ],
});
