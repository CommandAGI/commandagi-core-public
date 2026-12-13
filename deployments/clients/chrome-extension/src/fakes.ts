/**
 * Test doubles for the `chrome.*` seam. Recorders, not mocks with expectations: a test asserts on
 * the list of calls afterwards, so one fake serves cases that want different things from it.
 *
 * This file is imported only by `*.test.ts`. It is not excluded from the build by configuration —
 * nothing in `src/background.ts`, `src/popup.ts` or `src/robot.ts` imports it, so esbuild never
 * reaches it from an entry point and it cannot end up in `dist/`.
 */
import type {
  ChromeEvent,
  ChromeLike,
  ChromeTab,
  DebuggerApi,
  DebuggerTarget,
  IdentityApi,
  NativePort,
  RuntimeApi,
  StorageArea,
  TabsApi,
  WindowsApi,
} from "./chrome-api.js";

/** A recorded `sendCommand` call. */
export interface CdpCall {
  tabId: number;
  method: string;
  params: Record<string, unknown>;
}

export function fakeEvent<T extends (...args: never[]) => void>(): ChromeEvent<T> & {
  fire(...args: Parameters<T>): void;
} {
  const listeners: T[] = [];
  return {
    addListener: (l: T) => void listeners.push(l),
    removeListener: (l: T) => {
      const i = listeners.indexOf(l);
      if (i >= 0) listeners.splice(i, 1);
    },
    fire: (...args: Parameters<T>) => {
      for (const l of [...listeners]) (l as (...a: Parameters<T>) => void)(...args);
    },
  };
}

export interface FakeDebugger extends DebuggerApi {
  calls: CdpCall[];
  attached: number[];
  detached: number[];
  /** Answer for a given CDP method; anything unset resolves `{}`. */
  answers: Map<string, unknown>;
  /** Tab ids whose `attach` should reject, with this reason. */
  attachFailures: Map<number, string>;
  onDetach: ReturnType<typeof fakeEvent<(source: { tabId?: number }, reason: string) => void>>;
}

export function fakeDebugger(): FakeDebugger {
  const calls: CdpCall[] = [];
  const attached: number[] = [];
  const detached: number[] = [];
  const answers = new Map<string, unknown>();
  const attachFailures = new Map<number, string>();
  const onDetach = fakeEvent<(source: { tabId?: number }, reason: string) => void>();
  return {
    calls,
    attached,
    detached,
    answers,
    attachFailures,
    onDetach,
    attach: async (target: DebuggerTarget) => {
      const fail = attachFailures.get(target.tabId);
      if (fail) throw new Error(fail);
      attached.push(target.tabId);
    },
    detach: async (target: DebuggerTarget) => {
      detached.push(target.tabId);
    },
    sendCommand: async (target, method, params) => {
      calls.push({ tabId: target.tabId, method, params: params ?? {} });
      return answers.has(method) ? answers.get(method) : {};
    },
  };
}

export function fakeTabs(tabs: ChromeTab[] = []): TabsApi & {
  tabs: ChromeTab[];
  onRemoved: ReturnType<typeof fakeEvent<(tabId: number) => void>>;
} {
  const state = { tabs: [...tabs] };
  const onRemoved = fakeEvent<(tabId: number) => void>();
  return {
    get tabs() {
      return state.tabs;
    },
    set tabs(v: ChromeTab[]) {
      state.tabs = v;
    },
    onRemoved,
    query: async (info) => {
      if (info.active) return state.tabs.filter((t) => t.active);
      return [...state.tabs];
    },
    get: async (tabId) => {
      const t = state.tabs.find((x) => x.id === tabId);
      if (!t) throw new Error(`No tab with id: ${tabId}.`);
      // A page loads by the next look at its tab: it commits its url and says its title (`fakePageTitle`).
      if (t.status === "loading") Object.assign(t, { status: "complete", url: t.pendingUrl, pendingUrl: undefined, title: fakePageTitle(t.pendingUrl ?? "") });
      return t;
    },
    create: async (props) => {
      // A tab just made has not committed its url yet and has no title (Chrome's own order).
      const t: ChromeTab = { id: state.tabs.length + 1, pendingUrl: props.url, title: "", status: "loading" };
      state.tabs.push(t);
      return t;
    },
    update: async (tabId, props) => {
      const t = state.tabs.find((x) => x.id === tabId);
      if (!t) throw new Error(`No tab with id: ${tabId}.`);
      if (props.url) t.url = props.url;
      return t;
    },
    remove: async (tabId) => {
      state.tabs = state.tabs.filter((x) => x.id !== tabId);
    },
    reload: async () => {},
  };
}

