// video-eval HTTP service. POST /render { graph, files?, width?, height?, format?, quality?, start?, end? } → the
// file's raw bytes (video/mp4, video/webm or image/gif) with x-video-supported / x-video-unsupported headers, or
// ?format=json for { base64, format, supported, unsupported, notes }; GET /healthz. `format`, `quality`, `start` and
// `end` are the `render` operation's (app-video/operation-options `RenderOptions`). `graph` is the op graph a video's code (`X.vid.tsx`)
// declares, as JSON (the API worker runs the code); `files` are the media files it names, base64, keyed by the
// relative path the code names them by.
//
// Stateless and heavy (one ffmpeg render per request — CPU + memory + wall-clock bound by the video
// length). Deployed on AWS Lambda (container, arm64) behind the Lambda Web Adapter, exactly like
// 3d-design-eval; ffmpeg ships in the image via ffmpeg-static (no system install). Give the Lambda generous
// memory + timeout (see README) — a long timeline can take many seconds and a large MP4.
import { createServer } from "node:http";
import { renderGraph } from "./render.js";

const PORT = Number(process.env.PORT || process.env.VIDEO_EVAL_PORT || 8093);
// The media files ride along base64, so a body can be large.
const MAX_BODY = 256 * 1024 * 1024;
// Optional shared-secret guard. A render is expensive (ffmpeg), so an open /render is a cost/DoS
// vector. When VIDEO_EVAL_TOKEN is set, /render requires `Authorization: Bearer <token>`; the API
// worker sends the same value. Unset → open (relies on the obscure Lambda URL). /healthz is always open.
const TOKEN = process.env.VIDEO_EVAL_TOKEN || "";
const FORMATS = ["mp4", "webm", "gif"] as const;
const QUALITIES = ["high", "medium", "low"] as const;
const CONTENT_TYPE = { mp4: "video/mp4", webm: "video/webm", gif: "image/gif" } as const;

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
    res.end("ok");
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
      // No `fps`: a request that asked for one was asking the renderer to reinterpret the document's own
      // unit. A caller sending it now gets the document's rate, which is what it always should have got.
      const { graph, files, width, height, format, quality, start, end, artboard } = JSON.parse(raw || "{}");
      if (!graph || typeof graph !== "object" || !graph.nodes) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "missing graph (the op graph a video's code declares)" }));
        return;
      }
      const media: Record<string, Uint8Array> = {};
      for (const [path, b64] of Object.entries((files ?? {}) as Record<string, unknown>))
        if (typeof b64 === "string") media[path] = new Uint8Array(Buffer.from(b64, "base64"));
      const out = await renderGraph(graph, {
        files: media,
        width: typeof width === "number" ? width : undefined,
        height: typeof height === "number" ? height : undefined,
        format: FORMATS.find((f) => f === format),
        quality: QUALITIES.find((q) => q === quality),
        start: typeof start === "number" ? start : undefined,
        end: typeof end === "number" ? end : undefined,
        artboard: typeof artboard === "string" ? artboard : undefined,
      });
      // JSON mode: the worker uses this to get supported/unsupported + the base64 file together.
      if (url.includes("format=json")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            base64: out.bytes.toString("base64"),
            format: out.format,
            supported: out.supported,
            unsupported: out.unsupported,
            notes: out.notes,
            ms: Date.now() - t0,
          }),
        );
        return;
      }
      // Raw mode: bytes with the report in headers.
      res.writeHead(200, {
        "content-type": CONTENT_TYPE[out.format],
        "x-video-supported": String(out.supported),
        "x-video-unsupported": JSON.stringify(out.unsupported).slice(0, 8000),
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

server.listen(PORT, () => console.log(`video-eval listening on :${PORT}`));
