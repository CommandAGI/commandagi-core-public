/**
 * THE BROWSER AS A MACHINE — the `HostClient` this extension runs when there is no daemon to defer
 * to, bound with the device credential that pairing gave it (`pairing.ts presentCode`).
 *
 * Everything about being a machine on this platform is already in `packages/runtime/host-core`: the
 * runtime WebSocket, announcing channels, going live, streaming frames, taking control actions,
 * reconnecting with backoff. `HostClient` is a DUMB EXECUTOR by design — it never thinks, the
 * Durable Object owns the agent loop — which is exactly what makes it portable enough to run in an
 * MV3 service worker. It never registers here: the offering host registered this machine on its
 * account when the code was presented, and `connect` is that binding. The extension never holds an
 * account key, so a refused binding is reported, never re-registered. This file supplies three
 * adapters and no logic:
 *
 *   • `capture`   — `TabCaptureAdapter`, the tab's viewport as the machine's screen;
 *   • `input`     — `BrowserInputAdapter`, trusted CDP events into that same tab;
 *   • `structure` — the page itself: the tab's accessibility tree joined with its layout boxes
 *                   (host-core `TabSession.captureStructure`), on the screen channel as `capture_structure`.
 *
 * and the tab manager (`tabs`, `tabs.ts ExtensionTabs`): every tab of the browser on the `tabs` channel, which tab the
 * person is looking at, any tab streamed and driven as its own `tab:<id>` channel, a page opened in a new tab.
 *
 * It deliberately supplies NOTHING else. No `shell`, no `files`, no `fileBroker`, no `windows`, no
 * `terminals`, no `processes`. Those are capability declarations, and an extension has none of them:
 * a browser extension cannot read the disk, cannot run a program, cannot enumerate OS windows and
 * cannot inject input outside the browser. Declaring one would put a verb in front of an agent that
 * fails on every call — which is worse than the capability being absent, because absent is a fact
 * the planner can route around. This is conclusion 4 of the decision note, expressed as the shape of
 * an options object rather than as a comment.
 *
 * Kind: `desktop` — the `computer`-class kind from `EMBODIMENT_KINDS`, not a new one. A browser is a
 * computer whose reach happens to stop at the tab boundary, and its capability is its declared
 * CHANNELS (one screen, the page's structure, and pointer/keyboard through the input adapter), never
 * its label. The ontology's own header makes that point; adding a `browser` kind would be adding a
 * word without adding a fact.
 *
 * ## Staying alive
 *
 * An MV3 service worker is killed after ~30s idle, which would take the machine offline every time
 * the operator stopped watching. It is NOT killed while a WebSocket is exchanging messages (Chrome
 * 116+ counts WebSocket activity as extension activity), and `HostClient`'s capture loop sends a
 * frame every `frameIntervalMs`. That is what keeps this alive — a real, load-bearing consequence of
 * the frame interval, and the reason `minimum_chrome_version` is pinned in the manifest.
 *
 * ⟨needs real host⟩ — worker lifetime needs Chrome. The binding, the channels and the frames are
 * checked against the platform's relay fake with a real local host (`device-pairing.test.ts`).
 */
import { HostClient, type StructureCapture, type TabProvider } from "@commandagi/host-core";

import { TabCaptureAdapter } from "./capture.js";
import { t } from "./i18n.js";
import { BrowserInputAdapter, type CdpTabLike } from "./input.js";
import type { DeviceConnect } from "./pairing.js";

/** A tab the machine drives: CDP for input and frames, and its page read without script. */
export interface BrowserTab extends CdpTabLike {
  captureStructure(): Promise<StructureCapture>;
}

/** ~2 fps. Fast enough to watch, slow enough that a browser machine is not a video encoder — and
 *  frequent enough to hold the MV3 service worker's activity timer open. */
const FRAME_INTERVAL_MS = 500;

export interface BrowserHostOptions {
  /** The device credential pairing gave this browser. */
  connect: DeviceConnect;
  /** Resolve the tab that is currently the machine's screen (see `target.ts`). */
  resolveTab: () => Promise<BrowserTab | null>;
  /** Every tab of the browser, as the `tabs` channel (`tabs.ts ExtensionTabs`): list, stream, drive and open tabs. */
  tabs?: TabProvider;
  /** A human-readable name for the machine, shown in the fleet. */
  name: string;
  /**
   * THE EPOCH THE TAB HAS BEEN ALIVE UNDER — supplied by the caller, never minted here.
   *
   * `HostClient` mints one per instance and this function is called on every MV3 service-worker
   * wake, while the tab it drives survives untouched. A per-wake epoch is read downstream as a
   * restart: it discards the hub's measured clock correspondence and ends the machine's
   * ComputerSession. `pairing.ts`'s `machineEpoch()` keeps it in `chrome.storage.local`, beside
   * the pinned tab id, for exactly the same reason that id is there.
   */
  clockEpoch: string;
  onStatus?: (status: string) => void;
  onError?: (err: unknown) => void;
  /** A control verb this machine has no analogue for — reported, never approximated. */
  onUnhandled?: (verb: string) => void;
}

/** Build (but do not start) the machine. */
export function buildBrowserHost(opts: BrowserHostOptions): HostClient {
  const resolve = opts.resolveTab;
  return new HostClient({
    connect: {
      controlUrl: opts.connect.controlUrl,
      token: opts.connect.token,
      embodimentId: opts.connect.embodimentId,
    },
    embodimentKind: "desktop",
    embodimentName: opts.name,
    title: opts.name,
    // `kind: "screen"` is the platform's conventional visual kind (`DEFAULT_CHANNEL` in host-core) — the
    // same kind a desktop's display announces, so a viewer renders a browser machine with the
    // click-surface widget without knowing what a browser is.
    // i18n-ignore: a channel's label is data the account's other devices read, not this extension's words
    channel: { channelId: "screen", label: "Browser", kind: "screen" },
    capture: new TabCaptureAdapter(resolve),
    input: new BrowserInputAdapter(resolve, (action) => opts.onUnhandled?.(action.type)),
    structure: {
      available: async () => (await resolve()) !== null,
      capture: async () => {
        const tab = await resolve();
        if (!tab) throw new Error("no attachable tab to read");
        return tab.captureStructure();
      },
    },
    ...(opts.tabs ? { tabBridge: opts.tabs } : {}),
    frameIntervalMs: FRAME_INTERVAL_MS,
    scale: 0.75,
    clockEpoch: opts.clockEpoch,
    reconnect: true,
    greeting: t("hostGreeting"),
    onStatus: (s) => opts.onStatus?.(s),
    onError: (e) => opts.onError?.(e),
  });
}
