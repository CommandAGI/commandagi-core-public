import { randomBytes } from "node:crypto";

import type { EdgeIntegrationEvent, EdgeIntegrationProvider } from "@commandagi/host-core";

export const DESKTOP_CLIPBOARD_GRANT_TTL_MS = 5 * 60 * 1_000;
export const MAX_DESKTOP_CLIPBOARD_CODE_POINTS = 4_000;
export const MAX_DESKTOP_CLIPBOARD_UTF8_BYTES = 12_288;

const CLIPBOARD_GRANT_ID = /^clipboard-grant-[a-f0-9]{32}$/u;
const DANGEROUS_CLIPBOARD_CONTROLS =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;

export type DesktopClipboardPlatform = "macos" | "windows" | "linux";

/** Electron main-process clipboard calls are injected through this deliberately tiny seam. */
export interface DesktopClipboardBackend {
  readText(): string;
  writeText(text: string): void;
}

export interface DesktopClipboardPolicy {
  readEnabled(): boolean;
  writeEnabled(): boolean;
}

export interface DesktopClipboardGrantMetadata {
  grantId: string;
  createdAt: number;
  expiresAt: number;
  mediaType: "text/plain";
  codePoints: number;
  utf8Bytes: number;
}

export interface DesktopClipboardStatus {
  provider: "electron-main-clipboard";
  platform: DesktopClipboardPlatform;
  readEnabled: boolean;
  writeEnabled: boolean;
  readAvailable: boolean;
  writeAvailable: boolean;
  readMode: "fresh-local-one-shot-grant";
  writeMode: "bounded-plain-text";
  mediaTypes: ["text/plain"];
  maxCodePoints: number;
  maxUtf8Bytes: number;
  persistence: "none";
  pendingGrant: DesktopClipboardGrantMetadata | null;
}

export interface DesktopClipboardProviderOptions {
  backend: DesktopClipboardBackend | null;
  policy: DesktopClipboardPolicy;
  platform?: DesktopClipboardPlatform;
  now?: () => number;
  secureRandomBytes?: (length: number) => Uint8Array;
  setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

interface DesktopClipboardGrant extends DesktopClipboardGrantMetadata {
  text: string;
}

/**
 * Bounded ordinary-clipboard provider.
 *
 * The owning desktop UI is the only caller of selectLocal(). Remote calls can consume its opaque
 * one-shot grant or write separately authorized text, but can never read the ambient clipboard.
 */
export class DesktopClipboardProvider implements EdgeIntegrationProvider {
  readonly id = "clipboard-share";
  readonly shim = "clipboard-share/desktop-clipboard";
  readonly events = ["clipboard-selection-ready"] as const;

  private readonly backend: DesktopClipboardBackend | null;
  private readonly policy: DesktopClipboardPolicy;
  private readonly platform: DesktopClipboardPlatform;
  private readonly now: () => number;
  private readonly secureRandomBytes: (length: number) => Uint8Array;
  private readonly setTimer: (
    callback: () => void,
    delayMs: number,
  ) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
  private readonly listeners = new Set<(event: EdgeIntegrationEvent) => void>();
  private grant: DesktopClipboardGrant | null = null;
  private grantTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: DesktopClipboardProviderOptions) {
    this.backend = options.backend;
    this.policy = options.policy;
    this.platform = options.platform ?? desktopClipboardPlatform();
    const clock = options.now ?? Date.now;
    this.now = () => {
      const value = clock();
      return Number.isSafeInteger(value) && value >= 0 ? value : 0;
    };
    this.secureRandomBytes =
      options.secureRandomBytes ?? ((length) => new Uint8Array(randomBytes(length)));
    this.setTimer = options.setTimer ?? setTimeout;
    this.clearTimer = options.clearTimer ?? clearTimeout;
  }

