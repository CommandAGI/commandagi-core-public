/**
 * THE SEAM. The exact slice of the `chrome.*` extension API this extension uses, declared
 * structurally, so every other module in `src/` takes a `ChromeLike` parameter instead of reaching
 * for a global.
 *
 * That is not a style preference — it is the only way this code can be tested at all. An extension's
 * real behaviour is observable only in a browser with it loaded, and a directory of plausible files
 * verified by nothing is exactly what the decision note said not to ship
 * (`docs/records/decisions/2026-08-19-what-a-chrome-extension-could-add.md`). So the split is:
 *
 *   • everything that DECIDES something — which tab is the machine's screen, what CDP command a
 *     control action becomes, whether the daemon is present, what a pairing link means — is a pure
 *     function over this seam and is tested against fakes in `*.test.ts`;
 *   • everything that genuinely needs Chrome — the attach itself, the trusted event actually landing
 *     on a page, the serial port opening — is marked `⟨needs real host⟩` and is honestly unverified
 *     here (the same convention `deployments/clients/computer-host-daemon/src/printer.ts` and `grbl.ts` use).
 *
 * Only the fields actually called appear below. A `@types/chrome` dependency would type the whole
 * surface and let a fake drift silently from what production reads; a hand-declared seam cannot,
 * because adding a call means adding it here first.
 */

/** A Chrome event with the one method this code needs. */
export interface ChromeEvent<T extends (...args: never[]) => void> {
  addListener(listener: T): void;
  removeListener?(listener: T): void;
}

/** `chrome.tabs` — enumeration only. Everything that DRIVES a page goes through the debugger. */
export interface ChromeTab {
  id?: number;
  title?: string;
  url?: string;
  /** The url a tab is loading before it commits (a tab just opened has no `url` yet). */
  pendingUrl?: string;
  active?: boolean;
  windowId?: number;
  /** Present on a discarded/frozen tab; such a tab cannot be attached to. */
  discarded?: boolean;
  /** `loading` until the page has loaded, then `complete`: its title is the page's from then. */
  status?: string;
}

export interface TabsApi {
  query(info: { active?: boolean; lastFocusedWindow?: boolean }): Promise<ChromeTab[]>;
  get(tabId: number): Promise<ChromeTab>;
  create(props: { url?: string; active?: boolean }): Promise<ChromeTab>;
  update(tabId: number, props: { url?: string; active?: boolean }): Promise<ChromeTab>;
  remove(tabId: number): Promise<void>;
  reload(tabId: number): Promise<void>;
  onRemoved: ChromeEvent<(tabId: number) => void>;
}

/**
 * `chrome.debugger` — the DevTools protocol, attached to a tab. This is the ONLY input path in this
 * extension: `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent` deliver events with
 * `isTrusted: true`, which content-script synthesis cannot, and many sites reject an untrusted one.
 */
export interface DebuggerTarget {
  tabId: number;
}

export interface DebuggerApi {
  attach(target: DebuggerTarget, requiredVersion: string): Promise<void>;
  detach(target: DebuggerTarget): Promise<void>;
  sendCommand(
    target: DebuggerTarget,
    method: string,
    commandParams?: Record<string, unknown>,
  ): Promise<unknown>;
  /** Fires when the user clicks "Cancel" on the debugging banner, or the tab goes away. */
  onDetach: ChromeEvent<(source: { tabId?: number }, reason: string) => void>;
}

/** `chrome.storage.local` — where the pairing credentials survive a service-worker eviction. */
export interface StorageArea {
  get(keys: string[] | string | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[] | string): Promise<void>;
}

/** One end of `chrome.runtime.connectNative`. */
export interface NativePort {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: ChromeEvent<(message: unknown) => void>;
  onDisconnect: ChromeEvent<() => void>;
}

export interface RuntimeApi {
  /** Throws (or yields a port that disconnects at once) when no native host manifest names us. */
  connectNative(application: string): NativePort;
  /** Set by Chrome when the last API call failed; read immediately after, per the platform contract. */
  lastError?: { message?: string };
  getURL(path: string): string;
  /** Popup/options page → service worker. */
  sendMessage(message: unknown): Promise<unknown>;
  /** Service worker ← popup/options page. Returning `true` keeps `sendResponse` alive for an async
   *  answer, which is the platform's contract and the single most commonly missed detail here. */
  onMessage: ChromeEvent<
    (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void
  >;
  onInstalled: ChromeEvent<() => void>;
  onStartup: ChromeEvent<() => void>;
}

/** `chrome.windows` — used only to open the robot page in its own window. */
export interface WindowsApi {
  create(props: {
    url: string;
    type?: "popup" | "normal";
    width?: number;
    height?: number;
  }): Promise<unknown>;
}

/** `chrome.identity` — only the sign-in window (`sign-in.ts`): its redirect address and the window itself. */
export interface IdentityApi {
  /** `https://<extension id>.chromiumapp.org/`: the one redirect the platform's client for this extension allows. */
  getRedirectURL(path?: string): string;
  /** Open the sign-in window; resolves with the address the consent page sent the browser to, rejects when closed. */
  launchWebAuthFlow(details: { url: string; interactive: boolean }): Promise<string | undefined>;
}

/** The whole of Chrome, as far as this extension is concerned. */
export interface ChromeLike {
  tabs: TabsApi;
  identity: IdentityApi;
  debugger: DebuggerApi;
  storage: { local: StorageArea };
  runtime: RuntimeApi;
  windows: WindowsApi;
}

/**
 * The native-messaging host the `background-service` registers
 * (`deployments/clients/computer-host-daemon/src/extension/install.ts` — `NATIVE_HOST_NAME`). Its presence on disk is
 * what tells this extension a daemon exists; see `daemon.ts`.
 */
export const NATIVE_HOST_NAME = "com.commandagi.host";

/**
 * The DevTools protocol version to attach with. 1.3 is the stable release channel version and is
 * what `Input.dispatchMouseEvent` / `Page.captureScreenshot` / `Accessibility.getFullAXTree` all live in.
 */
export const CDP_VERSION = "1.3";

/** Read the ambient `chrome` object. Throws rather than returning null: a module that got here
 *  outside an extension context has no honest degraded behaviour, only a silent no-op machine. */
export function ambientChrome(): ChromeLike {
  const g = globalThis as unknown as { chrome?: ChromeLike };
  if (!g.chrome?.runtime) {
    throw new Error("not running inside a Chrome extension context (no chrome.runtime)");
  }
  return g.chrome;
}
