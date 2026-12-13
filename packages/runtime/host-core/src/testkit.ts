/**
 * Test doubles for host-core. Not shipped (excluded from the build tsconfig). A fake WebSocket that
 * mimics the browser/Node global surface HostClient uses, plus a routed fetch stub and a fake
 * Computer so the loop/client can be exercised without a real screen or network.
 */
import type {
  CaptureAdapter,
  CapturedFrame,
  InputAdapter,
  WindowInfo,
  WindowProvider,
} from "./adapters.js";
import { KEYBOARD_PAYLOAD_SCHEMAS, POINTER_PAYLOAD_SCHEMAS, WAIT_PAYLOAD_SCHEMAS, type ControlAction, type ControlSpec } from "./protocol.js";

type Listener = (ev: unknown) => void;

export class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  /** A socket to this URL is refused: it closes without ever opening (a retired machine's token). */
  static refuse: ((url: string) => boolean) | null = null;
  /**
   * A socket to this URL fails to open as Node 22's WebSocket reports a dial the network refuses: `error` alone, no
   * `close`, and the ready state left CONNECTING.
   */
  static refuseWithErrorOnly: ((url: string) => boolean) | null = null;
  /**
   * A socket to this URL opens and is dropped at once, as Node's WebSocket reports a socket the far side dropped with
   * no close frame (`drop`): the platform's object failing as it accepts the socket.
   */
  static dropAfterOpen: ((url: string) => boolean) | null = null;
  /** False: a new socket stays connecting until the test opens it (`openNow`). */
  static autoOpen = true;
  static reset(): void {
    FakeWebSocket.instances = [];
    FakeWebSocket.refuse = null;
    FakeWebSocket.refuseWithErrorOnly = null;
    FakeWebSocket.dropAfterOpen = null;
    FakeWebSocket.autoOpen = true;
  }
  static last(): FakeWebSocket {
    const ws = FakeWebSocket.instances.at(-1);
    if (!ws) throw new Error("no FakeWebSocket created yet");
    return ws;
  }

  url: string;
  readyState = 0;
  sent: string[] = [];
  /** Binary messages (the relay's push frames), apart from the JSON ones. */
  sentBinary: Uint8Array[] = [];
  closed = false;
  private listeners: Record<string, Listener[]> = {};

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
    queueMicrotask(() =>
      FakeWebSocket.refuse?.(url)
        ? this.close()
        : FakeWebSocket.refuseWithErrorOnly?.(url)
          ? this.emitErrorOnly()
          : FakeWebSocket.autoOpen
            ? this.openNow()
            : undefined,
    );
  }

  addEventListener(type: string, cb: Listener): void {
    (this.listeners[type] ??= []).push(cb);
  }
  removeEventListener(type: string, cb: Listener): void {
    this.listeners[type] = (this.listeners[type] ?? []).filter((l) => l !== cb);
  }
  send(data: string | Uint8Array): void {
    if (typeof data === "string") this.sent.push(data);
    else this.sentBinary.push(data);
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.emit("close", {});
  }

  openNow(): void {
    if (this.closed) return;
    this.readyState = 1;
    this.emit("open", {});
    if (FakeWebSocket.dropAfterOpen?.(this.url)) queueMicrotask(() => this.drop());
  }
  /** Node's report of a socket dropped with no close frame: an ErrorEvent with no words, then close 1006. */
  drop(): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.emit("error", { type: "error", message: "", error: new TypeError(""), toString: () => "[object ErrorEvent]" });
    this.emit("close", { code: 1006, reason: "", wasClean: false });
  }
  /** Node 22's report of a refused dial: `error`, no `close`, still CONNECTING. */
  emitErrorOnly(): void {
    if (this.closed) return;
    this.emit("error", { message: "Received network error or non-101 status code." });
  }
  /** Simulate an inbound DO→host message. */
  pushMessage(obj: unknown): void {
    this.emit("message", { data: JSON.stringify(obj) });
  }
  /** All host→DO messages sent so far, parsed. */
  outbound<T = Record<string, unknown>>(): T[] {
    return this.sent.map((s) => JSON.parse(s) as T);
  }
  private emit(type: string, ev: unknown): void {
    for (const cb of this.listeners[type] ?? []) cb(ev);
  }
}

export function installFakeWebSocket(): () => void {
  const orig = (globalThis as { WebSocket?: unknown }).WebSocket;
  (globalThis as { WebSocket?: unknown }).WebSocket = FakeWebSocket as unknown;
  FakeWebSocket.reset();
  return () => {
    (globalThis as { WebSocket?: unknown }).WebSocket = orig;
  };
}

/** A minimal Response-like object. */
function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

export interface RouteHandler {
  (url: string, init?: RequestInit): unknown;
}

/** Build a fetch stub that routes by URL substring → handler returning the JSON body. */
export function routedFetch(routes: Record<string, RouteHandler>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    for (const [key, handler] of Object.entries(routes)) {
      if (url.includes(key)) return jsonResponse(handler(url, init));
    }
    return jsonResponse({ error: "no route" }, false, 404);
  }) as typeof fetch;
}

export function delay(ms = 0): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * The fake's declared controls: pointer, keyboard and waits on three channels, as a browser tab or a phone declares
 * them (a real computer declares one `computer` channel: packages/domain/world/protocols/computer-use.js).
 */
export const FAKE_INPUT_CONTROLS: readonly ControlSpec[] = [
  { channelId: "pointer", kind: "pointer", label: "Pointer", actions: ["click", "double_click", "right_click", "middle_click", "move", "scroll"], payloadSchema: POINTER_PAYLOAD_SCHEMAS },
  { channelId: "keyboard", kind: "keyboard", label: "Keyboard", actions: ["type", "key"], payloadSchema: KEYBOARD_PAYLOAD_SCHEMAS },
  { channelId: "ctrl", kind: "ctrl", label: "Control", actions: ["wait"], payloadSchema: WAIT_PAYLOAD_SCHEMAS },
];

/** A scriptable fake capture+input+window embodiment that records calls and returns canned data. */
export class FakeComputer implements CaptureAdapter, InputAdapter, WindowProvider {
  readonly controls = FAKE_INPUT_CONTROLS;
  executed: ControlAction[] = [];
  execCalls: string[] = [];
  fsReads: string[] = [];
  windows: WindowInfo[] = [{ id: "w1", title: "Terminal" }];

  private frame(w = 100, h = 80): CapturedFrame {
    return { base64: "AAAA", mime: "image/jpeg", width: w, height: h };
  }
  async screenshot(): Promise<CapturedFrame> {
    return this.frame();
  }
  async execute(action: ControlAction): Promise<void> {
    this.executed.push(action);
  }
  async fsRead(path: string): Promise<string> {
    this.fsReads.push(path);
    return `contents of ${path}`;
  }
  async fsWrite(path: string): Promise<string> {
    return `wrote ${path}`;
  }
  async fsList(path: string): Promise<string> {
    return `listing of ${path}`;
  }
  async exec(command: string): Promise<string> {
    this.execCalls.push(command);
    return `ran ${command}`;
  }
  async listWindows(): Promise<WindowInfo[]> {
    return this.windows;
  }
  async findWindow(match: string): Promise<WindowInfo | null> {
    return this.windows.find((w) => w.title.toLowerCase().includes(match.toLowerCase())) ?? null;
  }
  async captureWindow(): Promise<CapturedFrame | null> {
    return this.frame();
  }
}
