/**
 * What the desktop app adds to this machine's ONE host. The local host (packages/runtime/local-host/service.mjs)
 * runs the platform link (platform.mjs: old commandagi's HostManager, dialling out) for the background service,
 * `workbench:dev` and this app alike; the app is not a second host and runs no HostManager of its own. It hands the
 * link what only a desktop process has — {@link DesktopHost.hooks}: presentation windows, the
 * speaker, the display list, the clipboard / photo-picker / notification grants — and the module it bundled
 * ({@link hostModule}), and it drives the link's settings from the tray and the renderer (availability, monetize,
 * named mounts, the fabricator) through the link's `apply`, which saves them to host.json and reconciles.
 *
 * Credentials: the host has one account (local-host/account.mjs), and its key lives in host.json (owner's decision:
 * a plain 0600 file, not the OS keychain, so a copied folder stays signed in). An OAuth sign-in here hands the access
 * token to the account (`adopt`), exactly as a pasted key or a sign-in at the workbench page (PUT /platform.json)
 * keeps one, and a sign-out anywhere is the same account change; the platform link and the page's platform door both
 * act with it. The TokenStore (safeStorage) keeps only what OAuth needs to refresh that token near its expiry.
 */
import * as hostModule from "@commandagi/computer-host-daemon";
import {
  DesktopClipboardProvider,
  HostManager,
  UserNotificationsProvider,
  type DesktopClipboardGrantMetadata,
  type DesktopClipboardStatus,
  type HostState,
  type HostConfig,
  type HostPrinterDecl,
  type NamedMountDecl,
} from "@commandagi/computer-host-daemon";
import { app } from "electron";
import { join, sep } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import * as oauth from "./oauth.js";
import { pickFolder } from "./electron-folder-picker.js";
import { TokenStore, type StoredTokens } from "./token-store.js";
import { destroyOverlay } from "./overlay-window.js";
import {
  presentScene,
  stopPresent,
  presentFaceLevel,
  presentWhiteboard,
  destroyPresent,
} from "./present-window.js";
import { DesktopAudioSink } from "./audio-sink.js";
import { DesktopOutputProvider } from "./outputs.js";
import { electronDesktopClipboardBackend } from "./desktop-clipboard.js";
import { electronUserNotificationBackend } from "./user-notifications.js";
import {
  DesktopPhotoPickerSessionBridge,
  type DesktopPhotoPickerStatus,
  type DesktopPhotoSelectionGrantMetadata,
} from "./desktop-photo-picker.js";
import { electronDesktopPhotoPickerBackend } from "./electron-photo-picker.js";

/** The computer-host module this app bundled; the local host's platform link loads it instead of from the tree. */
export { hostModule };

/** Refresh the access token when it has less than this left, so the host never connects with an
 *  expired key. */
const REFRESH_SKEW_MS = 5 * 60 * 1000;

/** Max setTimeout delay (2^31-1 ms ≈ 24.8 days). Longer delays overflow the 32-bit timer and fire
 *  immediately, so we cap and re-arm. */
const MAX_TIMER_MS = 2 ** 31 - 1;

type UserNotificationPreviewMode = NonNullable<
  NonNullable<HostConfig["userNotifications"]>["previewMode"]
>;
type UserNotificationsStatus = ReturnType<UserNotificationsProvider["status"]>;
type HostManagerHooks = NonNullable<ConstructorParameters<typeof HostManager>[1]>;

/** The local host's platform link (packages/runtime/local-host/platform.mjs), as this app uses it. */
export interface PlatformLink {
  state: "linked" | "off" | "unavailable";
  reason?: string;
  getState(): HostState & { platform?: string; platformReason?: string };
  /** The link's settings with its secrets masked; null when the link is unavailable. */
  config(): HostConfig | null;
  apply(patch: Partial<HostConfig>): Promise<void>;
  onChange(fn: (s: HostState) => void): () => void;
  refreshOutputs(): Promise<void>;
}
type Credential = { api: string; apiKey: string | null; source: string | null };
/** The local host's account (packages/runtime/local-host/account.mjs), as this app uses it. */
export interface HostAccount {
  credential(): Promise<Credential>;
  signIn(apiKey: string): Promise<unknown>;
  signOut(): Promise<void>;
  adopt(apiKey: string): Promise<void>;
  onChange(fn: (c: Credential) => void): () => void;
}

