/**
 * The bare-CLI **output provider** — enumerates the machine's physical outputs (displays + speaker) so
 * the agent can target present/say and the owner can gate each. Without Electron's `screen` API a bare
 * Node process can't reliably enumerate monitors cross-platform, so we advertise a single primary
 * display + a default speaker — the common case, and honest (multi-monitor targeting on the bare CLI is
 * the same limitation the overlay renderer documents; the desktop app enumerates all displays). An
 * embedder (Electron) supplies a richer {@link OutputProvider} via HostManager hooks.
 */
import type { OutputSpecLite } from "@commandagi/host-core";
import { DesktopAudioSink } from "./audio-sink.js";

export class DesktopOutputProvider {
  private hasSpeaker: boolean;

  constructor() {
    // Only advertise a speaker if some player/TTS backend actually exists on this box.
    this.hasSpeaker = new DesktopAudioSink().available();
  }

  available(): boolean {
    return true;
  }

  list(): OutputSpecLite[] {
    const outs: OutputSpecLite[] = [
      { outputId: "display:0", kind: "display", label: "Primary display", primary: true },
    ];
    if (this.hasSpeaker)
      outs.push({ outputId: "speaker:default", kind: "speaker", label: "Speaker" });
    return outs;
  }
}
