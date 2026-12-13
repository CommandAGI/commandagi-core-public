/**
 * ExtensionBridge — the daemon side of the companion-extension transport (docs/architecture/platform/SURFACES.md §2b).
 *
 * Shape (the Claude Code pattern): the browser extension connects to a **native messaging host**
 * (`com.commandagi.host`) that Chrome spawns; that tiny process (`native-host.ts`) just relays
 * frames to the RUNNING daemon over a local socket. This class is the daemon's end:
 *
 *   extension ⇄ (4-byte-LE frames over stdio) ⇄ native-host ⇄ (ndjson over local socket) ⇄ here
 *
 * Loopback-only by construction: a unix domain socket in the config dir (0700) on POSIX, a named
 * pipe on Windows. Requests are id-correlated `{id, method, params}` → `{id, result|error}`,
 * mirroring the extension's tool_request/tool_response protocol.
 *
 * `ExtensionTabProvider` then exposes the bridge as a host-core {@link TabProvider}, so stream_tab
 * falls back to it when no CDP debug port is open — tab surfaces look identical upstream.
 */
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import type {
  EdgeIntegrationEvent,
  EdgeIntegrationProvider,
  TabListing,
  TabProvider,
  TabSurface,
} from "@commandagi/host-core";
import {
  MAX_ACTIVE_USER_NOTIFICATIONS,
  MAX_USER_NOTIFICATION_BODY_CODE_POINTS,
  MAX_USER_NOTIFICATION_TITLE_CODE_POINTS,
  MAX_USER_NOTIFICATION_UTF8_BYTES,
  USER_NOTIFICATION_HOUR_LIMIT,
  USER_NOTIFICATION_MINUTE_LIMIT,
  normalizeUserNotificationText,
} from "../edge/user-notifications.js";

/** Where the native-host relay finds the daemon. Stable per user, never world-accessible. */
export function defaultSocketPath(): string {
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\commandagi-extension-${process.env.USERNAME ?? "host"}`;
  }
  const base =
    process.env.COMMANDAGI_CONFIG_DIR ||
    (process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support", "CommandAGI")
      : join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "commandagi"));
  return shortSocketPath(join(base, "extension.sock"));
}

/**
 * A Unix socket's path fits in `sockaddr_un.sun_path` (108 bytes on Linux, 104 on macOS, the terminating NUL
 * included) or `listen` fails — as `EADDRINUSE` on Linux, which reads like another host running. A config folder
 * deep enough (a long `XDG_CONFIG_HOME`, a long home) puts the socket past it. Such a path is replaced by one in a
 * per-user folder under /tmp named by a hash of the long path, so the daemon and the native-host relay (which both
 * call {@link defaultSocketPath} with the same environment) still meet, and two config folders never share one.
 */
export function shortSocketPath(path: string, uid = process.getuid?.() ?? 0): string {
  if (Buffer.byteLength(path) < 104) return path;
  const hash = createHash("sha256").update(path).digest("hex").slice(0, 16);
  return join("/tmp", `commandagi-${uid}`, `ext-${hash}.sock`);
}

/** The socket's folder, made 0700. The shared-/tmp one of {@link shortSocketPath} is refused when another user owns
 *  it or it is not a plain folder (a symlink planted there), and made private again if it is not. */
function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!dir.startsWith("/tmp/commandagi-")) return;
  const st = lstatSync(dir);
  const uid = process.getuid?.();
  if (!st.isDirectory() || (uid !== undefined && st.uid !== uid))
    throw new Error(`${dir} is not this user's own folder: the extension bridge will not listen there`);
  if ((st.mode & 0o077) !== 0) chmodSync(dir, 0o700);
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const REQUEST_TIMEOUT_MS = 10_000;

export class ExtensionBridge {
  private server: Server | null = null;
  private link: Socket | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private eventListeners = new Map<string, Set<(event: ExtensionIntegrationEvent) => void>>();
  readonly socketPath: string;
  private onError?: (err: unknown) => void;

  constructor(opts: { socketPath?: string; onError?: (err: unknown) => void } = {}) {
    this.socketPath = opts.socketPath ?? defaultSocketPath();
    this.onError = opts.onError;
  }

  /** Start listening for the native-host relay. Idempotent; never throws (degrades to "no bridge"). */
  start(): void {
    if (this.server) return;
    try {
      if (process.platform !== "win32") {
        ensurePrivateDir(dirname(this.socketPath));
        rmSync(this.socketPath, { force: true }); // stale socket from a previous run
      }
      const server = createServer((sock) => this.accept(sock));
      server.on("error", (err) => this.onError?.(err));
      server.listen(this.socketPath);
      this.server = server;
    } catch (err) {
      this.onError?.(err);
      this.server = null;
    }
  }

  stop(): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("bridge stopped"));
    }
    this.pending.clear();
    this.link?.destroy();
    this.link = null;
    this.server?.close();
    this.server = null;
    if (process.platform !== "win32") rmSync(this.socketPath, { force: true });
  }

  /** Is an extension currently connected through a native-host relay? */
  connected(): boolean {
    return this.link != null && !this.link.destroyed;
  }

  private accept(sock: Socket): void {
    // Newest relay wins (Chrome restarts spawn a fresh host process).
    this.link?.destroy();
    this.link = sock;
    let carry = "";
    sock.on("data", (chunk) => {
      carry += chunk.toString("utf8");
      for (;;) {
        const nl = carry.indexOf("\n");
        if (nl < 0) break;
        const line = carry.slice(0, nl);
        carry = carry.slice(nl + 1);
        if (!line.trim()) continue;
        try {
          this.handle(JSON.parse(line) as Record<string, unknown>);
        } catch (err) {
          this.onError?.(err);
        }
      }
    });
    const drop = () => {
      if (this.link === sock) this.link = null;
    };
    sock.on("close", drop);
    sock.on("error", (err) => {
      this.onError?.(err);
      drop();
    });
  }

  private handle(msg: Record<string, unknown>): void {
    if (msg.type === "edge-event") {
      const event = parseExtensionIntegrationEvent(msg);
      if (event) {
        for (const listener of this.eventListeners.get(event.integration) ?? []) listener(event);
      }
      return;
    }
    const id = typeof msg.id === "number" ? msg.id : undefined;
    if (id === undefined || !this.pending.has(id)) return; // hello / events / unknown — ignore
    const p = this.pending.get(id)!;
    this.pending.delete(id);
    clearTimeout(p.timer);
    if (msg.error != null) p.reject(new Error(String(msg.error)));
    else p.resolve(msg.result);
  }

  /** Send a request to the extension and await its response. */
  request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    const link = this.link;
    if (!link || link.destroyed) {
      return Promise.reject(
        new Error(
          "companion extension not connected (install it and keep Chrome running — see docs/architecture/platform/SURFACES.md §2b)",
        ),
      );
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`extension request '${method}' timed out`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      link.write(JSON.stringify({ id, method, params: params ?? {} }) + "\n");
    });
  }

  /** Subscribe to bounded, permission-filtered browser observations from the extension. */
  subscribe(listener: (event: BrowserExtensionEvent) => void): () => void {
    return this.subscribeIntegration("browser-context", ({ integration: _integration, ...event }) =>
      listener(event as BrowserExtensionEvent),
    );
  }

  /** Subscribe to one semantic integration without coupling the transport to its event vocabulary. */
  subscribeIntegration(
    integration: string,
    listener: (event: ExtensionIntegrationEvent) => void,
  ): () => void {
    const listeners = this.eventListeners.get(integration) ?? new Set();
    listeners.add(listener);
    this.eventListeners.set(integration, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.eventListeners.delete(integration);
    };
  }
}