const OFF: HostState = { available: false, monetize: false, direct: "off", rentalState: "off", activeRentals: 0 };

export class DesktopHost {
  private link: PlatformLink | null = null;
  private account: HostAccount | null = null;
  private state: HostState = OFF;
  /** Whether the host's account has a key now (from any of its sources), as last heard. */
  private keyed = false;
  private tokens: TokenStore;
  /** The OAuth access token this app last handed the account (loaded before the host starts). */
  private access: string | null = null;
  /** The token a startup refresh replaced, until the account has the new one. */
  private replaced: string | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private audioSink = new DesktopAudioSink();
  private outputs = new DesktopOutputProvider();
  private clipboard: DesktopClipboardProvider;
  private photoPicker: DesktopPhotoPickerSessionBridge;
  private userNotifications: UserNotificationsProvider;
  private userNotificationsUnlocked = true;

  constructor() {
    this.clipboard = new DesktopClipboardProvider({
      backend: electronDesktopClipboardBackend,
      policy: {
        readEnabled: () => this.cfg()?.desktopClipboard?.readEnabled === true,
        writeEnabled: () => this.cfg()?.desktopClipboard?.writeEnabled === true,
      },
    });
    this.photoPicker = new DesktopPhotoPickerSessionBridge({
      backend: electronDesktopPhotoPickerBackend,
      onStatusChanged: () => this.onDesktopPhotoPickerChanged?.(),
    });
    this.userNotifications = new UserNotificationsProvider({
      backend: electronUserNotificationBackend,
      policy: {
        enabled: () => this.cfg()?.userNotifications?.enabled === true,
        soundEnabled: () => this.cfg()?.userNotifications?.soundEnabled === true,
        previewMode: () => {
          const mode = this.cfg()?.userNotifications?.previewMode;
          return mode === "title-only" || mode === "full" ? mode : "generic";
        },
        unlocked: () => this.userNotificationsUnlocked,
      },
    });
    this.userNotifications.subscribe((event) => {
      if (event.event === "activated") this.onUserNotificationActivated?.();
    });
    // tokens.enc lives in userData (NOT the host config dir) — encrypted at rest.
    this.tokens = new TokenStore(join(app.getPath("userData"), "tokens.enc"));
    // Re-announce outputs to the live host when a monitor is plugged/unplugged.
    this.outputs.setHotplugHandler(() => void this.link?.refreshOutputs());
  }

  /**
   * The full native output surface the platform link's HostManager is built with: presented scenes on the real
   * displays (the screen overlay is the local host's: main.ts hands it the overlay windows), play audio / speak out of the speaker, enumerate monitors — the presence output plane
   * (docs/architecture/platform/PRESENCE.md) — and the clipboard, photo-picker and notification edge shims.
   */
  get hooks(): HostManagerHooks {
    return {
      onPresent: (program) => presentScene(program),
      onPresentStop: (payload) =>
        stopPresent(typeof payload?.outputId === "string" ? payload.outputId : undefined),
      onWhiteboard: (payload) => presentWhiteboard(payload),
      onSpeaking: (active) => this.driveMouth(active),
      audioSink: this.audioSink,
      outputs: this.outputs,
      edgeIntegrations: [this.clipboard, this.photoPicker, this.userNotifications],
    };
  }

