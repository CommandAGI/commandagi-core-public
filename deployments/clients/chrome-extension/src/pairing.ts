/**
 * PAIRING — the one link the workbench makes, presented once, for this browser's own device credential.
 *
 * A host's devices app makes a pairing link (`packages/domain/world/network.js` `pairingLink`):
 * the shell's address with the offer in the FRAGMENT, `/#h=<host id>&n=<name>&k=<one-time code>`.
 * A fragment is never sent to a server. This parser reads exactly that shape and
 * `parsePairingLink`'s rules (host id, code length); there is no other shape.
 *
 * The code is presented at once to the offering host's device door, `POST /network/pair-device`
 * (`packages/runtime/local-host/server.mjs`, `network.mjs admitDevice`; docs/devices.md § a browser as a device).
 * The host checks it (one use, 10 minutes), puts this browser on its account as a machine of its own, and answers
 * that machine's runtime binding: the device credential, good for this machine's one socket. The extension keeps the
 * credential in `chrome.storage.local` and nowhere else; it never keeps the code, never sees the account key, and
 * never logs either or puts one in an error message. Pairing grants nothing: what the machine may be asked to do is
 * what the account's grants say.
 */

import { newClockEpoch } from "@commandagi/host-core";

import { t } from "./i18n.js";
import type { SignedInAccount } from "./sign-in.js";

/** What a pairing link carries. Field names follow `parsePairingLink`. */
export interface Handoff {
  /** The offering host's id. */
  host: string;
  /** Its name, for the popup. */
  name: string;
  /** The one-time code. A secret: presented once, never stored. */
  code: string;
  /** Where the offering host's device door is (`hostDoor`). */
  door: string;
}

export class PairingError extends Error {}

// The same patterns as `HOST_ID` and `CODE` in packages/domain/world/network.js.
const HOST_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const CODE = /^[A-Za-z0-9_-]{32,128}$/;

/**
 * The host's door on this computer when the link does not name a loopback one: the port every host listens on unless
 * told otherwise (`commandagi daemon`, the desktop app and `pnpm workbench:dev`).
 */
export const DEFAULT_DOOR = "http://127.0.0.1:4173";

/**
 * Where to present the code. A link made by a host whose shell is served on this computer (no cloud origin) points at
 * that host itself, so its origin is the door; any other link (the hosted shell's) leaves the door at this computer's
 * host. A host on another computer is not reached from here: it has no address a browser can dial.
 */
