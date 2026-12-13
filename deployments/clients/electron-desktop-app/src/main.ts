/**
 * Electron main process. Four jobs:
 *   1. Start the local host (packages/runtime/local-host/service.mjs startHost) and show the WORKBENCH it serves in a native
 *      window — the same client the browser loads, with scoped file access (files:*) and page zoom (view) added.
 *   2. Be this computer's one host while it runs: the local host's platform link (local-host/platform.mjs, old
 *      commandagi's HostManager) is the one connection to CommandAGI, built with what only this app has
 *      (host-bridge.ts: presentation windows, speaker, displays, clipboard/photo/notification grants; the local host
 *      shows its screen overlay in this app's overlay windows, overlay-window.ts)
 *      and its encrypted token store as the host account's secret store. Closing the window hides to the tray;
 *      the host keeps streaming until you sign out / quit.
 *   3. A tray menu to toggle availability, monetization and the agent-facing clipboard/notification/photo grants.
 *   4. One updater (workbench/updates.mjs over electron-updater): the renderer asks, and only a click downloads,
 *      installs or opens a download page.
 *
 * The window is one page on the local host's origin. Everything off that origin opens in the system browser; IPC
 * answers only that page's top frame.
 */
import "./ws-polyfill.js"; // must come first: installs globalThis.WebSocket for the embedded host
import {
  app,
  BrowserWindow,
  Menu,
  shell,
  Tray,
  ipcMain,
  dialog,
  net,
  desktopCapturer,
  powerMonitor,
  type IpcMainInvokeEvent,
} from "electron";
import type { HostPrinterDecl } from "@commandagi/computer-host-daemon";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { DesktopHost, hostModule, type PlatformLink, type HostAccount } from "./host-bridge.js";
import { overlayEmbedder } from "./overlay-window.js";
import * as oauth from "./oauth.js";
import {
  getPermissionsStatus,
  openAccessibilitySettings,
  openScreenRecordingSettings,
  requestAccessibility,
} from "./permissions.js";
import { trayIcon } from "./tray-icons.js";
import { serialChoices, chosenPortKey, checkedPortKey, type CheckedSerialDevice } from "./serial-ports.js";
import { pickLocale, setLocale, t, type MessageKey } from "./l10n.js";
import { listScoped, readScoped, writeScoped, appendScoped, removeScoped, removeFolderScoped, renameScoped, makeFolderScoped } from "./workbench/files.mjs";
import { createUpdates, feedBase, installKind, macSigned, type Updates } from "./workbench/updates.mjs";
import { windowKeeper } from "./workbench/window.mjs";
import { windowChrome, frameState, FRAME_EVENTS, FRAME_ACTS } from "./workbench/frame.mjs";
import { ipcCaller } from "./workbench/ipc.mjs";

const PROTOCOL = "commandagi";
// Must match electron-builder.yml exactly so Windows can attribute toast activation to this app.
const WINDOWS_APP_USER_MODEL_ID = "com.commandagi.desktop";
/** The workbench's background (packages/appkit/workbench/style.css), shown for the frame before it paints. */
const BACKGROUND = "#10181c";

/** What packages/runtime/local-host/service.mjs startHost() returns (the parts used here). */
interface LocalHost {
  url: string;
  link(): PlatformLink;
  account: HostAccount;
  close(): Promise<void>;
}

let tray: Tray | null = null;
let localHost: LocalHost | null = null;
let updates: Updates | null = null;
let quitting = false;
let shutdownComplete = false;
let shutdownTask: Promise<void> | null = null;
let clipboardTrayTimer: ReturnType<typeof setTimeout> | null = null;
// host is constructed in app.whenReady() — DesktopHost touches app.getPath() in its ctor.
let host: DesktopHost;

/** Folders the person picked in files:open this launch, by the id handed to the page. */
const roots = new Map<string, string>();
/** Serial ports the person chose in the native chooser; only those keep a device permission. */
const approvedPorts = new Set<string>();

/**
 * Where the workbench tree lives: the checkout in a dev run (this package is deployments/clients/electron-desktop-app),
 * the staged extra resource in a packaged app (scripts/stage-workbench.mjs → resources/workbench).
 */
function workbenchRoot(): string {
  if (process.env.COMMANDAGI_WORKBENCH_ROOT) return resolve(process.env.COMMANDAGI_WORKBENCH_ROOT);
  return app.isPackaged
    ? join(process.resourcesPath, "workbench")
    : resolve(app.getAppPath(), "..", "..", "..");
}