  /** Called once the local host is up: its platform link and its account. */
  async attach(link: PlatformLink, account: HostAccount): Promise<void> {
    this.link = link;
    this.account = account;
    const held = (await account.credential()).apiKey;
    // An OAuth token refreshed before the host was up replaces the one it refreshed; a different key (pasted, or
    // signed in at the page) is the person's later choice and stays.
    if (this.access && this.replaced && held === this.replaced) await account.adopt(this.access).catch(() => {});
    this.replaced = null;
    this.keyed = Boolean((await account.credential()).apiKey);
    link.onChange((s) => {
      if (this.state.direct === "live" && s.direct !== "live") {
        this.clipboard.clearGrant();
        this.photoPicker.clearPrivateState();
        this.userNotifications.closeAll();
      }
      this.state = s;
      this.onState?.(s);
    });
    // A sign-out from anywhere (the tray, the renderer, the workbench page) ends what this app shows and shares.
    account.onChange((c) => {
      const was = this.keyed;
      this.keyed = Boolean(c.apiKey);
      if (was && !this.keyed) void this.signedOut();
      this.onState?.(this.state);
    });
    if (link.state === "unavailable") console.error("[host] the platform link is unavailable:", link.reason);
  }

  /** Subscribe to coalesced host state (tray + renderer both listen). */
  onState?: (s: HostState) => void;

  /** A click on a CommandAGI-owned OS notification brings the installed app to the foreground. */
  onUserNotificationActivated?: () => void;

  /** Proposal/grant changes refresh the native tray without exposing selection content. */
  onDesktopPhotoPickerChanged?: () => void;

  /** Oscillate a presented face's mouth while the machine is speaking; relax to closed when it stops. */
  private mouthTimer: ReturnType<typeof setInterval> | null = null;
  private driveMouth(active: boolean): void {
    if (this.mouthTimer) {
      clearInterval(this.mouthTimer);
      this.mouthTimer = null;
    }
    if (active) {
      let phase = 0;
      this.mouthTimer = setInterval(() => {
        phase += 0.6;
        presentFaceLevel(0.25 + 0.55 * Math.abs(Math.sin(phase)));
      }, 90);
    } else {
      presentFaceLevel(0);
    }
  }

  private cfg(): HostConfig | null {
    return this.link?.config() ?? null;
  }

  private linked(): PlatformLink {
    if (!this.link || this.link.state === "unavailable")
      throw new Error(`the platform link is ${this.link ? `unavailable: ${this.link.reason}` : "starting"}`);
    return this.link;
  }

  private async apply(patch: Partial<HostConfig>): Promise<void> {
    await this.linked().apply(patch);
  }

  getState(): HostState {
    return this.state;
  }

  /** The link's settings; secrets are never handed to the renderer (the link masks them). */
  getConfig(): HostConfig | null {
    return this.cfg();
  }

  desktopClipboardStatus(): DesktopClipboardStatus {
    return this.clipboard.status();
  }

  async setDesktopClipboardReadEnabled(enabled: boolean): Promise<DesktopClipboardStatus> {
    if (!enabled) this.clipboard.clearGrant();
    await this.apply({ desktopClipboard: { ...this.cfg()?.desktopClipboard, readEnabled: enabled } });
    return this.clipboard.status();
  }

  async setDesktopClipboardWriteEnabled(enabled: boolean): Promise<DesktopClipboardStatus> {
    await this.apply({ desktopClipboard: { ...this.cfg()?.desktopClipboard, writeEnabled: enabled } });
    return this.clipboard.status();
  }

  selectDesktopClipboard(): DesktopClipboardGrantMetadata {
    if (this.state.direct !== "live") throw new Error("desktop_clipboard_host_not_live");
    return this.clipboard.selectLocal();
  }

  clearDesktopClipboardSelection(): void {
    this.clipboard.clearGrant();
  }

  desktopPhotoPickerStatus(): DesktopPhotoPickerStatus {
    return this.photoPicker.status();
  }

  async selectDesktopPhoto(proposalId: string): Promise<DesktopPhotoSelectionGrantMetadata | null> {
    if (this.state.direct !== "live") throw new Error("desktop_photo_picker_host_not_live");
    return this.photoPicker.pickLocal(proposalId);
  }

