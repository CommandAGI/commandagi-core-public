/**
 * THE SERVICE WORKER — the only module in this extension that touches a global, and therefore the
 * only one that cannot be tested here.
 *
 * Everything it does is a call into a module that CAN be: `probeDaemon`/`decideRole` decide whether
 * to defer, `parseHandoff` reads the pairing link and `presentCode` trades its code for the device
 * credential, `resolveTarget` picks the tab, `AttachmentSet` owns the debugger sessions,
 * `buildBrowserHost` builds the machine. This file is the wiring, kept deliberately thin so that
 * "untested" covers as little as possible (`device-pairing.test.ts` runs the same calls against a
 * real local host).
 *
 * ⟨needs real host⟩ — all of it. Loading it in Chrome is the only way to observe it.
 *
 * ## Order of operations on wake
 *
 * MV3 restarts this worker constantly, so "on wake" is the normal path, not a special case:
 *
 *   1. read the stored pairing (`chrome.storage.local` — a module variable is already gone);
 *   2. probe for a daemon, ONCE, and cache the decision for this worker's lifetime;
 *   3. if deferring: serve the daemon over the native port and register nothing;
 *   4. if registering and paired: a browser that signed in itself takes a new binding when its own is old
 *      (`sign-in.ts renew`, the same machine); then start the `HostClient` with the pairing's device
 *      credential, which keeps the worker alive by streaming frames over its WebSocket.
 *
 * Step 2 costs a fixed probe window on every wake. It is paid before going live rather than after,
 * because the alternative — register first, then discover a daemon and unregister — is a machine
 * that flickers in and out of the operator's fleet.
 */
import type { HostClient } from "@commandagi/host-core";

import { ambientChrome, type ChromeLike } from "./chrome-api.js";
import { decideRole, probeDaemon, serveDaemon, type RoleDecision } from "./daemon.js";
import { buildBrowserHost } from "./host.js";
import { t } from "./i18n.js";
import { parseRequest, type ExtensionState } from "./messages.js";
import {
  CLOCK_EPOCH_KEY,
  PAIRING_KEY,
  PINNED_TAB_KEY,
  PairingError,
  browserName,
  deviceId,
  machineEpoch,
  parseHandoff,
  presentCode,
  readStoredPairing,
  type StoredPairing,
} from "./pairing.js";
import { AttachmentSet } from "./session.js";
import { PLATFORMS, PLATFORM_KEY, SignInError, platformNamed, renew, renewDue, signIn, signOut } from "./sign-in.js";
import { ExtensionTabs } from "./tabs.js";
import { resolveTarget, type TargetChoice } from "./target.js";

const chrome: ChromeLike = ambientChrome();
const attachments = new AttachmentSet(chrome);

/** Widened with "unknown" for the window before the probe runs — a state the popup must be able to
 *  render, because on a cold wake it is the true one for the first fraction of a second. */
let decision: { role: "defer" | "register" | "unknown"; because: string } = {
  role: "unknown",
  because: "not probed yet",
};
/** The probe in flight or done: a second caller waits for the same answer rather than reading the unprobed placeholder. */
let probing: Promise<RoleDecision> | null = null;
let status = "off";
let lastError: string | null = null;
let target: TargetChoice | null = null;
/** The running machine, or the start in flight (two wake events must not start two). */
let host: Promise<HostClient | null> | null = null;

async function storedPairing(): Promise<StoredPairing | null> {
  const bag = await chrome.storage.local.get([PAIRING_KEY]);
  return readStoredPairing(bag[PAIRING_KEY]);
}

/**
 * The pairing to start with: a signed-in browser's binding renewed when it is due. A grant the person ended drops the
 * pairing (the popup asks for a sign-in); a platform that does not answer leaves the binding it has, still good for
 * ten days, and the next wake tries again.
 */
async function currentPairing(): Promise<StoredPairing | null> {
  const pairing = await storedPairing();
  if (!pairing || !renewDue(pairing, Date.now())) return pairing;
  try {
    const renewed = await renew(pairing, { hwid: await deviceId(chrome.storage.local) });
    await chrome.storage.local.set({ [PAIRING_KEY]: renewed });
    return renewed;
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err);
    if (err instanceof SignInError && err.message === t("signInEnded")) {
      await chrome.storage.local.remove([PAIRING_KEY, CLOCK_EPOCH_KEY]);
      return null;
    }
    return pairing;
  }
}

/** A new machine's pairing replaces the stored one: its own clock epoch, then the machine started. */
async function adopt(pairing: StoredPairing): Promise<void> {
  await stopHost();
  // A NEW PAIRING IS A NEW MACHINE. Drop the old epoch so one is minted for it — the previous
  // machine's timeline has nothing to do with this one, and reusing its token would make the
  // hub fuse two unrelated clocks.
  await chrome.storage.local.remove([CLOCK_EPOCH_KEY]);
  await chrome.storage.local.set({ [PAIRING_KEY]: pairing });
  lastError = null;
  await ensureHost();
}