export interface ExtensionIntegrationEvent {
  integration: string;
  event: string;
  payload: Record<string, unknown>;
  observedAt?: number;
  id?: string;
}

export interface BrowserExtensionEvent extends Omit<
  ExtensionIntegrationEvent,
  "integration" | "event"
> {
  integration?: "browser-context";
  event: "tab-changed" | "download-changed";
}

function parseExtensionIntegrationEvent(
  msg: Record<string, unknown>,
): ExtensionIntegrationEvent | null {
  if (typeof msg.integration !== "string" || !msg.integration || msg.integration.length > 128)
    return null;
  if (typeof msg.event !== "string" || !msg.event || msg.event.length > 128) return null;
  if (!msg.payload || typeof msg.payload !== "object" || Array.isArray(msg.payload)) return null;
  return {
    integration: msg.integration,
    event: msg.event,
    payload: msg.payload as Record<string, unknown>,
    ...(typeof msg.observedAt === "number" && Number.isFinite(msg.observedAt)
      ? { observedAt: msg.observedAt }
      : {}),
    ...(typeof msg.eventId === "string" ? { id: msg.eventId.slice(0, 512) } : {}),
  };
}

interface ExtensionRequester {
  connected(): boolean;
  request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  subscribe(listener: (event: BrowserExtensionEvent) => void): () => void;
  subscribeIntegration(
    integration: string,
    listener: (event: ExtensionIntegrationEvent) => void,
  ): () => void;
}

export interface BrowserOperationRoute {
  method: string;
  params: Record<string, unknown>;
}

const TAB_ACTIONS = new Map<string, string>([
  ["current", "tabs.current"],
  ["list", "tabs.list"],
  ["get", "tabs.get"],
  ["create", "tabs.create"],
  ["update", "tabs.update"],
  ["remove", "tabs.remove"],
  ["reload", "tabs.reload"],
  ["windows.list", "windows.list"],
  ["windows.get", "windows.get"],
  ["windows.create", "windows.create"],
  ["windows.update", "windows.update"],
  ["windows.remove", "windows.remove"],
  ["groups.list", "groups.list"],
  ["groups.get", "groups.get"],
  ["groups.create", "groups.create"],
  ["groups.update", "groups.update"],
  ["groups.move", "groups.move"],
  ["groups.ungroup", "groups.ungroup"],
]);

const PAGE_ACTIONS = new Map<string, string>([
  ["extract", "page.extract"],
  ["selection", "page.selection"],
  ["capture", "tabs.capture"],
  ["viewport", "tabs.viewport"],
]);

