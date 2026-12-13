/**
 * The Electron **output provider** — enumerates this computer's real displays (via `screen`) + a
 * speaker, so the agent can target present/say onto a specific monitor and the owner can gate each
 * output. Re-announced on monitor hotplug through the `onHotplug` callback the host-bridge wires to
 * {@link HostClient.refreshOutputs}. The bare-CLI host advertises only a primary display; the desktop
 * app (this) advertises every monitor with real ids/sizes.
 */
import { screen, type Display } from "electron";

export interface OutputSpecLite {
  outputId: string;
  kind: "display" | "speaker";
  label: string;
  width?: number;
  height?: number;
  scale?: number;
  external?: boolean;
  primary?: boolean;
}

export class DesktopOutputProvider {
  private hooked = false;
  private onHotplug?: () => void;

  /** Register a callback fired when the monitor topology changes (host-bridge → refreshOutputs). */
  setHotplugHandler(fn: () => void): void {
    this.onHotplug = fn;
    if (this.hooked) return;
    this.hooked = true;
    const fire = () => this.onHotplug?.();
    screen.on("display-added", fire);
    screen.on("display-removed", fire);
    screen.on("display-metrics-changed", fire);
  }

  available(): boolean {
    return true;
  }

  list(): OutputSpecLite[] {
    const primaryId = screen.getPrimaryDisplay().id;
    const displays: OutputSpecLite[] = screen.getAllDisplays().map((d: Display, i) => ({
      outputId: `display:${d.id}`,
      kind: "display" as const,
      label: d.id === primaryId ? "Built-in display" : `Display ${i + 1}`,
      width: d.size.width,
      height: d.size.height,
      scale: d.scaleFactor,
      primary: d.id === primaryId,
      // A non-primary monitor is treated as external (plugged/HDMI/AirPlay-extended) → owner-gated off.
      external: d.id !== primaryId,
    }));
    displays.push({ outputId: "speaker:default", kind: "speaker", label: "Speaker" });
    return displays;
  }
}
