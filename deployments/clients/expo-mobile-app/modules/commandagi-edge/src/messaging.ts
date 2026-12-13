import type { EdgeIntegrationProvider } from "@commandagi/host-core";
import * as Linking from "expo-linking";
import { Platform } from "react-native";
import {
  approvePendingEdgeActionHandoff,
  dismissPendingEdgeActionHandoff,
  getPendingEdgeActionHandoff,
  replacePendingEdgeActionHandoff,
  subscribePendingEdgeActionHandoff,
} from "./edgeActionHandoff";
import { normalizeProposedDialNumber } from "./telephony";

const MAX_BODY_CODE_POINTS = 4_000;
const MAX_BODY_UTF8_BYTES = 12_000;
const MAX_LABEL_CODE_POINTS = 80;
const MAX_LABEL_UTF8_BYTES = 320;
const DANGEROUS_TEXT_CONTROLS =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
export const MESSAGE_COMPOSE_PROPOSAL_TTL_MS = 5 * 60 * 1000;

let proposalSequence = 0;

export interface PendingMessageComposeProposal {
  id: string;
  label: string;
  /** Exactly one normalized ASCII phone recipient; group addressing is intentionally unsupported. */
  recipient: string;
  /** A bounded NFC Unicode draft. The OS-owned composer still requires the owner to tap Send. */
  body: string;
  createdAt: number;
  expiresAt: number;
}

export type PendingMessageComposeProposalMetadata = Pick<
  PendingMessageComposeProposal,
  "id" | "createdAt" | "expiresAt"
>;

export interface SystemMessagingStatus {
  provider: "mobile-composer";
  platformSupported: boolean;
  composerHandoffAvailable: boolean;
  composeMode: "foreground-user-handoff";
  deliveryMode: "owner-must-tap-send";
  attachmentsSupported: false;
  pendingProposal: PendingMessageComposeProposalMetadata | null;
}

/**
 * Proposal-only bridge to the owning user's OS Messages composer.
 *
 * Remote calls may populate the visible handoff, but cannot build/open an `sms:` URL or send a
 * message. Only the foreground card's press handler can approve the generic edge-action handoff.
 */
export class MobileSystemMessagingShim implements EdgeIntegrationProvider {
  readonly id = "system-messaging";
  readonly shim = "system-messaging/mobile-composer";

  async available(): Promise<boolean> {
    return isMobilePlatform() && (await canOpenMessageComposer());
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    switch (operation) {
      case "status":
        return systemMessagingStatus();
      case "propose-compose": {
        if (!isMobilePlatform()) throw new Error("system_messaging_unsupported_platform");
        if (!(await canOpenMessageComposer()))
          throw new Error("system_message_composer_unavailable");
        const proposal = proposeMessageCompose(args);
        return {
          state: "pending-user-confirmation",
          delivery: "not-sent",
          proposal: messageProposalMetadata(proposal),
        };
      }
      case "compose":
        // Host policy should also require user initiation and presence. This provider remains safe
        // if a different caller bypasses that policy layer.
        throw new Error("user_initiated_operation_required");
      default:
        throw new Error(`unsupported_system_messaging_operation:${operation}`);
    }
  }
}

export function makeSystemMessagingEdgeIntegrations(): EdgeIntegrationProvider[] {
  return isMobilePlatform() ? [new MobileSystemMessagingShim()] : [];
}

export async function systemMessagingStatus(): Promise<SystemMessagingStatus> {
  const platformSupported = isMobilePlatform();
  return {
    provider: "mobile-composer",
    platformSupported,
    composerHandoffAvailable: platformSupported && (await canOpenMessageComposer()),
    composeMode: "foreground-user-handoff",
    deliveryMode: "owner-must-tap-send",
    attachmentsSupported: false,
    pendingProposal: messageProposalMetadata(getPendingMessageComposeProposal()),
  };
}

export function getPendingMessageComposeProposal(): PendingMessageComposeProposal | null {
  const handoff = getPendingEdgeActionHandoff();
  return isMessageComposeHandoff(handoff) ? handoff.payload : null;
}

export function subscribePendingMessageComposeProposal(
  listener: (proposal: PendingMessageComposeProposal | null) => void,
): () => void {
  return subscribePendingEdgeActionHandoff((handoff) => {
    listener(isMessageComposeHandoff(handoff) ? handoff.payload : null);
  });
}

export function dismissPendingMessageComposeProposal(id: string): boolean {
  const handoff = getPendingEdgeActionHandoff();
  return isMessageComposeHandoff(handoff) && handoff.id === id
    ? dismissPendingEdgeActionHandoff(id)
    : false;
}

/**
 * Must only be called by the visible Open Messages button's foreground press handler.
 *
 * Approval opens a draft in the OS-owned composer. It does not tap Send or claim any delivery state.
 */