const INTERACTION_ACTIONS = new Map<string, string>([
  ["navigate", "tabs.navigate"],
  ["click", "tabs.click"],
  ["type", "tabs.type"],
  ["key", "tabs.key"],
  ["scroll", "tabs.scroll"],
]);
const ELEMENT_ACTIONS = new Set(["click", "focus", "setValue", "scrollIntoView", "selectOption"]);

const LIBRARY_READ_ACTIONS = new Map<string, string>([
  ["bookmarks.search", "bookmarks.search"],
  ["bookmarks.tree", "bookmarks.tree"],
  ["history.search", "history.search"],
  ["history.visits", "history.visits"],
  ["downloads.search", "downloads.search"],
  ["sessions.recent", "sessions.recent"],
  ["sessions.embodiments", "sessions.embodiments"],
]);

const LIBRARY_WRITE_ACTIONS = new Map<string, string>([
  ["bookmarks.create", "bookmarks.create"],
  ["bookmarks.update", "bookmarks.update"],
  ["bookmarks.move", "bookmarks.move"],
  ["bookmarks.remove", "bookmarks.remove"],
  ["history.deleteUrl", "history.deleteUrl"],
  ["history.deleteRange", "history.deleteRange"],
  ["downloads.download", "downloads.download"],
  ["downloads.pause", "downloads.pause"],
  ["downloads.resume", "downloads.resume"],
  ["downloads.cancel", "downloads.cancel"],
  ["downloads.open", "downloads.open"],
  ["downloads.show", "downloads.show"],
  ["downloads.erase", "downloads.erase"],
  ["sessions.restore", "sessions.restore"],
]);

function mappedAction(
  operation: string,
  args: Record<string, unknown>,
  allowed: ReadonlyMap<string, string>,
  fallback: string,
): BrowserOperationRoute {
  const action = typeof args.action === "string" ? args.action : fallback;
  const method = allowed.get(action);
  if (!method) {
    throw new Error(
      `unsupported_browser_context_action:${operation}:${action} (supported: ${[...allowed.keys()].join(",")})`,
    );
  }
  const { action: _semanticAction, ...params } = args;
  return { method, params };
}

/**
 * Translate stable core operation ids to this binding's Chromium RPC vocabulary. The cloud never
 * needs to know whether a browser operation is implemented by tabs, scripting, or another shim.
 */
export function mapBrowserContextOperation(
  operation: string,
  args: Record<string, unknown>,
): BrowserOperationRoute {
  switch (operation) {
    case "status":
      return { method: "provider.status", params: {} };
    case "tabs":
      return mappedAction(operation, args, TAB_ACTIONS, "list");
    case "page":
      return mappedAction(operation, args, PAGE_ACTIONS, "extract");
    case "interact": {
      const action = typeof args.action === "string" ? args.action : "";
      const elementAction = action === "act" && typeof args.kind === "string" ? args.kind : action;
      if (
        ELEMENT_ACTIONS.has(elementAction) &&
        (typeof args.selector === "string" || action !== "click")
      ) {
        const { action: _semanticAction, kind: _kind, ...params } = args;
        return { method: "page.act", params: { ...params, action: elementAction } };
      }
      return mappedAction(operation, args, INTERACTION_ACTIONS, "act");
    }
    case "library":
      return mappedAction(operation, args, LIBRARY_READ_ACTIONS, "bookmarks.search");
    case "library-write":
      return mappedAction(operation, args, LIBRARY_WRITE_ACTIONS, "bookmarks.create");
    default:
      throw new Error(`unsupported_browser_context_operation:${operation}`);
  }
}

/**
 * Semantic edge-integration provider backed by the existing Chromium native-message bridge.
 *
 * Credential-bearing browser APIs (cookies, passwords, browser storage) are absent from both the
 * semantic router and extension dispatcher. Only permissioned resource/action families are routed.
 */
export class ExtensionBrowserContextProvider implements EdgeIntegrationProvider {
  readonly id = "browser-context";
  readonly shim = "browser/context-extension";
  readonly events = ["tab-changed", "download-changed"] as const;

  constructor(private bridge: ExtensionRequester) {}

  async available(): Promise<boolean> {
    if (!this.bridge.connected()) return false;
    try {
      return (await this.bridge.request("ping")) === "pong";
    } catch {
      return false;
    }
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    const route = mapBrowserContextOperation(operation, args);
    return this.bridge.request(route.method, route.params);
  }

  subscribe(emit: (event: EdgeIntegrationEvent) => void): () => void {
    return this.bridge.subscribe((event) => emit(event));
  }
}

export const MAX_BROWSER_CLIPBOARD_CODE_POINTS = 4_000;
export const MAX_BROWSER_CLIPBOARD_UTF8_BYTES = 12_288;
export const BROWSER_CLIPBOARD_GRANT_TTL_MS = 5 * 60 * 1_000;

const CLIPBOARD_GRANT_ID = /^clipboard-grant-[a-f0-9]{32}$/u;
const DANGEROUS_CLIPBOARD_CONTROLS =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;

export interface BrowserClipboardGrantMetadata {
  grantId: string;
  createdAt: number;
  expiresAt: number;
  mediaType: "text/plain";
  codePoints: number;
  utf8Bytes: number;
}

