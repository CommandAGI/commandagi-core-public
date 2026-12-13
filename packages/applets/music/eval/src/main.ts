// music-eval HTTP service. POST /render { graph, width? } → the picture of a song as a PNG (default, content-type
// image/png), or ?format=json → { pngBase64, width, height }. `graph` is the op graph a song's code (`X.mus.tsx`)
// declares, as JSON (the API worker runs the code; the same graph the browser Music Studio edits). The drawing is the
// music app's own (`drawSongPicture`, which the editor's Export picture runs on the browser's canvas); this service
// is its canvas where there is none. GET /healthz.
// Stateless and CPU-cheap (one decode + render per request) — deployed on AWS Lambda (container image,
// behind the Lambda Web Adapter) exactly like the other editor-eval services.
import { createServer } from "node:http";
import { createCanvas } from "@napi-rs/canvas";
import { decodeMusic, type MusicModel } from "@commandagi/app-music/song-model";
import { drawSongPicture } from "@commandagi/app-music/picture";

function renderPianoRoll(model: MusicModel, opts: { width?: number }) {
  const out = drawSongPicture(model, opts, (width, height) => {
    const canvas = createCanvas(width, height);
    return { canvas, context: canvas.getContext("2d") };
  });
  return { png: out.canvas.toBuffer("image/png"), width: out.width, height: out.height };
}

const PORT = Number(process.env.PORT || process.env.MUSIC_EVAL_PORT || 8099);
const MAX_BODY = 24 * 1024 * 1024; // a long song's graph is large JSON, so allow a generous body
// Optional shared-secret guard. When MUSIC_EVAL_TOKEN is set, /render requires
// `Authorization: Bearer <token>`; the API worker sends the same value. Unset → open (relies on the
// obscure Lambda URL). /healthz is always open.
const TOKEN = process.env.MUSIC_EVAL_TOKEN || "";

let ready = false;
// Warm the native canvas addon (and let it scan system fonts) with a tiny render so the first real
// request is fast. Best-effort — readiness flips true regardless so a font-less env still serves.
(async () => {
  try {
    const { GlobalFonts } = await import("@napi-rs/canvas");
    try {
      (GlobalFonts as { loadSystemFonts?: () => void }).loadSystemFonts?.();
    } catch {
      /* no fontconfig — text falls back to the addon's default face */
    }
    const { blankProject } = await import("@commandagi/app-music/project");
    const graph = blankProject("warm");
    renderPianoRoll(decodeMusic(graph), { width: 320 });
    console.log("music-eval: canvas warm, ready");
  } catch (e) {
    console.error("music-eval: warmup failed", e);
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
      const { graph, width } = JSON.parse(raw || "{}");
      if (!graph || typeof graph !== "object" || !graph.nodes) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "missing graph (the op graph a song's code declares)" }));
        return;
      }
      const model = decodeMusic(graph);

      const out = renderPianoRoll(model, { width: typeof width === "number" ? width : undefined });
      // JSON mode: base64 PNG + dimensions (what the Worker BFF consumes). Default: raw PNG bytes.
      if (url.includes("format=json")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            pngBase64: out.png.toString("base64"),
            width: out.width,
            height: out.height,
            tracks: model.tracks.length,
            ms: Date.now() - t0,
          }),
        );
        return;
      }
      res.writeHead(200, {
        "content-type": "image/png",
        "x-music-width": String(out.width),
        "x-music-height": String(out.height),
        "x-music-tracks": String(model.tracks.length),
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

server.listen(PORT, () => console.log(`music-eval listening on :${PORT}`));
