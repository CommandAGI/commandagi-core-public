/**
 * HID control relay client — the mobile half of "control this phone across ALL apps".
 *
 * The CommandAGI **control relay** (`kind: "relay"`, packages/domain/core/src/embodimentProvisioning.ts) is a small
 * BLE accessory that pairs to the phone as a standard Bluetooth HID mouse/keyboard. This client connects
 * to it over GATT and writes {@link HidControl} intents to its HID characteristic; the relay firmware
 * turns each intent into a raw HID report the phone's OS accepts system-wide. That's what lets an agent
 * drive UX in apps with no accessibility tree (games, DRM'd views) and on iOS — where a third-party app
 * cannot synthesize touch into other apps, but the OS *does* accept a paired BT pointer (AssistiveTouch).
 *
 * `HidRelayInput` is a host-core {@link InputAdapter}: the SAME control wire that drives desktops/VMs
 * drives the phone through the relay. It maps each canonical `ControlAction` to a HID intent via core's
 * {@link controlActionToHid} (kept next to the wire schema so firmware/client never drift), decomposing
 * drags into down/move/up. It's a dumb transport — pairing/recognition reuses the shared BLE provisioning
 * service, exactly like cameras + the robot arm (see bleBridge.ts).
 */
import { PermissionsAndroid, Platform } from "react-native";
import { BleManager, type Device } from "react-native-ble-plx";
import {
  KEYBOARD_PAYLOAD_SCHEMAS,
  POINTER_PAYLOAD_SCHEMAS,
  type InputAdapter,
} from "@commandagi/host-core";
import {
  CAGI_EMBODIMENT_SERVICE_UUID,
  CAGI_EMBODIMENT_CHAR_HID_UUID,
  controlActionToHid,
  encodeHidControl,
  type HidControl,
} from "@commandagi/primitives";
import { l10n } from "./i18n";

/** Base64-encode raw bytes for react-native-ble-plx writes (it speaks base64), without a Buffer dep. */
function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const g = globalThis as { btoa?: (s: string) => string };
  if (typeof g.btoa === "function") return g.btoa(bin);
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bin.length; i += 3) {
    const a = bin.charCodeAt(i);
    const b = i + 1 < bin.length ? bin.charCodeAt(i + 1) : NaN;
    const c = i + 2 < bin.length ? bin.charCodeAt(i + 2) : NaN;
    const n = (a << 16) | ((isNaN(b) ? 0 : b) << 8) | (isNaN(c) ? 0 : c);
    out +=
      chars.charAt((n >> 18) & 63) +
      chars.charAt((n >> 12) & 63) +
      (isNaN(b) ? "=" : chars.charAt((n >> 6) & 63)) +
      (isNaN(c) ? "=" : chars.charAt(n & 63));
  }
  return out;
}

async function ensureBlePermissions(): Promise<void> {
  if (Platform.OS !== "android") return; // iOS prompts on first use
  const perms = [
    PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
    PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
  ];
  const res = await PermissionsAndroid.requestMultiple(perms);
  if (!perms.every((p) => res[p] === PermissionsAndroid.RESULTS.GRANTED)) {
    throw new Error(l10n("phone.ui.bluetooth-permission-is-needed-to-reach", "Bluetooth permission is needed to reach the control relay."));
  }
}

export interface RelayInfo {
  id: string;
  name: string;
  rssi?: number;
}

export interface HidRelayHooks {
  /** Called when the relay connects / drops so the UI can reflect availability. */
  onConnected?: (info: RelayInfo | null) => void;
  onError?: (message: string) => void;
}

/**
 * A connected (or connectable) HID relay exposed as a host-core InputAdapter. Construct once; call
 * {@link scan}/{@link connect} to bind a relay, then hand `this` to `useRobotHost({ control: { input } })`.
 * `available()` is truthy only while a relay is connected, so host-core won't route control to a phantom.
 */
export class HidRelayInput implements InputAdapter {
  readonly controls = [
    {
      channelId: "pointer",
      kind: "pointer",
      // i18n-ignore: a channel's label is data the account's other devices read, not this screen's words
      label: "HID pointer",
      actions: ["click", "double_click", "right_click", "middle_click", "move", "scroll", "drag"],
      payloadSchema: {
        ...POINTER_PAYLOAD_SCHEMAS,
        drag: {
          type: "object",
          properties: {
            x: { type: "number", minimum: -100_000, maximum: 100_000 },
            y: { type: "number", minimum: -100_000, maximum: 100_000 },
            toX: { type: "number", minimum: -100_000, maximum: 100_000 },
            toY: { type: "number", minimum: -100_000, maximum: 100_000 },
          },
          required: ["x", "y", "toX", "toY"],
          additionalProperties: false,
        },
      },
    },
    {
      channelId: "keyboard",
      kind: "keyboard",
      // i18n-ignore: a channel's label is data the account's other devices read, not this screen's words
      label: "HID keyboard",
      actions: ["type", "key"],
      payloadSchema: KEYBOARD_PAYLOAD_SCHEMAS,
    },
  ];
  private manager = new BleManager();
  private embodiment: Device | null = null;
  private connecting = false;
  /** Held so a `down`…`up` drag closes cleanly even if the `up` never arrives (safety release on dispose). */
  private buttonDown = false;
  /** When true, {@link dispose} only releases a held button and keeps the BLE connection — for a shared
   *  singleton that outlives any single host session (the relay stays paired as you move between screens). */
  private persistent: boolean;