export interface BrowserClipboardStatus {
  provider: "chromium-offscreen-clipboard";
  platformSupported: true;
  clipboardReadGranted: boolean;
  clipboardWriteGranted: boolean;
  readAvailable: boolean;
  writeAvailable: boolean;
  readMode: "fresh-local-one-shot-grant";
  writeMode: "bounded-plain-text";
  mediaTypes: ["text/plain"];
  maxCodePoints: number;
  maxUtf8Bytes: number;
  persistence: "none";
  pendingGrant: BrowserClipboardGrantMetadata | null;
}

function clipboardUtf8Length(value: string): number {
  let length = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
      return Number.POSITIVE_INFINITY;
    }
    if (codePoint <= 0x7f) length += 1;
    else if (codePoint <= 0x7ff) length += 2;
    else if (codePoint <= 0xffff) length += 3;
    else length += 4;
  }
  return length;
}

/** Normalize the one plain-text shape accepted by the semantic browser clipboard binding. */
export function normalizeBrowserClipboardText(value: unknown): {
  text: string;
  codePoints: number;
  sizeBytes: number;
} {
  if (typeof value !== "string") throw new Error("clipboard_text_invalid");
  const text = value.replace(/\r\n?/gu, "\n").normalize("NFC");
  const codePoints = Array.from(text).length;
  const sizeBytes = clipboardUtf8Length(text);
  if (
    !text.trim() ||
    DANGEROUS_CLIPBOARD_CONTROLS.test(text) ||
    codePoints > MAX_BROWSER_CLIPBOARD_CODE_POINTS ||
    sizeBytes > MAX_BROWSER_CLIPBOARD_UTF8_BYTES
  ) {
    throw new Error("clipboard_text_invalid");
  }
  return { text, codePoints, sizeBytes };
}

function rejectClipboardArguments(
  args: Record<string, unknown>,
  allowed: readonly string[],
  exact = false,
): void {
  const keys = Object.keys(args);
  if (keys.some((key) => !allowed.includes(key)) || (exact && keys.length !== allowed.length)) {
    throw new Error("clipboard_payload_unsupported");
  }
}

function clipboardGrantId(value: unknown): string {
  if (typeof value !== "string" || !CLIPBOARD_GRANT_ID.test(value)) {
    throw new Error("clipboard_grant_id_invalid");
  }
  return value;
}

export function mapBrowserClipboardOperation(
  operation: string,
  args: Record<string, unknown>,
): BrowserOperationRoute {
  switch (operation) {
    case "status":
      rejectClipboardArguments(args, [], true);
      return { method: "clipboard.status", params: {} };
    case "select-clipboard":
      // The native-message transport cannot manufacture the extension UI gesture that mints a grant.
      throw new Error("user_initiated_operation_required");
    case "read-selection":
      rejectClipboardArguments(args, ["grantId"], true);
      return {
        method: "clipboard.consumeSelection",
        params: { grantId: clipboardGrantId(args.grantId) },
      };
    case "write-clipboard": {
      rejectClipboardArguments(args, ["text"]);
      const normalized = normalizeBrowserClipboardText(args.text);
      return { method: "clipboard.write", params: { text: normalized.text } };
    }
    default:
      throw new Error(`unsupported_browser_clipboard_operation:${operation}`);
  }
}

/**
 * Bounded plain-text clipboard write through Chromium's optional permission and offscreen document.
 *
 * The extension's visible local action may mint one short-lived selection grant. The daemon can
 * consume that opaque grant once but never retains its text; status and events carry metadata only.
 */
export class ExtensionBrowserClipboardProvider implements EdgeIntegrationProvider {
  readonly id = "clipboard-share";
  readonly shim = "clipboard-share/browser-clipboard";
  readonly events = ["clipboard-selection-ready"] as const;

  constructor(private bridge: ExtensionRequester) {}

  async available(): Promise<boolean> {
    if (!this.bridge.connected()) return false;
    try {
      normalizeBrowserClipboardStatus(await this.bridge.request("clipboard.status"));
      return true;
    } catch {
      return false;
    }
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    const route = mapBrowserClipboardOperation(operation, args);
    if (operation === "status") {
      const status = await this.bridge.request<{
        clipboardReadGranted?: unknown;
        clipboardWriteGranted?: unknown;
        pendingGrant?: unknown;
      }>(route.method, route.params);
      return normalizeBrowserClipboardStatus(status);
    }

    if (operation === "read-selection") {
      return normalizeBrowserClipboardSelection(
        await this.bridge.request(route.method, route.params),
      );
    }

    const normalized = normalizeBrowserClipboardText(route.params.text);
    const written = await this.bridge.request(route.method, route.params);
    if (written !== true) throw new Error("browser_clipboard_write_failed");
    return {
      written: true,
      mediaType: "text/plain",
      codePoints: normalized.codePoints,
      utf8Bytes: normalized.sizeBytes,
    };
  }

  subscribe(emit: (event: EdgeIntegrationEvent) => void): () => void {
    return this.bridge.subscribeIntegration(this.id, (event) => {
      if (event.event !== "clipboard-selection-ready") return;
      const grant = normalizeBrowserClipboardGrant(event.payload.grant);
      if (!grant) return;
      const reportedObservedAt = boundedClipboardTimestamp(event.observedAt);
      const observedAt =
        reportedObservedAt !== null &&
        reportedObservedAt >= grant.createdAt &&
        reportedObservedAt <= grant.expiresAt
          ? reportedObservedAt
          : grant.createdAt;
      emit({
        event: "clipboard-selection-ready",
        payload: { grant },
        observedAt,
        id: `clipboard-selection-ready:${grant.grantId}`,
      });
    });
  }
}

