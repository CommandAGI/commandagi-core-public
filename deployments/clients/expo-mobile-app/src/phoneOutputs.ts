/**
 * Phone outputs → CommandAGI `outputs` announcement. A {@link OutputProvider} for
 * `@commandagi/host-core`: the dual of the sensor channels. It advertises what the phone can PRESENT on
 * and SPEAK out of (docs/architecture/platform/PRESENCE.md §2a), so the DO can offer present/say targets + per-output gating:
 *   - the phone's OWN screen (`outputId: "screen"`, primary) — the robot-head / greeter surface,
 *   - the phone SPEAKER (`outputId: "speaker"`),
 *   - any attached EXTERNAL displays (USB-C DisplayPort / HDMI / AirPlay), enumerated by the native
 *     `commandagi-display` module and defaulted owner-gated OFF (`external: true`).
 *
 * `available()` is always true (a phone always has a screen + speaker). `list()` is re-run by host-core
 * on hotplug via {@link import("@commandagi/host-core").HostClient.refreshOutputs}.
 */
import type { OutputProvider, OutputSpecLite } from "@commandagi/host-core";
import { Dimensions, PixelRatio } from "react-native";
import { listExternalOutputs } from "../modules/commandagi-display";

export class PhoneOutputProvider implements OutputProvider {
  available(): boolean {
    return true;
  }

  async list(): Promise<OutputSpecLite[]> {
    const { width, height } = Dimensions.get("window");
    const scale = PixelRatio.get();
    const outputs: OutputSpecLite[] = [
      {
        outputId: "screen",
        kind: "display",
        label: "Phone screen",
        primary: true,
        width: Math.round(width * scale),
        height: Math.round(height * scale),
        scale,
      },
      {
        outputId: "speaker",
        kind: "speaker",
        label: "Phone speaker",
      },
    ];
    // Additive external displays (empty when nothing is plugged in / the native module isn't linked).
    try {
      outputs.push(...(await listExternalOutputs()));
    } catch {
      /* ignore — own screen + speaker are always advertised */
    }
    return outputs;
  }
}