export function hostDoor(input: string): string {
  try {
    const url = new URL(input.trim());
    if (url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost")) return url.origin;
  } catch {
    // a bare fragment names no origin
  }
  return DEFAULT_DOOR;
}

/**
 * Parse a pairing link, a bare fragment, or the fragment with its `#`. Throws a `PairingError`
 * naming what is wrong, never the code itself.
 */
export function parseHandoff(input: string): Handoff {
  const trimmed = input.trim();
  if (!trimmed) throw new PairingError(t("pairNothing"));

  const hash = trimmed.indexOf("#");
  const raw = hash >= 0 ? trimmed.slice(hash + 1) : trimmed;
  if (!raw) throw new PairingError(t("pairNoFragment"));

  const p = new URLSearchParams(raw);
  const host = p.get("h") ?? "";
  const code = p.get("k") ?? "";
  if (!HOST_ID.test(host)) throw new PairingError(t("pairNoHost"));
  if (!CODE.test(code)) throw new PairingError(t("pairBadCode"));
  const name = (p.get("n") ?? "").trim().slice(0, 80) || host;
  return { host, name, code, door: hostDoor(trimmed) };
}

/** What this extension may pair as: the browser (a computer whose reach stops at its tabs), or the robot page's arm. */
export type DeviceKind = "desktop" | "robot";

/** The device credential: this machine's runtime binding on the account (host-core `ConnectTarget`). */
export interface DeviceConnect {
  controlUrl: string;
  token: string;
  embodimentId: string;
}

/** A pairing as the extension keeps it: whom it paired with, what it became, and its credential. Never the code. */
export interface StoredPairing {
  /** The host the code was presented to. */
  host: string;
  /** Its name, for the popup. */
  hostName: string;
  /** This device's name and kind on the account. */
  device: { id: string; name: string; kind: DeviceKind };
  connect: DeviceConnect;
  /** When the operator paired, so the popup can say how old a stale credential is. */
  pairedAt: number;
  /** A browser that signed in itself (`sign-in.ts`), not through a host's link: where, and the grant that renews it. */
  account?: SignedInAccount;
}

export interface PresentOptions {
  handoff: Handoff;
  /** How this device is named on the account. */
  name: string;
  kind: DeviceKind;
  /** The client this device runs in: `chrome` for the browser itself (the account's hosts list says so); the robot
   *  page's arm names none. */
  client?: "chrome";
  /** This install's stable id (`deviceId`), so pairing again lands on the same machine. */
  hwid: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * Present the one-time code to the host's device door and take the device credential it answers. Throws a
 * `PairingError` with the host's reason (a used or expired code, a host not signed in) or the door that did not
 * answer — never the code, never the credential.
 */
export async function presentCode(opts: PresentOptions): Promise<StoredPairing> {
  const { handoff, kind } = opts;
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(`${handoff.door}/network/pair-device`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: handoff.code, name: opts.name, kind, hwid: opts.hwid, ...(opts.client ? { client: opts.client } : {}) }),
    });
  } catch {
    throw new PairingError(t("pairUnreachable", handoff.door));
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) throw new PairingError(t("pairRefused", handoff.name, str(body?.error) || String(res.status)));
  const device = (body?.device ?? {}) as Record<string, unknown>;
  const connect = (body?.connect ?? {}) as Record<string, unknown>;
  const host = (body?.host ?? {}) as Record<string, unknown>;
  const pairing = readStoredPairing({
    host: str(host.id) || handoff.host,
    hostName: str(host.name) || handoff.name,
    device: { id: str(device.id), name: str(device.name), kind: device.kind },
    connect,
    pairedAt: (opts.now ?? Date.now)(),
  });
  if (!pairing || pairing.device.kind !== kind) throw new PairingError(t("pairNoCredential", handoff.name));
  return pairing;
}

/** Where the browser's pairing lives across a service-worker eviction. MV3 kills an idle worker within
 *  seconds, so anything held only in a module variable is gone by the next frame. */
export const PAIRING_KEY = "commandagi.pairing";
/** The robot page's own pairing: the arm is a machine of its own, with its own credential. */
export const ROBOT_PAIRING_KEY = "commandagi.robotPairing";
/** This install's id, minted once: the `hwid` a pairing carries. */
export const DEVICE_ID_KEY = "commandagi.deviceId";
export const PINNED_TAB_KEY = "commandagi.pinnedTabId";
/**
 * THE MACHINE'S CLOCK EPOCH, kept where the pinned tab id is kept and for the same reason.
 *
 * `createHostStampSource` mints a fresh epoch per `HostClient`, and this extension builds one on
 * EVERY service-worker wake — which MV3 makes the normal path, not an exception. A fresh epoch means
 * "this machine restarted": it discards every clock correspondence the hub had measured, and since
 * 2026-09-11 it ENDS the machine's ComputerSession and begins another. But the machine here is the
 * TAB, and the tab does not care that the worker was evicted — the whole reason `PINNED_TAB_KEY` is
 * in storage is that it outlives the worker. The epoch has to outlive it too, or an idle browser
 * shatters one session into dozens an hour and each one is minutes long.
 *
 * It is cleared exactly where the tab identity is: on unpair, and on a tab that has genuinely gone.
 */
export const CLOCK_EPOCH_KEY = "commandagi.clockEpoch";

/** Narrow an unknown storage read back to a pairing, or null. Storage is not a trusted source: it
 *  survives extension updates and can hold whatever an older version wrote. */
