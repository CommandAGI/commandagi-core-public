/**
 * WHO CAN BE THE POINTER — the relay role, decoupled from the hardware that happens to fill it.
 *
 * Some hosts cannot be driven from inside. iOS is the sharp case: a third-party app may not read
 * another app's accessibility tree or synthesize touch into it, and that is a platform boundary rather
 * than a missing feature. But every one of those hosts accepts a *paired pointer* — a Bluetooth HID
 * mouse/keyboard is an ordinary accessory, and the OS routes it system-wide (AssistiveTouch on iOS,
 * plain input everywhere else). So control arrives from OUTSIDE, and the only question is what is
 * standing outside holding the pointer.
 *
 * The WIRE is already general: {@link HidControl} is the intent vocabulary and `controlActionToHid`
 * lowers a canonical control action into it, shared by firmware, client and adapter so none of them can
 * drift. What was NOT general was the assumption that the thing on the other end is our ESP32 board,
 * reached as a BLE central. This module names the role instead, so the same intents can be delivered
 * by whatever is actually to hand — a relay board, an Android phone advertising itself as a mouse, a
 * computer doing the same — and a surface can ask "what could drive this?" without knowing any of them.
 *
 * ## Two roles, and the difference matters to the user
 *
 * A `peripheral` provider IS the pointer: the device running our app advertises itself as a HID mouse
 * and keyboard, and the target pairs directly with it. Nothing else to buy.
 *
 * A `bridge` provider DRIVES a separate pointer: our app is a BLE central talking to relay hardware,
 * which is the thing the target pairs with. That needs a board, and a person deciding between the two
 * mostly wants to know exactly that.
 */
import type { HidControl } from "./embodimentProvisioning";

/** Where the pointer physically lives. See the header — this is the fact a chooser surfaces first. */
export type HidRelayRole = "peripheral" | "bridge";

/** The platforms a provider can be asked about. Open-ended by intent: a new shell adds a row here and
 *  every provider declares itself against it, rather than each provider growing a private switch. */
export const HID_RELAY_PLATFORMS = ["android", "ios", "macos", "windows", "linux", "web"] as const;
export type HidRelayPlatform = (typeof HID_RELAY_PLATFORMS)[number];

/**
 * Whether a provider works on a platform, and when it does not, WHY.
 *
 * The reason is not decoration. "iOS cannot do this" and "we have not built it for iOS" are different
 * sentences with different futures, and a UI that omits an unavailable option silently teaches the user
 * the option does not exist. `blocked` means the platform forbids it and no amount of work changes
 * that; `unbuilt` means it is possible and nobody has done it yet.
 */
export type HidRelaySupport =
  | { status: "supported"; since?: string }
  | { status: "blocked"; reason: string }
  | { status: "unbuilt"; reason: string };

export interface HidRelayProviderDef {
  id: string;
  role: HidRelayRole;
  /** Does the user need to obtain anything beyond a device they already own? */
  needsHardware: boolean;
  /** Per-platform verdict. A platform absent from this map is `unbuilt` with no stated reason. */
  support: Partial<Record<HidRelayPlatform, HidRelaySupport>>;
}

/**
 * THE PROVIDERS.
 *
 * Rows, not code branches: adding a way to hold the pointer is one entry, and every chooser, every
 * "why can't I" explanation and every capability probe follows from it. No user-facing WORDS live here
 * — core has no request context and must never import a translator, so a surface resolves
 * `core.hidRelay.<id>.*` and this holds only the decisions.
 */