  clearDesktopPhotoPickerState(): void {
    this.photoPicker.clearPrivateState();
  }

  userNotificationsStatus(): UserNotificationsStatus {
    return this.userNotifications.status();
  }

  async setUserNotificationsEnabled(enabled: boolean): Promise<UserNotificationsStatus> {
    if (!enabled) this.userNotifications.closeAll();
    await this.apply({ userNotifications: { ...this.cfg()?.userNotifications, enabled } });
    return this.userNotifications.status();
  }

  async setUserNotificationSoundEnabled(enabled: boolean): Promise<UserNotificationsStatus> {
    // Sound is subordinate to notification consent and cannot enable notifications implicitly.
    await this.apply({ userNotifications: { ...this.cfg()?.userNotifications, soundEnabled: enabled } });
    return this.userNotifications.status();
  }

  async setUserNotificationPreviewMode(
    previewMode: UserNotificationPreviewMode,
  ): Promise<UserNotificationsStatus> {
    this.userNotifications.closeAll();
    await this.apply({ userNotifications: { ...this.cfg()?.userNotifications, previewMode } });
    return this.userNotifications.status();
  }

  setUserNotificationsLocked(locked: boolean): void {
    this.userNotificationsUnlocked = !locked;
    if (locked) this.userNotifications.closeAll();
  }

  closeUserNotifications(): void {
    this.userNotifications.closeAll();
  }

  // ── NAMED MOUNTS: the folders this device offers, each `<device>/<label>` in the account's home (docs/addresses.md § mounts and clones) ──
  // Two separate concerns, deliberately on two separate paths: CONFIGURING which folders are visible (and
  // which folders exist as a mount at all) is 100% local (this machine's own owner, at this machine's own
  // keyboard, direct node:fs — never a network round trip), exactly like desktopClipboard/userNotifications
  // above; CONSUMING a mount (a Files browser, an agent) goes through the remote-host broker in
  // background-service/fsbroker.ts, DO→host, filtered by whatever visibility was last set here. Neither path
  // trusts the other's cache: the link's `apply()` (the same reconcile path `ports`/`exports` already use)
  // saves `namedMounts` and pushes it live into the running brokers.
  //
  // `namedMounts` always holds at least the pre-seeded default (whole-home-directory) entry — there is no
  // structurally separate "the one home mount" anymore, it's just `namedMounts[0]` by convention (id
  // `DEFAULT_MOUNT_ID`). Every method below is keyed by mount id so the settings tab can render one
  // visibility tree per configured mount, default included.

  /** Every configured named mount (id/root/label only — visibility is fetched per-mount below). */
  listNamedMounts(): { id: string; root: string; label: string }[] {
    return (this.cfg()?.namedMounts ?? []).map((m) => ({ id: m.id, root: m.root, label: m.label }));
  }

  /** The current visible/writable folder sets for one mount, relative to THAT MOUNT'S OWN root. */
  getNamedMountVisibility(mountId: string): { visiblePaths: string[]; writablePaths: string[] } {
    const m = this.cfg()?.namedMounts?.find((m) => m.id === mountId);
    return { visiblePaths: m?.visiblePaths ?? [], writablePaths: m?.writablePaths ?? [] };
  }

  /**
   * Replace one mount's visible/writable folder sets and reconcile the live broker. Collapses redundant
   * entries (a checked child under an already-checked parent grants nothing new) so the stored set stays
   * minimal and the settings tree's "this folder is covered by an ancestor" state matches what's actually
   * stored. `writablePaths` is narrowed to entries that are also visible — visibility is the prerequisite.
   */
  async setNamedMountVisibility(
    mountId: string,
    paths: { visiblePaths: string[]; writablePaths: string[] },
  ): Promise<void> {
    const visiblePaths = collapseRedundant(paths.visiblePaths.map(normMountRel));
    const writablePaths = collapseRedundant(paths.writablePaths.map(normMountRel)).filter((w) =>
      visiblePaths.some((v) => w === v || w.startsWith(v + "/")),
    );
    const namedMounts = (this.cfg()?.namedMounts ?? []).map((m) =>
      m.id === mountId ? { ...m, visiblePaths, writablePaths } : m,
    );
    await this.apply({ namedMounts });
  }

