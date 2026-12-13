import type { EdgeIntegrationEvent, EdgeIntegrationProvider } from "@commandagi/host-core";
import { Platform } from "react-native";
import {
  approvePendingEdgeActionHandoff,
  dismissPendingEdgeActionHandoff,
  getPendingEdgeActionHandoff,
  replacePendingEdgeActionHandoff,
  subscribePendingEdgeActionHandoff,
} from "./edgeActionHandoff";

export const CAMERA_CAPTURE_PROPOSAL_TTL_MS = 5 * 60 * 1000;
export const CAMERA_CAPTURE_GRANT_TTL_MS = 5 * 60 * 1000;
export const MAX_CAPTURE_BYTES = 512 * 1024;
const MAX_DIMENSION = 16_384;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

export interface MobileVisibleCameraBackend {
  available(): boolean;
  capture(): Promise<{ base64: string; width: number; height: number }>;
}

export interface PendingCameraCaptureProposal {
  readonly kind: "mobile-visible-camera";
  id: string;
  createdAt: number;
  expiresAt: number;
}

export interface CameraCaptureGrantMetadata {
  id: string;
  createdAt: number;
  expiresAt: number;
  width: number;
  height: number;
  sizeBytes: number;
  mediaType: "image/jpeg";
}

interface CameraCaptureGrant extends CameraCaptureGrantMetadata {
  base64: string;
}

let backend: MobileVisibleCameraBackend | null = null;
let grant: CameraCaptureGrant | null = null;
let sequence = 0;
let grantTimer: ReturnType<typeof setTimeout> | null = null;
const grantListeners = new Set<(metadata: CameraCaptureGrantMetadata) => void>();

export function setMobileVisibleCameraBackend(value: MobileVisibleCameraBackend | null): void {
  if (backend !== value) clearGrant();
  backend = value;
}

export class MobileVisibleCameraShim implements EdgeIntegrationProvider {
  readonly id = "camera-photo-library";
  readonly shim = "camera/mobile-visible-camera";
  readonly events = ["photo-captured"] as const;

  async available(): Promise<boolean> {
    return isMobilePlatform();
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    switch (operation) {
      case "status":
        rejectArgs(args, []);
        return mobileVisibleCameraStatus();
      case "propose-capture": {
        rejectArgs(args, []);
        if (!(await this.available()) || backend?.available() !== true) {
          throw new Error("mobile_visible_camera_unavailable");
        }
        const proposal = stageCameraCaptureProposal();
        return {
          state: "pending-user-confirmation",
          proposal: proposalMetadata(proposal),
        };
      }
      case "capture":
        throw new Error("user_initiated_operation_required");
      case "read-capture": {
        rejectArgs(args, ["grantId"]);
        return consumeCameraCaptureGrant(identifier(args.grantId));
      }
      default:
        throw new Error(`unsupported_mobile_camera_operation:${operation}`);
    }
  }

  subscribe(emit: (event: EdgeIntegrationEvent) => void): () => void {
    const listener = (metadata: CameraCaptureGrantMetadata) => {
      try {
        emit({
          event: "photo-captured",
          payload: { grant: metadata },
          observedAt: metadata.createdAt,
          id: `photo-captured:${metadata.id}`,
        });
      } catch {
        // A stream consumer cannot turn a successful owner capture into a failed local action.
      }
    };
    grantListeners.add(listener);
    return () => grantListeners.delete(listener);
  }
}

export function makeMobileCameraEdgeIntegrations(): EdgeIntegrationProvider[] {
  return isMobilePlatform() ? [new MobileVisibleCameraShim()] : [];
}

export function mobileVisibleCameraStatus() {
  const platformSupported = isMobilePlatform();
  return {
    provider: "mobile-visible-camera" as const,
    platformSupported,
    cameraReady: platformSupported && backend?.available() === true,
    captureMode: "visible-owner-shutter" as const,
    grantMode: "memory-only-single-use" as const,
    maxCaptureBytes: MAX_CAPTURE_BYTES,
    pendingProposal: proposalMetadata(getPendingCameraCaptureProposal()),
    grant: grantMetadata(currentGrant()),
  };
}

export function getPendingCameraCaptureProposal(): PendingCameraCaptureProposal | null {
  const handoff = getPendingEdgeActionHandoff();
  return isCameraHandoff(handoff) ? handoff.payload : null;
}

export function subscribePendingCameraCaptureProposal(
  listener: (proposal: PendingCameraCaptureProposal | null) => void,
): () => void {
  return subscribePendingEdgeActionHandoff((handoff) =>
    listener(isCameraHandoff(handoff) ? handoff.payload : null),
  );
}

export function dismissPendingCameraCaptureProposal(id: string): boolean {
  const handoff = getPendingEdgeActionHandoff();
  return isCameraHandoff(handoff) && handoff.id === id
    ? dismissPendingEdgeActionHandoff(id)
    : false;
}

