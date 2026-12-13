/**
 * TRUSTED INPUT into the machine's tab.
 *
 * Two facts decide everything in this file.
 *
 * **1. The events must be trusted.** `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent` over the
 * DevTools protocol produce events with `isTrusted: true`, indistinguishable from a human's. A
 * content script's `element.dispatchEvent(new MouseEvent(...))` produces `isTrusted: false`, which
 * React handles fine and a great many real sites — anything with a bot check, most payment frames,
 * some `<input type=file>` paths — refuse outright. A machine that works on the demo page and
 * silently does nothing on the site the operator cares about is worse than no machine, so
 * content-script synthesis is not used anywhere in this extension.
 *
 * **2. The wire is canonical 1280×800.** Every pointer coordinate the platform sends has been
 * normalised into that space by the viewer (`deployments/platform/cloudflare/web-app-worker/src/components/viewers/input.ts`,
 * `EMBODIMENT_W`/`EMBODIMENT_H`) regardless of the real screen size, and the daemon's own tab path
 * rescales out of it the same way (`HostClient.controlTab`). CDP wants tab-viewport CSS pixels, so
 * every pointer action here rescales against the tab's live `innerWidth`/`innerHeight`. Getting this
 * wrong does not fail — it clicks somewhere plausible and wrong, which is why it is tested.
 *
 * The verb vocabulary is the platform's xdotool-flavoured one, the computer-use verbs
 * (packages/domain/world/protocols/computer-use.js) a desktop takes, so an agent drives a
 * browser-machine with the words it already knows. The verbs a tab has no analogue for (`drag`, and
 * the robot domain's `joint`/`pose`/…) are reported unhandled rather than approximated: a dropped
 * action the caller can see beats one aimed somewhere it does not belong.
 *
 * ⟨needs real host⟩ — that a dispatched event is actually trusted, and actually lands, needs Chrome.
 * What is tested (`input.test.ts`) is the mapping: which CDP command, which coordinates, which
 * button, for every verb.
 */
import {
  KEYBOARD_PAYLOAD_SCHEMAS,
  POINTER_PAYLOAD_SCHEMAS,
  WAIT_PAYLOAD_SCHEMAS,
  type ControlAction,
  type ControlSpec,
  type InputAdapter,
} from "@commandagi/host-core";

const BROWSER_CONTROLS: readonly ControlSpec[] = [
  {
    channelId: "pointer",
    kind: "pointer",
    label: "Browser pointer",
    actions: ["click", "double_click", "right_click", "middle_click", "move", "scroll"],
    payloadSchema: POINTER_PAYLOAD_SCHEMAS,
  },
  {
    channelId: "keyboard",
    kind: "keyboard",
    label: "Browser keyboard",
    actions: ["type", "key"],
    payloadSchema: KEYBOARD_PAYLOAD_SCHEMAS,
  },
  {
    channelId: "ctrl",
    kind: "ctrl",
    label: "Browser navigation",
    actions: ["navigate", "back", "forward", "wait"],
    payloadSchema: {
      navigate: {
        type: "object",
        properties: { url: { type: "string", minLength: 1, maxLength: 8_192 } },
        required: ["url"],
        additionalProperties: false,
      },
      back: { type: "object", additionalProperties: false },
      forward: { type: "object", additionalProperties: false },
      wait: WAIT_PAYLOAD_SCHEMAS.wait,
    },
  },
];

/** Canonical embodiment pixel space — must match `EMBODIMENT_W`/`EMBODIMENT_H` in the web viewer. */
export const WIRE_W = 1280;
export const WIRE_H = 800;

/** The part of a `DebuggerTabSurface` this file drives. Structural, so a test can supply a recorder. */
export interface CdpTabLike {
  send<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  viewport(): Promise<{ w: number; h: number }>;
  click(x: number, y: number): Promise<void>;
  type(text: string): Promise<void>;
  key(combo: string): Promise<void>;
  scroll(x: number, y: number, dy: number): Promise<void>;
}

function num(v: unknown, d = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : d;
}

/** Wire (1280×800) → tab CSS pixels. */
export function toTabCoords(
  action: ControlAction,
  viewport: { w: number; h: number },
): { x: number; y: number } {
  return {
    x: (num(action.x) * viewport.w) / WIRE_W,
    y: (num(action.y) * viewport.h) / WIRE_H,
  };
}