  /**
   * List one directory under a mount's own root FOR THE LOCAL SETTINGS UI — deliberately UNFILTERED by
   * that mount's visibility (the person setting visibility must see the real tree to choose from; the
   * filter exists for remote/agent reads, not for the owner configuring their own machine). Guarded to
   * stay within that mount's root; "" lists the mount's own root.
   */
  async listNamedMountDir(
    mountId: string,
    relPath: string,
  ): Promise<{ name: string; isDir: boolean }[]> {
    const m = this.cfg()?.namedMounts?.find((m) => m.id === mountId);
    if (!m) throw new Error("unknown_mount");
    const root = m.root || homedir();
    const rel = normMountRel(relPath);
    const abs = join(root, rel);
    if (abs !== root && !abs.startsWith(root + sep)) throw new Error("outside_mount");
    const names = await readdir(abs);
    const out: { name: string; isDir: boolean }[] = [];
    for (const name of names) {
      try {
        const s = await stat(join(abs, name));
        out.push({ name, isDir: s.isDirectory() });
      } catch {
        /* skip an entry we can't stat (perms/races) */
      }
    }
    return out.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
  }

  /** Open the native folder picker so the owner can choose a directory to mount. Null on cancel. Purely
   *  local — nothing is created or shared until {@link createNamedMount} is called with the result. */
  async pickNamedMountFolder(): Promise<string | null> {
    return pickFolder();
  }

  /**
   * Create a new named mount rooted at `root` (an absolute host directory, typically the result of
   * {@link pickNamedMountFolder}) and reconcile it live — default-deny, same as every mount, so this
   * grants nothing by itself. Once a folder in it is checked visible it is offered, and the link makes it
   * a folder `<device>/<label>` of the account's home (docs/addresses.md § mounts and clones).
   */
  async createNamedMount(
    root: string,
    label: string,
  ): Promise<{ id: string; root: string; label: string }> {
    const entry: NamedMountDecl = {
      id: randomUUID(),
      root,
      label: label.trim() || root,
      visiblePaths: [],
      writablePaths: [],
    };
    await this.apply({ namedMounts: [...(this.cfg()?.namedMounts ?? []), entry] });
    return { id: entry.id, root: entry.root, label: entry.label };
  }

  // ── FABRICATOR: the one 3D printer / laser / mill this host opts into controlling
  //  (docs/architecture/economy/ORG_ACTUATORS.md §5) — the same `HostPrinterDecl` the background service reads
  //  from `host.json`/`COMMANDAGI_PRINTER`. `buildPrinter` (printer.ts) is the only thing that reads `cfg.printer`,
  //  so setting it through the link's `apply()` is the whole change.

  /** The currently declared fabricator, or null if none is configured. */
  getPrinterConfig(): HostPrinterDecl | null {
    return this.cfg()?.printer ?? null;
  }

  /** Declare (or clear, with `null`) the fabricator this host controls. Reconciles live, though — like
   *  every other `apply()` caller here — a machine that is already streaming only picks up the new
   *  adapter on its next connect (toggle Available off/on), matching the existing named-mounts behavior. */
  async setPrinterConfig(decl: HostPrinterDecl | null): Promise<void> {
    await this.apply({ printer: decl ?? undefined });
  }

  isSignedIn(): boolean {
    return this.keyed;
  }