const EXTENSION_USER_NOTIFICATION_ID = /^user-notification-[a-f0-9]{32}$/u;
const EXTENSION_USER_NOTIFICATION_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/u;

export interface ExtensionUserNotificationMetadata {
  notificationId: string;
  createdAt: number;
  submitted: true;
  mediaType: "text/plain";
  titleCodePoints: number;
  bodyCodePoints: number;
  utf8Bytes: number;
  silent: boolean;
}

export interface ExtensionUserNotificationsStatus {
  provider: "chromium-extension-notifications";
  platformSupported: true;
  permissionGranted: boolean;
  browserPermissionLevel: "granted" | "not-granted";
  enabled: boolean;
  soundEnabled: boolean;
  previewMode: "generic" | "title-only" | "full";
  activeCount: number;
  maxActive: 16;
  minuteLimit: 3;
  hourLimit: 20;
  delivery: "best-effort-submission";
  persistence: "extension-memory-only";
}

function rejectUserNotificationArguments(
  args: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): void {
  const keys = Object.keys(args);
  if (
    required.some((key) => !Object.prototype.hasOwnProperty.call(args, key)) ||
    keys.some((key) => !required.includes(key) && !optional.includes(key))
  ) {
    throw new Error("user_notification_payload_unsupported");
  }
}

function extensionNotificationId(value: unknown): string {
  if (typeof value !== "string" || !EXTENSION_USER_NOTIFICATION_ID.test(value)) {
    throw new Error("user_notification_id_invalid");
  }
  return value;
}

function extensionNotificationRequestId(value: unknown): string {
  if (typeof value !== "string" || !EXTENSION_USER_NOTIFICATION_REQUEST_ID.test(value)) {
    throw new Error("user_notification_request_id_invalid");
  }
  return value;
}

/**
 * Translate the semantic notification vocabulary to fixed extension RPCs. In particular, a cloud
 * call can never manufacture the local extension gesture required to grant notification access.
 */
export function mapExtensionUserNotificationOperation(
  operation: string,
  args: Record<string, unknown>,
): BrowserOperationRoute {
  switch (operation) {
    case "status":
      rejectUserNotificationArguments(args, []);
      return { method: "notifications.status", params: {} };
    case "authorize":
      throw new Error("user_initiated_operation_required");
    case "show": {
      rejectUserNotificationArguments(args, ["requestId", "title"], ["body", "silent"]);
      const requestId = extensionNotificationRequestId(args.requestId);
      if (args.silent !== undefined && typeof args.silent !== "boolean") {
        throw new Error("user_notification_payload_invalid");
      }
      const normalized = normalizeUserNotificationText(args.title, args.body);
      return {
        method: "notifications.show",
        params: {
          requestId,
          title: normalized.title,
          ...(normalized.body === undefined ? {} : { body: normalized.body }),
          silent: args.silent === undefined ? true : args.silent,
        },
      };
    }
    case "active":
      rejectUserNotificationArguments(args, []);
      return { method: "notifications.active", params: {} };
    case "close":
      rejectUserNotificationArguments(args, ["notificationId"]);
      return {
        method: "notifications.close",
        params: { notificationId: extensionNotificationId(args.notificationId) },
      };
    case "disconnect":
      rejectUserNotificationArguments(args, []);
      return { method: "notifications.disconnect", params: {} };
    default:
      throw new Error(`unsupported_extension_user_notifications_operation:${operation}`);
  }
}

function boundedUserNotificationTimestamp(value: unknown): number | null {
  const now = Date.now();
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= now
    ? value
    : null;
}

function boundedUserNotificationCount(value: unknown, maximum: number, minimum = 0): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= minimum &&
    value <= maximum
    ? value
    : null;
}

export function normalizeExtensionUserNotificationMetadata(
  value: unknown,
): ExtensionUserNotificationMetadata {
  if (!isRecord(value)) throw new Error("browser_user_notification_metadata_invalid");
  let notificationId: string;
  try {
    notificationId = extensionNotificationId(value.notificationId);
  } catch {
    throw new Error("browser_user_notification_metadata_invalid");
  }
  const createdAt = boundedUserNotificationTimestamp(value.createdAt);
  const titleCodePoints = boundedUserNotificationCount(
    value.titleCodePoints,
    MAX_USER_NOTIFICATION_TITLE_CODE_POINTS,
    1,
  );
  const bodyCodePoints = boundedUserNotificationCount(
    value.bodyCodePoints,
    MAX_USER_NOTIFICATION_BODY_CODE_POINTS,
  );
  const utf8Bytes = boundedUserNotificationCount(
    value.utf8Bytes,
    MAX_USER_NOTIFICATION_UTF8_BYTES,
    1,
  );
  if (
    createdAt === null ||
    value.submitted !== true ||
    value.mediaType !== "text/plain" ||
    titleCodePoints === null ||
    bodyCodePoints === null ||
    utf8Bytes === null ||
    utf8Bytes < titleCodePoints + bodyCodePoints ||
    typeof value.silent !== "boolean"
  ) {
    throw new Error("browser_user_notification_metadata_invalid");
  }
  return {
    notificationId,
    createdAt,
    submitted: true,
    mediaType: "text/plain",
    titleCodePoints,
    bodyCodePoints,
    utf8Bytes,
    silent: value.silent,
  };
}