export const HID_RELAY_PROVIDERS: readonly HidRelayProviderDef[] = [
  {
    // The device in the user's other hand. `BluetoothHidDevice` (API 28+) lets an Android app register
    // as a HID peripheral and send reports to a connected host — no board, no cable.
    id: "android-hid",
    role: "peripheral",
    needsHardware: false,
    support: {
      android: { status: "supported", since: "android-9" },
      ios: {
        status: "blocked",
        // CoreBluetooth will publish a custom GATT service, but HID-over-GATT (0x1812) is reserved by
        // the system: a third-party iOS app cannot advertise itself as a keyboard or mouse. So an
        // iPhone can be the TARGET of a relay and never the relay itself.
        reason: "ios-reserves-hogp",
      },
    },
  },
  {
    // The user's computer, advertising itself as a HID peripheral. Real on Linux through BlueZ, and
    // not exposed by the OS on macOS or Windows without a driver we do not ship.
    id: "desktop-hid",
    role: "peripheral",
    needsHardware: false,
    support: {
      linux: { status: "unbuilt", reason: "bluez-hogp-not-wired" },
      macos: { status: "blocked", reason: "no-third-party-hid-peripheral" },
      windows: { status: "blocked", reason: "no-third-party-hid-peripheral" },
    },
  },
  {
    // The CommandAGI relay board (`deployments/clients/firmware/ESP32-BLE-relay`). Anything that can be a BLE central can drive
    // it, which is every platform we ship — including the ones that cannot be a peripheral themselves.
    // That universality is exactly why it exists.
    id: "esp32-relay",
    role: "bridge",
    needsHardware: true,
    support: {
      android: { status: "supported" },
      ios: { status: "supported" },
      macos: { status: "supported" },
      windows: { status: "supported" },
      linux: { status: "supported" },
      web: { status: "supported" },
    },
  },
];

export function hidRelayProvider(id: string): HidRelayProviderDef | undefined {
  return HID_RELAY_PROVIDERS.find((p) => p.id === id);
}

/** How a provider fares on a platform. An unlisted pairing is `unbuilt` rather than absent, so a
 *  caller never has to distinguish "no row" from "no answer". */
export function hidRelaySupport(id: string, platform: HidRelayPlatform): HidRelaySupport {
  return (
    hidRelayProvider(id)?.support[platform] ?? { status: "unbuilt", reason: "not-declared" }
  );
}

/**
 * Every way to hold the pointer that works SOMEWHERE, cheapest first.
 *
 * The list a "set up control for this device" screen renders. It is deliberately not filtered to the
 * reader's own platform: the screen is being read on the TARGET (an iPhone), and every option on it
 * describes a different device the user might go and pick up.
 */
export function hidRelayHelpers(): HidRelayProviderDef[] {
  return HID_RELAY_PROVIDERS.filter((p) =>
    HID_RELAY_PLATFORMS.some((pl) => hidRelaySupport(p.id, pl).status === "supported"),
  ).sort((a, b) => Number(a.needsHardware) - Number(b.needsHardware));
}

/**
 * True when a host can only be driven from outside — i.e. it cannot inject input into its own apps.
 *
 * Only iOS today, and stated as a question about the PLATFORM rather than a special case inside a
 * component, because three surfaces need the same answer: the connect button (guide instead of a
 * spinner), the relay setup screen, and anything explaining why a phone is watch-only.
 */
export function needsExternalPointer(platform: HidRelayPlatform): boolean {
  return platform === "ios";
}

/**
 * The transport-agnostic pointer.
 *
 * Implemented once per provider — an Expo module writing HID reports on Android, a BLE central writing
 * GATT to the relay board, a desktop peripheral — and consumed by anything that has a
 * {@link HidControl} to deliver. Deliberately narrow: connection lifecycle plus one verb, because
 * everything else is already expressed in the intent vocabulary.
 */
export interface HidRelay {
  readonly providerId: string;
  /** Is this provider usable right now — permissions granted, adapter on, host paired? */
  available(): Promise<boolean>;
  /** Begin holding the pointer. Resolves once a host is connected and reports will land. */
  connect(): Promise<void>;
  /** Deliver one intent. Throws if not connected — a silently dropped tap is worse than a loud one. */
  send(intent: HidControl): Promise<void>;
  disconnect(): Promise<void>;
}
