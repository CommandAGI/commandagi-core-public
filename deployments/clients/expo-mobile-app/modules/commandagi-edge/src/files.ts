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

export const DOCUMENT_PICK_PROPOSAL_TTL_MS = 5 * 60 * 1000;
export const DOCUMENT_GRANT_TTL_MS = 5 * 60 * 1000;
export const MAX_DOCUMENT_BYTES = 512 * 1024;

const MAX_FILE_NAME_CODE_POINTS = 255;
const MAX_FILE_NAME_UTF8_BYTES = 1_024;
const MAX_MEDIA_TYPE_LENGTH = 127;
const DANGEROUS_TEXT_CONTROLS =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

let sequence = 0;
let grant: SelectedDocumentGrant | null = null;
let grantExpiryTimer: ReturnType<typeof setTimeout> | null = null;
const grantListeners = new Set<(metadata: SelectedDocumentEventMetadata) => void>();

export interface PendingDocumentPickProposal {
  readonly kind: "mobile-document-picker";
  id: string;
  createdAt: number;
  expiresAt: number;
}

export type PendingDocumentPickProposalMetadata = Pick<
  PendingDocumentPickProposal,
  "id" | "createdAt" | "expiresAt"
>;

export interface SelectedDocumentGrantMetadata {
  id: string;
  createdAt: number;
  expiresAt: number;
}

interface SelectedDocumentGrant extends SelectedDocumentGrantMetadata {
  name: string;
  mediaType: string;
  sizeBytes: number;
  base64: string;
}

interface SelectedDocumentEventMetadata extends Record<string, unknown> {
  grant: SelectedDocumentGrantMetadata;
  file: {
    name: string;
    mediaType: string;
    sizeBytes: number;
  };
}

export interface MobileDocumentPickerStatus {
  provider: "mobile-document-picker";
  platformSupported: boolean;
  pickerAvailable: boolean;
  selectionMode: "single-file";
  grantMode: "memory-only-single-use";
  maxFileBytes: number;
  pendingProposal: PendingDocumentPickProposalMetadata | null;
  grant: SelectedDocumentGrantMetadata | null;
}

/**
 * A one-shot document capability for the mobile target.
 *
 * Remote code may propose a picker and consume a bounded selection, but it can never manufacture
 * the foreground gesture that opens the OS picker. The native layer copies one selected file into
 * process memory immediately and never returns its URI or path.
 */
export class MobileDocumentPickerShim implements EdgeIntegrationProvider {
  readonly id = "embodiment-files";
  readonly shim = "files/mobile-document-picker";
  readonly events = ["file-selected"] as const;

  async available(): Promise<boolean> {
    return isMobilePlatform() && getNativeModule()?.pickDocument !== undefined;
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    switch (operation) {
      case "status":
        rejectArguments(args, []);
        return mobileDocumentPickerStatus();
      case "propose-pick": {
        rejectArguments(args, []);
        if (!(await this.available())) throw new Error("mobile_document_picker_unavailable");
        const proposal = stageDocumentPickProposal();
        return {
          state: "pending-user-confirmation",
          proposal: proposalMetadata(proposal),
        };
      }
      case "pick":
        throw new Error("user_initiated_operation_required");
      case "read": {
        rejectArguments(args, ["grantId"]);
        const grantId = boundedIdentifier(args.grantId, "document_grant_id", 128);
        return consumeSelectedDocumentGrant(grantId);
      }
      case "write":
      case "search":
        throw new Error(`unsupported_mobile_document_operation:${operation}`);
      default:
        throw new Error(`unsupported_embodiment_files_operation:${operation}`);
    }
  }

  subscribe(emit: (event: EdgeIntegrationEvent) => void): () => void {
    const listener = (metadata: SelectedDocumentEventMetadata) => {
      emit({
        event: "file-selected",
        payload: metadata,
        observedAt: metadata.grant.createdAt,
        id: `file-selected:${metadata.grant.id}`,
      });
    };
    grantListeners.add(listener);
    return () => grantListeners.delete(listener);
  }
}

export function makeMobileFileEdgeIntegrations(): EdgeIntegrationProvider[] {
  return isMobilePlatform() ? [new MobileDocumentPickerShim()] : [];
}