export async function openPendingMessageComposeFromForeground(id: string): Promise<void> {
  const handoff = getPendingEdgeActionHandoff();
  if (!isMessageComposeHandoff(handoff) || handoff.id !== id) {
    throw new Error("message_compose_proposal_missing_or_expired");
  }
  await approvePendingEdgeActionHandoff(id);
}

/** Pure, defensive URI encoding used inside the foreground approval callback and by URI tests. */
export function buildSystemMessageComposeUri(
  recipient: unknown,
  body: unknown,
  platform: "ios" | "android",
): string {
  const normalizedRecipient = normalizeProposedDialNumber(recipient);
  const normalizedBody = normalizeMessageBody(body);
  const delimiter = platform === "ios" ? "&" : "?";
  return `sms:${normalizedRecipient}${delimiter}body=${encodeURIComponent(normalizedBody)}`;
}

export function normalizeMessageBody(value: unknown): string {
  if (typeof value !== "string") throw new Error("message_body_invalid");
  const normalized = value.replace(/\r\n?/g, "\n").normalize("NFC");
  if (
    !normalized.trim() ||
    DANGEROUS_TEXT_CONTROLS.test(normalized) ||
    unicodeLength(normalized) > MAX_BODY_CODE_POINTS ||
    utf8Length(normalized) > MAX_BODY_UTF8_BYTES
  ) {
    throw new Error("message_body_invalid");
  }
  return normalized;
}

export function normalizeMessageLabel(value: unknown): string {
  if (value === undefined || value === null || value === "") return "Suggested message";
  if (typeof value !== "string" || DANGEROUS_TEXT_CONTROLS.test(value)) {
    throw new Error("message_label_invalid");
  }
  const normalized = value.normalize("NFC").replace(/\s+/gu, " ").trim();
  if (
    !normalized ||
    unicodeLength(normalized) > MAX_LABEL_CODE_POINTS ||
    utf8Length(normalized) > MAX_LABEL_UTF8_BYTES
  ) {
    throw new Error("message_label_invalid");
  }
  return normalized;
}

function proposeMessageCompose(args: Record<string, unknown>): PendingMessageComposeProposal {
  if (args.recipients !== undefined) throw new Error("message_recipients_invalid");
  if (args.attachment !== undefined || args.attachments !== undefined || args.media !== undefined) {
    throw new Error("message_attachments_unsupported");
  }
  const recipient = normalizeProposedDialNumber(args.recipient);
  const body = normalizeMessageBody(args.body);
  const label = normalizeMessageLabel(args.label);
  const now = Date.now();
  const proposal: PendingMessageComposeProposal = {
    id: `message-${now.toString(36)}-${(++proposalSequence).toString(36)}`,
    label,
    recipient,
    body,
    createdAt: now,
    expiresAt: now + MESSAGE_COMPOSE_PROPOSAL_TTL_MS,
  };
  replacePendingEdgeActionHandoff({
    id: proposal.id,
    integration: "system-messaging",
    operation: "compose",
    display: {
      title: "Message suggested",
      subtitle: label,
      detail: recipient,
    },
    payload: proposal,
    ttlMs: MESSAGE_COMPOSE_PROPOSAL_TTL_MS,
    approve: async () => {
      const platform = Platform.OS;
      if (platform !== "ios" && platform !== "android") {
        throw new Error("system_messaging_unsupported_platform");
      }
      const url = buildSystemMessageComposeUri(recipient, body, platform);
      if (!(await Linking.canOpenURL(url))) throw new Error("system_message_composer_unavailable");
      await Linking.openURL(url);
    },
  });
  return proposal;
}

function messageProposalMetadata(
  proposal: PendingMessageComposeProposal | null,
): PendingMessageComposeProposalMetadata | null {
  return proposal
    ? {
        id: proposal.id,
        createdAt: proposal.createdAt,
        expiresAt: proposal.expiresAt,
      }
    : null;
}

function isMobilePlatform(): boolean {
  return Platform.OS === "ios" || Platform.OS === "android";
}

function isMessageComposeHandoff(
  handoff: ReturnType<typeof getPendingEdgeActionHandoff>,
): handoff is NonNullable<ReturnType<typeof getPendingEdgeActionHandoff>> & {
  payload: PendingMessageComposeProposal;
} {
  const proposal = handoff?.payload as PendingMessageComposeProposal | undefined;
  return (
    handoff?.integration === "system-messaging" &&
    handoff.operation === "compose" &&
    typeof proposal?.recipient === "string" &&
    typeof proposal.body === "string"
  );
}

async function canOpenMessageComposer(): Promise<boolean> {
  try {
    return await Linking.canOpenURL("sms:+15551234567");
  } catch {
    return false;
  }
}

function unicodeLength(value: string): number {
  return Array.from(value).length;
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