  /**
   * Load any persisted tokens and refresh them if near expiry, so the host's account has its key before the local
   * host (and its platform link) starts. Called once on startup.
   */
  async loadAuth(): Promise<void> {
    const stored = this.tokens.load();
    if (!stored) return;
    const fresh = await this.ensureFresh(stored);
    if (fresh.accessToken !== stored.accessToken) this.replaced = stored.accessToken;
    this.access = fresh.accessToken;
    this.scheduleRefresh(fresh);
  }

  /**
   * Complete an OAuth sign-in: persist tokens encrypted, then tell the host's account its key changed (the platform
   * link reconnects with it; the page's platform door acts with it). Called after a successful code exchange.
   */
  async setTokens(t: oauth.TokenResponse): Promise<void> {
    const stored: StoredTokens = {
      accessToken: t.access_token,
      refreshToken: t.refresh_token,
      expiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : undefined,
      scope: t.scope,
    };
    this.tokens.save(stored);
    this.access = stored.accessToken;
    this.scheduleRefresh(stored);
    await this.account?.adopt(stored.accessToken);
  }

  /** Sign out: the host's account forgets its key; {@link signedOut} ends what this app shows and shares. */
  async signOut(): Promise<void> {
    if (!this.account) throw new Error("the host is starting");
    await this.account.signOut();
  }

  /** What signing out ends here, whichever door it came through. */
  private async signedOut(): Promise<void> {
    this.stopRefresh();
    this.tokens.clear();
    this.access = null;
    destroyOverlay();
    destroyPresent();
    if (this.mouthTimer) {
      clearInterval(this.mouthTimer);
      this.mouthTimer = null;
    }
    this.clipboard.clearGrant();
    this.photoPicker.clearPrivateState();
    this.userNotifications.reset();
    await this.apply({
      available: false,
      monetize: false,
      desktopClipboard: { readEnabled: false, writeEnabled: false },
      userNotifications: { enabled: false, soundEnabled: false, previewMode: "generic" },
    }).catch((e) => console.error("[host] sign-out settings not applied:", e));
  }

  /** Manual key entry fallback (paste a `cagi_…` key): verified by the account, stored encrypted, no refresh token. */
  async setApiKey(apiKey: string): Promise<void> {
    if (!this.account) throw new Error("the host is starting");
    await this.account.signIn(apiKey);
  }

  async setAvailable(available: boolean): Promise<HostState> {
    if (!available) {
      this.clipboard.clearGrant();
      this.photoPicker.clearPrivateState();
      this.userNotifications.closeAll();
    }
    await this.apply({ available });
    return this.state;
  }

  /**
   * Toggle monetization. Enabling requires a rental embodiment: we register one against the API with the
   * account's key (POST /rental-embodiments), save the returned pollUrl + pollToken into config, then reconcile
   * so the StandbyLoop starts serving renters. Disabling just stops the loop.
   */
  async setMonetize(monetize: boolean): Promise<HostState> {
    const cfg = this.cfg();
    if (monetize) {
      const cred = await this.account?.credential();
      if (!cred?.apiKey) {
        // Surface as state rather than throwing across IPC.
        await this.apply({ monetize: false });
        return this.state;
      }
      // Only register once; reuse the saved poll credentials on subsequent toggles.
      if (!cfg?.pollUrl) {
        const reg = await this.registerRentalEmbodiment(cred.api, cred.apiKey, cfg?.embodimentName);
        await this.apply({ monetize, pollUrl: reg.pollUrl, pollToken: reg.token });
        return this.state;
      }
    }
    await this.apply({ monetize });
    return this.state;
  }

  /** Quitting: what this app painted goes away and the link closes with the local host. The person's choices —
   *  available, monetize — are left as saved in host.json, so the machine is offered again as they chose when the app
   *  starts (`available: null`); while it is closed the platform sees no live link, so nothing is served. Only the
   *  person (the tray) or signing out turns availability off. */
  async stop(): Promise<void> {
    this.stopRefresh();
    if (this.mouthTimer) {
      clearInterval(this.mouthTimer);
      this.mouthTimer = null;
    }
    destroyOverlay();
    destroyPresent();
    this.audioSink.dispose();
    this.clipboard.clearGrant();
    this.photoPicker.dispose();
    this.userNotifications.closeAll();
  }

