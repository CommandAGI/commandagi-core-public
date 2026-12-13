// draw-eval HTTP service. POST /rasterize { graph, files?, links?, width?, scale?, page?, background? } → raw PNG
// bytes (content-type image/png), or ?format=json → { pngBase64, width, height, page, linked, unread }. `graph` is the
// 2D op graph a drawing's code (`X.draw.tsx`) declares, as JSON (the API worker runs the code); `files` are the image
// files its nodes name, base64, keyed by the relative path they name them by; `links` are the drawings its `<link>`s
// name, already run ({ path, inputs?, graph } each, the path from the drawing's folder). POST /solve { sketches: {[nodeId]: Sketch} }
// → { solved: {[nodeId]: { sketch, status, dof, conflicting, redundant, unresolved, driven, problems }} }
// — the constrained-sketch solve for the agent tools, which edit a sketch's structure in the api Worker
// (no WASM there) and settle it here with the same PlaneGCS backend the editor uses. GET /healthz.
// Stateless and CPU-bursty (one render per request) — deployed on AWS Lambda (container image, behind
// the Lambda Web Adapter) exactly like 3d-design-eval. The native canvas addon + system fonts are warmed at
// boot so the first request doesn't pay the addon-load / font-scan cost.
import { createServer } from "node:http";
import { rasterizeGraph } from "./rasterize.js";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { readSketch, solveDrawSketch } from "@commandagi/app-draw/graph/sketch";
import { installGeometryKernel } from "@commandagi/app-draw/graph/context";
import { builtinGeometryOperators } from "@commandagi/2d-core/geometry/builtin";
import { registerClipperKernel } from "@commandagi/polygon-core";

// The engine takes its polygon kernel INJECTED (graph/context.ts); this service is a host that can
// afford clipper, so a rendered `clip` is the same polygon intersection the editor shows.
installGeometryKernel(registerClipperKernel(builtinGeometryOperators()));

const PORT = Number(process.env.PORT || process.env.DRAW_EVAL_PORT || 8092);
const MAX_BODY = 24 * 1024 * 1024; // the image files ride along base64, so allow a generous body
// Optional shared-secret guard. A render decodes/rasterizes arbitrary embedded bitmaps, so an open
// endpoint is a cost/DoS vector. When DRAW_EVAL_TOKEN is set, /rasterize requires
// `Authorization: Bearer <token>`; the API worker sends the same value. Unset → open (relies on the
// obscure Lambda URL). /healthz is always open.
const TOKEN = process.env.DRAW_EVAL_TOKEN || "";

let ready = false;
// PlaneGCS boots once (~14 ms) and serves every /solve; a failure to boot is reported per request.
const solver = createNodePlaneGcs();
solver.catch((e) => console.error("draw-eval: PlaneGCS failed to load", e));
// Warm the native canvas addon (and let it scan system fonts) with a 1×1 render so the first real
// request is fast. Best-effort — readiness flips true regardless so a font-less env still serves.
(async () => {
  try {
    const { GlobalFonts } = await import("@napi-rs/canvas");
    // `GlobalFonts.loadSystemFonts?.()` was here. @napi-rs/canvas has no such method — its `IGlobalFonts`
    // is `register` / `registerFromPath` / `loadFontsFromDir` / `has` / `families` — so the optional call
    // was a guaranteed no-op and this image's fonts (the Dockerfile installs DejaVu + Liberation
    // precisely "so text nodes render with real glyphs") were never loaded. Text has been falling back
    // to the addon's default face the whole time, which is the branch the comment treated as the
    // exception. Load the directories, as packages/applets/video/eval does.
    for (const dir of ["/usr/share/fonts", "/usr/local/share/fonts"]) {
      try {
        GlobalFonts.loadFontsFromDir(dir);
      } catch {
        /* dir absent — the addon's default face still renders */
      }
    }
    const { createDrawGraph } = await import("@commandagi/app-draw/graph/document");
    await rasterizeGraph(createDrawGraph({ width: 1, height: 1 }));
    console.log("draw-eval: canvas warm, ready");
  } catch (e) {
    console.error("draw-eval: warmup failed", e);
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
  if (req.method === "POST" && url.startsWith("/solve")) {
    if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    try {
      const { sketches } = JSON.parse((await readBody(req)) || "{}") as { sketches?: Record<string, unknown> };
      if (!sketches || typeof sketches !== "object" || !Object.keys(sketches).length) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "missing sketches: { [nodeId]: Sketch }" }));
        return;
      }
      const backend = await solver;
      const solved: Record<string, unknown> = {};
      for (const [nodeId, raw] of Object.entries(sketches)) {
        // `solveDrawSketch` is the SAME function the browser editor commits through.
        const out = solveDrawSketch(readSketch(raw), backend);
        solved[nodeId] = {
          sketch: out.sketch,
          status: out.result.status,
          dof: out.result.dof,
          conflicting: out.result.conflicting,
          redundant: out.result.redundant,
          unresolved: out.result.unresolved,
          driven: out.result.driven,
          problems: out.problems,
        };
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ solved }));
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String((e as Error)?.message || e) }));
    }
    return;
  }
  if (req.method === "POST" && url.startsWith("/rasterize")) {
    if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const t0 = Date.now();
    try {
      const raw = await readBody(req);
      const { graph, files, links, width, scale, page, background } = JSON.parse(raw || "{}");
      if (!graph || typeof graph !== "object" || !graph.nodes) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "missing graph (the op graph a drawing's code declares)" }));
        return;
      }
      const decoded: Record<string, Uint8Array> = {};
      for (const [path, b64] of Object.entries((files ?? {}) as Record<string, unknown>))
        if (typeof b64 === "string") decoded[path] = new Uint8Array(Buffer.from(b64, "base64"));
      const out = await rasterizeGraph(graph, {
        files: decoded,
        links: Array.isArray(links) ? links.filter((l) => l && typeof l.path === "string" && l.graph?.nodes) : undefined,
        width: typeof width === "number" ? width : undefined,
        scale: typeof scale === "number" ? scale : undefined,
        page: typeof page === "number" ? page : undefined,
        background: typeof background === "string" ? background : undefined,
      });
      // JSON mode: base64 PNG + dimensions (what the Worker BFF consumes). Default: raw PNG bytes for
      // direct inspection / sidecar streaming (POST /rasterize?format=json for the envelope).
      if (url.includes("format=json")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            pngBase64: out.png.toString("base64"),
            width: out.width,
            height: out.height,
            page: out.page,
            linked: out.linked,
            unread: out.unread,
            ms: Date.now() - t0,
          }),
        );
        return;
      }
      res.writeHead(200, {
        "content-type": "image/png",
        "x-draw-width": String(out.width),
        "x-draw-height": String(out.height),
        "x-draw-page": String(out.page),
      });
      res.end(out.png);
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String((e as Error)?.message || e) }));
    }
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
});

server.listen(PORT, () => console.log(`draw-eval listening on :${PORT}`));
