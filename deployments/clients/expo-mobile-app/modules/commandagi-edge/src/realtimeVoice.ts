import type { EdgeIntegrationProvider } from "@commandagi/host-core";
import { Platform } from "react-native";
import type { PhoneAudioSessionController } from "../../../src/phoneAudio";

export interface MobileHostAudioStatus {
  provider: "mobile-host-audio";
  platformSupported: boolean;
  captureEnabled: boolean;
  captureAuthority: "foreground-mic-toggle";
  input: "host-audio-channel";
  output: "host-audio-sink";
  playbackAvailable: boolean;
}

export interface MobileHostAudioOptions {
  session: PhoneAudioSessionController;
  playbackAvailable?: () => boolean;
}

/**
 * Control/status seam for the phone audio already carried by HostClient.
 *
 * This is not a call or WebRTC provider. Audio continues to use HostClient's microphone channel and
 * PhoneAudioSink. Remote callers can observe bounded state and stop capture; only the owning user's
 * visible foreground Mic toggle can start it.
 */
export class MobileHostAudioVoiceShim implements EdgeIntegrationProvider {
  readonly id = "realtime-voice";
  readonly shim = "realtime-voice/mobile-host-audio";

  constructor(private readonly options: MobileHostAudioOptions) {}

  async available(): Promise<boolean> {
    return isMobilePlatform();
  }

  async call(operation: string, _args?: Record<string, unknown>): Promise<unknown> {
    switch (operation) {
      case "status":
        return mobileHostAudioStatus(this.options);
      case "start":
        throw new Error("user_initiated_operation_required");
      case "stop":
        this.options.session.stop();
        return mobileHostAudioStatus(this.options);
      default:
        throw new Error(`unsupported_realtime_voice_operation:${operation}`);
    }
  }
}

export function makeRealtimeVoiceEdgeIntegrations(
  options?: MobileHostAudioOptions,
): EdgeIntegrationProvider[] {
  return options && isMobilePlatform() ? [new MobileHostAudioVoiceShim(options)] : [];
}

export function mobileHostAudioStatus(options: MobileHostAudioOptions): MobileHostAudioStatus {
  return {
    provider: "mobile-host-audio",
    platformSupported: isMobilePlatform(),
    captureEnabled: options.session.status().captureEnabled,
    captureAuthority: "foreground-mic-toggle",
    input: "host-audio-channel",
    output: "host-audio-sink",
    playbackAvailable: safePlaybackAvailable(options.playbackAvailable),
  };
}

function safePlaybackAvailable(probe: (() => boolean) | undefined): boolean {
  if (!probe) return false;
  try {
    return probe() === true;
  } catch {
    return false;
  }
}

function isMobilePlatform(): boolean {
  return Platform.OS === "ios" || Platform.OS === "android";
}