/**
 * One step back (-1) or forward (+1) in the tab's own history: read it (`Page.getNavigationHistory`), then go to that
 * entry (`Page.navigateToHistoryEntry`) — what `cdp-tab` sends (packages/domain/world/protocols/cdp.js
 * `historyEntry`), never script (`Runtime.evaluate("history.back()")`). No entry that way is an error, not a no-op.
 */
export async function historyStep(tab: CdpTabLike, delta: -1 | 1): Promise<void> {
  const h = await tab.send<{ currentIndex?: number; entries?: { id?: number }[] }>("Page.getNavigationHistory");
  const i = h?.currentIndex;
  if (typeof i !== "number" || !Array.isArray(h?.entries)) throw new Error("the tab did not report its history");
  const entry = h.entries[i + delta];
  if (!entry || typeof entry.id !== "number")
    throw new Error(delta < 0 ? "the tab has no earlier page to go back to" : "the tab has no later page to go forward to");
  await tab.send("Page.navigateToHistoryEntry", { entryId: entry.id });
}

/** A mouse press+release at a point with a given button and click count. */
async function mouseClick(
  tab: CdpTabLike,
  x: number,
  y: number,
  button: "left" | "right" | "middle",
  clickCount: number,
): Promise<void> {
  const base = { x, y, button, clickCount, buttons: 0 };
  await tab.send("Input.dispatchMouseEvent", { type: "mousePressed", ...base });
  await tab.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...base });
}

/**
 * Execute one control action against a tab. Resolves `true` when the verb was handled and `false`
 * when this machine has no analogue for it — never throws for an unknown verb, and never guesses.
 */
export async function dispatchToTab(tab: CdpTabLike, action: ControlAction): Promise<boolean> {
  const at = async () => toTabCoords(action, await tab.viewport());
  switch (action.type) {
    case "move":
    case "mousemove": {
      const { x, y } = await at();
      await tab.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, buttons: 0 });
      return true;
    }
    case "click":
    case "left_click": {
      const { x, y } = await at();
      // Through the surface, so a single click is byte-identical to the daemon's CDP path.
      await tab.click(x, y);
      return true;
    }
    case "double_click":
    case "doubleclick": {
      const { x, y } = await at();
      await mouseClick(tab, x, y, "left", 2);
      return true;
    }
    case "right_click":
    case "rightclick": {
      const { x, y } = await at();
      await mouseClick(tab, x, y, "right", 1);
      return true;
    }
    case "middle_click": {
      const { x, y } = await at();
      await mouseClick(tab, x, y, "middle", 1);
      return true;
    }
    case "scroll": {
      const { x, y } = await at();
      await tab.scroll(x, y, num(action.dy ?? action.amount, 0));
      return true;
    }
    case "type": {
      const text = String(action.text ?? "");
      if (text) await tab.type(text);
      return true;
    }
    case "key":
    case "keypress": {
      const combo = String(action.key ?? action.keys ?? "");
      if (combo) await tab.key(combo);
      return true;
    }
    // A browser machine has one verb a desktop does not: go somewhere. Without it, an agent has to
    // click the omnibox — which is browser chrome, outside the page, and therefore outside CDP's
    // reach entirely. `Page.navigate` is the only way in.
    case "navigate":
    case "goto":
    case "open_url": {
      const url = String(action.url ?? action.text ?? "");
      if (!url) return false;
      await tab.send("Page.navigate", { url });
      return true;
    }
    case "back":
      await historyStep(tab, -1);
      return true;
    case "forward":
      await historyStep(tab, 1);
      return true;
    case "wait":
      await new Promise((r) => setTimeout(r, num(action.ms, 200)));
      return true;
    default:
      return false;
  }
}

/**
 * The `InputAdapter` handed to `HostClient`. It resolves the target tab per action rather than
 * holding one, because the machine's screen legitimately moves: with nothing pinned, the operator
 * switching tabs IS the machine changing what it is looking at, and an adapter caching the first tab
 * would keep driving a page that is no longer on screen.
 */
export class BrowserInputAdapter implements InputAdapter {
  readonly controls = BROWSER_CONTROLS;
  constructor(
    private readonly resolve: () => Promise<CdpTabLike | null>,
    private readonly onUnhandled?: (action: ControlAction) => void,
  ) {}

  async execute(action: ControlAction): Promise<void> {
    const tab = await this.resolve();
    if (!tab) {
      throw new Error(
        "no attachable tab: this browser has no page the extension may drive (a chrome:// page or the Web Store cannot be debugged)",
      );
    }
    if (!(await dispatchToTab(tab, action))) this.onUnhandled?.(action);
  }
}