export function normalizeExtensionUserNotificationsStatus(
  value: unknown,
): ExtensionUserNotificationsStatus {
  if (
    !isRecord(value) ||
    value.provider !== "chromium-extension-notifications" ||
    value.platformSupported !== true ||
    typeof value.permissionGranted !== "boolean" ||
    (value.browserPermissionLevel !== "granted" &&
      value.browserPermissionLevel !== "not-granted") ||
    typeof value.enabled !== "boolean" ||
    typeof value.soundEnabled !== "boolean" ||
    (value.previewMode !== "generic" &&
      value.previewMode !== "title-only" &&
      value.previewMode !== "full") ||
    value.maxActive !== MAX_ACTIVE_USER_NOTIFICATIONS ||
    value.minuteLimit !== USER_NOTIFICATION_MINUTE_LIMIT ||
    value.hourLimit !== USER_NOTIFICATION_HOUR_LIMIT ||
    value.delivery !== "best-effort-submission" ||
    value.persistence !== "extension-memory-only"
  ) {
    throw new Error("browser_user_notifications_status_invalid");
  }
  const activeCount = boundedUserNotificationCount(
    value.activeCount,
    MAX_ACTIVE_USER_NOTIFICATIONS,
  );
  if (
    activeCount === null ||
    (!value.permissionGranted && value.browserPermissionLevel !== "not-granted") ||
    (value.enabled && (!value.permissionGranted || value.browserPermissionLevel !== "granted")) ||
    (value.soundEnabled && !value.enabled)
  ) {
    throw new Error("browser_user_notifications_status_invalid");
  }
  return {
    provider: "chromium-extension-notifications",
    platformSupported: true,
    permissionGranted: value.permissionGranted,
    browserPermissionLevel: value.browserPermissionLevel,
    enabled: value.enabled,
    soundEnabled: value.soundEnabled,
    previewMode: value.previewMode,
    activeCount,
    maxActive: MAX_ACTIVE_USER_NOTIFICATIONS,
    minuteLimit: USER_NOTIFICATION_MINUTE_LIMIT,
    hourLimit: USER_NOTIFICATION_HOUR_LIMIT,
    delivery: "best-effort-submission",
    persistence: "extension-memory-only",
  };
}

function normalizeExtensionUserNotificationsActive(value: unknown): {
  notifications: ExtensionUserNotificationMetadata[];
  activeCount: number;
} {
  if (!isRecord(value) || !Array.isArray(value.notifications)) {
    throw new Error("browser_user_notifications_active_invalid");
  }
  if (value.notifications.length > MAX_ACTIVE_USER_NOTIFICATIONS) {
    throw new Error("browser_user_notifications_active_invalid");
  }
  let notifications: ExtensionUserNotificationMetadata[];
  try {
    notifications = value.notifications.map(normalizeExtensionUserNotificationMetadata);
  } catch {
    throw new Error("browser_user_notifications_active_invalid");
  }
  if (
    new Set(notifications.map(({ notificationId }) => notificationId)).size !==
      notifications.length ||
    value.activeCount !== notifications.length
  ) {
    throw new Error("browser_user_notifications_active_invalid");
  }
  notifications.sort((left, right) => left.createdAt - right.createdAt);
  return { notifications, activeCount: notifications.length };
}

function normalizeExtensionUserNotificationClose(
  value: unknown,
  expectedId: string,
): { notificationId: string; closeRequested: true } {
  if (!isRecord(value) || value.notificationId !== expectedId || value.closeRequested !== true) {
    throw new Error("browser_user_notification_close_invalid");
  }
  return { notificationId: expectedId, closeRequested: true };
}

function browserUserNotificationOperationError(operation: string): Error {
  return new Error(`browser_user_notifications_${operation}_failed`);
}

/**
 * CommandAGI-owned notifications created by the companion extension.
 *
 * Chrome permission and the enabled/preview/sound policy are changed only through visible extension
 * UI. This provider forwards bounded proposals, then rebuilds every result and event from a narrow
 * metadata schema so extension or browser errors and notification content cannot cross the host.
 */
export class ExtensionUserNotificationsProvider implements EdgeIntegrationProvider {
  readonly id = "user-notifications";
  readonly shim = "user-notifications/chromium-extension";
  readonly events = ["activated", "closed", "delivery-failed"] as const;

  constructor(private bridge: ExtensionRequester) {}

