import type { EdgeIntegrationEvent, EdgeIntegrationProvider } from "@commandagi/host-core";
import { Platform } from "react-native";
import { getNativeModule } from "./CommandagiEdgeModule";
import {
  approvePendingEdgeActionHandoff,
  dismissPendingEdgeActionHandoff,
  getPendingEdgeActionHandoff,
  replacePendingEdgeActionHandoff,
  subscribePendingEdgeActionHandoff,
} from "./edgeActionHandoff";

export const PHOTO_PICK_PROPOSAL_TTL_MS = 5 * 60 * 1000;
export const PHOTO_SELECTION_GRANT_TTL_MS = 5 * 60 * 1000;
export const MAX_PHOTO_SELECTION_BYTES = 512 * 1024;

const MAX_DIMENSION = 16_384;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

let sequence = 0;
let lifecycleGeneration = 0;
let grant: PhotoSelectionGrant | null = null;
let grantExpiryTimer: ReturnType<typeof setTimeout> | null = null;
const grantListeners = new Set<(metadata: PhotoSelectionGrantMetadata) => void>();

export interface PendingPhotoPickProposal {
  readonly kind: "mobile-photo-picker";
  id: string;
  createdAt: number;
  expiresAt: number;
}

export type PendingPhotoPickProposalMetadata = Pick<
  PendingPhotoPickProposal,
  "id" | "createdAt" | "expiresAt"
>;

export interface PhotoSelectionGrantMetadata {
  id: string;
  createdAt: number;
  expiresAt: number;
  width: number;
  height: number;
  sizeBytes: number;
  mediaType: "image/jpeg";
}

interface PhotoSelectionGrant extends PhotoSelectionGrantMetadata {
  base64: string;
}

export interface MobilePhotoPickerStatus {
  provider: "mobile-photo-picker";
  platformSupported: boolean;
  pickerAvailable: boolean;
  selectionMode: "single-photo";
  grantMode: "memory-only-single-use";
  outputMediaType: "image/jpeg";
  maxPhotoBytes: number;
  pendingProposal: PendingPhotoPickProposalMetadata | null;
  grant: PhotoSelectionGrantMetadata | null;
}

/**
 * One-shot system photo picker for the installed mobile target.
 *
 * A remote caller may stage a content-free proposal and consume one resulting grant. Only the
 * visible foreground handoff can open the native picker. The native layer returns a bounded JPEG
 * copy, never a library identifier, provider URI, path, EXIF record, or retained platform grant.
 */
export class MobilePhotoPickerShim implements EdgeIntegrationProvider {
  readonly id = "camera-photo-library";
  readonly shim = "camera/mobile-photo-picker";
  readonly events = ["photo-selected"] as const;
  private readonly ownedGrantListeners = new Set<(metadata: PhotoSelectionGrantMetadata) => void>();

  async available(): Promise<boolean> {
    return isMobilePlatform() && getNativeModule()?.pickPhoto !== undefined;
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    switch (operation) {
      case "status":
        rejectArguments(args, []);
        return mobilePhotoPickerStatus();
      case "propose-pick": {
        rejectArguments(args, []);
        if (!(await this.available())) throw new Error("mobile_photo_picker_unavailable");
        const proposal = stagePhotoPickProposal();
        return {
          state: "pending-user-confirmation",
          proposal: proposalMetadata(proposal),
        };
      }
      case "pick":
        throw new Error("user_initiated_operation_required");
      case "read-selection":
        rejectArguments(args, ["grantId"]);
        return consumePhotoSelectionGrant(identifier(args.grantId));
      default:
        throw new Error(`unsupported_mobile_photo_picker_operation:${operation}`);
    }
  }

  subscribe(emit: (event: EdgeIntegrationEvent) => void): () => void {
    const listener = (metadata: PhotoSelectionGrantMetadata) => {
      try {
        emit({
          event: "photo-selected",
          payload: { grant: metadata },
          observedAt: metadata.createdAt,
          id: `photo-selected:${metadata.id}`,
        });
      } catch {
        // A remote subscriber cannot turn a successful local selection into a failed owner action.
      }
    };
    grantListeners.add(listener);
    this.ownedGrantListeners.add(listener);
    return () => {
      grantListeners.delete(listener);
      this.ownedGrantListeners.delete(listener);
    };
  }

  dispose(): void {
    lifecycleGeneration += 1;
    for (const listener of this.ownedGrantListeners) grantListeners.delete(listener);
    this.ownedGrantListeners.clear();
    const proposal = getPendingPhotoPickProposal();
    if (proposal) dismissPendingPhotoPickProposal(proposal.id);
    clearGrant();
  }
}