  constructor(
    private hooks: HidRelayHooks = {},
    opts: { persistent?: boolean } = {},
  ) {
    this.persistent = !!opts.persistent;
  }

  /** Scan for nearby CommandAGI relays (advertising the shared provisioning service, filtered by kind at
   *  connect time via INFO). Resolves after `timeoutMs`. */
  async scan(timeoutMs = 6000): Promise<RelayInfo[]> {
    await ensureBlePermissions();
    const found = new Map<string, RelayInfo>();
    return new Promise((resolve, reject) => {
      this.manager.startDeviceScan(
        [CAGI_EMBODIMENT_SERVICE_UUID],
        { allowDuplicates: false },
        (err, d) => {
          if (err) {
            this.manager.stopDeviceScan();
            reject(err);
            return;
          }
          if (d && !found.has(d.id)) {
            found.set(d.id, {
              id: d.id,
              name: d.name ?? d.localName ?? "Control relay",
              rssi: d.rssi ?? undefined,
            });
          }
        },
      );
      setTimeout(
        () => {
          this.manager.stopDeviceScan();
          resolve([...found.values()]);
        },
        Math.max(1000, Math.min(timeoutMs, 20000)),
      );
    });
  }

  /** Connect + discover a relay by id, and watch for disconnects so availability stays honest. */
  async connect(id: string): Promise<void> {
    if (this.connecting) return;
    this.connecting = true;
    try {
      const d = await this.manager.connectToDevice(id, { requestMTU: 512 });
      await d.discoverAllServicesAndCharacteristics();
      this.embodiment = d;
      d.onDisconnected(() => {
        if (this.embodiment?.id === id) {
          this.embodiment = null;
          this.buttonDown = false;
          this.hooks.onConnected?.(null);
        }
      });
      this.hooks.onConnected?.({
        id: d.id,
        name: d.name ?? "Control relay",
        rssi: d.rssi ?? undefined,
      });
    } catch (err) {
      this.hooks.onError?.(err instanceof Error ? err.message : l10n("phone.ui.relay-connection-failed", "Relay connection failed"));
      throw err;
    } finally {
      this.connecting = false;
    }
  }

  async disconnect(): Promise<void> {
    const d = this.embodiment;
    this.embodiment = null;
    this.buttonDown = false;
    if (d) await d.cancelConnection().catch(() => {});
    this.hooks.onConnected?.(null);
  }

  available(): boolean {
    return !!this.embodiment;
  }

  /** Write one HID intent to the relay's HID characteristic (no-response for low latency). */
  private async send(intent: HidControl): Promise<void> {
    const d = this.embodiment;
    if (!d) return;
    const b64 = bytesToBase64(encodeHidControl(intent));
    await d.writeCharacteristicWithoutResponseForService(
      CAGI_EMBODIMENT_SERVICE_UUID,
      CAGI_EMBODIMENT_CHAR_HID_UUID,
      b64,
    );
  }

  // ─── InputAdapter ─────────────────────────────────────────────────────────
  async execute(action: { type: string; [k: string]: unknown }): Promise<void> {
    // Drag is the one verb with no single HID analogue: press at the start, move to the end, release.
    if (action.type === "drag") {
      const x = Number(action.x ?? 0);
      const y = Number(action.y ?? 0);
      const x2 = Number(action.x2 ?? action.toX ?? x);
      const y2 = Number(action.y2 ?? action.toY ?? y);
      const start = controlActionToHid({ type: "move", x, y });
      const end = controlActionToHid({ type: "move", x: x2, y: y2 });
      if (start) await this.send(start);
      await this.send({ t: "down", button: "left" });
      this.buttonDown = true;
      if (end) await this.send(end);
      await this.send({ t: "up", button: "left" });
      this.buttonDown = false;
      return;
    }
    // A click/move carrying coordinates is a move-then-act: position the pointer first, then the verb.
    if (
      (action.type === "click" || action.type.endsWith("_click")) &&
      action.x != null &&
      action.y != null
    ) {
      const move = controlActionToHid({ type: "move", x: action.x, y: action.y });
      if (move) await this.send(move);
    }
    const intent = controlActionToHid(action);
    if (intent) await this.send(intent);
  }

  async dispose(): Promise<void> {
    // Never leave a button stuck down on teardown.
    if (this.buttonDown && this.embodiment)
      await this.send({ t: "up", button: "left" }).catch(() => {});
    // A persistent (shared singleton) relay keeps its BLE connection across host sessions; only an owned
    // instance fully tears down. Callers end a persistent relay explicitly via disconnect()/destroy().
    if (this.persistent) {
      this.buttonDown = false;
      return;
    }
    await this.disconnect().catch(() => {});
    this.manager.destroy();
  }

  /** Fully release the BLE manager — for the singleton's real teardown (app exit / explicit unpair). */
  destroy(): void {
    this.manager.destroy();
  }
}
