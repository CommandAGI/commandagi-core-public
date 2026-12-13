// data-eval HTTP service. POST /query { sql, sources } → { columns, rows, rowCount, truncated, ms };
// GET /healthz. Stateless — one fresh in-memory DuckDB per request (full isolation). The Node/backend
// equivalent of the browser Data workbench (deployments/platform/cloudflare/web-app-worker/src/editors/data, DuckDB-wasm): a workbook's
// data-source query — or a raw data file — runs server-side here. DuckDB's native binding is warmed at
// boot so the first request doesn't pay the addon-load cost.
import { createServer } from "node:http";
import { runQuery } from "./query.js";

const PORT = Number(process.env.PORT || process.env.DATA_EVAL_PORT || 8092);
const MAX_BODY = 64 * 1024 * 1024; // 64MB — base64 source bytes for a query can be sizeable
// Optional shared-secret guard. A query loads + scans data (CPU/IO), so an open /query is a cost/DoS
// vector. When DATA_EVAL_TOKEN is set, /query requires `Authorization: Bearer <token>`; the API worker
// sends the same value. Unset → open (relies on the obscure Lambda invoke path). /healthz is always open.
const TOKEN = process.env.DATA_EVAL_TOKEN || "";

let ready = false;
// Warm the native DuckDB binding with a trivial query so the first real request is fast.
runQuery({ sql: "SELECT 1 AS ok" })
  .then(() => {
    ready = true;
    console.log("data-eval: duckdb warm, ready");
  })
  .catch((e) => console.error("data-eval: duckdb warmup failed", e));

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const server = createServer(async (req, res) => {
  const url = req.url || "/";
  if (req.method === "GET" && (url === "/healthz" || url === "/")) {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(ready ? "ok" : "warming");
    return;
  }
  if (req.method === "POST" && url.startsWith("/query")) {
    if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const t0 = Date.now();
    try {
      const raw = await readBody(req);
      const { sql, sources, maxRows } = JSON.parse(raw || "{}");
      if (typeof sql !== "string" || !sql.trim()) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "missing sql" }));
        return;
      }
      const out = await runQuery({ sql, sources, maxRows });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...out, ms: Date.now() - t0 }));
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String((e as Error)?.message || e) }));
    }
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
});

server.listen(PORT, () => console.log(`data-eval listening on :${PORT}`));
