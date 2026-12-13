// sheets-eval HTTP service. Headless spreadsheet work the Cloudflare Worker can't do in-process, over the
// workbook a `.sheet.tsx` declares (the worker runs the code and sends the workbook JSON):
//   POST /recalc { workbook, now? }        → { workbook, sheets:[{id,name,values}], computed, errors }
//   POST /export { workbook, now? }        → raw XLSX bytes (application/…sheet), or ?format=json → { xlsxBase64, bytes }
//   POST /import { xlsxBase64 }            → { workbook } (the worker writes it as a `.sheet.tsx`)
//   GET  /healthz                            → ok
// Stateless — one workbook per request. The formula recalc is the SHARED isomorphic engine
// (@commandagi/app-sheets) the browser Sheet editor runs; XLSX I/O is exceljs. Deployed on AWS
// Lambda (container image, arm64/Graviton) behind the Lambda Web Adapter, exactly like data-eval —
// the adapter bridges Lambda invokes to this plain HTTP server and stays inert under a normal docker run.
import { createServer } from "node:http";
import { parseWorkbook, recalc } from "./recalc.js";
import { exportXlsx, importXlsx } from "./xlsx.js";

const PORT = Number(process.env.PORT || process.env.SHEET_EVAL_PORT || 8092);
const MAX_BODY = 64 * 1024 * 1024; // a large workbook / XLSX (base64) can be sizeable
// Optional shared-secret guard. Recalc/import parse + evaluate arbitrary workbooks (CPU), so an open
// endpoint is a cost/DoS vector. When SHEET_EVAL_TOKEN is set, the POST routes require
// `Authorization: Bearer <token>`; the API worker sends the same value. Unset → open (relies on the
// obscure Lambda invoke path). /healthz is always open.
const TOKEN = process.env.SHEET_EVAL_TOKEN || "";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

let ready = false;
// Warm the engine + exceljs (round-trip a 1×1 workbook) so the first real request doesn't pay the
// module-load cost. Best-effort — readiness flips true regardless.
(async () => {
  try {
    const workbook = {
      format: "workbook",
      version: 1,
      sheets: [
        { id: "s", name: "Sheet1", kind: "grid", rows: 1, cols: 1, cells: { A1: { f: "=1+1" } } },
      ],
    };
    recalc(workbook);
    await exportXlsx(parseWorkbook(workbook));
    console.log("sheets-eval: engine + exceljs warm, ready");
  } catch (e) {
    console.error("sheets-eval: warmup failed", e);
  } finally {
    ready = true;
  }
})();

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

function unauthorized(req: import("node:http").IncomingMessage): boolean {
  return !!TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`;
}

const server = createServer(async (req, res) => {
  const url = req.url || "/";
  if (req.method === "GET" && (url === "/healthz" || url === "/")) {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(ready ? "ok" : "warming");
    return;
  }

  if (req.method !== "POST") {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
    return;
  }
  if (unauthorized(req)) {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "unauthorized" }));
    return;
  }

  const t0 = Date.now();
  try {
    const raw = await readBody(req);
    const body = JSON.parse(raw || "{}");

    // ── POST /recalc ──────────────────────────────────────────────────────────
    if (url.startsWith("/recalc")) {
      if (!body.workbook) return json(res, 400, { error: "missing workbook" });
      const out = recalc(body.workbook, { now: typeof body.now === "string" ? body.now : undefined });
      return json(res, 200, { ...out, ms: Date.now() - t0 });
    }

    // ── POST /export → XLSX bytes (or ?format=json envelope) ────────────────────
    if (url.startsWith("/export")) {
      if (!body.workbook) return json(res, 400, { error: "missing workbook" });
      const workbook = parseWorkbook(body.workbook);
      const buf = await exportXlsx(workbook, {
        now: typeof body.now === "string" ? body.now : undefined,
      });
      if (url.includes("format=json")) {
        return json(res, 200, {
          xlsxBase64: buf.toString("base64"),
          bytes: buf.byteLength,
          ms: Date.now() - t0,
        });
      }
      res.writeHead(200, {
        "content-type": XLSX_MIME,
        "content-disposition": 'attachment; filename="workbook.xlsx"',
        "x-sheet-bytes": String(buf.byteLength),
      });
      res.end(buf);
      return;
    }

    // ── POST /import → the workbook ──────────────────────────────────────────────
    if (url.startsWith("/import")) {
      if (typeof body.xlsxBase64 !== "string" || !body.xlsxBase64) {
        return json(res, 400, { error: "missing xlsxBase64" });
      }
      const bytes = Buffer.from(body.xlsxBase64, "base64");
      const workbook = await importXlsx(bytes);
      return json(res, 200, { workbook, ms: Date.now() - t0 });
    }

    return json(res, 404, { error: "not found" });
  } catch (e) {
    return json(res, 400, { error: String((e as Error)?.message || e) });
  }
});

function json(res: import("node:http").ServerResponse, status: number, obj: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
}

server.listen(PORT, () => console.log(`sheets-eval listening on :${PORT}`));