  async available(): Promise<boolean> {
    return this.backend !== null;
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    switch (operation) {
      case "status":
        rejectExactArguments(args, []);
        return this.status();
      case "select-clipboard":
        throw new Error("user_initiated_operation_required");
      case "read-selection":
        rejectExactArguments(args, ["grantId"]);
        return this.consumeSelection(clipboardGrantId(args.grantId));
      case "write-clipboard":
        rejectExactArguments(args, ["text"]);
        return this.writeClipboard(args.text);
      case "disconnect":
        rejectExactArguments(args, []);
        this.clearGrant();
        return this.status();
      default:
        throw new Error("unsupported_desktop_clipboard_operation");
    }
  }

  subscribe(emit: (event: EdgeIntegrationEvent) => void): () => void {
    this.listeners.add(emit);
    return () => this.listeners.delete(emit);
  }

  status(): DesktopClipboardStatus {
    const readEnabled = this.safePolicyCheck("read");
    const writeEnabled = this.safePolicyCheck("write");
    if (!readEnabled) this.clearGrant();
    const pendingGrant = grantMetadata(this.currentGrant());
    const backendAvailable = this.backend !== null;
    return {
      provider: "electron-main-clipboard",
      platform: this.platform,
      readEnabled,
      writeEnabled,
      readAvailable: backendAvailable && readEnabled && pendingGrant !== null,
      writeAvailable: backendAvailable && writeEnabled,
      readMode: "fresh-local-one-shot-grant",
      writeMode: "bounded-plain-text",
      mediaTypes: ["text/plain"],
      maxCodePoints: MAX_DESKTOP_CLIPBOARD_CODE_POINTS,
      maxUtf8Bytes: MAX_DESKTOP_CLIPBOARD_UTF8_BYTES,
      persistence: "none",
      pendingGrant,
    };
  }

  /**
   * Snapshot the ordinary OS clipboard from a visible owner action and return metadata only.
   *
   * The backend has no selection parameter by design, so Linux PRIMARY can never be read here.
   */
  selectLocal(): DesktopClipboardGrantMetadata {
    if (!this.backend) throw new Error("desktop_clipboard_unavailable");
    if (!this.safePolicyCheck("read")) {
      this.clearGrant();
      throw new Error("desktop_clipboard_read_disabled");
    }
    let raw: string;
    try {
      raw = this.backend.readText();
    } catch {
      throw new Error("desktop_clipboard_read_failed");
    }
    const normalized = normalizeDesktopClipboardText(raw);
    const createdAt = this.now();
    const grant: DesktopClipboardGrant = {
      grantId: this.mintGrantId(),
      createdAt,
      expiresAt: createdAt + DESKTOP_CLIPBOARD_GRANT_TTL_MS,
      mediaType: "text/plain",
      codePoints: normalized.codePoints,
      utf8Bytes: normalized.utf8Bytes,
      text: normalized.text,
    };
    this.clearGrant();
    this.grant = grant;
    this.grantTimer = this.setTimer(
      () => this.clearGrant(grant.grantId),
      DESKTOP_CLIPBOARD_GRANT_TTL_MS,
    );
    const metadata = grantMetadata(grant)!;
    this.emit({
      event: "clipboard-selection-ready",
      payload: { grant: metadata },
      observedAt: metadata.createdAt,
      id: `clipboard-selection-ready:${metadata.grantId}`,
    });
    return metadata;
  }

  /** Clear only process-memory authority; policy/config remains owned by the caller. */
  clearGrant(expectedGrantId?: string): boolean {
    if (expectedGrantId !== undefined && this.grant?.grantId !== expectedGrantId) return false;
    if (this.grant) this.grant.text = "";
    this.grant = null;
    if (this.grantTimer) this.clearTimer(this.grantTimer);
    this.grantTimer = null;
    return true;
  }

  private consumeSelection(grantId: string): DesktopClipboardGrantMetadata & { text: string } {
    if (!this.backend) throw new Error("desktop_clipboard_unavailable");
    if (!this.safePolicyCheck("read")) {
      this.clearGrant();
      throw new Error("desktop_clipboard_read_disabled");
    }
    const grant = this.currentGrant();
    if (!grant || grant.grantId !== grantId) {
      throw new Error("clipboard_grant_missing_or_expired");
    }
    const result = { ...grantMetadata(grant)!, text: grant.text };
    this.clearGrant(grant.grantId);
    return result;
  }

