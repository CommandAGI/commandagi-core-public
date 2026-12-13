// TAKING THE NETWORK AWAY — run in a code worker before any code file is.
//
// The worker's first line of defence is its own Content-Security-Policy, which the host sends with the
// worker script (`packages/runtime/local-host/paths.mjs` RUST_WORKER_CSP: `connect-src 'none'`, scripts
// only from this origin). This is the second: every global a file could reach the network, storage or
// another thread with is replaced by `undefined`, on the global object and on every prototype it inherits
// from, and cannot be put back (non-configurable). `postMessage` stays — it is how the answer leaves, and
// the page reads only the first message and checks its shape.

const BLOCKED = [
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "WebSocketStream",
  "EventSource",
  "WebTransport",
  "RTCPeerConnection",
  "importScripts",
  "Worker",
  "SharedWorker",
  "BroadcastChannel",
  "MessageChannel",
  "indexedDB",
  "caches",
  "CacheStorage",
  "navigator",
  "Request",
  "Response",
  "FileReaderSync",
  "open",
] as const;

/** Replace the network, storage and thread globals of `scope` with `undefined`. Returns what was blocked. */
export function lockDown(scope: object = globalThis): string[] {
  const done: string[] = [];
  for (const name of BLOCKED) {
    let o: object | null = scope;
    let hit = false;
    while (o) {
      if (Object.prototype.hasOwnProperty.call(o, name)) {
        try {
          Object.defineProperty(o, name, { value: undefined, writable: false, configurable: false, enumerable: false });
          hit = true;
        } catch {
          // A non-configurable own property that is already locked stays as the platform made it.
        }
      }
      o = Object.getPrototypeOf(o);
    }
    if (hit) done.push(name);
  }
  return done;
}
