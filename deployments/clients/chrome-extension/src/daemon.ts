/**
 * DEFER TO THE DAEMON. The fifth conclusion of the decision note, and the one that decides whether
 * this extension is a good citizen or a duplicate machine.
 *
 * `deployments/clients/computer-host-daemon` is a real host: input on the actual desktop (the local host's computer
 * driver), window enumeration,
 * filesystem, shell. Where it is installed, the ONE thing it cannot do is reach inside a page's DOM,
 * and it already has a seam for exactly that — `ExtensionTabProvider` (a host-core `TabProvider`)
 * talking through `ExtensionBridge` and the `com.commandagi.host` native-messaging relay. So where a
 * daemon exists, this extension is that provider's other end and registers NO machine of its own.
 * The alternative — a second `desktop` embodiment for the same physical computer, one of which can
 * click a page and one of which can click everything else — is a fleet the operator has to
 * disambiguate on every single action.
 *
 * ## How presence is detected, and why it looks the way it does
 *
 * `deployments/clients/computer-host-daemon/src/extension/native-host.ts` is the relay, and it is honest by
 * construction:
 *
 *  • No manifest on disk (no daemon ever installed) ⇒ `connectNative` yields a port that disconnects
 *    immediately with `lastError` "Specified native messaging host not found."
 *  • Manifest present but the daemon is not running ⇒ the relay starts, fails to reach the daemon's
 *    unix socket, answers our probe `{id, method:"ping"}` with `{id, error:"commandagi daemon not
 *    running"}`, and then exits when the socket closes.
 *  • Daemon running ⇒ the relay forwards the ping to `ExtensionBridge.handle`, which ignores messages
 *    whose id it did not originate ("hello / events / unknown — ignore"). So the probe gets NO reply
 *    and the port STAYS OPEN.
 *
 * Silence-plus-an-open-port is therefore the positive signal, which reads backwards until you notice
 * that the relay's own lifetime is the assertion: it exits the moment the daemon socket closes. A
 * port still open at the end of the probe window is a live socket to a live daemon.
 *
 * ⟨needs real host⟩ — the handshake against a real relay needs Chrome and a running daemon. What is
 * tested (`daemon.test.ts`) is the decision for every observation, and the RPC dispatch for every
 * method the daemon actually calls.
 */
import {
  NATIVE_HOST_NAME,
  type ChromeLike,
  type NativePort,
  type RuntimeApi,
} from "./chrome-api.js";
import { t } from "./i18n.js";
import { listBrowserTabs } from "./tabs.js";

/** What this extension does with its tab reach. */
export type DaemonRole = "defer" | "register";

/** What the probe saw. Every field is an observation, not a conclusion. */
export interface DaemonProbe {
  /** Could `connectNative` be called at all (a native host manifest naming us exists)? */
  portOpened: boolean;
  /** Is the port still open at the end of the probe window? */
  stillConnected: boolean;
  /** An error the relay replied with — i.e. the relay ran but could not reach a daemon. */
  pingError: string | null;
  /** Chrome's reason for a disconnect, when there was one. */
  disconnectReason: string | null;
}

export interface RoleDecision {
  role: DaemonRole;
  /** Operator-facing sentence. Shown in the popup, because "why is this browser not in my fleet"
   *  must be answerable without a debugger. */
  because: string;
}

/** The whole rule, as a pure function of what was observed. */
export function decideRole(probe: DaemonProbe): RoleDecision {
  if (!probe.portOpened) {
    return {
      role: "register",
      because: t("roleNoDesktop"),
    };
  }
  if (probe.pingError) {
    return {
      role: "register",
      because: t("roleNotRunning", probe.pingError),
    };
  }
  if (!probe.stillConnected) {
    return {
      role: "register",
      because: probe.disconnectReason
        ? t("roleBridgeClosedBecause", probe.disconnectReason)
        : t("roleBridgeClosed"),
    };
  }
  return {
    role: "defer",
    because: t("roleDefer"),
  };
}

export interface ProbeResult extends DaemonProbe {
  /** The live port when the probe ended connected — the RPC server takes it over. Null otherwise. */
  port: NativePort | null;
}

/**
 * Open the native port and watch it for `windowMs`.
 *
 * The window is a real cost: it delays going live by that much on a machine with no daemon. It is
 * kept short for that reason, and it is a WINDOW rather than a single round-trip because the
 * positive case produces no message to wait for.
 */
export async function probeDaemon(runtime: RuntimeApi, windowMs = 750): Promise<ProbeResult> {
  let port: NativePort;
  try {
    port = runtime.connectNative(NATIVE_HOST_NAME);
  } catch (err) {
    return {
      portOpened: false,
      stillConnected: false,
      pingError: null,
      disconnectReason: String(err),
      port: null,
    };
  }

  let disconnected = false;
  let disconnectReason: string | null = null;
  let pingError: string | null = null;

  port.onDisconnect.addListener(() => {
    disconnected = true;
    disconnectReason = runtime.lastError?.message ?? null;
  });
  port.onMessage.addListener((msg) => {
    const m = msg as { id?: unknown; error?: unknown };
    if (m && typeof m === "object" && m.id === PROBE_ID && m.error != null) {
      pingError = String(m.error);
    }
  });

  try {
    port.postMessage({ id: PROBE_ID, method: "ping", params: {} });
  } catch (err) {
    disconnected = true;
    disconnectReason = String(err);
  }

  await new Promise((r) => setTimeout(r, windowMs));

  const stillConnected = !disconnected && pingError === null;
  if (!stillConnected) {
    try {
      port.disconnect();
    } catch {
      /* already gone */
    }
  }
  return {
    portOpened: true,
    stillConnected,
    pingError,
    disconnectReason,
    port: stillConnected ? port : null,
  };
}

