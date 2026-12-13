/**
 * The loopback control API of whichever process hosts this machine (./daemon: the `commandagi` daemon or
 * the desktop app). Bound to 127.0.0.1 and gated by a random per-start token that only the host record
 * (mode 0600) carries, so other local users and apps cannot drive it.
 *
 *   GET  /state     the host's state + who is hosting ({owner, pid, startedAt})
 *   POST /apply     change config (availability, monetize, name, …) and reconcile
 *   POST /stop      stop hosting services, keep the process
 *   POST /shutdown  stop hosting AND let the owner exit (`onShutdown`)
 */
import { createServer, type Server } from "node:http";
import type { HostManager } from "./host.js";

export interface ControlServerOptions {
  /** 0 = an OS-assigned port (what ./daemon uses; the record carries the real one). */
  port: number;
  token: string;
  identity: { owner: string; pid: number; startedAt: number };
  onShutdown: () => void;
}

export function startControlServer(manager: HostManager, opts: ControlServerOptions): Server {
  if (!opts.token) throw new Error("control server: a token is required");
  const state = () => ({ ...manager.getState(), ...opts.identity });

  const server = createServer(async (req, res) => {
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if ((req.headers.authorization ?? "") !== `Bearer ${opts.token}`)
      return send(401, { error: "unauthorized" });

    try {
      if (req.method === "GET" && req.url === "/state") return send(200, state());
      if (req.method === "POST" && req.url === "/apply") {
        await manager.apply((await readJson(req)) ?? {});
        return send(200, state());
      }
      if (req.method === "POST" && req.url === "/stop") {
        manager.stop();
        return send(200, state());
      }
      if (req.method === "POST" && req.url === "/shutdown") {
        manager.stop();
        send(200, state());
        setImmediate(opts.onShutdown);
        return;
      }
      return send(404, { error: "not found" });
    } catch (err) {
      return send(500, { error: String(err) });
    }
  });

  server.listen(opts.port, "127.0.0.1");
  return server;
}

function readJson(
  req: import("node:http").IncomingMessage,
): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try {
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : null);
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}