export function stageCameraCaptureProposal(): PendingCameraCaptureProposal {
  const now = Date.now();
  const proposal: PendingCameraCaptureProposal = {
    kind: "mobile-visible-camera",
    id: `camera-capture-${now.toString(36)}-${(++sequence).toString(36)}`,
    createdAt: now,
    expiresAt: now + CAMERA_CAPTURE_PROPOSAL_TTL_MS,
  };
  replacePendingEdgeActionHandoff({
    id: proposal.id,
    integration: "camera-photo-library",
    operation: "capture",
    display: {
      title: "Photo requested",
      subtitle: "Capture one photo from the visible camera",
    },
    payload: proposal,
    ttlMs: CAMERA_CAPTURE_PROPOSAL_TTL_MS,
    approve: async () => {
      await capturePhotoFromForeground();
    },
  });
  return proposal;
}

export async function capturePendingPhotoFromForeground(id: string): Promise<void> {
  const handoff = getPendingEdgeActionHandoff();
  if (!isCameraHandoff(handoff) || handoff.id !== id) {
    throw new Error("camera_capture_proposal_missing_or_expired");
  }
  await approvePendingEdgeActionHandoff(id);
}

export async function capturePhotoFromForeground(): Promise<CameraCaptureGrantMetadata> {
  const source = backend;
  if (!isMobilePlatform() || !source?.available()) {
    throw new Error("mobile_visible_camera_unavailable");
  }
  const captured = await source.capture();
  const width = dimension(captured.width, "capture_width");
  const height = dimension(captured.height, "capture_height");
  const base64 = normalizeBase64(captured.base64);
  clearGrant();
  const now = Date.now();
  grant = {
    id: `camera-grant-${now.toString(36)}-${(++sequence).toString(36)}`,
    createdAt: now,
    expiresAt: now + CAMERA_CAPTURE_GRANT_TTL_MS,
    width,
    height,
    sizeBytes: decodedBytes(base64),
    mediaType: "image/jpeg",
    base64,
  };
  const metadata = grantMetadata(grant)!;
  grantTimer = setTimeout(clearGrant, CAMERA_CAPTURE_GRANT_TTL_MS);
  for (const listener of grantListeners) listener(metadata);
  return metadata;
}

export function consumeCameraCaptureGrant(grantId: string) {
  const selected = currentGrant();
  if (!selected || selected.id !== grantId) throw new Error("camera_grant_missing_or_expired");
  const result = { ...grantMetadata(selected)!, base64: selected.base64 };
  clearGrant();
  return result;
}

function currentGrant(): CameraCaptureGrant | null {
  if (grant && grant.expiresAt <= Date.now()) clearGrant();
  return grant;
}

function clearGrant(): void {
  if (grant) grant.base64 = "";
  grant = null;
  if (grantTimer) clearTimeout(grantTimer);
  grantTimer = null;
}

function normalizeBase64(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > Math.ceil(MAX_CAPTURE_BYTES / 3) * 4 ||
    value.length % 4 !== 0 ||
    !BASE64.test(value)
  ) {
    throw new Error("capture_content_invalid");
  }
  const bytes = decodedBytes(value);
  if (bytes <= 0 || bytes > MAX_CAPTURE_BYTES) throw new Error("capture_content_invalid");
  return value;
}

function decodedBytes(value: string): number {
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

function dimension(value: unknown, field: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_DIMENSION
  ) {
    throw new Error(`${field}_invalid`);
  }
  return value;
}

function identifier(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 128 ||
    !/^[A-Za-z0-9._:-]+$/u.test(value)
  ) {
    throw new Error("camera_grant_id_invalid");
  }
  return value;
}

function rejectArgs(args: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(args).some((key) => !allowed.includes(key))) {
    throw new Error("camera_payload_unsupported");
  }
}

function proposalMetadata(proposal: PendingCameraCaptureProposal | null) {
  return proposal
    ? { id: proposal.id, createdAt: proposal.createdAt, expiresAt: proposal.expiresAt }
    : null;
}

function grantMetadata(selected: CameraCaptureGrant | null): CameraCaptureGrantMetadata | null {
  return selected
    ? {
        id: selected.id,
        createdAt: selected.createdAt,
        expiresAt: selected.expiresAt,
        width: selected.width,
        height: selected.height,
        sizeBytes: selected.sizeBytes,
        mediaType: selected.mediaType,
      }
    : null;
}

function isCameraHandoff(
  handoff: ReturnType<typeof getPendingEdgeActionHandoff>,
): handoff is NonNullable<ReturnType<typeof getPendingEdgeActionHandoff>> & {
  payload: PendingCameraCaptureProposal;
} {
  const value = handoff?.payload as PendingCameraCaptureProposal | undefined;
  return value?.kind === "mobile-visible-camera" && typeof value.id === "string";
}

function isMobilePlatform(): boolean {
  return Platform.OS === "ios" || Platform.OS === "android";
}