export function makeMobilePhotoPickerEdgeIntegrations(): EdgeIntegrationProvider[] {
  return isMobilePlatform() ? [new MobilePhotoPickerShim()] : [];
}

export function mobilePhotoPickerStatus(): MobilePhotoPickerStatus {
  const platformSupported = isMobilePlatform();
  return {
    provider: "mobile-photo-picker",
    platformSupported,
    pickerAvailable: platformSupported && getNativeModule()?.pickPhoto !== undefined,
    selectionMode: "single-photo",
    grantMode: "memory-only-single-use",
    outputMediaType: "image/jpeg",
    maxPhotoBytes: MAX_PHOTO_SELECTION_BYTES,
    pendingProposal: proposalMetadata(getPendingPhotoPickProposal()),
    grant: grantMetadata(currentGrant()),
  };
}

export function getPendingPhotoPickProposal(): PendingPhotoPickProposal | null {
  const handoff = getPendingEdgeActionHandoff();
  return isPhotoPickHandoff(handoff) ? handoff.payload : null;
}

export function subscribePendingPhotoPickProposal(
  listener: (proposal: PendingPhotoPickProposal | null) => void,
): () => void {
  return subscribePendingEdgeActionHandoff((handoff) => {
    listener(isPhotoPickHandoff(handoff) ? handoff.payload : null);
  });
}

export function dismissPendingPhotoPickProposal(id: string): boolean {
  const handoff = getPendingEdgeActionHandoff();
  return isPhotoPickHandoff(handoff) && handoff.id === id
    ? dismissPendingEdgeActionHandoff(id)
    : false;
}

export function stagePhotoPickProposal(): PendingPhotoPickProposal {
  const now = Date.now();
  const proposal: PendingPhotoPickProposal = {
    kind: "mobile-photo-picker",
    id: `photo-pick-${now.toString(36)}-${(++sequence).toString(36)}`,
    createdAt: now,
    expiresAt: now + PHOTO_PICK_PROPOSAL_TTL_MS,
  };
  replacePendingEdgeActionHandoff({
    id: proposal.id,
    integration: "camera-photo-library",
    operation: "pick",
    display: {
      title: "Photo requested",
      subtitle: "Choose one photo in the system picker",
    },
    payload: proposal,
    ttlMs: PHOTO_PICK_PROPOSAL_TTL_MS,
    approve: async () => {
      await pickPhotoFromForeground();
    },
  });
  return proposal;
}

/** Must be called directly by the visible Choose Photo press handler. */
export async function openPendingPhotoPickerFromForeground(id: string): Promise<void> {
  const handoff = getPendingEdgeActionHandoff();
  if (!isPhotoPickHandoff(handoff) || handoff.id !== id) {
    throw new Error("photo_pick_proposal_missing_or_expired");
  }
  await approvePendingEdgeActionHandoff(id);
}

/**
 * Open the native system photo picker and create one process-memory capability.
 *
 * Cancellation returns null. A successful native result is accepted only if it is an exact,
 * internally consistent bounded-JPEG record.
 */
export async function pickPhotoFromForeground(): Promise<PhotoSelectionGrantMetadata | null> {
  const module = getNativeModule();
  if (!isMobilePlatform() || !module?.pickPhoto) {
    throw new Error("mobile_photo_picker_unavailable");
  }
  const generation = lifecycleGeneration;
  // Opening a fresh picker invalidates any older capability even if the owner cancels or the native
  // result is rejected. A cancelled request must never make an earlier photo look newly selected.
  clearGrant();
  let nativeSelection: unknown;
  try {
    nativeSelection = await module.pickPhoto();
  } catch (error) {
    // Disposal is a terminal privacy boundary. Treat any later native rejection as stale rather than
    // surfacing it into an owner UI that may already belong to a different signed-in session.
    if (generation !== lifecycleGeneration) return null;
    throw error;
  }
  if (generation !== lifecycleGeneration) return null;
  const selected = normalizeNativePhoto(nativeSelection);
  if (!selected) return null;
  const now = Date.now();
  grant = {
    ...selected,
    id: `photo-grant-${now.toString(36)}-${(++sequence).toString(36)}`,
    createdAt: now,
    expiresAt: now + PHOTO_SELECTION_GRANT_TTL_MS,
  };
  const metadata = grantMetadata(grant);
  if (!metadata) throw new Error("photo_selection_grant_invalid");
  grantExpiryTimer = setTimeout(clearGrant, PHOTO_SELECTION_GRANT_TTL_MS);
  for (const listener of grantListeners) listener(metadata);
  return metadata;
}

