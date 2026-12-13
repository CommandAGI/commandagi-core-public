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

const MAX_SOURCE_NUMBER_LENGTH = 64;
const MAX_DIAL_DIGITS = 15;
const MIN_DIAL_DIGITS = 7;
const MAX_LABEL_LENGTH = 80;
export const DIAL_PROPOSAL_TTL_MS = 5 * 60 * 1000;

let proposalSequence = 0;

export interface PendingDialProposal {
  id: string;
  label: string;
  /** A normalized ASCII dial string containing digits and, optionally, one leading `+`. */
  number: string;
  createdAt: number;
  expiresAt: number;
}

export interface PhoneTelephonyStatus {
  provider: "mobile-dialer";
  platformSupported: boolean;
  dialerHandoffAvailable: boolean;
  dialMode: "foreground-user-handoff";
  pendingProposal: PendingDialProposal | null;
}

/**
 * A proposal-only bridge to the owning user's system dialer.
 *
 * The remotely callable provider can populate the visible handoff card, but cannot launch a URL or
 * place a call. The foreground UI calls `dialPendingProposalFromForeground` from its own press handler.
 */
export class MobileDialerShim implements EdgeIntegrationProvider {
  readonly id = "phone-telephony";
  readonly shim = "phone-telephony/mobile-dialer";

  async available(): Promise<boolean> {
    return isMobilePlatform() && (await canOpenDialer());
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    switch (operation) {
      case "status":
        return phoneTelephonyStatus();
      case "propose-dial": {
        if (!isMobilePlatform()) throw new Error("phone_telephony_unsupported_platform");
        if (!(await canOpenDialer())) throw new Error("system_dialer_unavailable");
        const proposal = proposeDial(args.number, args.label);
        return { state: "pending-user-confirmation", proposal };
      }
      case "dial":
        // Host policy independently marks this operation as requiring user presence. Keep the
        // provider safe if it is ever called outside that host or policy layer.
        throw new Error("user_initiated_operation_required");
      default:
        throw new Error(`unsupported_phone_telephony_operation:${operation}`);
    }
  }
}

export function makePhoneTelephonyEdgeIntegrations(): EdgeIntegrationProvider[] {
  return isMobilePlatform() ? [new MobileDialerShim()] : [];
}

export async function phoneTelephonyStatus(): Promise<PhoneTelephonyStatus> {
  const platformSupported = isMobilePlatform();
  return {
    provider: "mobile-dialer",
    platformSupported,
    dialerHandoffAvailable: platformSupported && (await canOpenDialer()),
    dialMode: "foreground-user-handoff",
    pendingProposal: getPendingDialProposal(),
  };
}

export function getPendingDialProposal(): PendingDialProposal | null {
  const handoff = getPendingEdgeActionHandoff();
  return isDialHandoff(handoff) ? handoff.payload : null;
}

export function subscribePendingDialProposal(
  listener: (proposal: PendingDialProposal | null) => void,
): () => void {
  return subscribePendingEdgeActionHandoff((handoff) => {
    listener(isDialHandoff(handoff) ? handoff.payload : null);
  });
}

export function dismissPendingDialProposal(id: string): boolean {
  const handoff = getPendingEdgeActionHandoff();
  return isDialHandoff(handoff) && handoff.id === id ? dismissPendingEdgeActionHandoff(id) : false;
}

/**
 * This must only be called directly by the visible Dial button's foreground press handler.
 * `tel:` opens the OS-owned dialer confirmation surface; it never uses a direct-call API.
 */
export async function dialPendingProposalFromForeground(id: string): Promise<void> {
  const handoff = getPendingEdgeActionHandoff();
  if (!isDialHandoff(handoff) || handoff.id !== id) {
    throw new Error("dial_proposal_missing_or_expired");
  }
  await approvePendingEdgeActionHandoff(id);
}

export function normalizeProposedDialNumber(value: unknown): string {
  if (typeof value !== "string" || value.length < 1 || value.length > MAX_SOURCE_NUMBER_LENGTH) {
    throw new Error("dial_number_invalid");
  }
  // Only familiar visual phone-number formatting is accepted. This rejects URI schemes, percent
  // escapes, credentials, pauses/waits, DTMF controls, extensions, and all ASCII/Unicode controls.
  if (!/^\+?[0-9().\-\x20]+$/.test(value) || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
    throw new Error("dial_number_invalid");
  }
  const compact = value.replace(/[().\-\x20]/g, "");
  if (!/^\+?[0-9]+$/.test(compact)) throw new Error("dial_number_invalid");
  const digits = compact.startsWith("+") ? compact.slice(1) : compact;
  if (digits.length < MIN_DIAL_DIGITS || digits.length > MAX_DIAL_DIGITS || /^0+$/.test(digits)) {
    throw new Error("dial_number_blocked");
  }
  return compact;
}

function proposeDial(number: unknown, label: unknown): PendingDialProposal {
  const normalizedNumber = normalizeProposedDialNumber(number);
  const normalizedLabel = normalizeLabel(label);
  const now = Date.now();
  const proposal: PendingDialProposal = {
    id: `dial-${now.toString(36)}-${(++proposalSequence).toString(36)}`,
    label: normalizedLabel,
    number: normalizedNumber,
    createdAt: now,
    expiresAt: now + DIAL_PROPOSAL_TTL_MS,
  };
  replacePendingEdgeActionHandoff({
    id: proposal.id,
    integration: "phone-telephony",
    operation: "dial",
    display: {
      title: "Call suggested",
      subtitle: normalizedLabel,
      detail: normalizedNumber,
    },
    payload: proposal,
    ttlMs: DIAL_PROPOSAL_TTL_MS,
    approve: async () => {
      const url = `tel:${normalizedNumber}`;
      if (!(await Linking.canOpenURL(url))) throw new Error("system_dialer_unavailable");
      await Linking.openURL(url);
    },
  });
  return proposal;
}

function normalizeLabel(value: unknown): string {
  if (value === undefined || value === null || value === "") return "Suggested call";
  if (
    typeof value !== "string" ||
    /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/.test(value)
  ) {
    throw new Error("dial_label_invalid");
  }
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized || normalized.length > MAX_LABEL_LENGTH) throw new Error("dial_label_invalid");
  return normalized;
}

function isMobilePlatform(): boolean {
  return Platform.OS === "ios" || Platform.OS === "android";
}

function isDialHandoff(
  handoff: ReturnType<typeof getPendingEdgeActionHandoff>,
): handoff is NonNullable<ReturnType<typeof getPendingEdgeActionHandoff>> & {
  payload: PendingDialProposal;
} {
  return (
    handoff?.integration === "phone-telephony" &&
    handoff.operation === "dial" &&
    typeof (handoff.payload as PendingDialProposal | undefined)?.number === "string"
  );
}

async function canOpenDialer(): Promise<boolean> {
  try {
    return await Linking.canOpenURL("tel:+15551234567");
  } catch {
    return false;
  }
}