/** Start the local host from the workbench tree. It stays unbundled plain ESM: it finds the shell, seed and relay
 *  relative to its own file, so it is imported at runtime rather than folded into this CommonJS bundle.
 *  One host per machine (local-host/service.mjs): the app takes over from a background `commandagi daemon` and writes
 *  the host record. The host's platform link is the one connection to CommandAGI: it loads the computer-host module
 *  this app bundled, with this app's hooks, and its account keeps its key in this app's encrypted token store. */
async function startLocalHost(): Promise<LocalHost> {
  const entry = pathToFileURL(join(workbenchRoot(), "packages", "runtime", "local-host", "service.mjs")).href;
  const { startHost } = (await import(entry)) as {
    startHost(o: {
      owner: "desktop";
      port: number;
      onShutdown: () => void;
      platform: { available: null; hooks: DesktopHost["hooks"]; load: () => Promise<typeof hostModule> };
      computer: { overlayEmbedder: ReturnType<typeof overlayEmbedder> };
    }): Promise<LocalHost>;
  };
  const started = await startHost({
    owner: "desktop",
    port: 0,
    onShutdown: () => app.quit(),
    // `available: null`: the machine is offered as the person last chose (the tray), not forced on.
    platform: { available: null, hooks: host.hooks, load: async () => hostModule },
    // The local host's screen overlay (docs/computer-use.md) shows in this app's overlay windows.
    computer: { overlayEmbedder: overlayEmbedder(join(workbenchRoot(), "packages", "runtime", "local-host", "overlay", "page.html")) },
  });
  await host.attach(started.link(), started.account);
  return started;
}

function ownOrigin(url: string | undefined | null): boolean {
  if (!localHost || !url) return false;
  try {
    return new URL(url).origin === localHost.url;
  } catch {
    return false;
  }
}

/** Every IPC call must come from the workbench page itself: this window, its top frame, the local host's origin
 *  (workbench/ipc.mjs). A call whose document has since been replaced is "gone": not run, not answered. */
function authorize(event: IpcMainInvokeEvent): "trusted" | "gone" {
  const caller = ipcCaller(event, windows.current(), ownOrigin);
  if (caller === "untrusted") throw Error("untrusted IPC caller");
  return caller;
}

function rootFor(id: string): string {
  const root = roots.get(id);
  if (!root) throw Error("directory permission not granted");
  return root;
}

/** One authorized IPC handler. */
function handle(channel: string, fn: (...args: any[]) => unknown): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (authorize(event) === "gone") return undefined;
    return fn(...args);
  });
}

/**
 * Sign in via a loopback redirect (RFC 8252) — the native-app OAuth pattern that needs no OS
 * protocol registration, so it works identically in a dev run and packaged builds.
 * Binds an ephemeral 127.0.0.1 port, opens the system browser at the authorize URL, and waits for
 * the browser to redirect back to the loopback server with the code.
 */
async function signIn(): Promise<void> {
  let auth: oauth.LoopbackAuth;
  try {
    auth = await oauth.startLoopbackAuth();
  } catch (e) {
    console.error("[auth] failed to start loopback server:", e);
    send("auth:changed", { signedIn: false, error: String(e) });
    return;
  }
  console.log(
    `[auth] sign-in started — redirect_uri=${auth.redirectUri}, web=${oauth.WEB_URL}, api=${oauth.API_URL}`,
  );
  void shell.openExternal(auth.authorizeUrl);
  try {
    const { code, state } = await auth.waitForCallback();
    if (state !== auth.state) throw new Error("state_mismatch"); // CSRF guard
    const tokens = await oauth.exchangeCode(code, auth.verifier, auth.redirectUri);
    await host.setTokens(tokens);
    console.log("[auth] sign-in complete — tokens stored, host authorized");
    send("auth:changed", { signedIn: true });
  } catch (e) {
    console.error("[auth] sign-in failed:", e);
    send("auth:changed", { signedIn: false, error: String(e) });
  } finally {
    auth.close();
    refreshTray();
  }
}

/** Push to the workbench page (if it is open). */
function send(channel: string, payload: unknown): void {
  windows.current()?.webContents.send(channel, payload);
}

