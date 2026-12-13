// The page's ground worker: dist-apps/3d/ground.js (scripts/workbench/bundle.mjs), asked by ./groundConnections.ts
// `groundFetch`. It holds the lanes (the page's share of its connections) and makes every ground request, so a lane's
// next request starts when the last settles, not when the page's thread is next free. An answer's bytes, or a photo's decoded picture, are transferred.
import { groundAsk, pageConnections, type GroundConnections, type GroundWorkerAnswer, type GroundWorkerAsk } from "./groundConnections";

const scope = self as unknown as { onmessage: ((e: MessageEvent<GroundWorkerAsk>) => void) | null; postMessage(m: GroundWorkerAnswer, transfer: Transferable[]): void };
let connections: GroundConnections = pageConnections(undefined);
const asked = new Map<number, AbortController>();

scope.onmessage = ({ data }) => {
  // The page's protocol comes first, before any ask: a worker has no navigation of its own to read it from.
  if (data.kind === "protocol") return void (connections = pageConnections(data.protocol));
  if (data.kind === "abort") return void asked.get(data.id)?.abort(new DOMException("aborted", "AbortError"));
  const { id } = data, stop = new AbortController();
  asked.set(id, stop);
  groundAsk(connections, data.lane, data.url, stop.signal, data.letGoMs, data.picture)
    .then(
      (answer) => scope.postMessage({ id, lanes: connections.state(), answer }, answer.image ? [answer.image] : answer.body ? [answer.body] : []),
      (e: unknown) => scope.postMessage({ id, lanes: connections.state(), error: e instanceof Error ? e.message : String(e), ...(e instanceof Error ? { name: e.name } : {}) }, []),
    )
    .finally(() => asked.delete(id));
};
