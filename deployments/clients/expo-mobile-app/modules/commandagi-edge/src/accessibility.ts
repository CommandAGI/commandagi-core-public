import type { EdgeIntegrationProvider } from "@commandagi/host-core";
import { Platform } from "react-native";
import {
  MAX_A11Y_TREE_BYTES,
  MAX_A11Y_TREE_ELEMENTS,
  MAX_A11Y_TYPE_CHARS,
  type AndroidA11ySessionAction,
  type AndroidA11ySessionController,
  type AndroidA11ySessionStatus,
} from "../../commandagi-a11y";

export interface AndroidAccessibilityEdgeOptions {
  session: AndroidA11ySessionController;
}

export interface AndroidAccessibilityEdgeStatus {
  provider: "android-mobile-control-session";
  platformSupported: boolean;
  osAuthorized: boolean;
  serviceConnected: boolean;
  notificationsEnabled: boolean;
  embodimentLocked: boolean;
  sessionEnabled: boolean;
  allowedPackageCount: number;
  activePackageAllowed: boolean;
  sessionExpiresAt: number | null;
  maxTreeElements: number;
  maxTreeBytes: number;
  maxTypeChars: number;
  authorization: "android-accessibility-settings-plus-owner-session";
  revocation: "stop-session-does-not-revoke-os-grant";
  transport: "host-control-and-screen-structure";
}

/**
 * Auditable coordination surface over the existing Host input and structure transports.
 *
 * It does not create a duplicate structure event stream. Authorization/start remain local owner
 * actions; remote callers may stop the session, request one bounded current tree, or execute one
 * closed-schema action. Package names are redacted from status and appear only with selected-data tree
 * output. The native session token never leaves the controller.
 */
export class AndroidAccessibilityEdgeShim implements EdgeIntegrationProvider {
  readonly id = "accessibility-automation";
  readonly shim = "accessibility/android-mobile-control-session";

  constructor(private readonly options: AndroidAccessibilityEdgeOptions) {}

  async available(): Promise<boolean> {
    if (Platform.OS !== "android") return false;
    const status = await this.options.session.refresh();
    return status.platformSupported;
  }

  async call(operation: string, args: Record<string, unknown> = {}): Promise<unknown> {
    switch (operation) {
      case "status":
        rejectArgs(args, []);
        return edgeStatus(await this.options.session.refresh());
      case "authorize":
      case "start-session":
        throw new Error("user_initiated_operation_required");
      case "stop-session":
        rejectArgs(args, []);
        await this.options.session.stop();
        return edgeStatus(await this.options.session.refresh());
      case "tree": {
        rejectArgs(args, []);
        const capture = await this.options.session.capture();
        const status = this.options.session.status();
        return {
          capturedAt: Date.now(),
          activePackageName: status.activePackageName,
          ...capture,
        };
      }
      case "interact": {
        const action = parseInteraction(args);
        await this.options.session.perform(action);
        const status = this.options.session.status();
        return {
          performed: true,
          action: action.type,
          activePackageAllowed:
            status.activePackageName !== null &&
            status.allowedPackages.includes(status.activePackageName),
        };
      }
      default:
        throw new Error(`unsupported_android_accessibility_operation:${operation}`);
    }
  }
}

export function makeAndroidAccessibilityEdgeIntegrations(
  options?: AndroidAccessibilityEdgeOptions,
): EdgeIntegrationProvider[] {
  return options && Platform.OS === "android" ? [new AndroidAccessibilityEdgeShim(options)] : [];
}

export function edgeStatus(status: AndroidA11ySessionStatus): AndroidAccessibilityEdgeStatus {
  return {
    provider: "android-mobile-control-session",
    platformSupported: Platform.OS === "android" && status.platformSupported,
    osAuthorized: status.osAuthorized,
    serviceConnected: status.serviceConnected,
    notificationsEnabled: status.notificationsEnabled,
    embodimentLocked: status.embodimentLocked,
    sessionEnabled: status.sessionEnabled,
    allowedPackageCount: status.allowedPackages.length,
    activePackageAllowed:
      status.activePackageName !== null &&
      status.allowedPackages.includes(status.activePackageName),
    sessionExpiresAt: status.sessionExpiresAt,
    maxTreeElements: MAX_A11Y_TREE_ELEMENTS,
    maxTreeBytes: MAX_A11Y_TREE_BYTES,
    maxTypeChars: MAX_A11Y_TYPE_CHARS,
    authorization: "android-accessibility-settings-plus-owner-session",
    revocation: "stop-session-does-not-revoke-os-grant",
    transport: "host-control-and-screen-structure",
  };
}

export function parseInteraction(args: Record<string, unknown>): AndroidA11ySessionAction {
  const action = args.action;
  switch (action) {
    case "tap":
    case "double-tap":
      rejectArgs(args, ["action", "x", "y"]);
      return {
        type: "tap",
        x: normalizedCoordinate(args.x, "x"),
        y: normalizedCoordinate(args.y, "y"),
        count: action === "double-tap" ? 2 : 1,
      };
    case "long-press":
      rejectArgs(args, ["action", "x", "y"]);
      return {
        type: "long-press",
        x: normalizedCoordinate(args.x, "x"),
        y: normalizedCoordinate(args.y, "y"),
      };
    case "swipe":
      rejectArgs(args, ["action", "x1", "y1", "x2", "y2", "durationMs"]);
      return {
        type: "swipe",
        x1: normalizedCoordinate(args.x1, "x1"),
        y1: normalizedCoordinate(args.y1, "y1"),
        x2: normalizedCoordinate(args.x2, "x2"),
        y2: normalizedCoordinate(args.y2, "y2"),
        durationMs: boundedDuration(args.durationMs),
      };
    case "type-text":
      rejectArgs(args, ["action", "text"]);
      return { type: "type-text", text: normalizedText(args.text) };
    case "global":
      rejectArgs(args, ["action", "name"]);
      if (args.name !== "back" && args.name !== "home" && args.name !== "recents") {
        throw new Error("accessibility_global_action_invalid");
      }
      return { type: "global", name: args.name };
    default:
      throw new Error("accessibility_action_invalid");
  }
}

function normalizedCoordinate(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`accessibility_${name}_invalid`);
  }
  return value;
}

function boundedDuration(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 30 || value > 4_000) {
    throw new Error("accessibility_duration_invalid");
  }
  return value;
}

function normalizedText(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_A11Y_TYPE_CHARS || !wellFormed(value)) {
    throw new Error("accessibility_text_invalid");
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value)) {
    throw new Error("accessibility_text_invalid");
  }
  return value;
}

function rejectArgs(args: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(args).some((key) => !allowed.includes(key))) {
    throw new Error("accessibility_payload_unsupported");
  }
}

function wellFormed(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (next < 0xdc00 || next > 0xdfff) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}