export function mobileDocumentPickerStatus(): MobileDocumentPickerStatus {
  const platformSupported = isMobilePlatform();
  return {
    provider: "mobile-document-picker",
    platformSupported,
    pickerAvailable: platformSupported && getNativeModule()?.pickDocument !== undefined,
    selectionMode: "single-file",
    grantMode: "memory-only-single-use",
    maxFileBytes: MAX_DOCUMENT_BYTES,
    pendingProposal: proposalMetadata(getPendingDocumentPickProposal()),
    grant: grantMetadata(currentGrant()),
  };
}

export function getPendingDocumentPickProposal(): PendingDocumentPickProposal | null {
  const handoff = getPendingEdgeActionHandoff();
  return isDocumentPickHandoff(handoff) ? handoff.payload : null;
}

export function subscribePendingDocumentPickProposal(
  listener: (proposal: PendingDocumentPickProposal | null) => void,
): () => void {
  return subscribePendingEdgeActionHandoff((handoff) => {
    listener(isDocumentPickHandoff(handoff) ? handoff.payload : null);
  });
}

export function dismissPendingDocumentPickProposal(id: string): boolean {
  const handoff = getPendingEdgeActionHandoff();
  return isDocumentPickHandoff(handoff) && handoff.id === id
    ? dismissPendingEdgeActionHandoff(id)
    : false;
}

export function stageDocumentPickProposal(): PendingDocumentPickProposal {
  const now = Date.now();
  const proposal: PendingDocumentPickProposal = {
    kind: "mobile-document-picker",
    id: `file-pick-${now.toString(36)}-${(++sequence).toString(36)}`,
    createdAt: now,
    expiresAt: now + DOCUMENT_PICK_PROPOSAL_TTL_MS,
  };
  replacePendingEdgeActionHandoff({
    id: proposal.id,
    integration: "embodiment-files",
    operation: "pick",
    display: {
      title: "Choose a file",
      subtitle: "CommandAGI can read one file you select",
    },
    payload: proposal,
    ttlMs: DOCUMENT_PICK_PROPOSAL_TTL_MS,
    approve: async () => {
      await pickDocumentFromForeground();
    },
  });
  return proposal;
}

/** Must only be called by the visible foreground Choose File press handler. */
export async function openPendingDocumentPickerFromForeground(id: string): Promise<void> {
  const handoff = getPendingEdgeActionHandoff();
  if (!isDocumentPickHandoff(handoff) || handoff.id !== id) {
    throw new Error("document_pick_proposal_missing_or_expired");
  }
  await approvePendingEdgeActionHandoff(id);
}

/**
 * Opens the native system picker and creates a process-memory capability for one bounded file.
 *
 * The native response is deliberately normalized before it is retained. It cannot contain a URI,
 * filesystem path, bookmark, provider identifier, or a second file.
 */
export async function pickDocumentFromForeground(): Promise<SelectedDocumentGrantMetadata | null> {
  const module = getNativeModule();
  if (!isMobilePlatform() || !module?.pickDocument) {
    throw new Error("mobile_document_picker_unavailable");
  }
  const selected = normalizeNativeSelection(await module.pickDocument());
  if (!selected) return null;
  clearGrant();
  const now = Date.now();
  grant = {
    ...selected,
    id: `file-grant-${now.toString(36)}-${(++sequence).toString(36)}`,
    createdAt: now,
    expiresAt: now + DOCUMENT_GRANT_TTL_MS,
  };
  const metadata = grantMetadata(grant);
  if (!metadata) throw new Error("document_grant_invalid");
  const eventMetadata: SelectedDocumentEventMetadata = {
    grant: metadata,
    file: {
      name: grant.name,
      mediaType: grant.mediaType,
      sizeBytes: grant.sizeBytes,
    },
  };
  grantExpiryTimer = setTimeout(() => clearGrant(), DOCUMENT_GRANT_TTL_MS);
  for (const listener of grantListeners) {
    try {
      listener(eventMetadata);
    } catch {
      // One host/event subscriber must not turn a successful local OS selection into a failure.
    }
  }
  return metadata;
}

export function consumeSelectedDocumentGrant(grantId: string): {
  id: string;
  name: string;
  mediaType: string;
  sizeBytes: number;
  base64: string;
} {
  const selected = currentGrant();
  if (!selected || selected.id !== grantId) {
    throw new Error("document_grant_missing_or_expired");
  }
  const result = {
    id: selected.id,
    name: selected.name,
    mediaType: selected.mediaType,
    sizeBytes: selected.sizeBytes,
    base64: selected.base64,
  };
  clearGrant();
  return result;
}

