import { NodeDaemonRuntime } from "@code-moniker/client/node";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const annotationPrefix =
  "code+moniker://workspace/navigation/city-map%3A";
export function validateAnnotation(value) {
  if (
    !value ||
    typeof value.moniker !== "string" ||
    !value.moniker.startsWith(annotationPrefix) ||
    value.moniker.length > 60000
  )
    throw new Error("Cible City Map invalide");
  if (
    typeof value.title !== "string" ||
    !value.title.trim() ||
    value.title.length > 500
  )
    throw new Error("Titre requis (500 caractères maximum)");
  if (
    typeof value.body !== "string" ||
    !value.body.trim() ||
    value.body.length > 8000
  )
    throw new Error("Commentaire requis (8000 caractères maximum)");
  return {
    moniker: value.moniker,
    title: value.title.trim(),
    body: value.body.trim(),
  };
}

/** Development-only bridge to the existing notes owner; no parallel note database. */
export function notesMiddleware(server, root) {
  const runtime = new NodeDaemonRuntime({ timeoutMs: 120000 });
  let connection, owned;
  async function connect() {
    const existing = runtime.findDaemon([root]);
    owned = existing
      ? undefined
      : await runtime.launch({
          workspaceRoots: [root],
          binaryCandidates: [resolve(root, "target/debug/code-moniker")],
          supervisorPid: process.pid,
        });
    const client = await runtime.connect(existing ?? owned.entry, {
      clientName: "city-map-notes",
      expectedWorkspaceRoots: [root],
    });
    client.onDidClose(() => {
      connection = undefined;
    });
    const deadline = Date.now() + 120000;
    while (true) {
      const status = await client.workspace.status({ consistency: "stale_ok" });
      if (status.phase === "ready" || status.phase === "refreshing") break;
      if (status.failure || Date.now() > deadline)
        throw new Error("Index indisponible pour les annotations");
      await delay(250);
    }
    return client;
  }
  server.httpServer?.on("close", async () => {
    (await connection?.catch(() => undefined))?.close();
    if (owned) await runtime.stopOwned(owned);
  });
  return async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    try {
      const host = req.headers.host ?? "";
      if (
        !/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host) ||
        (req.headers.origin && req.headers.origin !== `http://${host}`)
      ) {
        res.statusCode = 403;
        res.end(JSON.stringify({ error: "Origine locale requise" }));
        return;
      }
      if (req.method !== "GET" && req.method !== "POST") {
        res.statusCode = 405;
        res.end("{}");
        return;
      }
      let annotation;
      if (req.method === "POST") {
        if (!req.headers["content-type"]?.startsWith("application/json"))
          throw new Error("JSON requis");
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 75000) throw new Error("Commentaire trop long");
        }
        annotation = validateAnnotation(JSON.parse(body));
      }
      connection ??= connect().catch((error) => {
        connection = undefined;
        throw error;
      });
      const client = await connection;
      const query = {
        op: "notes",
        action: annotation ? "create" : "list",
        include_done: true,
        ...(annotation
          ? { ...annotation, kind: "note", created_by: "user" }
          : {}),
      };
      const rows = [];
      let cursor = null;
      do {
        const page = await client.queryPage(query, "notes", {
          consistency: "stale_ok",
          limit: 200,
          cursor,
        });
        rows.push(
          ...page.data.rows.filter((n) =>
            n.moniker.startsWith(annotationPrefix),
          ),
        );
        cursor = annotation ? null : page.nextCursor;
      } while (cursor);
      res.end(JSON.stringify({ rows, storage: ".code-moniker/notes.toml" }));
    } catch (error) {
      res.statusCode = 400;
      res.end(
        JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };
}
