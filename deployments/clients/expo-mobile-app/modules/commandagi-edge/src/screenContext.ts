import type { EdgeIntegrationProvider } from "@commandagi/host-core";
import { Platform } from "react-native";
import type { PhoneScreenSessionController } from "../../../src/phoneScreen";

export const MAX_SCREEN_SNAPSHOT_BYTES = 512 * 1024;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

export interface MobileHostScreenOptions {
  session: PhoneScreenSessionController;
}

export interface MobileHostScreenStatus {
  provider: "mobile-host-screen";
  platformSupported: boolean;
  supportChecked: boolean;
  startRequested: boolean;
  captureEnabled: boolean;
  frameReady: boolean;
  captureAuthority: "foreground-screen-toggle-and-os-consent";
  stream: "host-screen-channel";
  snapshotMode: "active-source-only";
  maxSnapshotBytes: number;
  stopSemantics:
    | "stop-commandagi-capture"
    | "stop-commandagi-egress-owner-may-need-to-end-system-broadcast";
}

/**
 * Coordination shim for the phone screen pixels already transported by HostClient's `screen` visual
 * channel. It does not create a second event stream. Remote callers may inspect state, stop egress,
 * or read one bounded frame from an active owner-approved session; they can never start capture.
 */
export class MobileHostScreenShim implements EdgeIntegrationProvider {
  readonly id = "screen-context";
  readonly shim = "screen/mobile-host-screen";

  constructor(private readonly options: MobileHostScreenOptions) {}

  async available(): Promise<boolean> {
    return isMobilePlatform() && (await this.options.session.refreshSupport());
  }

  async call(operation: string, args: Record<string, unknown> = {}): Promise<unknown> {
    switch (operation) {
      case "status":
        rejectArgs(args);
        await this.options.session.refreshSupport();
        return mobileHostScreenStatus(this.options);
      case "start":
        rejectArgs(args);
        throw new Error("user_initiated_operation_required");
      case "stop":
        rejectArgs(args);
        await this.options.session.stop();
        return mobileHostScreenStatus(this.options);
      case "snapshot": {
        rejectArgs(args);
        const status = this.options.session.status();
        if (!status.captureEnabled || !status.frameReady) {
          throw new Error("screen_snapshot_requires_active_capture");
        }
        const base64 = await this.options.session.pullFrame();
        if (!base64) throw new Error("screen_snapshot_unavailable");
        const sizeBytes = validateSnapshot(base64);
        return {
          capturedAt: Date.now(),
          mediaType: "image/jpeg",
          sizeBytes,
          base64,
        };
      }
      default:
        throw new Error(`unsupported_mobile_host_screen_operation:${operation}`);
    }
  }
}

export function makeMobileScreenEdgeIntegrations(
  options?: MobileHostScreenOptions,
): EdgeIntegrationProvider[] {
  return options && isMobilePlatform() ? [new MobileHostScreenShim(options)] : [];
}

export function mobileHostScreenStatus(options: MobileHostScreenOptions): MobileHostScreenStatus {
  const status = options.session.status();
  return {
    provider: "mobile-host-screen",
    platformSupported: isMobilePlatform() && status.platformSupported,
    supportChecked: status.supportChecked,
    startRequested: status.startRequested,
    captureEnabled: status.captureEnabled,
    frameReady: status.frameReady,
    captureAuthority: "foreground-screen-toggle-and-os-consent",
    stream: "host-screen-channel",
    snapshotMode: "active-source-only",
    maxSnapshotBytes: MAX_SCREEN_SNAPSHOT_BYTES,
    stopSemantics:
      Platform.OS === "ios"
        ? "stop-commandagi-egress-owner-may-need-to-end-system-broadcast"
        : "stop-commandagi-capture",
  };
}

function validateSnapshot(value: string): number {
  if (
    !value ||
    !value.startsWith("/9j/") ||
    value.length > Math.ceil(MAX_SCREEN_SNAPSHOT_BYTES / 3) * 4 ||
    value.length % 4 !== 0 ||
    !BASE64.test(value)
  ) {
    throw new Error("screen_snapshot_invalid_or_oversized");
  }
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const sizeBytes = (value.length / 4) * 3 - padding;
  if (sizeBytes <= 0 || sizeBytes > MAX_SCREEN_SNAPSHOT_BYTES) {
    throw new Error("screen_snapshot_invalid_or_oversized");
  }
  return sizeBytes;
}

function rejectArgs(args: Record<string, unknown>): void {
  if (Object.keys(args).length > 0) throw new Error("screen_payload_unsupported");
}

function isMobilePlatform(): boolean {
  return Platform.OS === "ios" || Platform.OS === "android";
}
