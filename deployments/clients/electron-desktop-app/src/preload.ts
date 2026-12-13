/**
 * Preload bridge. Exposes one frozen `window.commandagi` to the workbench page the local host serves (main.ts):
 *   - files: scoped folder access (a folder the person picked; packages/runtime/adapters/files.js DesktopSource),
 *   - view: interface size (Settings → appearance),
 *   - updates: the one updater's state and explicit actions (workbench/updates.mjs),
 *   - frame: the window's own buttons and state, for the title bar the workbench draws (workbench/frame.mjs),
 *   - this machine's host: the platform link's state and settings (availability, monetization, sign-in, macOS
 *     permissions, named mounts, printer). The account's key never reaches the page (local-host/account.mjs).
 * The workbench feature-detects this object; in a browser it is simply absent. Every call is answered only for the
 * workbench page's top frame (main.ts authorize()).
 */
import { contextBridge, ipcRenderer, webFrame } from "electron";
import type { HostState, HostPrinterDecl } from "@commandagi/computer-host-daemon";
import type { PermissionsStatus } from "./permissions.js";
import type { UpdateState } from "./workbench/updates.mjs";
import type { FrameState } from "./workbench/frame.mjs";

function subscribe<T>(channel: string, cb: (v: T) => void): () => void {
  const handler = (_e: unknown, v: T) => cb(v);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api = Object.freeze({
  isDesktop: true as const,
  /** Host OS. */
  os: (process.platform === "darwin"
    ? "mac"
    : process.platform === "win32"
      ? "windows"
      : "linux") as "mac" | "windows" | "linux",
  /** A commandagi:// deep link while the app runs (main.ts openLink); the shell opens the page it names (app.js
   *  connectDeepLinks) — the address does not change. */
  onOpen: (fn: (link: string) => void) => {
    ipcRenderer.on("shell:open", (_e, link: unknown) => {
      if (typeof link === "string") fn(link);
    });
  },
  files: Object.freeze({
    open: () => ipcRenderer.invoke("files:open"),
    list: (root: string, path = "") => ipcRenderer.invoke("files:list", root, path),
    read: (root: string, path: string) => ipcRenderer.invoke("files:read", root, path),
    write: (root: string, path: string, bytes: Uint8Array, opts: { expect: string | null }) =>
      ipcRenderer.invoke("files:write", root, path, bytes, opts),
    append: (root: string, path: string, bytes: Uint8Array, opts?: { expectSize?: number }) =>
      ipcRenderer.invoke("files:append", root, path, bytes, opts),
    remove: (root: string, path: string, opts?: { expect?: string }) =>
      ipcRenderer.invoke("files:remove", root, path, opts),
    removeFolder: (root: string, path: string) => ipcRenderer.invoke("files:remove-folder", root, path),
    rename: (root: string, from: string, to: string) => ipcRenderer.invoke("files:rename", root, from, to),
    makeFolder: (root: string, path: string) => ipcRenderer.invoke("files:make-folder", root, path),
  }),
  // Interface size from Settings → appearance: real page zoom, clamped.
  view: Object.freeze({
    setZoom: (factor: number) => {
      const f = Number(factor);
      if (Number.isFinite(f)) webFrame.setZoomFactor(Math.min(1.5, Math.max(0.75, f)));
    },
  }),
  // The window's frame (app.js titleBar): minimize, maximize or restore, close; its state, and onState's unsubscribe.
  frame: Object.freeze({
    minimize: (): Promise<void> => ipcRenderer.invoke("frame:minimize"),
    toggleMaximize: (): Promise<void> => ipcRenderer.invoke("frame:toggle-maximize"),
    close: (): Promise<void> => ipcRenderer.invoke("frame:close"),
    state: (): Promise<FrameState | null> => ipcRenderer.invoke("frame:state"),
    onState: (fn: (s: FrameState) => void) => subscribe("frame:state", fn),
  }),
  // Updates: state and explicit actions only; onState returns its unsubscribe.
  updates: Object.freeze({
    state: (): Promise<UpdateState | null> => ipcRenderer.invoke("updates:state"),
    check: (): Promise<UpdateState | null> => ipcRenderer.invoke("updates:check"),
    download: (): Promise<UpdateState | null> => ipcRenderer.invoke("updates:download"),
    install: (): Promise<UpdateState> => ipcRenderer.invoke("updates:install"),
    openDownload: (): Promise<UpdateState> => ipcRenderer.invoke("updates:open-download"),
    onState: (fn: (s: UpdateState) => void) => subscribe("updates:state", fn),
  }),
  getState: (): Promise<HostState> => ipcRenderer.invoke("host:getState"),
  getConfig: () => ipcRenderer.invoke("host:getConfig"),
  setAvailable: (on: boolean): Promise<HostState> => ipcRenderer.invoke("host:setAvailable", on),
  setMonetize: (on: boolean): Promise<HostState> => ipcRenderer.invoke("host:setMonetize", on),
  isSignedIn: (): Promise<boolean> => ipcRenderer.invoke("auth:isSignedIn"),
  signIn: (): Promise<void> => ipcRenderer.invoke("auth:signIn"),
  signOut: (): Promise<void> => ipcRenderer.invoke("auth:signOut"),
  setApiKey: (key: string): Promise<void> => ipcRenderer.invoke("auth:setKey", key),
  /**
   * macOS TCC permission status/actions for the two OS-gated capabilities the embedded host needs
   * (Screen Recording, Accessibility). Windows/Linux always report "granted"; there is no equivalent gate there.
   */
  permissions: Object.freeze({
    status: (): Promise<PermissionsStatus> => ipcRenderer.invoke("permissions:status"),
    /** Triggers the native Accessibility prompt if not already trusted. Resolves the up-to-date
     *  trusted state (not necessarily "the user just granted it" — dismissing the prompt reports false). */
    requestAccessibility: (): Promise<boolean> =>
      ipcRenderer.invoke("permissions:requestAccessibility"),
    openScreenRecordingSettings: (): Promise<void> =>
      ipcRenderer.invoke("permissions:openScreenRecording"),
    openAccessibilitySettings: (): Promise<void> =>
      ipcRenderer.invoke("permissions:openAccessibility"),
  }),
  /** Subscribe to live host state pushes. Returns an unsubscribe fn. */
  onState: (cb: (s: HostState) => void) => subscribe("host:state", cb),
  onAuthChanged: (cb: (v: { signedIn: boolean; error?: string }) => void) =>
    subscribe("auth:changed", cb),
  /**
   * Named mounts: which folders of this computer a REMOTE read (a files browser, an agent) may reach — local IPC
   * only. `list` enumerates mounts (there is always the default, whole-home one); `listDir` walks a mount's real
   * tree for the owner; `getVisibility`/`setVisibility` read/write the default-deny per-folder consent;
   * `pickFolder` opens the native folder picker; `create` adds a mount rooted at a chosen folder (grants nothing).
   */
  namedMounts: Object.freeze({
    list: (): Promise<{ id: string; root: string; label: string }[]> =>
      ipcRenderer.invoke("namedMounts:list"),
    listDir: (mountId: string, relPath: string): Promise<{ name: string; isDir: boolean }[]> =>
      ipcRenderer.invoke("namedMounts:listDir", mountId, relPath),
    getVisibility: (
      mountId: string,
    ): Promise<{ visiblePaths: string[]; writablePaths: string[] }> =>
      ipcRenderer.invoke("namedMounts:getVisibility", mountId),
    setVisibility: (
      mountId: string,
      paths: { visiblePaths: string[]; writablePaths: string[] },
    ): Promise<void> => ipcRenderer.invoke("namedMounts:setVisibility", mountId, paths),
    pickFolder: (): Promise<string | null> => ipcRenderer.invoke("namedMounts:pickFolder"),
    create: (root: string, label: string): Promise<{ id: string; root: string; label: string }> =>
      ipcRenderer.invoke("namedMounts:create", root, label),
  }),
  /** The fabricator (3D printer / laser / mill) this host optionally controls — see host-bridge.ts. */
  printer: Object.freeze({
    get: (): Promise<HostPrinterDecl | null> => ipcRenderer.invoke("printer:get"),
    set: (decl: HostPrinterDecl | null): Promise<void> => ipcRenderer.invoke("printer:set", decl),
  }),
});

export type CommandAgiDesktopApi = typeof api;
contextBridge.exposeInMainWorld("commandagi", api);
