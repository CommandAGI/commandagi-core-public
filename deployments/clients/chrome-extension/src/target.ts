/**
 * WHICH TAB IS THE MACHINE'S SCREEN.
 *
 * A registered computer has one screen. A browser has many tabs, so something has to choose, and the
 * choice is the whole difference between a machine that does what its operator expects and one that
 * types into a tab they had forgotten about.
 *
 * The rule, in order:
 *
 *   1. **A pinned tab wins.** If the operator explicitly pinned a tab in the popup, that is the
 *      machine, and it stays the machine when they go and read their email in another one. This is
 *      the case that makes the extension usable as a *machine* rather than as a remote control for
 *      wherever the mouse happens to be.
 *   2. **Otherwise the active tab of the last-focused window.** With nothing pinned, "this browser"
 *      means the thing in front of the operator, which is also what makes the first run
 *      self-explanatory: you can see what the agent sees.
 *   3. **Otherwise nothing.** A browser with only `chrome://` pages open has no screen, and saying
 *      so is better than attaching to a tab an extension is not allowed to debug.
 *
 * A pin that has since been closed falls back to rule 2 rather than leaving the machine blind — the
 * tab is genuinely gone, and there is no state to preserve.
 */
import { isDebuggableTab } from "./tabs.js";
import type { ChromeLike, ChromeTab } from "./chrome-api.js";

export interface TargetChoice {
  tabId: number;
  title: string;
  url: string;
  /** Why this tab: an explicit pin, or the active tab standing in for "this browser". */
  reason: "pinned" | "active";
}

/**
 * Pure resolution of the rule above. `tabs` is the full tab list; `activeTabs` is the result of a
 * `{active: true, lastFocusedWindow: true}` query (Chrome, not us, decides which window that is).
 */
export function pickTargetTab(
  tabs: ChromeTab[],
  activeTabs: ChromeTab[],
  pinnedTabId: number | null,
): TargetChoice | null {
  if (pinnedTabId !== null) {
    const pinned = tabs.find((t) => t.id === pinnedTabId);
    if (pinned && isDebuggableTab(pinned)) {
      return {
        tabId: pinnedTabId,
        title: pinned.title ?? "",
        url: pinned.url ?? "",
        reason: "pinned",
      };
    }
  }
  const active = activeTabs.find(isDebuggableTab);
  if (!active || typeof active.id !== "number") return null;
  return { tabId: active.id, title: active.title ?? "", url: active.url ?? "", reason: "active" };
}

/** {@link pickTargetTab} against the live browser. */
export async function resolveTarget(
  chrome: ChromeLike,
  pinnedTabId: number | null,
): Promise<TargetChoice | null> {
  const [all, active] = await Promise.all([
    chrome.tabs.query({}),
    chrome.tabs.query({ active: true, lastFocusedWindow: true }),
  ]);
  return pickTargetTab(all, active, pinnedTabId);
}