/**
 * A commandagi:// link names a page (commandagi://run/abc, commandagi://open/app/marketplace; a sign-in
 * callback, commandagi://oauth…, is the mobile app's and names none): the shell's own action opens the app showing it in a pane
 * (packages/appkit/workbench/page-links.js openTarget, app.js connectDeepLinks). Before the page has loaded, the link
 * waits and the page is loaded with the one-shot `?open=<link>`; after, it is sent over `shell:open` (preload onOpen).
 */
let pendingLink: string | null = process.argv.find((a) => a.startsWith(`${PROTOCOL}://`)) ?? null;
let pageLoaded = false;
function openLink(link: string): void {
  if (link.length > 2048) return;
  if (windows.current() && pageLoaded) send("shell:open", link);
  else pendingLink = link;
}

// Single-instance: a commandagi:// link on Windows/Linux arrives via second-instance.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    const link = argv.find((a) => a.startsWith(`${PROTOCOL}://`));
    if (link) openLink(link);
    showWindow();
  });
}

function registerProtocol(): void {
  // On Linux, setAsDefaultProtocolClient shells out to xdg-settings against an installed .desktop
  // entry — which doesn't exist for an unpackaged dev run, so it just prints "invalid application
  // name" to stderr and no-ops. Skip it in that case (page links need a packaged install).
  if (process.platform === "linux" && !app.isPackaged) return;
  if (process.defaultApp && process.argv.length >= 2) {
    app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [process.argv[1]!]);
  } else {
    app.setAsDefaultProtocolClient(PROTOCOL);
  }
}

/** Ask the person to pick one of `labels`; resolves the index, or -1 for cancel. */
async function choose(message: string, labels: string[]): Promise<number> {
  const win = windows.current();
  if (!win) return -1;
  const answer = await dialog.showMessageBox(win, {
    type: "question",
    message,
    buttons: [t("dialog.cancel"), ...labels],
    defaultId: 0,
    cancelId: 0,
  });
  return answer.response - 1;
}

/**
 * Device and media access for the workbench page. Nothing is granted silently: camera/microphone and serial ask once
 * per request, the serial port, Bluetooth device and screen are chosen by the person in a native chooser, and no
 * VID/PID or name matching picks a device on their behalf. Granting access authorizes no instrument run or purchase.
 */
function wirePermissions(w: BrowserWindow): void {
  const ses = w.webContents.session;
  const asked = ["media", "serial", "bluetooth", "display-capture"];
  ses.setPermissionCheckHandler((_wc, permission, origin) => ownOrigin(origin) && asked.includes(permission));
  ses.setPermissionRequestHandler(async (wc, permission, callback, details) => {
    if (wc !== w.webContents || !ownOrigin(details.requestingUrl) || !asked.includes(permission))
      return callback(false);
    const answer = await dialog.showMessageBox(w, {
      type: "question",
      buttons: [t("dialog.deny"), t("dialog.allow")],
      defaultId: 0,
      cancelId: 0,
      message: t("dialog.allowQuestion", { permission: t(`permission.${permission}` as MessageKey) }),
      detail: t("dialog.allowDetail"),
    });
    callback(answer.response === 1);
  });
  ses.on("select-serial-port", async (event, ports, wc, callback) => {
    event.preventDefault();
    if (wc !== w.webContents || !ownOrigin(wc.getURL())) return callback("");
    if (!ports.length) {
      await dialog.showMessageBox(w, { message: t("dialog.noSerial") });
      return callback("");
    }
    const choices = serialChoices(ports);
    const i = await choose(
      t("dialog.chooseSerial"),
      choices.map((c) => c.label),
    );
    const selected = choices[i]?.port;
    if (selected) approvedPorts.add(chosenPortKey(selected));
    callback(selected?.portId ?? "");
  });
  // The chooser authorizes the port; no silent VID/PID matching.
  ses.setDevicePermissionHandler(
    (details) =>
      details.deviceType === "serial" &&
      ownOrigin(details.origin) &&
      approvedPorts.has(checkedPortKey(details.device as CheckedSerialDevice)),
  );
  // Web Bluetooth (ESP32 camera pairing, BLE peripherals): Electron fires this repeatedly while it scans. Wait for
  // the scan to settle, then let the person pick; nothing found in 20 s cancels so requestDevice() rejects cleanly.
  type Scan = {
    devices: Electron.BluetoothDevice[];
    callback: (id: string) => void;
    timer?: ReturnType<typeof setTimeout>;
    deadline: ReturnType<typeof setTimeout>;
    picking: boolean;
  };
  let scan: Scan | null = null;
  const finish = (id: string) => {
    if (!scan) return;
    clearTimeout(scan.timer);
    clearTimeout(scan.deadline);
    const cb = scan.callback;
    scan = null;
    try {
      cb(id);
    } catch {
      /* request already resolved */
    }
  };
  const pick = async () => {
    if (!scan || scan.picking || !scan.devices.length) return;
    scan.picking = true;
    clearTimeout(scan.deadline);
    const list = scan.devices;
    const i = await choose(
      t("dialog.chooseBluetooth"),
      list.map((d) => `${d.deviceName || t("dialog.unnamedDevice")} ${d.deviceId}`),
    );
    finish(list[i]?.deviceId ?? "");
  };
  w.webContents.on("select-bluetooth-device", (event, devices, callback) => {
    event.preventDefault();
    if (!ownOrigin(w.webContents.getURL())) return callback("");
    if (!scan) scan = { devices, callback, deadline: setTimeout(() => finish(""), 20000), picking: false };
    else {
      scan.devices = devices;
      scan.callback = callback;
    }
    if (scan.picking) return;
    clearTimeout(scan.timer);
    scan.timer = setTimeout(() => void pick(), 1500);
  });
  // Our camera firmware uses app-layer PIN crypto, not link-layer pairing; the device was already chosen above.
  ses.setBluetoothPairingHandler((_details, cb) => cb({ confirmed: true }));
  // getDisplayMedia (recording a screen into a stream): the person picks the screen or window.
  ses.setDisplayMediaRequestHandler(
    (request, callback) => {
      if (!ownOrigin(request.frame?.url)) return callback({});
      desktopCapturer
        .getSources({ types: ["screen", "window"] })
        .then(async (sources) => {
          const i = await choose(
            t("dialog.chooseShare"),
            sources.map((s) => s.name),
          );
          const source = sources[i];
          callback(source ? { video: source } : {});
        })
        .catch(() => callback({}));
    },
    { useSystemPicker: true },
  );
}