export function fakeStorage(initial: Record<string, unknown> = {}): StorageArea & {
  bag: Record<string, unknown>;
} {
  const bag: Record<string, unknown> = { ...initial };
  return {
    bag,
    get: async (keys) => {
      const list = keys === null ? Object.keys(bag) : Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) if (k in bag) out[k] = bag[k];
      return out;
    },
    set: async (items) => void Object.assign(bag, items),
    remove: async (keys) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete bag[k];
    },
  };
}

export interface FakeNativePort extends NativePort {
  sent: unknown[];
  disconnected: boolean;
  onMessage: ReturnType<typeof fakeEvent<(message: unknown) => void>>;
  onDisconnect: ReturnType<typeof fakeEvent<() => void>>;
}

export function fakeNativePort(): FakeNativePort {
  const sent: unknown[] = [];
  const onMessage = fakeEvent<(message: unknown) => void>();
  const onDisconnect = fakeEvent<() => void>();
  const port = {
    sent,
    disconnected: false,
    onMessage,
    onDisconnect,
    postMessage: (m: unknown) => void sent.push(m),
    disconnect: () => {
      port.disconnected = true;
    },
  };
  return port;
}

export interface FakeRuntimeOptions {
  /** null ⇒ `connectNative` throws, the "no native host manifest" case. */
  port?: FakeNativePort | null;
  lastError?: { message?: string };
}

export function fakeRuntime(opts: FakeRuntimeOptions = {}): RuntimeApi & {
  port: FakeNativePort | null;
  sentMessages: unknown[];
} {
  const port = opts.port === undefined ? fakeNativePort() : opts.port;
  const sentMessages: unknown[] = [];
  return {
    port,
    sentMessages,
    lastError: opts.lastError,
    connectNative: () => {
      if (!port) throw new Error("Specified native messaging host not found.");
      return port;
    },
    getURL: (p: string) => `chrome-extension://fake/${p}`,
    sendMessage: async (m: unknown) => {
      sentMessages.push(m);
      return undefined;
    },
    onMessage: fakeEvent(),
    onInstalled: fakeEvent(),
    onStartup: fakeEvent(),
  };
}

export function fakeWindows(): WindowsApi & { created: string[] } {
  const created: string[] = [];
  return {
    created,
    create: async (props) => {
      created.push(props.url);
      return {};
    },
  };
}

/** `chrome.identity` whose window answers with `answer(url)`: the consent page's redirect, or a throw for a closed window. */
export function fakeIdentity(answer: (url: string) => Promise<string | undefined> = async () => undefined): IdentityApi & { opened: string[] } {
  const opened: string[] = [];
  return {
    opened,
    getRedirectURL: () => "https://iggedlcpmcoeinmhcmeldnakadgijjph.chromiumapp.org/",
    launchWebAuthFlow: async ({ url }) => {
      opened.push(url);
      return answer(url);
    },
  };
}

export interface FakeChrome extends ChromeLike {
  debugger: FakeDebugger;
  tabs: ReturnType<typeof fakeTabs>;
  runtime: ReturnType<typeof fakeRuntime>;
  windows: ReturnType<typeof fakeWindows>;
  storage: { local: ReturnType<typeof fakeStorage> };
}

/** The title the fake browser gives a page it loaded. */
export const fakePageTitle = (url: string): string => `Page at ${url ? new URL(url).host : "nowhere"}`;

export function fakeChrome(tabs: ChromeTab[] = []): FakeChrome {
  return {
    debugger: fakeDebugger(),
    tabs: fakeTabs(tabs),
    identity: fakeIdentity(),
    runtime: fakeRuntime(),
    windows: fakeWindows(),
    storage: { local: fakeStorage() },
  };
}