  // ── internals ──────────────────────────────────────────────────────────────

  /** Register this computer as a rentable embodiment; returns the standby poll URL + runtime token. */
  private async registerRentalEmbodiment(
    api: string,
    apiKey: string,
    name: string | undefined,
  ): Promise<{ id: string; token: string; pollUrl: string }> {
    const res = await fetch(`${api.replace(/\/$/, "")}/v1/rental-embodiments`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ kind: "desktop", name }),
    });
    if (!res.ok) {
      throw new Error(`rental-embodiments registration failed: ${res.status}`);
    }
    return (await res.json()) as { id: string; token: string; pollUrl: string };
  }

  private stopRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
  }

  /** Refresh the access token if it is missing/expiring and a refresh token is available. */
  private async ensureFresh(stored: StoredTokens): Promise<StoredTokens> {
    const expiring =
      stored.expiresAt !== undefined && stored.expiresAt - Date.now() < REFRESH_SKEW_MS;
    if (!expiring || !stored.refreshToken) return stored;
    try {
      const t = await oauth.refresh(stored.refreshToken);
      const next: StoredTokens = {
        accessToken: t.access_token,
        refreshToken: t.refresh_token ?? stored.refreshToken,
        expiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : undefined,
        scope: t.scope ?? stored.scope,
      };
      this.tokens.save(next);
      return next;
    } catch {
      // Refresh failed (revoked / offline) — keep using the old token; the link will surface auth
      // errors if it is actually dead.
      return stored;
    }
  }

  /** Schedule a proactive refresh shortly before expiry so long-running sessions stay authorized. */
  private scheduleRefresh(stored: StoredTokens): void {
    this.stopRefresh();
    if (!stored.expiresAt || !stored.refreshToken) return;
    const untilRefresh = Math.max(0, stored.expiresAt - Date.now() - REFRESH_SKEW_MS);
    // setTimeout delays are stored in a 32-bit int; anything over ~24.8 days overflows and Node
    // clamps it to 1ms — which would fire the refresh immediately and loop. Our access tokens are
    // 90-day, so clamp to MAX_TIMER and just re-arm when that interval elapses (the token is still
    // valid, so this is a no-op re-check until we're actually within REFRESH_SKEW_MS of expiry).
    const delay = Math.min(untilRefresh, MAX_TIMER_MS);
    const armed = stored;
    this.refreshTimer = setTimeout(() => {
      void (async () => {
        if (Date.now() < (armed.expiresAt ?? 0) - REFRESH_SKEW_MS) {
          this.scheduleRefresh(armed); // clamp hop — not actually near expiry yet, re-arm
          return;
        }
        const next = await this.ensureFresh({ ...armed, expiresAt: Date.now() }); // force refresh
        if (next.accessToken !== this.access) {
          this.access = next.accessToken;
          await this.account?.adopt(next.accessToken);
        }
        this.scheduleRefresh(next);
      })();
    }, delay);
    this.refreshTimer.unref?.();
  }
}

/** Normalize a mount-relative path: no leading/trailing slashes, "" = that mount's own root. */
function normMountRel(p: string): string {
  return p.replace(/^\/+|\/+$/g, "");
}

/** Drop any entry that is a strict descendant of another entry in the same set — a checked child under
 *  an already-checked parent (or, mid-toggle, a stale deeper entry) grants nothing beyond the parent.
 *  `""` (the mount's own root) is the universal ancestor: if present, it alone survives. */
function collapseRedundant(paths: string[]): string[] {
  const uniq = [...new Set(paths)];
  if (uniq.includes("")) return [""];
  return uniq.filter((p) => !uniq.some((other) => other !== p && p.startsWith(other + "/")));
}