  async available(): Promise<boolean> {
    if (!this.bridge.connected()) return false;
    try {
      normalizeExtensionUserNotificationsStatus(await this.bridge.request("notifications.status"));
      return true;
    } catch {
      return false;
    }
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    // Mapping performs every caller-controlled validation before an extension request is possible.
    const route = mapExtensionUserNotificationOperation(operation, args);
    let value: unknown;
    try {
      value = await this.bridge.request(route.method, route.params);
    } catch {
      throw browserUserNotificationOperationError(operation);
    }
    try {
      switch (operation) {
        case "status":
        case "disconnect":
          return normalizeExtensionUserNotificationsStatus(value);
        case "show": {
          const metadata = normalizeExtensionUserNotificationMetadata(value);
          const normalized = normalizeUserNotificationText(route.params.title, route.params.body);
          if (
            metadata.titleCodePoints !== normalized.titleCodePoints ||
            metadata.bodyCodePoints !== normalized.bodyCodePoints ||
            metadata.utf8Bytes !== normalized.utf8Bytes ||
            metadata.silent !== route.params.silent
          ) {
            throw new Error("browser_user_notification_metadata_invalid");
          }
          return metadata;
        }
        case "active":
          return normalizeExtensionUserNotificationsActive(value);
        case "close":
          return normalizeExtensionUserNotificationClose(
            value,
            route.params.notificationId as string,
          );
        default:
          throw new Error("unreachable_extension_user_notifications_operation");
      }
    } catch {
      throw browserUserNotificationOperationError(operation);
    }
  }

  subscribe(emit: (event: EdgeIntegrationEvent) => void): () => void {
    return this.bridge.subscribeIntegration(this.id, (event) => {
      if (
        event.event !== "activated" &&
        event.event !== "closed" &&
        event.event !== "delivery-failed"
      ) {
        return;
      }
      let notificationId: string;
      try {
        if (!isRecord(event.payload)) return;
        notificationId = extensionNotificationId(event.payload.notificationId);
      } catch {
        return;
      }
      const createdAt = boundedUserNotificationTimestamp(event.payload.createdAt);
      const reportedObservedAt = boundedUserNotificationTimestamp(event.observedAt);
      if (createdAt === null) return;
      const observedAt =
        reportedObservedAt !== null && reportedObservedAt >= createdAt
          ? reportedObservedAt
          : createdAt;
      emit({
        event: event.event,
        payload: { notificationId, createdAt },
        observedAt,
        id: `${event.event}:${notificationId}`,
      });
    });
  }
}

export function normalizeBrowserClipboardGrant(
  value: unknown,
): BrowserClipboardGrantMetadata | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.grantId !== "string" ||
    !CLIPBOARD_GRANT_ID.test(value.grantId) ||
    value.mediaType !== "text/plain"
  ) {
    return null;
  }
  const createdAt = boundedClipboardTimestamp(value.createdAt);
  const expiresAt = boundedClipboardTimestamp(value.expiresAt);
  const codePoints = boundedClipboardCount(value.codePoints, MAX_BROWSER_CLIPBOARD_CODE_POINTS);
  const utf8Bytes = boundedClipboardCount(value.utf8Bytes, MAX_BROWSER_CLIPBOARD_UTF8_BYTES);
  const now = Date.now();
  if (
    createdAt === null ||
    expiresAt === null ||
    createdAt > now ||
    expiresAt <= createdAt ||
    expiresAt - createdAt > BROWSER_CLIPBOARD_GRANT_TTL_MS ||
    expiresAt <= now ||
    expiresAt > now + BROWSER_CLIPBOARD_GRANT_TTL_MS ||
    codePoints === null ||
    utf8Bytes === null ||
    utf8Bytes < codePoints
  ) {
    return null;
  }
  return {
    grantId: value.grantId,
    createdAt,
    expiresAt,
    mediaType: "text/plain",
    codePoints,
    utf8Bytes,
  };
}

function normalizeBrowserClipboardStatus(value: unknown): BrowserClipboardStatus {
  if (
    !isRecord(value) ||
    typeof value.clipboardReadGranted !== "boolean" ||
    typeof value.clipboardWriteGranted !== "boolean" ||
    !("pendingGrant" in value)
  ) {
    throw new Error("browser_clipboard_status_invalid");
  }
  const pendingGrant =
    value.pendingGrant === null ? null : normalizeBrowserClipboardGrant(value.pendingGrant);
  if (value.pendingGrant !== null && !pendingGrant) {
    throw new Error("browser_clipboard_status_invalid");
  }
  return {
    provider: "chromium-offscreen-clipboard",
    platformSupported: true,
    clipboardReadGranted: value.clipboardReadGranted,
    clipboardWriteGranted: value.clipboardWriteGranted,
    readAvailable: pendingGrant !== null,
    writeAvailable: value.clipboardWriteGranted,
    readMode: "fresh-local-one-shot-grant",
    writeMode: "bounded-plain-text",
    mediaTypes: ["text/plain"],
    maxCodePoints: MAX_BROWSER_CLIPBOARD_CODE_POINTS,
    maxUtf8Bytes: MAX_BROWSER_CLIPBOARD_UTF8_BYTES,
    persistence: "none",
    pendingGrant,
  };
}

