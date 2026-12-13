// docs-eval HTTP service. POST /render { page, format: "pdf"|"docx", options? } → raw file bytes
// (content-type application/pdf or the .docx OOXML type), or ?format=json → { fileBase64, format, mime,
// bytes }. GET /healthz. Stateless and CPU/RAM-bursty (one export per request) — deployed on AWS Lambda
// (container image, arm64/Graviton) behind the Lambda Web Adapter exactly like draw/cad/data/video-eval.
// The PDF path drives headless Chromium; the DOCX path builds a real OOXML tree. Both consume the ONE
// isomorphic export core (@commandagi/app-docs/render-model) the browser editor uses.
import { createServer } from "node:http";
import type { DocRenderOptions } from "@commandagi/app-docs";
import { warmPdf } from "./export-pdf.js";
import { renderDoc } from "./render.js";

const PORT = Number(process.env.PORT || process.env.DOC_EVAL_PORT || 8080);
const MAX_BODY = 24 * 1024 * 1024; // a page can embed base64 images, so allow a generous body
// Optional shared-secret guard. A render spins up Chromium / decodes embedded bitmaps, so an open
// endpoint is a cost/DoS vector. When DOC_EVAL_TOKEN is set, /render requires
// `Authorization: Bearer <token>`; the API worker sends the same value. Unset → open (relies on the
// obscure Lambda URL). /healthz is always open.
const TOKEN = process.env.DOC_EVAL_TOKEN || "";

let ready = false;
// Warm Chromium at boot so the first real PDF request doesn't pay the launch cost. Best-effort —
// readiness flips true regardless so a DOCX-only env (or a slow cold launch) still serves.
(async () => {
  try {
    await warmPdf();
    console.log("docs-eval: chromium warm, ready");
  } catch (e) {
    console.error(
      "docs-eval: chromium warmup failed (docx still works; pdf retries per-request)",
      e,
    );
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

const server = createServer(async (req, res) => {
  const url = req.url || "/";
  if (req.method === "GET" && (url === "/healthz" || url === "/")) {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(ready ? "ok" : "warming");
    return;
  }
  if (req.method === "POST" && url.startsWith("/render")) {
    if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const t0 = Date.now();
    try {
      const raw = await readBody(req);
      const parsed = JSON.parse(raw || "{}");
      const page = parsed.page;
      const format: "pdf" | "docx" = parsed.format === "docx" ? "docx" : "pdf";
      const options: DocRenderOptions =
        parsed.options && typeof parsed.options === "object" ? parsed.options : {};
      if (!page || typeof page !== "object") {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "missing page" }));
        return;
      }
      const out = await renderDoc(page, format, options);
      // JSON mode: base64 file + metadata (what the Worker BFF consumes). Default: raw file bytes for
      // direct download / sidecar streaming (POST /render?format=json for the envelope).
      if (url.includes("format=json")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            fileBase64: out.bytes.toString("base64"),
            format,
            mime: out.mime,
            bytes: out.bytes.byteLength,
            ms: Date.now() - t0,
          }),
        );
        return;
      }
      res.writeHead(200, {
        "content-type": out.mime,
        "x-doc-format": format,
        "x-doc-bytes": String(out.bytes.byteLength),
      });
      res.end(out.bytes);
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String((e as Error)?.message || e) }));
    }
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
});

server.listen(PORT, () => console.log(`docs-eval listening on :${PORT}`));