  private writeClipboard(value: unknown): {
    written: true;
    mediaType: "text/plain";
    codePoints: number;
    utf8Bytes: number;
  } {
    if (!this.backend) throw new Error("desktop_clipboard_unavailable");
    if (!this.safePolicyCheck("write")) throw new Error("desktop_clipboard_write_disabled");
    const normalized = normalizeDesktopClipboardText(value);
    try {
      this.backend.writeText(normalized.text);
    } catch {
      throw new Error("desktop_clipboard_write_failed");
    }
    return {
      written: true,
      mediaType: "text/plain",
      codePoints: normalized.codePoints,
      utf8Bytes: normalized.utf8Bytes,
    };
  }

  private currentGrant(): DesktopClipboardGrant | null {
    if (this.grant && this.now() >= this.grant.expiresAt) this.clearGrant(this.grant.grantId);
    return this.grant;
  }

  private safePolicyCheck(kind: "read" | "write"): boolean {
    try {
      return (kind === "read" ? this.policy.readEnabled() : this.policy.writeEnabled()) === true;
    } catch {
      return false;
    }
  }

  private emit(event: EdgeIntegrationEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A local observer cannot invalidate the foreground grant that was just created.
      }
    }
  }

  private mintGrantId(): string {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      let bytes: Uint8Array;
      try {
        bytes = this.secureRandomBytes(16);
      } catch {
        throw new Error("desktop_clipboard_secure_random_unavailable");
      }
      if (!(bytes instanceof Uint8Array) || bytes.byteLength < 16) {
        throw new Error("desktop_clipboard_secure_random_unavailable");
      }
      const grantId = `clipboard-grant-${[...bytes.slice(0, 16)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("")}`;
      if (grantId !== this.grant?.grantId) return grantId;
    }
    throw new Error("desktop_clipboard_secure_random_unavailable");
  }
}

export function desktopClipboardPlatform(
  platform: NodeJS.Platform = process.platform,
): DesktopClipboardPlatform {
  switch (platform) {
    case "darwin":
      return "macos";
    case "win32":
      return "windows";
    case "linux":
      return "linux";
    default:
      throw new Error(`unsupported_desktop_clipboard_platform:${platform}`);
  }
}

export function normalizeDesktopClipboardText(value: unknown): {
  text: string;
  codePoints: number;
  utf8Bytes: number;
} {
  if (typeof value !== "string") throw new Error("clipboard_text_invalid");
  const text = value.replace(/\r\n?/gu, "\n").normalize("NFC");
  const codePoints = Array.from(text).length;
  const utf8Bytes = desktopClipboardUtf8Length(text);
  if (
    !text.trim() ||
    DANGEROUS_CLIPBOARD_CONTROLS.test(text) ||
    codePoints > MAX_DESKTOP_CLIPBOARD_CODE_POINTS ||
    utf8Bytes > MAX_DESKTOP_CLIPBOARD_UTF8_BYTES
  ) {
    throw new Error("clipboard_text_invalid");
  }
  return { text, codePoints, utf8Bytes };
}

function desktopClipboardUtf8Length(value: string): number {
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

function clipboardGrantId(value: unknown): string {
  if (typeof value !== "string" || !CLIPBOARD_GRANT_ID.test(value)) {
    throw new Error("clipboard_grant_id_invalid");
  }
  return value;
}

function rejectExactArguments(args: Record<string, unknown>, expected: readonly string[]): void {
  const keys = Object.keys(args);
  if (keys.length !== expected.length || keys.some((key) => !expected.includes(key))) {
    throw new Error("clipboard_payload_unsupported");
  }
}

function grantMetadata(grant: DesktopClipboardGrant | null): DesktopClipboardGrantMetadata | null {
  if (!grant) return null;
  return {
    grantId: grant.grantId,
    createdAt: grant.createdAt,
    expiresAt: grant.expiresAt,
    mediaType: "text/plain",
    codePoints: grant.codePoints,
    utf8Bytes: grant.utf8Bytes,
  };
}
