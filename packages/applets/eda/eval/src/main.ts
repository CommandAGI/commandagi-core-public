// eda-eval HTTP service. Two capabilities for the KiCad-style EDA editor:
//   POST /simulate { schematic | spiceDeck, analysis:"op"|"dc"|"tran"|"ac", params } → parsed SPICE
//        results (node voltages / branch currents / sweep vectors) from a REAL ngspice binary.
//   POST /model3d { pcb, format:"obj"|"step" } → the board 3D model text (raw, or ?format=json → base64).
//   GET  /healthz → ok/warming.
// Stateless and CPU-bursty (one ngspice run or one geometry emit per request) — deployed on AWS Lambda
// (container image, behind the Lambda Web Adapter) exactly like 3d-design-eval / draw-eval. ngspice is a native
// binary installed in the image (the genuine native tail); the 3D board preview is rendered by routing the
// generated STEP through the 3d-design-eval / OCC service (see deployments/platform/cloudflare/api-worker/src/eda-eval.ts `edaEvalRender3d`), so
// there is no second 3D engine here.
import { createServer } from "node:http";
import { simulate } from "./simulate.js";
import { boardModel3d, type Model3dFormat } from "./model3d.js";

const PORT = Number(process.env.PORT || process.env.EDA_EVAL_PORT || 8093);
const MAX_BODY = 16 * 1024 * 1024; // a .kicad_sch / .kicad_pcb can be large, but not enormous
// Optional shared-secret guard. Spawning ngspice on arbitrary input is a cost/DoS vector, so when
// EDA_EVAL_TOKEN is set, /simulate + /model3d require `Authorization: Bearer <token>`; the API worker
// sends the same value. Unset → open (relies on the obscure Lambda URL). /healthz is always open.
const TOKEN = process.env.EDA_EVAL_TOKEN || "";

let ready = false;
// Warm the ngspice binary (version probe) so the first real request doesn't pay a cold spawn. Best-effort
// — readiness flips true regardless so a mis-provisioned env still serves /model3d.
(async () => {
  try {
    const { execFile } = await import("node:child_process");
    await new Promise<void>((resolve) => {
      const p = execFile(process.env.NGSPICE_BIN || "ngspice", ["-v"], () => resolve());
      p.on("error", () => resolve());
    });
    console.log("eda-eval: ngspice probed, ready");
  } catch (e) {
    console.error("eda-eval: warmup failed", e);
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

  // ── SPICE simulation ────────────────────────────────────────────────────
  if (req.method === "POST" && url.startsWith("/simulate")) {
    if (unauthorized(req)) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const t0 = Date.now();
    try {
      const raw = await readBody(req);
      const body = JSON.parse(raw || "{}");
      const out = await simulate({
        schematic: typeof body.schematic === "string" ? body.schematic : undefined,
        spiceDeck: typeof body.spiceDeck === "string" ? body.spiceDeck : undefined,
        analysis: body.analysis,
        params: body.params,
        title: typeof body.title === "string" ? body.title : undefined,
      });
      res.writeHead(out.ok ? 200 : 400, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...out, ms: Date.now() - t0 }));
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String((e as Error)?.message || e) }));
    }
    return;
  }

  // ── 3D board model (OBJ / STEP) ─────────────────────────────────────────
  if (req.method === "POST" && url.startsWith("/model3d")) {
    if (unauthorized(req)) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const t0 = Date.now();
    try {
      const raw = await readBody(req);
      const body = JSON.parse(raw || "{}");
      const pcb = body.pcb;
      const format: Model3dFormat = body.format === "step" ? "step" : "obj";
      if (typeof pcb !== "string" || !pcb.trim()) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "missing pcb" }));
        return;
      }
      const out = await boardModel3d(pcb, format);
      // JSON mode: base64 body + format (what the Worker BFF consumes for the STEP → 3d-design-eval chain).
      // Default: raw model text for direct inspection / sidecar streaming (POST /model3d?format=json).
      if (url.includes("format=json")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            format: out.format,
            contentBase64: Buffer.from(out.content, "utf8").toString("base64"),
            bytes: Buffer.byteLength(out.content, "utf8"),
            ms: Date.now() - t0,
          }),
        );
        return;
      }
      res.writeHead(200, {
        "content-type": out.format === "step" ? "application/step" : "model/obj",
        "x-eda-format": out.format,
      });
      res.end(out.content);
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String((e as Error)?.message || e) }));
    }
    return;
  }

  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
});

server.listen(PORT, () => console.log(`eda-eval listening on :${PORT}`));