function normalizeBrowserClipboardSelection(value: unknown): BrowserClipboardGrantMetadata & {
  text: string;
} {
  if (!isRecord(value)) throw new Error("browser_clipboard_selection_invalid");
  const grant = normalizeBrowserClipboardGrant(value);
  let normalized: ReturnType<typeof normalizeBrowserClipboardText>;
  try {
    normalized = normalizeBrowserClipboardText(value.text);
  } catch {
    throw new Error("browser_clipboard_selection_invalid");
  }
  if (
    !grant ||
    grant.codePoints !== normalized.codePoints ||
    grant.utf8Bytes !== normalized.sizeBytes
  ) {
    throw new Error("browser_clipboard_selection_invalid");
  }
  return { ...grant, text: normalized.text };
}

function boundedClipboardTimestamp(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function boundedClipboardCount(value: unknown, maximum: number): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= maximum
    ? value
    : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function mapWhatsAppWebOperation(
  operation: string,
  args: Record<string, unknown>,
): BrowserOperationRoute {
  switch (operation) {
    case "status":
      return { method: "whatsapp.status", params: {} };
    case "threads":
      return { method: "whatsapp.threads", params: { ...args } };
    case "send":
      return { method: "whatsapp.send", params: { ...args } };
    default:
      throw new Error(`unsupported_whatsapp_web_operation:${operation}`);
  }
}

/** Consumer WhatsApp through the user's explicitly authorized, already signed-in web session. */
export class ExtensionWhatsAppWebProvider implements EdgeIntegrationProvider {
  readonly id = "whatsapp-consumer";
  readonly shim = "whatsapp/web-session";
  readonly events = ["message-received"] as const;

  constructor(private bridge: ExtensionRequester) {}

  async available(): Promise<boolean> {
    if (!this.bridge.connected()) return false;
    try {
      // A successful status probe means the bridge and exact host grant are usable. Signed-out or
      // DOM-incompatible states remain callable so `status` can explain them truthfully.
      await this.bridge.request("whatsapp.status");
      return true;
    } catch {
      return false;
    }
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    const route = mapWhatsAppWebOperation(operation, args);
    return this.bridge.request(route.method, route.params);
  }

  subscribe(emit: (event: EdgeIntegrationEvent) => void): () => void {
    return this.bridge.subscribeIntegration(this.id, (event) => {
      if (event.event !== "message-received") return;
      emit(event);
    });
  }
}

// ─── host-core TabProvider over the bridge ───────────────────────────────────

interface ExtTab {
  id: number;
  title?: string;
  url?: string;
}

export class ExtensionTabProvider implements TabProvider {
  readonly transport = "extension";

  constructor(private bridge: ExtensionBridge) {}

  async available(): Promise<boolean> {
    if (!this.bridge.connected()) return false;
    try {
      return (await this.bridge.request("ping")) === "pong";
    } catch {
      return false;
    }
  }

  async listTabs(): Promise<TabListing[]> {
    const tabs = await this.bridge.request<ExtTab[]>("tabs.list");
    return (tabs ?? []).map((t) => ({ id: String(t.id), title: t.title ?? "", url: t.url ?? "" }));
  }

  async attach(id: string): Promise<TabSurface> {
    const tabId = Number(id);
    if (!Number.isFinite(tabId)) throw new Error(`bad tab id '${id}'`);
    // Probe once so a dead tab fails the attach, not the first poll.
    await this.bridge.request("tabs.viewport", { tabId });
    return new ExtensionTabSurface(this.bridge, tabId);
  }
}

/**
 * One extension-backed tab. Honest capability notes vs CDP:
 *  - screenshots use `captureVisibleTab`, which can only capture the ACTIVE tab of a window —
 *    a backgrounded tab streams dom-v1 text but no frames (screenshot() → null);
 *  - input is synthetic DOM events injected via `scripting.executeScript` (isTrusted=false) —
 *    most pages accept it, but some frameworks/anti-bot checks ignore untrusted events. CDP
 *    remains the higher-fidelity transport when the debug port is available.
 */
class ExtensionTabSurface implements TabSurface {
  closed = false;

  constructor(
    private bridge: ExtensionBridge,
    private tabId: number,
  ) {}

  private async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    try {
      return await this.bridge.request<T>(method, { tabId: this.tabId, ...params });
    } catch (err) {
      if (/no tab with id|tab not found/i.test(String(err))) this.closed = true;
      throw err;
    }
  }

  async screenshot(): Promise<string | null> {
    try {
      const r = await this.call<{ data?: string } | null>("tabs.capture");
      return r?.data || null; // null when the tab isn't the visible one — honest degrade
    } catch {
      return null;
    }
  }

  async domText(cap = 12_000): Promise<string | null> {
    try {
      const r = await this.call<string | null>("tabs.domText", { cap });
      return r || null;
    } catch {
      return null;
    }
  }

  async viewport(): Promise<{ w: number; h: number }> {
    return this.call<{ w: number; h: number }>("tabs.viewport");
  }

  async click(x: number, y: number): Promise<void> {
    await this.call("tabs.click", { x, y });
  }

  async type(text: string): Promise<void> {
    await this.call("tabs.type", { text });
  }

  async key(combo: string): Promise<void> {
    await this.call("tabs.key", { key: combo });
  }

  async scroll(x: number, y: number, dy: number): Promise<void> {
    await this.call("tabs.scroll", { x, y, dy });
  }

  close(): void {
    this.closed = true; // nothing to detach — the extension holds no per-tab state for us
  }
}