/** Request id of the probe ping. Fixed so the listener can recognise its own reply. */
const PROBE_ID = -1;

// ─── the daemon's end of the tab transport ───────────────────────────────────

/** A request the daemon sends us: `{id, method, params}`, per `ExtensionBridge.request`. */
export interface NativeRequest {
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

/** What the RPC needs from the browser: tab surfaces by id, plus the tab list. */
export interface RpcDeps {
  chrome: ChromeLike;
  /** Attach (or reuse) a debugger session on a tab, returning its `TabSurface`-shaped driver. */
  surface(tabId: number): Promise<{
    screenshot(): Promise<string | null>;
    domText(cap?: number): Promise<string | null>;
    viewport(): Promise<{ w: number; h: number }>;
    click(x: number, y: number): Promise<void>;
    type(text: string): Promise<void>;
    key(combo: string): Promise<void>;
    scroll(x: number, y: number, dy: number): Promise<void>;
  }>;
}

function tabIdOf(params: Record<string, unknown> | undefined): number {
  const raw = params?.tabId;
  const id = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(id)) throw new Error(`bad tab id '${String(raw)}'`);
  return id;
}

function num(v: unknown, d = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : d;
}

/**
 * Answer ONE daemon request.
 *
 * The method vocabulary is not invented here — it is exactly what `ExtensionTabProvider` and
 * `ExtensionTabSurface` in `deployments/clients/computer-host-daemon/src/extension/bridge.ts` call, with the same
 * parameter names and the same return shapes. Coordinates arrive in tab CSS pixels because
 * `HostClient.controlTab` has already rescaled out of the canonical 1280×800 wire, so nothing is
 * rescaled again on this path.
 *
 * The daemon's bridge also routes a much larger browser-context surface (bookmarks, history,
 * downloads, notifications, clipboard). None of it is implemented, and an unimplemented method
 * throws by NAME rather than returning an empty result — a bookmark search that silently answers
 * "no bookmarks" is a wrong answer, where `unsupported_method:bookmarks.search` is a to-do list.
 */
export async function dispatchNativeRequest(
  deps: RpcDeps,
  method: string,
  params?: Record<string, unknown>,
): Promise<unknown> {
  switch (method) {
    case "ping":
      return "pong";
    case "provider.status":
      return {
        provider: "commandagi-extension",
        transport: "chrome.debugger",
        // The honest capability claim, and the one that differs from what the daemon's bridge
        // header assumes: input here is TRUSTED, and a background tab can be captured.
        trustedInput: true,
        backgroundCapture: true,
      };
    case "tabs.list": {
      const tabs = await listBrowserTabs(deps.chrome);
      return tabs.map((t) => ({ id: Number(t.id), title: t.title, url: t.url }));
    }
    case "tabs.viewport":
      return (await deps.surface(tabIdOf(params))).viewport();
    case "tabs.capture": {
      const data = await (await deps.surface(tabIdOf(params))).screenshot();
      return data ? { data } : null;
    }
    case "tabs.domText": {
      const cap = typeof params?.cap === "number" ? params.cap : undefined;
      return (await deps.surface(tabIdOf(params))).domText(cap);
    }
    case "tabs.click": {
      await (await deps.surface(tabIdOf(params))).click(num(params?.x), num(params?.y));
      return true;
    }
    case "tabs.type": {
      await (await deps.surface(tabIdOf(params))).type(String(params?.text ?? ""));
      return true;
    }
    case "tabs.key": {
      await (await deps.surface(tabIdOf(params))).key(String(params?.key ?? ""));
      return true;
    }
    case "tabs.scroll": {
      await (
        await deps.surface(tabIdOf(params))
      ).scroll(num(params?.x), num(params?.y), num(params?.dy));
      return true;
    }
    default:
      throw new Error(`unsupported_method:${method}`);
  }
}

/**
 * Serve the daemon over an open native port for as long as it lives. Every request is answered —
 * with a result or with an error carrying the reason — because `ExtensionBridge.request` times out
 * after 10s on silence, and a timeout tells the operator nothing about what went wrong.
 */
export function serveDaemon(
  port: NativePort,
  deps: RpcDeps,
  onError?: (err: unknown) => void,
): void {
  port.onMessage.addListener((raw) => {
    const msg = raw as Partial<NativeRequest>;
    if (!msg || typeof msg !== "object" || typeof msg.id !== "number") return;
    if (typeof msg.method !== "string") {
      port.postMessage({ id: msg.id, error: "missing method" });
      return;
    }
    const id = msg.id;
    void dispatchNativeRequest(deps, msg.method, msg.params)
      .then((result) => port.postMessage({ id, result }))
      .catch((err: unknown) => {
        onError?.(err);
        port.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
      });
  });
}
