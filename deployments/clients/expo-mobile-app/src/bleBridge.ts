/**
 * Native BLE bridge — the mobile half of embodiment pairing (cameras AND robot arms; they share one BLE
 * provisioning service, see packages/domain/core/src/embodimentProvisioning.ts). The web `EmbodimentPairingSheet`
 * (rendered in the WebView) drives all the logic; this proxies its BLE calls to react-native-ble-plx so
 * the whole flow runs in the web design system instead of a native screen. Paired with the injected RPC
 * in src/bridge.ts and the dispatcher in app/index.tsx. See deployments/platform/cloudflare/web-app-worker/src/lib/embodimentBle.ts + docs/architecture/platform/CAMERAS.md.
 *
 * It's a dumb GATT transport: scan / connect / read / write / subscribe by UUID, values as base64
 * (exactly what ble-plx speaks). Plus `wifi.ssid` for the SSID prefill.
 */
import { PermissionsAndroid, Platform } from "react-native";
import { BleManager, Device, Subscription } from "react-native-ble-plx";
import NetInfo from "@react-native-community/netinfo";

/** Inject JS back into the WebView (for notification callbacks). */
export type Inject = (js: string) => void;

async function ensureBlePermissions(): Promise<void> {
  if (Platform.OS !== "android") return; // iOS prompts on first use
  // BLE scan is declared neverForLocation (app.json), so it needs no location permission.
  const perms = [
    PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
    PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
  ];
  const res = await PermissionsAndroid.requestMultiple(perms);
  const ok = perms.every((p) => res[p] === PermissionsAndroid.RESULTS.GRANTED);
  if (!ok) throw new Error("Bluetooth permission is needed to find nearby embodiments.");
}

/** Best-effort location grant — only for reading the current SSID (Android ties SSID to location). */
async function tryLocationPermission(): Promise<boolean> {
  if (Platform.OS !== "android") return true;
  const r = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
  return r === PermissionsAndroid.RESULTS.GRANTED;
}

export function createBleBridge(inject: Inject) {
  const manager = new BleManager();
  const embodiments = new Map<string, Device>();
  const subs = new Map<string, Subscription>();
  let subSeq = 0;

  async function scan(
    serviceUuid: string,
    timeoutMs: number,
  ): Promise<Array<{ id: string; name: string; rssi?: number }>> {
    await ensureBlePermissions();
    const found = new Map<string, { id: string; name: string; rssi?: number }>();
    return new Promise((resolve, reject) => {
      manager.startDeviceScan([serviceUuid], { allowDuplicates: false }, (err, embodiment) => {
        if (err) {
          manager.stopDeviceScan();
          reject(err);
          return;
        }
        if (embodiment && !found.has(embodiment.id)) {
          found.set(embodiment.id, {
            id: embodiment.id,
            name: embodiment.name ?? embodiment.localName ?? "CommandAGI embodiment",
            rssi: embodiment.rssi ?? undefined,
          });
        }
      });
      setTimeout(
        () => {
          manager.stopDeviceScan();
          resolve([...found.values()]);
        },
        Math.max(1000, Math.min(timeoutMs || 8000, 20000)),
      );
    });
  }

  async function connect(id: string): Promise<void> {
    const d = await manager.connectToDevice(id, { requestMTU: 512 });
    await d.discoverAllServicesAndCharacteristics();
    embodiments.set(id, d);
  }

  async function disconnect(id: string): Promise<void> {
    const d = embodiments.get(id);
    embodiments.delete(id);
    if (d) await d.cancelConnection().catch(() => {});
  }

  function dev(id: string): Device {
    const d = embodiments.get(id);
    if (!d) throw new Error("embodiment not connected");
    return d;
  }

  async function read(id: string, svc: string, char: string): Promise<string> {
    const c = await dev(id).readCharacteristicForService(svc, char);
    return c.value ?? "";
  }

  async function write(id: string, svc: string, char: string, base64: string): Promise<void> {
    await dev(id).writeCharacteristicWithResponseForService(svc, char, base64);
  }

  function subscribe(id: string, svc: string, char: string): string {
    const subId = `s${++subSeq}`;
    const sub = dev(id).monitorCharacteristicForService(svc, char, (err, c) => {
      if (err || !c?.value) return;
      inject(`window.__cagiNotify(${JSON.stringify(subId)}, ${JSON.stringify(c.value)})`);
    });
    subs.set(subId, sub);
    return subId;
  }

  function unsubscribe(subId: string): void {
    subs.get(subId)?.remove();
    subs.delete(subId);
  }

  async function ssid(): Promise<string | null> {
    try {
      if (!(await tryLocationPermission())) return null; // no location → SSID is unavailable; skip prefill
      const s = await NetInfo.fetch("wifi");
      const raw = (s.details as { ssid?: string | null } | null)?.ssid ?? null;
      if (!raw || raw === "<unknown ssid>") return null;
      return raw.replace(/^"|"$/g, ""); // iOS sometimes quotes it
    } catch {
      return null;
    }
  }

  /** Dispatch one RPC method from the web bridge. Returns the JSON-serializable result. */
  async function handle(method: string, args: unknown[]): Promise<unknown> {
    const a = args as [string, string, string, string];
    switch (method) {
      case "ble.scan":
        return scan(a[0], args[1] as unknown as number);
      case "ble.connect":
        return connect(a[0]);
      case "ble.disconnect":
        return disconnect(a[0]);
      case "ble.read":
        return read(a[0], a[1], a[2]);
      case "ble.write":
        return write(a[0], a[1], a[2], a[3]);
      case "ble.subscribe":
        return subscribe(a[0], a[1], a[2]);
      case "ble.unsubscribe":
        unsubscribe(a[0]);
        return null;
      case "wifi.ssid":
        return ssid();
      default:
        throw new Error(`unknown bridge method: ${method}`);
    }
  }

  return { handle };
}

export type BleBridge = ReturnType<typeof createBleBridge>;