export function consumePhotoSelectionGrant(grantId: string): PhotoSelectionGrantMetadata & {
  base64: string;
} {
  const selected = currentGrant();
  if (!selected || selected.id !== grantId) {
    throw new Error("photo_selection_grant_missing_or_expired");
  }
  const result = {
    ...grantMetadata(selected)!,
    base64: selected.base64,
  };
  clearGrant();
  return result;
}

function currentGrant(): PhotoSelectionGrant | null {
  if (grant && grant.expiresAt <= Date.now()) clearGrant();
  return grant;
}

function clearGrant(): void {
  if (grant) grant.base64 = "";
  grant = null;
  if (grantExpiryTimer) clearTimeout(grantExpiryTimer);
  grantExpiryTimer = null;
}

function normalizeNativePhoto(value: unknown): {
  base64: string;
  width: number;
  height: number;
  sizeBytes: number;
  mediaType: "image/jpeg";
} | null {
  if (value === null || value === undefined) return null;
  const raw = record(value);
  rejectArguments(raw, ["base64", "width", "height", "sizeBytes", "mediaType"]);
  if (raw.mediaType !== "image/jpeg") throw new Error("photo_selection_media_type_invalid");
  const width = dimension(raw.width, "photo_selection_width");
  const height = dimension(raw.height, "photo_selection_height");
  const sizeBytes = boundedInteger(
    raw.sizeBytes,
    "photo_selection_size",
    1,
    MAX_PHOTO_SELECTION_BYTES,
  );
  const base64 = normalizeBase64(raw.base64, sizeBytes);
  return { base64, width, height, sizeBytes, mediaType: "image/jpeg" };
}

function normalizeBase64(value: unknown, expectedBytes: number): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > Math.ceil(MAX_PHOTO_SELECTION_BYTES / 3) * 4 ||
    value.length % 4 !== 0 ||
    !BASE64.test(value)
  ) {
    throw new Error("photo_selection_content_invalid");
  }
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const decodedBytes = (value.length / 4) * 3 - padding;
  if (decodedBytes !== expectedBytes || decodedBytes > MAX_PHOTO_SELECTION_BYTES) {
    throw new Error("photo_selection_content_invalid");
  }
  if (
    decodedBytes < 4 ||
    decodedByte(value, 0) !== 0xff ||
    decodedByte(value, 1) !== 0xd8 ||
    decodedByte(value, 2) !== 0xff ||
    decodedByte(value, decodedBytes - 2) !== 0xff ||
    decodedByte(value, decodedBytes - 1) !== 0xd9
  ) {
    throw new Error("photo_selection_content_invalid");
  }
  return value;
}

function decodedByte(base64: string, index: number): number {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const groupOffset = Math.floor(index / 3) * 4;
  const byteOffset = index % 3;
  const a = alphabet.indexOf(base64[groupOffset] ?? "");
  const b = alphabet.indexOf(base64[groupOffset + 1] ?? "");
  const c = alphabet.indexOf(base64[groupOffset + 2] ?? "");
  const d = alphabet.indexOf(base64[groupOffset + 3] ?? "");
  if (a < 0 || b < 0) return -1;
  if (byteOffset === 0) return (a << 2) | (b >> 4);
  if (c < 0) return -1;
  if (byteOffset === 1) return ((b & 0x0f) << 4) | (c >> 2);
  if (d < 0) return -1;
  return ((c & 0x03) << 6) | d;
}

function dimension(value: unknown, field: string): number {
  return boundedInteger(value, field, 1, MAX_DIMENSION);
}

function boundedInteger(value: unknown, field: string, minimum: number, maximum: number): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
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
    throw new Error("photo_selection_grant_id_invalid");
  }
  return value;
}

function rejectArguments(args: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(args).some((key) => !allowed.includes(key))) {
    throw new Error("photo_picker_payload_unsupported");
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("photo_selection_invalid");
  }
  return value as Record<string, unknown>;
}

function proposalMetadata(
  proposal: PendingPhotoPickProposal | null,
): PendingPhotoPickProposalMetadata | null {
  return proposal
    ? { id: proposal.id, createdAt: proposal.createdAt, expiresAt: proposal.expiresAt }
    : null;
}

function grantMetadata(selected: PhotoSelectionGrant | null): PhotoSelectionGrantMetadata | null {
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

function isPhotoPickHandoff(
  handoff: ReturnType<typeof getPendingEdgeActionHandoff>,
): handoff is NonNullable<ReturnType<typeof getPendingEdgeActionHandoff>> & {
  payload: PendingPhotoPickProposal;
} {
  const proposal = handoff?.payload as PendingPhotoPickProposal | undefined;
  return proposal?.kind === "mobile-photo-picker" && typeof proposal.id === "string";
}

function isMobilePlatform(): boolean {
  return Platform.OS === "ios" || Platform.OS === "android";
}
