/**
 * Shared control-relay singleton + React hook. The BLE HID relay connection must OUTLIVE any single
 * screen: you connect it on the "Make available" chooser and then use it in the session screen, so it
 * can't be owned by one component's lifecycle. One persistent {@link HidRelayInput} lives here; screens
 * observe its state via {@link useRelay} and hand the same instance to `useRobotHost({ control })`.
 *
 * The relay is the cross-app / iOS control path (a paired BT HID pointer the OS accepts system-wide);
 * on Android with the AccessibilityService enabled, on-embodiment a11y control is preferred and this stays
 * an optional fallback for a11y-blind apps (games, DRM'd views).
 */
import { useEffect, useState } from "react";
import { HidRelayInput, type RelayInfo } from "./hidRelay";

let singleton: HidRelayInput | null = null;
let info: RelayInfo | null = null;
const listeners = new Set<(info: RelayInfo | null) => void>();

function emit(next: RelayInfo | null): void {
  info = next;
  for (const l of listeners) l(next);
}

/** The process-wide persistent relay adapter (created lazily). Hand `.input` to useRobotHost's control. */
export function getRelay(): HidRelayInput {
  if (!singleton) {
    singleton = new HidRelayInput(
      { onConnected: (i) => emit(i), onError: () => {} },
      { persistent: true },
    );
  }
  return singleton;
}

/** Scan for nearby relays (advertising the shared CAGI service). */
export async function scanRelays(timeoutMs = 6000): Promise<RelayInfo[]> {
  return getRelay().scan(timeoutMs);
}

/** Connect a relay by id (from {@link scanRelays}). */
export async function connectRelay(id: string): Promise<void> {
  await getRelay().connect(id);
}

/** Convenience: scan and connect the first relay found (one-tap pairing when exactly one is nearby). */
export async function connectFirstRelay(timeoutMs = 6000): Promise<RelayInfo | null> {
  const found = await scanRelays(timeoutMs);
  if (!found.length) return null;
  await connectRelay(found[0]!.id);
  return found[0]!;
}

export async function disconnectRelay(): Promise<void> {
  if (singleton) await singleton.disconnect();
}

/** Subscribe to relay connection changes; returns the current info + an unsubscribe. */
export function useRelay(): { info: RelayInfo | null; connected: boolean } {
  const [current, setCurrent] = useState<RelayInfo | null>(info);
  useEffect(() => {
    listeners.add(setCurrent);
    setCurrent(info);
    return () => {
      listeners.delete(setCurrent);
    };
  }, []);
  return { info: current, connected: !!current };
}
