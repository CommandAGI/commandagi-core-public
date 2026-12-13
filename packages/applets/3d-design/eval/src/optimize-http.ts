import type { IncomingMessage, ServerResponse } from "node:http";
import { optimizeThreeD } from "./optimize.js";
import type { EngineeringMaterial } from "@commandagi/3d-core/engineering";

/** The caller's own materials rows (`materials`), as the `check` op takes them. A row without an id, a finite
 * density and a source is dropped: a mass computed from it could not be checked. */
function materialRows(sent: unknown): EngineeringMaterial[] {
  if (!Array.isArray(sent)) return [];
  return sent.filter(
    (m): m is EngineeringMaterial =>
      !!m && typeof m === "object" &&
      typeof (m as EngineeringMaterial).id === "string" && (m as EngineeringMaterial).id.trim() !== "" &&
      typeof (m as EngineeringMaterial).densityGCm3 === "number" && Number.isFinite((m as EngineeringMaterial).densityGCm3) &&
      typeof (m as EngineeringMaterial).source === "string" && (m as EngineeringMaterial).source.trim() !== "",
  );
}

/** Called only after main's bearer authorization. Close is observed on the RESPONSE: a fully
 * received request closes normally before its long-running response has finished. */
export async function handleOptimize(
  req: IncomingMessage,
  res: ServerResponse,
  readBody: (req: IncomingMessage) => Promise<string>,
): Promise<void> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const disconnected = () => {
    if (!res.writableFinished) abort();
  };
  req.once("aborted", abort);
  res.once("close", disconnected);
  if (req.aborted || res.destroyed) abort();
  const t0 = Date.now();
  try {
    const raw = await readBody(req);
    const { docText, mode = "optimization", materials } = JSON.parse(raw || "{}");
    if (mode !== "optimization" && mode !== "scene") {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "invalid solve mode" }));
      return;
    }
    if (typeof docText !== "string" || !docText.trim()) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "missing docText" }));
      return;
    }
    const out = await optimizeThreeD(docText, mode, controller.signal, materialRows(materials));
    controller.signal.throwIfAborted();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...out, ms: Date.now() - t0 }));
  } catch (e) {
    if (controller.signal.aborted || res.destroyed) return;
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: String((e as Error)?.message || e) }));
  } finally {
    req.off("aborted", abort);
    res.off("close", disconnected);
  }
}
