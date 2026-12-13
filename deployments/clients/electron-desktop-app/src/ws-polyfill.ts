/**
 * Electron's main process runs on Node 20, which has no global `WebSocket` (it became global in
 * Node 22). The embedded host (`@commandagi/host-core`) opens its control socket via
 * `globalThis.WebSocket`, so without this the host throws "no WebSocket implementation available".
 * The renderer (Chromium) has WebSocket natively; this only patches the Node side. Importing this
 * module for its side effect — first, before any host code — installs the `ws` implementation.
 */
import { WebSocket as NodeWebSocket } from "ws";

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = NodeWebSocket;
}
