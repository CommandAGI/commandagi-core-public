/**
 * The popup/options ↔ service-worker message protocol.
 *
 * It is a separate module with its own narrowing because an MV3 service worker receives messages
 * from anything that can reach `chrome.runtime.sendMessage`, and a worker that trusts the shape of
 * what arrives is a worker that throws inside an event listener — where the stack goes to a devtools
 * console nobody has open. Narrow at the boundary, answer with a reason, never assume.
 */

export type ExtensionRequest =
  | { type: "state" }
  | { type: "pair"; link: string }
  | { type: "sign-in" }
  | { type: "unpair" }
  | { type: "pin"; tabId: number | null }
  | { type: "open-robot" };

/** What the popup renders. Every field answers a question an operator actually asks. */
export interface ExtensionState {
  /** Paired, and to which machine. */
  paired: boolean;
  /** The name of the host this browser paired with, or the CommandAGI it signed in to. */
  hostName: string | null;
  /** Signed in itself (`sign-in.ts`), rather than paired through a host's link. */
  signedIn: boolean;
  /** "off" | "connecting" | "live" | "reconnecting" | … — `HostClient`'s own status vocabulary. */
  status: string;
  /** Deferring to a daemon, hosting ourselves, or undecided because the probe has not run. */
  role: "defer" | "register" | "unknown";
  /** Why that role — shown verbatim, so "why is this browser not in my fleet" is answerable. */
  roleReason: string;
  /** The tab currently acting as the machine's screen. */
  targetTabId: number | null;
  targetTitle: string | null;
  /** Whether that tab was chosen by an explicit pin or is just the active one. */
  targetReason: "pinned" | "active" | null;
  /** The last error, verbatim. Null when the last thing that happened worked. */
  error: string | null;
}

export type ExtensionResponse = { ok: true; state: ExtensionState } | { ok: false; error: string };

/** Narrow an inbound message. Returns null for anything that is not one of ours. */
export function parseRequest(value: unknown): ExtensionRequest | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  switch (v.type) {
    case "state":
    case "sign-in":
    case "unpair":
    case "open-robot":
      return { type: v.type };
    case "pair":
      return typeof v.link === "string" ? { type: "pair", link: v.link } : null;
    case "pin":
      if (v.tabId === null) return { type: "pin", tabId: null };
      return typeof v.tabId === "number" && Number.isFinite(v.tabId)
        ? { type: "pin", tabId: v.tabId }
        : null;
    default:
      return null;
  }
}