async function createWindow(): Promise<void> {
  localHost = await startLocalHost();
  if (quitting) return;
  await windows.open();
}

/**
 * The one workbench window (workbench/window.mjs). Closing it hides it to the tray; if it is really closed (the page's
 * window.close(), which Electron honours without a cancellable `close`), the keeper forgets it and the tray or a
 * second instance opens a new one on the same local host — a destroyed window is never touched.
 */
const windows = windowKeeper<BrowserWindow>({
  canOpen: () => !quitting && localHost !== null,
  create: () => {
    const win = new BrowserWindow({
      width: 1530,
      height: 980,
      minWidth: 900,
      minHeight: 600,
      backgroundColor: BACKGROUND,
      title: "CommandAGI",
      // The workbench's tabs live in the title-bar region (workbench/frame.mjs, after jterm): macOS hides its title bar
      // and keeps the traffic lights; Linux and Windows have no frame, and the workbench draws the window's buttons. The
      // menu bar stays hidden on Linux/Windows (Alt shows it), macOS keeps its system menu.
      ...windowChrome(process.platform),
      autoHideMenuBar: true,
      webPreferences: {
        preload: join(app.getAppPath(), "dist", "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    pageLoaded = false;
    // No in-app popups; external links open in the system browser.
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https:\/\//.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (event, url) => {
      if (!ownOrigin(url)) {
        event.preventDefault();
        if (/^https:\/\//.test(url)) void shell.openExternal(url);
      }
    });
    wirePermissions(win);
    // The title bar draws the restore glyph while maximized and drops the traffic lights' inset in full screen.
    for (const event of FRAME_EVENTS) win.on(event as "maximize", () => send("frame:state", frameState(win)));
    // Closing hides to tray (keep the embedded host alive) unless the user quit explicitly.
    win.on("close", (e) => {
      if (!quitting) {
        e.preventDefault();
        win.hide();
      }
    });
    win.on("closed", () => {
      pageLoaded = false;
    });
    return win;
  },
  load: async (win) => {
    if (!localHost) throw Error("the local host is not running");
    // A deep link that arrived before the window (a cold start from commandagi://…) opens its app once the page is up.
    const initial = pendingLink;
    pendingLink = null;
    await win.loadURL(initial ? `${localHost.url}/?open=${encodeURIComponent(initial)}` : localHost.url);
    pageLoaded = true;
    if (pendingLink) openLink(pendingLink);
  },
});

function showWindow(): void {
  windows.show().catch((e) => console.error("[desktop] the window could not be opened:", e));
}

function refreshTray(): void {
  if (!tray) return;
  const s = host.getState();
  const signedIn = host.isSignedIn();
  const clipboardStatus = host.desktopClipboardStatus();
  const photoPickerStatus = host.desktopPhotoPickerStatus();
  const notificationStatus = host.userNotificationsStatus();
  if (!clipboardStatus.pendingGrant && clipboardTrayTimer) {
    clearTimeout(clipboardTrayTimer);
    clipboardTrayTimer = null;
  }
  // Filled glyph when actively serving (available or renting); outline otherwise.
  const isActive =
    signedIn && (s.available || s.rentalState === "renting" || s.rentalState === "online");
  tray.setImage(trayIcon(isActive));
  const menu = Menu.buildFromTemplate([
    { label: t("tray.open"), click: showWindow },
    { type: "separator" },
    signedIn
      ? { label: t(s.available ? "tray.computerAvailable" : "tray.computerOff"), enabled: false }
      : {
          label: t("tray.signIn"),
          click: () => void signIn(),
        },
    {
      label: t("tray.available"),
      type: "checkbox",
      checked: s.available,
      enabled: signedIn,
      click: (item) => void host.setAvailable(item.checked),
    },
    {
      label: s.activeRentals ? t("tray.monetizeRenting", { count: s.activeRentals }) : t("tray.monetize"),
      type: "checkbox",
      checked: s.monetize,
      enabled: signedIn,
      click: (item) => void host.setMonetize(item.checked),
    },
    {
      label: t("tray.clipboard"),
      submenu: [
        {
          label: t("tray.clipboardRead"),
          type: "checkbox",
          checked: clipboardStatus.readEnabled,
          enabled: signedIn,
          click: (item) => {
            void host.setDesktopClipboardReadEnabled(item.checked).then(refreshTray, (e) => console.error("[host]", e));
          },
        },
        {
          label: t("tray.clipboardWrite"),
          type: "checkbox",
          checked: clipboardStatus.writeEnabled,
          enabled: signedIn,
          click: (item) => {
            void host.setDesktopClipboardWriteEnabled(item.checked).then(refreshTray, (e) => console.error("[host]", e));
          },
        },
        { type: "separator" },
        {
          label: t("tray.clipboardSelect"),
          enabled: signedIn && s.direct === "live" && clipboardStatus.readEnabled,
          click: () => {
            try {
              const grant = host.selectDesktopClipboard();
              if (clipboardTrayTimer) clearTimeout(clipboardTrayTimer);
              clipboardTrayTimer = setTimeout(
                refreshTray,
                Math.max(0, grant.expiresAt - Date.now() + 50),
              );
            } catch (error) {
              console.error(
                "[clipboard] local selection failed:",
                error instanceof Error ? error.message : "desktop_clipboard_selection_failed",
              );
            }
            refreshTray();
          },
        },
        {
          label: clipboardStatus.pendingGrant
            ? t("tray.clipboardPending")
            : t("tray.clipboardNone"),
          enabled: false,
        },
        {
          label: t("tray.clipboardModel"),
          enabled: false,
        },
      ],
    },
    {
      label: t("tray.notifications"),
      submenu: [
        {
          label: t("tray.notificationsAllow"),
          type: "checkbox",
          checked: notificationStatus.enabled,
          enabled: signedIn,
          click: (item) => {
            void host.setUserNotificationsEnabled(item.checked).then(refreshTray, (e) => console.error("[host]", e));
          },
        },
        {
          label: t("tray.preview"),
          submenu: [
            {
              label: t("tray.previewGeneric"),
              type: "radio",
              checked: notificationStatus.previewMode === "generic",
              enabled: signedIn && notificationStatus.enabled,
              click: () => {
                void host.setUserNotificationPreviewMode("generic").then(refreshTray, (e) => console.error("[host]", e));
              },
            },
            {
              label: t("tray.previewTitle"),
              type: "radio",
              checked: notificationStatus.previewMode === "title-only",
              enabled: signedIn && notificationStatus.enabled,
              click: () => {
                void host.setUserNotificationPreviewMode("title-only").then(refreshTray, (e) => console.error("[host]", e));
              },
            },
            {
              label: t("tray.previewFull"),
              type: "radio",
              checked: notificationStatus.previewMode === "full",
              enabled: signedIn && notificationStatus.enabled,
              click: () => {
                void host.setUserNotificationPreviewMode("full").then(refreshTray, (e) => console.error("[host]", e));
              },
            },
          ],
        },
        {
          label: t("tray.sounds"),
          type: "checkbox",
          checked: notificationStatus.soundEnabled,
          enabled: signedIn && notificationStatus.enabled,
          click: (item) => {
            void host.setUserNotificationSoundEnabled(item.checked).then(refreshTray, (e) => console.error("[host]", e));
          },
        },
        { type: "separator" },
        {
          label:
            notificationStatus.previewMode === "generic"
              ? t("tray.previewGenericNote")
              : notificationStatus.previewMode === "title-only"
                ? t("tray.previewTitleNote")
                : t("tray.previewFullNote"),
          enabled: false,
        },
        {
          label: t("tray.history"),
          enabled: false,
        },
      ],
    },
    {
      label: t("tray.photo"),
      submenu: [
        {
          label: t("tray.photoChoose"),
          enabled:
            signedIn &&
            s.direct === "live" &&
            photoPickerStatus.pickerAvailable &&
            !photoPickerStatus.pickerBusy &&
            photoPickerStatus.pendingProposal !== null,
          click: () => {
            const proposalId = host.desktopPhotoPickerStatus().pendingProposal?.id;
            if (!proposalId) return;
            // The native tray click is the fresh owner gesture. Focus our window first so Electron
            // can parent the system dialog to a visible, CommandAGI-owned surface.
            showWindow();
            void host
              .selectDesktopPhoto(proposalId)
              .catch((error) => {
                console.error(
                  "[photo-picker] local selection failed:",
                  error instanceof Error ? error.message : "desktop_photo_picker_failed",
                );
              })
              .finally(refreshTray);
            refreshTray();
          },
        },
        {
          label: photoPickerStatus.pickerBusy
            ? t("tray.photoBusy")
            : photoPickerStatus.pendingProposal
              ? t("tray.photoPending")
              : t("tray.photoNone"),
          enabled: false,
        },
        {
          label: photoPickerStatus.grant
            ? t("tray.photoGrant")
            : t("tray.photoNoGrant"),
          enabled: false,
        },
        { type: "separator" },
        {
          label: t("tray.photoJpeg"),
          enabled: false,
        },
        {
          label: t("tray.photoPrivate"),
          enabled: false,
        },
      ],
    },
    { type: "separator" },
    // The tray is reachable when the window is not — a wedged renderer, a failed sign-in, a stream
    // that stopped. "Is it me or is it them" is the question that follows, and the status page is a
    // separate deployment so it can still answer it.
    { label: t("tray.status"), click: () => void shell.openExternal(oauth.STATUS_URL) },
    { type: "separator" },
    ...(signedIn
      ? [{ label: t("tray.signOut"), click: () => void host.signOut().then(refreshTray) }]
      : []),
    { label: t("tray.quit"), click: () => quit() },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(t("tray.tooltip", { direct: s.direct, rentals: s.rentalState }));
}

function createTray(): void {
  tray = new Tray(trayIcon(false));
  tray.on("click", showWindow);
  tray.on("right-click", refreshTray);
  refreshTray();
}

function wireIpc(): void {
  // ── Workbench: scoped files. Only inside a folder the person picked in files:open; see workbench/files.mjs for
  //    the path, symlink, size and atomicity rules.
  handle("files:open", async () => {
    const win = windows.current();
    if (!win) throw Error("no window");
    const result = await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"] });
    if (result.canceled || !result.filePaths.length) throw Error("directory selection cancelled");
    const directory = await realpath(result.filePaths[0]!);
    const id = randomUUID();
    roots.set(id, directory);
    return { id, name: basename(directory) };
  });
  handle("files:list", (id: string, relative: string) => listScoped(rootFor(id), relative));
  handle("files:read", (id: string, relative: string) => readScoped(rootFor(id), relative));
  // A write names the version it replaces (or null for a new file); another version is refused: "changed elsewhere".
  handle("files:write", (id: string, relative: string, bytes: Uint8Array, opts: { expect: string | null }) =>
    writeScoped(rootFor(id), relative, bytes, { expect: opts?.expect as string | null }));
  handle("files:append", (id: string, relative: string, bytes: Uint8Array, opts?: { expectSize?: number }) => appendScoped(rootFor(id), relative, bytes, opts ?? {}));
  handle("files:remove", (id: string, relative: string, opts?: { expect?: string }) =>
    removeScoped(rootFor(id), relative, opts?.expect === undefined ? {} : { expect: opts.expect }));
  handle("files:remove-folder", (id: string, relative: string) => removeFolderScoped(rootFor(id), relative));
  handle("files:rename", (id: string, from: string, to: string) => renameScoped(rootFor(id), from, to));
  handle("files:make-folder", (id: string, relative: string) => makeFolderScoped(rootFor(id), relative));
  // ── Updates (workbench/updates.mjs): the renderer asks; only its explicit clicks download, install or open a
  //    download page.
  // The title bar's window buttons (workbench/frame.mjs): the one workbench window's frame.
  for (const [channel, act] of Object.entries(FRAME_ACTS))
    handle(channel, () => {
      const win = windows.current();
      return win ? act(win) : null;
    });
  handle("updates:state", () => updates?.state() ?? null);
  handle("updates:check", () => updates?.check() ?? null);
  handle("updates:download", () => updates?.download() ?? null);
  handle("updates:install", () => {
    if (!updates) throw Error("updates unavailable");
    return updates.install();
  });
  handle("updates:open-download", () => {
    if (!updates) throw Error("updates unavailable");
    return updates.openDownload();
  });
  // ── This machine's host: the platform link's state and settings (host-bridge.ts).
  handle("host:getState", () => host.getState());
  handle("host:getConfig", () => host.getConfig());
  handle("host:setAvailable", (on: boolean) => host.setAvailable(!!on));
  handle("host:setMonetize", (on: boolean) => host.setMonetize(!!on));
  // macOS TCC permission walkthrough (screen recording + accessibility) — see permissions.ts. No-ops
  // reporting "granted" on Windows/Linux, which have no equivalent gate.
  handle("permissions:status", () => getPermissionsStatus());
  handle("permissions:requestAccessibility", () => requestAccessibility());
  handle("permissions:openScreenRecording", () => openScreenRecordingSettings());
  handle("permissions:openAccessibility", () => openAccessibilitySettings());
  // Named mounts — local-only, direct node:fs on this machine; never a network round trip. See host-bridge.ts.
  handle("namedMounts:list", () => host.listNamedMounts());
  handle("namedMounts:getVisibility", (mountId: string) => host.getNamedMountVisibility(mountId));
  handle(
    "namedMounts:setVisibility",
    (mountId: string, paths: { visiblePaths: string[]; writablePaths: string[] }) =>
      host.setNamedMountVisibility(mountId, paths),
  );
  handle("namedMounts:listDir", (mountId: string, relPath: string) =>
    host.listNamedMountDir(mountId, relPath),
  );
  handle("namedMounts:pickFolder", () => host.pickNamedMountFolder());
  handle("namedMounts:create", (root: string, label: string) => host.createNamedMount(root, label));
  // The fabricator (3D printer / laser / mill) this host optionally controls — see host-bridge.ts.
  handle("printer:get", () => host.getPrinterConfig());
  handle("printer:set", (decl: HostPrinterDecl | null) => host.setPrinterConfig(decl));
  handle("auth:isSignedIn", () => host.isSignedIn());
  // The account's key never reaches the page: the page calls the platform through the local host's platform door
  // (/platform/v1/*, local-host/account.mjs), which acts with it.
  handle("auth:setKey", (key: string) => host.setApiKey(key));
  handle("auth:signOut", () => host.signOut().then(refreshTray));
  handle("auth:signIn", () => signIn());
  // host.onState is wired in app.whenReady() (host is constructed there).
}

async function startUpdates(): Promise<void> {
  const packageType = (() => {
    try {
      return readFileSync(join(process.resourcesPath, "package-type"), "utf8").trim() || null;
    } catch {
      return null;
    }
  })();
  // A macOS copy replaces itself only when it is signed with a Developer ID (codesign prints its report to stderr).
  const signed = (() => {
    if (process.platform !== "darwin" || !app.isPackaged) return false;
    try {
      const bundle = resolve(process.execPath, "..", "..", "..");
      const r = spawnSync("/usr/bin/codesign", ["-dv", "--verbose=4", bundle], { encoding: "utf8", timeout: 10_000 });
      return macSigned(`${r.stdout ?? ""}\n${r.stderr ?? ""}`);
    } catch {
      return false;
    }
  })();
  let kind = installKind({
    packaged: app.isPackaged,
    platform: process.platform,
    env: process.env,
    execPath: process.execPath,
    exists: existsSync,
    packageType,
    signed,
  });
  let autoUpdater: unknown = null;
  if (kind.install === "auto")
    try {
      const m = (await import("electron-updater")) as { autoUpdater?: unknown; default?: { autoUpdater?: unknown } };
      autoUpdater = m.autoUpdater ?? m.default?.autoUpdater ?? null;
    } catch (e) {
      kind = {
        install: "manual",
        reason: `the updater could not load (${(e as Error).message}): download the new version`,
      };
    }
  const fetchText = async (url: string) => {
    const r = await net.fetch(url, { cache: "no-store" });
    if (!r.ok) throw Error(`${url}: HTTP ${r.status}`);
    return r.text();
  };
  updates = createUpdates({
    current: app.getVersion(),
    kind,
    platform: process.platform,
    arch: process.arch,
    packageType,
    autoUpdater,
    fetchText,
    emit: (s) => send("updates:state", s),
    openExternal: (url) => void shell.openExternal(url),
    // The feed this copy was built for (electron-builder.yml `publish`, written to resources/app-update.yml).
    base: feedBase(app.isPackaged ? readText(join(process.resourcesPath, "app-update.yml")) : null),
  });
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function quit(): void {
  // Tray and OS/menu quit must pass through the same awaited cleanup.
  app.quit();
}

app.on("open-url", (_e, url) => openLink(url)); // macOS deep link
app.on("window-all-closed", () => {
  /* keep running in the tray — do not quit on window close */
});
app.on("before-quit", (event) => {
  if (shutdownComplete) return;
  event.preventDefault();
  quitting = true;
  if (shutdownTask) return;
  if (clipboardTrayTimer) clearTimeout(clipboardTrayTimer);
  clipboardTrayTimer = null;
  roots.clear();
  // A copy started now must be able to run: "restart to update" (electron-updater) starts the new version before this
  // one has quit, and a copy that finds the lock held exits. It takes the local host over once this one has closed it.
  app.releaseSingleInstanceLock();
  shutdownTask = (async () => {
    try {
      await host?.stop();
    } catch {
      console.error("[desktop] host shutdown failed");
    }
    try {
      // Closes the server and removes this launch's ~/.commandagi/mcp.json.
      await localHost?.close();
    } catch {
      console.error("[desktop] local host shutdown failed");
    }
    shutdownComplete = true;
    app.quit();
  })();
});

// Electron's ready waits for nothing here: startup is one promise chain, never a top-level await.
app
  .whenReady()
  .then(async () => {
    if (quitting) return;
    setLocale(pickLocale(app.getPreferredSystemLanguages()));
    if (process.platform === "win32") app.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID);
    // Construct after the app is ready: DesktopHost reads app.getPath('userData') for tokens.enc. The local host
    // (and with it the platform link) starts in createWindow().
    host = new DesktopHost();
    let screenLocked = false;
    let suspended = false;
    const applyPrivateLifecycleState = () => {
      host.clearDesktopClipboardSelection();
      host.clearDesktopPhotoPickerState();
      host.setUserNotificationsLocked(screenLocked || suspended);
      refreshTray();
    };
    powerMonitor.on("lock-screen", () => {
      screenLocked = true;
      applyPrivateLifecycleState();
    });
    powerMonitor.on("unlock-screen", () => {
      screenLocked = false;
      applyPrivateLifecycleState();
    });
    powerMonitor.on("suspend", () => {
      suspended = true;
      applyPrivateLifecycleState();
    });
    powerMonitor.on("resume", () => {
      suspended = false;
      applyPrivateLifecycleState();
    });
    host.onUserNotificationActivated = showWindow;
    host.onDesktopPhotoPickerChanged = refreshTray;
    host.onState = (s) => {
      send("host:state", s);
      refreshTray();
    };
    registerProtocol();
    wireIpc();
    await startUpdates().catch((e) => console.error("[updates] unavailable", e));
    // Decrypt + refresh persisted tokens before the local host starts, so its platform link connects with a valid key.
    // The link connects in the background: a stale token's 401 is host state (lastError), never an unhandled rejection.
    await host.loadAuth();
    if (quitting) return;
    await createWindow();
    if (quitting) return;
    createTray();
  })
  .catch((e) => {
    // Also to the log: a dialog is invisible to a headless run or a person reading the log afterwards.
    console.error("[startup] CommandAGI could not start:", (e as Error)?.stack ?? e);
    dialog.showErrorBox(t("startup.failed"), String((e as Error)?.stack ?? e));
    app.quit();
  });
