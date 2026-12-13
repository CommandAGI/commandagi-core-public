/**
 * `commandagi-display` — local Expo native module bridging real EXTERNAL displays to JS for CommandAGI
 * presence (docs/architecture/platform/PRESENCE.md §3/§4). The dual of `commandagi-sensors`: instead of reading the world it
 * lets the agent put a scene onto a physical screen plugged into (or cast from) the phone.
 *
 * Native side (needs Xcode / Gradle to compile; graceful no-op until then):
 *  - Android (Kotlin): `DisplayManager` enumerates secondary `Display`s (USB-C/HDMI adapters + system
 *    cast displays); a `Presentation` hosting a `WebView` renders the scene HTML; a `DisplayListener`
 *    fires `onDisplaysChanged` on hotplug.
 *  - iOS (Swift): external `UIScreen`s (USB-C DisplayPort on iPhone 15+/iPads + AirPlay screens); a
 *    `UIWindow` bound to the external screen hosts a `WKWebView`; `UIScreen.didConnect/didDisconnect`
 *    notifications fire `onDisplaysChanged`.
 *
 * This TS layer is the typed, cross-platform contract. It plugs into `@commandagi/host-core`'s
 * `OutputProvider` (via {@link listExternalOutputs}) and the presence renderer (via
 * {@link NativeExternalSurface}). When the module isn't linked every call degrades to "no external
 * display", so the phone's own-screen presence still works fully.
 */
import type { OutputSpecLite } from "@commandagi/host-core";
import { getNativeModule, type ExternalDisplayInfo } from "./src/CommandagiDisplayModule";

export {
  __setNativeModuleForTests,
  getNativeModule,
  type CommandagiDisplayNativeModule,
  type ExternalDisplayInfo,
} from "./src/CommandagiDisplayModule";

/** Prefix for external-display output ids so the DO/host can distinguish them from the own screen. */
export const EXTERNAL_OUTPUT_PREFIX = "display:";

/** Enumerate external displays; `[]` on any platform without the module linked or nothing attached. */
export async function listExternalDisplays(): Promise<ExternalDisplayInfo[]> {
  const mod = getNativeModule();
  if (!mod) return [];
  try {
    const list = await mod.listExternalDisplays();
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/**
 * External displays as host-core {@link OutputSpecLite}s (kind "display", `external: true`). Ids are
 * prefixed with {@link EXTERNAL_OUTPUT_PREFIX} so present/say targeting can route them to the native
 * surface. Empty when nothing is attached — the phone then advertises only its own screen + speaker.
 */
export async function listExternalOutputs(): Promise<OutputSpecLite[]> {
  const displays = await listExternalDisplays();
  return displays.map((d) => ({
    outputId: `${EXTERNAL_OUTPUT_PREFIX}${d.id}`,
    kind: "display" as const,
    label: d.name || "External display",
    external: true,
    ...(d.width > 0 ? { width: d.width } : {}),
    ...(d.height > 0 ? { height: d.height } : {}),
    ...(d.scale > 0 ? { scale: d.scale } : {}),
  }));
}

/** True when a given output id addresses a native external display. */
export function isExternalOutputId(outputId: string | undefined): boolean {
  return !!outputId && outputId.startsWith(EXTERNAL_OUTPUT_PREFIX);
}

/** The native display id from an external output id (strips {@link EXTERNAL_OUTPUT_PREFIX}). */
export function externalDisplayId(outputId: string | undefined): string {
  return outputId && outputId.startsWith(EXTERNAL_OUTPUT_PREFIX)
    ? outputId.slice(EXTERNAL_OUTPUT_PREFIX.length)
    : "";
}

/**
 * Subscribe to display hotplug. Returns an unsubscribe fn; a no-op unsubscribe when the module isn't
 * linked. Expo modules that declare `Events(...)` expose `addListener`.
 */
export function addDisplaysChangedListener(cb: () => void): () => void {
  const mod = getNativeModule() as unknown as {
    addListener?: (name: string, cb: () => void) => { remove: () => void };
  } | null;
  if (!mod?.addListener) return () => {};
  try {
    const sub = mod.addListener("onDisplaysChanged", cb);
    return () => {
      try {
        sub.remove();
      } catch {
        /* ignore */
      }
    };
  } catch {
    return () => {};
  }
}

/**
 * A presence render **surface** backed by the native external display — the sibling of the in-app
 * WebView surface. `PresenceController` calls these to load a scene onto the external screen and drive
 * it live. Every method is a safe no-op when the native module is absent, so external presence simply
 * doesn't happen (the own-screen path is unaffected).
 */
export class NativeExternalSurface {
  /** Load scene `html` onto the external display `displayId` ("" ⇒ first external). */
  async load(displayId: string, html: string): Promise<boolean> {
    const mod = getNativeModule();
    if (!mod) return false;
    try {
      return await mod.presentHtml(displayId, html);
    } catch {
      return false;
    }
  }

  /** Drive the external WebView (e.g. `window.__faceLevel(0.6)`), no-op when nothing is presented. */
  async eval(js: string): Promise<void> {
    const mod = getNativeModule();
    if (!mod) return;
    try {
      await mod.evalExternalJs(js);
    } catch {
      /* ignore */
    }
  }

  /** Hand the external display back. */
  async clear(): Promise<void> {
    const mod = getNativeModule();
    if (!mod) return;
    try {
      await mod.clearExternal();
    } catch {
      /* ignore */
    }
  }
}