async function pinnedTabId(): Promise<number | null> {
  const bag = await chrome.storage.local.get([PINNED_TAB_KEY]);
  const v = bag[PINNED_TAB_KEY];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** The tab that is the machine's screen right now, attached and ready to drive. */
async function currentSurface() {
  target = await resolveTarget(chrome, await pinnedTabId());
  if (!target) return null;
  return attachments.get(target.tabId, { title: target.title, url: target.url });
}

/** Probe once per worker lifetime; the answer cannot change while the worker lives, because the
 *  relay's own process dies with the daemon and would have disconnected our port. */
function ensureProbed(): Promise<RoleDecision> {
  probing ??= (async () => {
    const probe = await probeDaemon(chrome.runtime);
    const decided = decideRole(probe);
    decision = decided;
    if (decided.role === "defer" && probe.port) {
      serveDaemon(probe.port, { chrome, surface: (tabId) => attachments.get(tabId) }, (err) => {
        lastError = err instanceof Error ? err.message : String(err);
      });
      status = "bridged";
    }
    return decided;
  })();
  return probing;
}

/** Start the machine with the stored device credential, once, when this browser is its own machine. */
function ensureHost(): Promise<HostClient | null> {
  host ??= (async () => {
    const role = await ensureProbed();
    if (role.role !== "register") return null;
    const pairing = await currentPairing();
    if (!pairing) return null;
    const client = buildBrowserHost({
      connect: pairing.connect,
      name: pairing.device.name,
      resolveTab: currentSurface,
      tabs: new ExtensionTabs(chrome, attachments),
      clockEpoch: await machineEpoch(chrome.storage.local),
      onStatus: (s) => {
        status = s;
      },
      onError: (err) => {
        lastError = err instanceof Error ? err.message : t("hostSocketError");
      },
      onUnhandled: (verb) => {
        lastError = t("hostUnhandled", verb);
      },
    });
    await client.start();
    return client;
  })().catch((err: unknown) => {
    lastError = err instanceof Error ? err.message : String(err);
    host = null;
    return null;
  });
  return host;
}

async function stopHost(): Promise<void> {
  const running = host;
  host = null;
  (await running)?.stop();
  attachments.releaseAll();
  status = "off";
}

async function currentState(): Promise<ExtensionState> {
  const pairing = await storedPairing();
  if (!target) target = await resolveTarget(chrome, await pinnedTabId());
  return {
    paired: pairing !== null,
    hostName: pairing?.hostName ?? null,
    signedIn: !!pairing?.account,
    status,
    role: decision.role,
    roleReason: decision.because,
    targetTabId: target?.tabId ?? null,
    targetTitle: target?.title ?? null,
    targetReason: target?.reason ?? null,
    error: lastError,
  };
}

chrome.runtime.onMessage.addListener((raw, _sender, respond) => {
  const req = parseRequest(raw);
  if (!req) return;
  void (async () => {
    try {
      switch (req.type) {
        case "state":
          // A click on the toolbar icon wakes the worker and opens the popup at once; the popup reads the state once,
          // so it waits for the probe (at most its 750 ms window) rather than show "Checking…" until it is reopened.
          await ensureProbed();
          break;
        case "pair": {
          const handoff = parseHandoff(req.link);
          // A browser that gives its tabs to the desktop app is already part of that computer: a machine of its
          // own beside it would be the duplicate `daemon.ts` exists to prevent.
          if ((await ensureProbed()).role !== "register") throw new PairingError(t("pairDeferring"));
          const pairing = await presentCode({
            handoff,
            name: browserName(),
            kind: "desktop",
            client: "chrome",
            hwid: await deviceId(chrome.storage.local),
          });
          await adopt(pairing);
          break;
        }
        case "sign-in": {
          // As with a link: a browser that gives its tabs to the desktop app is already part of that computer.
          if ((await ensureProbed()).role !== "register") throw new SignInError(t("pairDeferring"));
          const platform = PLATFORMS[platformNamed((await chrome.storage.local.get([PLATFORM_KEY]))[PLATFORM_KEY])];
          const before = await storedPairing();
          const pairing = await signIn({ platform, identity: chrome.identity, name: browserName(), hwid: await deviceId(chrome.storage.local) });
          await adopt(pairing);
          // A sign-in that replaced an earlier one ends that one's grant, so one grant holds this browser.
          if (before?.account && before.account.refreshToken !== pairing.account?.refreshToken)
            await signOut(before).catch(() => undefined);
          break;
        }
        case "unpair": {
          const pairing = await storedPairing();
          await stopHost();
          // The epoch goes with the pairing. Unpairing is the one gesture that genuinely ends this
          // machine: the next pairing is a new machine on a new row, and carrying the old token into
          // it would tell the hub that a machine it has never seen has been running all along.
          await chrome.storage.local.remove([PAIRING_KEY, CLOCK_EPOCH_KEY]);
          lastError = null;
          // A signed-in browser ends its grant too. The pairing is gone here either way; a grant that could not be
          // ended is named, with where the person ends it.
          if (pairing?.account)
            await signOut(pairing).catch((err: unknown) => {
              lastError = t("signOutFailed", err instanceof Error ? err.message : String(err));
            });
          break;
        }
        case "pin":
          if (req.tabId === null) await chrome.storage.local.remove([PINNED_TAB_KEY]);
          else await chrome.storage.local.set({ [PINNED_TAB_KEY]: req.tabId });
          target = await resolveTarget(chrome, req.tabId);
          break;
        case "open-robot":
          await chrome.windows.create({
            url: chrome.runtime.getURL("robot.html"),
            type: "popup",
            width: 420,
            height: 560,
          });
          break;
      }
      respond({ ok: true, state: await currentState() });
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      respond({ ok: false, error: lastError });
    }
  })();
  // Keep the message channel open for the async answer above. Without this the popup's
  // `sendMessage` resolves with undefined and the UI silently renders an empty state.
  return true;
});

chrome.runtime.onInstalled.addListener(() => void ensureHost());
chrome.runtime.onStartup.addListener(() => void ensureHost());
// A worker that was evicted and woken by any event should get back to work rather than waiting for
// somebody to open the popup.
void ensureHost();