export function readStoredPairing(value: unknown): StoredPairing | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const device = (v.device ?? {}) as Record<string, unknown>;
  const connect = (v.connect ?? {}) as Record<string, unknown>;
  const kind = device.kind === "desktop" || device.kind === "robot" ? device.kind : null;
  const host = str(v.host);
  const hostName = str(v.hostName);
  const id = str(device.id);
  const name = str(device.name);
  const controlUrl = str(connect.controlUrl);
  const token = str(connect.token);
  const embodimentId = str(connect.embodimentId);
  if (!host || !hostName || !id || !name || !kind || !controlUrl || !token || embodimentId !== id) return null;
  const account = (v.account ?? null) as Record<string, unknown> | null;
  const signedIn =
    account && str(account.api) && str(account.refreshToken) && typeof account.renewedAt === "number"
      ? { api: str(account.api), refreshToken: str(account.refreshToken), renewedAt: account.renewedAt }
      : null;
  if (account && !signedIn) return null;
  return {
    host,
    hostName,
    device: { id, name, kind },
    connect: { controlUrl, token, embodimentId },
    pairedAt: typeof v.pairedAt === "number" ? v.pairedAt : 0,
    ...(signedIn ? { account: signedIn } : {}),
  };
}

type Storage = {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
};

/** A value kept in storage under `key`, or `mint()`ed once and kept. */
async function keptOnce(storage: Storage, key: string, valid: (v: unknown) => v is string, mint: () => string): Promise<string> {
  const stored = (await storage.get([key]))[key];
  if (valid(stored)) return stored;
  const minted = mint();
  await storage.set({ [key]: minted });
  return minted;
}

const HWID = /^[A-Za-z0-9_-]{8,64}$/;

/** This install's id. It names no person and no computer; it only lets the account know the same browser again. */
export function deviceId(storage: Storage): Promise<string> {
  return keptOnce(
    storage,
    DEVICE_ID_KEY,
    (v): v is string => typeof v === "string" && HWID.test(v),
    () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join(""),
  );
}

/**
 * THE MACHINE'S CLOCK EPOCH, READ FROM STORAGE OR MINTED ONCE.
 *
 * The epoch says which PROCESS a stamp came from, and everything downstream reads a change in it as
 * "the machine restarted": the hub discards the clock correspondence it measured, and the machine's
 * ComputerSession is declared over and another one started
 * (`packages/domain/core/src/machine-recording.ts`).
 *
 * `HostClient` mints one per instance, which is right for a host whose process IS the machine. It is
 * wrong here, and wrong in the worst way: the machine is a TAB, MV3 restarts this extension's worker
 * constantly, and a fresh epoch per wake would shatter one afternoon of browsing into dozens of
 * sessions a few minutes long — with no user action at all, on the substrate Jacob called the
 * CLEAREST. The tab is what survives the eviction; the epoch has to survive it too.
 *
 * Here rather than in `background.ts` only so it can be tested: it is the I/O that is the whole
 * mechanism, so a pure "mint a token" helper would test nothing that can break.
 */
export function machineEpoch(storage: Storage): Promise<string> {
  // @clock-epoch-ok: the token's lifetime is `chrome.storage.local`'s, which outlives every MV3
  // worker and dies with the pairing — i.e. it is the TAB's, which is the machine. Minted through
  // host-core's own `newClockEpoch` rather than re-spelt here, so there is ONE minter in the tree
  // and `scripts/checks/check-clock-epoch.mjs` can see this site at all.
  return keptOnce(storage, CLOCK_EPOCH_KEY, (v): v is string => typeof v === "string" && v.length > 0, newClockEpoch);
}

/** How this browser is named on the account: data the account's other devices read, so not this page's words. */
export function browserName(nav: { platform?: string; userAgentData?: { platform?: string } } = globalThis.navigator ?? {}): string {
  const os = (nav.userAgentData?.platform || nav.platform || "").trim();
  return os ? `Chrome on ${os}` : "Chrome";
}