function currentGrant(): SelectedDocumentGrant | null {
  if (grant && grant.expiresAt <= Date.now()) clearGrant();
  return grant;
}

function clearGrant(): void {
  if (grant) {
    // Best-effort removal of the largest retained string before releasing the object.
    grant.base64 = "";
  }
  grant = null;
  if (grantExpiryTimer) clearTimeout(grantExpiryTimer);
  grantExpiryTimer = null;
}

function normalizeNativeSelection(value: unknown): {
  name: string;
  mediaType: string;
  sizeBytes: number;
  base64: string;
} | null {
  if (value === null || value === undefined) return null;
  const raw = record(value);
  rejectArguments(raw, ["name", "mediaType", "sizeBytes", "base64"]);
  const name = normalizeFileName(raw.name);
  const mediaType = normalizeMediaType(raw.mediaType);
  const sizeBytes = boundedInteger(raw.sizeBytes, "document_size", 0, MAX_DOCUMENT_BYTES);
  const base64 = normalizeBase64(raw.base64, sizeBytes);
  return { name, mediaType, sizeBytes, base64 };
}

function normalizeFileName(value: unknown): string {
  if (typeof value !== "string") throw new Error("document_name_invalid");
  const normalized = value.normalize("NFC").trim();
  if (
    !normalized ||
    normalized === "." ||
    normalized === ".." ||
    normalized.includes("/") ||
    normalized.includes("\\") ||
    DANGEROUS_TEXT_CONTROLS.test(normalized) ||
    Array.from(normalized).length > MAX_FILE_NAME_CODE_POINTS ||
    utf8Length(normalized) > MAX_FILE_NAME_UTF8_BYTES
  ) {
    throw new Error("document_name_invalid");
  }
  return normalized;
}

function normalizeMediaType(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > MAX_MEDIA_TYPE_LENGTH ||
    !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/iu.test(value)
  ) {
    return "application/octet-stream";
  }
  return value.toLowerCase();
}

function normalizeBase64(value: unknown, expectedBytes: number): string {
  if (typeof value !== "string" || value.length > Math.ceil(MAX_DOCUMENT_BYTES / 3) * 4) {
    throw new Error("document_content_invalid");
  }
  if (value && (!BASE64.test(value) || value.length % 4 !== 0)) {
    throw new Error("document_content_invalid");
  }
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const decodedBytes = (value.length / 4) * 3 - padding;
  if (decodedBytes !== expectedBytes || decodedBytes > MAX_DOCUMENT_BYTES) {
    throw new Error("document_content_invalid");
  }
  return value;
}

function boundedIdentifier(value: unknown, field: string, maxLength: number): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > maxLength ||
    !/^[A-Za-z0-9._:-]+$/u.test(value)
  ) {
    throw new Error(`${field}_invalid`);
  }
  return value;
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

function rejectArguments(args: Record<string, unknown>, allowed: readonly string[]): void {
  const keys = Object.keys(args);
  if (keys.some((key) => !allowed.includes(key))) {
    throw new Error("document_payload_unsupported");
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("document_selection_invalid");
  }
  return value as Record<string, unknown>;
}

function proposalMetadata(
  proposal: PendingDocumentPickProposal | null,
): PendingDocumentPickProposalMetadata | null {
  return proposal
    ? { id: proposal.id, createdAt: proposal.createdAt, expiresAt: proposal.expiresAt }
    : null;
}

function grantMetadata(
  selected: SelectedDocumentGrant | null,
): SelectedDocumentGrantMetadata | null {
  return selected
    ? {
        id: selected.id,
        createdAt: selected.createdAt,
        expiresAt: selected.expiresAt,
      }
    : null;
}

function isDocumentPickHandoff(
  handoff: ReturnType<typeof getPendingEdgeActionHandoff>,
): handoff is NonNullable<ReturnType<typeof getPendingEdgeActionHandoff>> & {
  payload: PendingDocumentPickProposal;
} {
  const proposal = handoff?.payload as PendingDocumentPickProposal | undefined;
  return proposal?.kind === "mobile-document-picker" && typeof proposal.id === "string";
}

function isMobilePlatform(): boolean {
  return Platform.OS === "ios" || Platform.OS === "android";
}

function utf8Length(value: string): number {
  let length = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
      return Number.POSITIVE_INFINITY;
    }
    if (codePoint <= 0x7f) length += 1;
    else if (codePoint <= 0x7ff) length += 2;
    else if (codePoint <= 0xffff) length += 3;
    else length += 4;
  }
  return length;
}
