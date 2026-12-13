/**
 * The reference local-port broker (docs/architecture/platform/SERVERLESS_OS.md §2c) — the background-service implementation of
 * host-core's {@link PortProvider}, the transport behind a embodiment's `dev/tty|hid|usb|net/*` files.
 *
 * The host exposes an EXPLICIT allowlist of ports ({@link HostConfig.ports}) — a port not declared is
 * unreachable, so the operator is the consent boundary (opt a port in, like a browser's WebSerial
 * prompt). `tcp` forwards to a localhost socket with no extra dependency and is fully implemented here;
 * `serial` uses the optional `serialport` package (dynamically imported so it isn't a hard dep); `hid`
 * and `usb` are honest stubs until `node-hid`/`usb` are wired. Each open port keeps a bounded receive
 * ring; a bounded `read` drains it, a `write` sends bytes.
 */
import net from "node:net";
import type { PortProvider, LocalPortInfo } from "@commandagi/host-core";
import type { HostPortDecl } from "./config.js";

interface OpenHandle {
  kind: HostPortDecl["kind"];
  buf: Buffer[];
  bytes: number;
  write(data: Buffer): void | Promise<void>;
  close(): void | Promise<void>;
}

const MAX_BUFFER = 1 << 20; // 1 MiB receive ring per port

export class LocalPortBroker implements PortProvider {
  private readonly decls = new Map<string, HostPortDecl>();
  private readonly handles = new Map<string, OpenHandle>();

  constructor(decls: HostPortDecl[]) {
    for (const d of decls) if (d?.portId) this.decls.set(d.portId, d);
  }

  available(): boolean {
    return this.decls.size > 0;
  }

  async list(): Promise<LocalPortInfo[]> {
    return [...this.decls.values()].map((d) => ({
      portId: d.portId,
      kind: d.kind,
      label: d.label || d.portId,
      path: d.path,
    }));
  }

  private push(h: OpenHandle, chunk: Buffer): void {
    h.buf.push(chunk);
    h.bytes += chunk.length;
    while (h.bytes > MAX_BUFFER && h.buf.length) {
      const g = h.buf.shift()!;
      h.bytes -= g.length;
    }
  }

  async open(
    portId: string,
    opts?: Record<string, unknown>,
  ): Promise<{ ok: boolean; error?: string }> {
    const d = this.decls.get(portId);
    if (!d) return { ok: false, error: "port_not_declared" };
    if (this.handles.has(portId)) return { ok: true };
    try {
      if (d.kind === "tcp") {
        const [host, portStr] = d.path.includes(":") ? d.path.split(":") : ["127.0.0.1", d.path];
        const sock = net.connect({ host: host || "127.0.0.1", port: Number(portStr) });
        const h: OpenHandle = {
          kind: "tcp",
          buf: [],
          bytes: 0,
          write: (data) => void sock.write(data),
          close: () => {
            sock.destroy();
          },
        };
        sock.on("data", (chunk) => this.push(h, Buffer.from(chunk)));
        sock.on("error", () => {});
        await new Promise<void>((res, rej) => {
          sock.once("connect", () => res());
          sock.once("error", rej);
        });
        this.handles.set(portId, h);
        return { ok: true };
      }
      if (d.kind === "serial") {
        // Dynamic, variable-specifier import so `serialport` stays an OPTIONAL peer (not resolved at
        // compile time). Absent ⇒ honest "not installed" rather than a hard dependency on the host.
        const spec = "serialport";
        const mod = (await import(spec).catch(() => null)) as {
          SerialPort?: new (o: unknown) => SerialLike;
        } | null;
        if (!mod?.SerialPort) return { ok: false, error: "serialport_not_installed" };
        const baud = typeof opts?.baud === "number" ? opts.baud : (d.baud ?? 9600);
        const sp = new mod.SerialPort({ path: d.path, baudRate: baud });
        const h: OpenHandle = {
          kind: "serial",
          buf: [],
          bytes: 0,
          write: (data) => void sp.write(data),
          close: () => sp.close(() => {}),
        };
        sp.on("data", (chunk: Buffer) => this.push(h, Buffer.from(chunk)));
        sp.on("error", () => {});
        await new Promise<void>((res, rej) => {
          sp.once("open", () => res());
          sp.once("error", rej);
        });
        this.handles.set(portId, h);
        return { ok: true };
      }
      return { ok: false, error: `${d.kind}_not_supported_yet` }; // hid/usb — needs node-hid / usb (native)
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }

  async read(
    portId: string,
    maxBytes = 65536,
  ): Promise<{ ok: boolean; base64?: string; error?: string }> {
    if (!this.handles.has(portId)) {
      const o = await this.open(portId);
      if (!o.ok) return o;
    }
    const h = this.handles.get(portId)!;
    const want = Math.max(1, Math.min(maxBytes, MAX_BUFFER));
    const out: Buffer[] = [];
    let n = 0;
    while (h.buf.length && n < want) {
      const chunk = h.buf[0]!;
      if (n + chunk.length <= want) {
        out.push(chunk);
        n += chunk.length;
        h.buf.shift();
        h.bytes -= chunk.length;
      } else {
        const take = want - n;
        out.push(chunk.subarray(0, take));
        h.buf[0] = chunk.subarray(take);
        h.bytes -= take;
        n += take;
      }
    }
    return { ok: true, base64: Buffer.concat(out).toString("base64") };
  }

  async write(portId: string, base64: string): Promise<{ ok: boolean; error?: string }> {
    if (!this.handles.has(portId)) {
      const o = await this.open(portId);
      if (!o.ok) return o;
    }
    const h = this.handles.get(portId);
    if (!h) return { ok: false, error: "not_open" };
    try {
      await h.write(Buffer.from(base64, "base64"));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }

  async close(portId: string): Promise<{ ok: boolean; error?: string }> {
    const h = this.handles.get(portId);
    if (h) {
      try {
        await h.close();
      } catch {
        /* best-effort */
      }
      this.handles.delete(portId);
    }
    return { ok: true };
  }

  async dispose(): Promise<void> {
    for (const id of [...this.handles.keys()]) await this.close(id);
  }
}

/** Minimal shape of the optional `serialport` SerialPort we use — avoids a type dep on the package. */
interface SerialLike {
  write(data: Buffer): void;
  close(cb: () => void): void;
  on(event: "data", cb: (chunk: Buffer) => void): void;
  on(event: "error", cb: (err: unknown) => void): void;
  once(event: "open", cb: () => void): void;
  once(event: "error", cb: (err: unknown) => void): void;
}
