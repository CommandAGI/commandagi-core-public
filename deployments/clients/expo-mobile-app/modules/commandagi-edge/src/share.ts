import type { EdgeIntegrationProvider } from "@commandagi/host-core";
import { Platform, Share } from "react-native";
import {
  approvePendingEdgeActionHandoff,
  dismissPendingEdgeActionHandoff,
  getPendingEdgeActionHandoff,
  replacePendingEdgeActionHandoff,
  subscribePendingEdgeActionHandoff,
} from "./edgeActionHandoff";

const MAX_TEXT_CODE_POINTS = 4_000;
const MAX_TEXT_UTF8_BYTES = 12_000;
const MAX_URL_LENGTH = 2_048;
const MAX_TITLE_CODE_POINTS = 80;
const MAX_TITLE_UTF8_BYTES = 320;
const DANGEROUS_TEXT_CONTROLS =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
const ALLOWED_SHARE_ARGUMENTS = new Set(["text", "url", "title"]);

export const SHARE_PROPOSAL_TTL_MS = 5 * 60 * 1000;

let proposalSequence = 0;

export interface PendingShareProposal {
  readonly kind: "mobile-share-sheet";
  readonly integration: string;
  id: string;
  title: string;
  text: string;
  url?: string;
  createdAt: number;
  expiresAt: number;
}

export type PendingShareProposalMetadata = Pick<
  PendingShareProposal,
  "id" | "createdAt" | "expiresAt"
>;

export interface MobileShareSheetStatus {
  provider: "mobile-share-sheet";
  platformSupported: boolean;
  shareSheetAvailable: boolean;
  shareMode: "foreground-user-handoff";
  destinationMode: "owner-selects-in-system-sheet";
  filesSupported: false;
  targetedDestinationSupported: false;
  pendingProposal: PendingShareProposalMetadata | null;
}

export interface MobileShareProposalContext {
  integration: string;
  operation: string;
  handoffTitle: string;
  defaultTitle: string;
}

const CLIPBOARD_SHARE_CONTEXT: MobileShareProposalContext = {
  integration: "clipboard-share",
  operation: "share",
  handoffTitle: "Share suggested",
  defaultTitle: "Suggested share",
};

const WHATSAPP_SHARE_CONTEXT: MobileShareProposalContext = {
  integration: "whatsapp-consumer",
  operation: "share",
  handoffTitle: "Share suggested",
  defaultTitle: "Suggested share",
};

/**
 * Generic mobile share-sheet binding.
 *
 * A remote caller can stage one local proposal. It cannot open the sheet, target an app, observe the
 * chosen destination, or infer whether anything was sent. Provider-specific bindings reuse
 * `stageMobileShareProposal`, while the system sheet remains destination-neutral.
 */
export class MobileShareSheetShim implements EdgeIntegrationProvider {
  readonly id = "clipboard-share";
  readonly shim = "clipboard-share/mobile-share-sheet";

  async available(): Promise<boolean> {
    return isMobilePlatform();
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    switch (operation) {
      case "status":
        rejectShareStatusArguments(args);
        return mobileShareSheetStatus();
      case "propose-share": {
        if (!isMobilePlatform()) throw new Error("mobile_share_sheet_unsupported_platform");
        const proposal = stageMobileShareProposal(args);
        return {
          state: "pending-user-confirmation",
          proposal: shareProposalMetadata(proposal),
        };
      }
      case "share":
        throw new Error("user_initiated_operation_required");
      default:
        throw new Error(`unsupported_clipboard_share_operation:${operation}`);
    }
  }
}

/**
 * Consumer WhatsApp share-out through the destination-neutral system sheet.
 *
 * Availability means only that this embodiment can open its system share sheet. It does not probe for,
 * target, or claim selection of WhatsApp, and it cannot observe a recipient or send outcome.
 */
export class WhatsAppConsumerMobileShareSheetShim implements EdgeIntegrationProvider {
  readonly id = "whatsapp-consumer";
  readonly shim = "whatsapp/mobile-share-sheet";

  async available(): Promise<boolean> {
    return isMobilePlatform();
  }

  async call(operation: string, args: Record<string, unknown>): Promise<unknown> {
    switch (operation) {
      case "status":
        rejectShareStatusArguments(args);
        return mobileShareSheetStatus(WHATSAPP_SHARE_CONTEXT.integration);
      case "propose-share": {
        if (!isMobilePlatform()) throw new Error("mobile_share_sheet_unsupported_platform");
        const proposal = stageMobileShareProposal(args, WHATSAPP_SHARE_CONTEXT);
        return {
          state: "pending-user-confirmation",
          proposal: shareProposalMetadata(proposal),
        };
      }
      case "share":
        throw new Error("user_initiated_operation_required");
      default:
        throw new Error(`unsupported_whatsapp_mobile_share_operation:${operation}`);
    }
  }
}

export function makeMobileShareEdgeIntegrations(): EdgeIntegrationProvider[] {
  return isMobilePlatform()
    ? [new MobileShareSheetShim(), new WhatsAppConsumerMobileShareSheetShim()]
    : [];
}

export function mobileShareSheetStatus(
  integration = CLIPBOARD_SHARE_CONTEXT.integration,
): MobileShareSheetStatus {
  const platformSupported = isMobilePlatform();
  return {
    provider: "mobile-share-sheet",
    platformSupported,
    shareSheetAvailable: platformSupported,
    shareMode: "foreground-user-handoff",
    destinationMode: "owner-selects-in-system-sheet",
    filesSupported: false,
    targetedDestinationSupported: false,
    pendingProposal: shareProposalMetadata(getPendingShareProposalForIntegration(integration)),
  };
}

export function getPendingShareProposal(): PendingShareProposal | null {
  const handoff = getPendingEdgeActionHandoff();
  return isMobileShareHandoff(handoff) ? handoff.payload : null;
}

export function subscribePendingShareProposal(
  listener: (proposal: PendingShareProposal | null) => void,
): () => void {
  return subscribePendingEdgeActionHandoff((handoff) => {
    listener(isMobileShareHandoff(handoff) ? handoff.payload : null);
  });
}

export function dismissPendingShareProposal(id: string): boolean {
  const handoff = getPendingEdgeActionHandoff();
  return isMobileShareHandoff(handoff) && handoff.id === id
    ? dismissPendingEdgeActionHandoff(id)
    : false;
}

/** Must only be called directly by the visible Open Share Sheet foreground press handler. */
export async function openPendingShareFromForeground(id: string): Promise<void> {
  const handoff = getPendingEdgeActionHandoff();
  if (!isMobileShareHandoff(handoff) || handoff.id !== id) {
    throw new Error("share_proposal_missing_or_expired");
  }
  await approvePendingEdgeActionHandoff(id);
}

/**
 * Stage one destination-neutral system-share proposal using the common edge-action lifecycle.
 *
 * `context` is intentionally explicit so future bindings can reuse the safe sheet without claiming
 * that the owner selected a particular destination such as WhatsApp.
 */
export function stageMobileShareProposal(
  args: Record<string, unknown>,
  context: MobileShareProposalContext = CLIPBOARD_SHARE_CONTEXT,
): PendingShareProposal {
  rejectUnsupportedShareArguments(args);
  const text = normalizeShareText(args.text);
  const url = normalizeShareUrl(args.url);
  const title = normalizeShareTitle(args.title, context.defaultTitle);
  const now = Date.now();
  const proposal: PendingShareProposal = {
    kind: "mobile-share-sheet",
    integration: context.integration,
    id: `share-${now.toString(36)}-${(++proposalSequence).toString(36)}`,
    title,
    text,
    ...(url ? { url } : {}),
    createdAt: now,
    expiresAt: now + SHARE_PROPOSAL_TTL_MS,
  };
  replacePendingEdgeActionHandoff({
    id: proposal.id,
    integration: context.integration,
    operation: context.operation,
    display: {
      title: context.handoffTitle,
      subtitle: title,
      ...(url ? { detail: url } : {}),
    },
    payload: proposal,
    ttlMs: SHARE_PROPOSAL_TTL_MS,
    approve: async () => {
      // The result contains the chosen activity on some platforms. Deliberately discard it: opening
      // a system sheet is the only outcome CommandAGI claims or exposes.
      await Share.share(buildMobileShareContent(proposal));
    },
  });
  return proposal;
}

export function buildMobileShareContent(proposal: {
  text: unknown;
  url?: unknown;
  title?: unknown;
}): { message: string; title: string } {
  const text = normalizeShareText(proposal.text);
  const url = normalizeShareUrl(proposal.url);
  const title = normalizeShareTitle(proposal.title, "Suggested share");
  return {
    message: url ? `${text}\n\n${url}` : text,
    title,
  };
}

export function normalizeShareText(value: unknown): string {
  if (typeof value !== "string") throw new Error("share_text_invalid");
  const normalized = value.replace(/\r\n?/g, "\n").normalize("NFC");
  if (
    !normalized.trim() ||
    DANGEROUS_TEXT_CONTROLS.test(normalized) ||
    unicodeLength(normalized) > MAX_TEXT_CODE_POINTS ||
    utf8Length(normalized) > MAX_TEXT_UTF8_BYTES
  ) {
    throw new Error("share_text_invalid");
  }
  return normalized;
}

export function normalizeShareUrl(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "string" ||
    !value ||
    value.length > MAX_URL_LENGTH ||
    /[\u0000-\u0020\u007f-\u009f]/u.test(value) ||
    value.includes("#")
  ) {
    throw new Error("share_url_invalid");
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("share_url_invalid");
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password ||
    parsed.hash
  ) {
    throw new Error("share_url_invalid");
  }
  const normalized = parsed.toString();
  if (normalized.length > MAX_URL_LENGTH) throw new Error("share_url_invalid");
  return normalized;
}

export function normalizeShareTitle(value: unknown, fallback = "Suggested share"): string {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string" || DANGEROUS_TEXT_CONTROLS.test(value)) {
    throw new Error("share_title_invalid");
  }
  const normalized = value.normalize("NFC").replace(/\s+/gu, " ").trim();
  if (
    !normalized ||
    unicodeLength(normalized) > MAX_TITLE_CODE_POINTS ||
    utf8Length(normalized) > MAX_TITLE_UTF8_BYTES
  ) {
    throw new Error("share_title_invalid");
  }
  return normalized;
}

function rejectUnsupportedShareArguments(args: Record<string, unknown>): void {
  for (const key of Object.keys(args)) {
    if (!ALLOWED_SHARE_ARGUMENTS.has(key)) throw new Error("share_payload_unsupported");
  }
}

function rejectShareStatusArguments(args: Record<string, unknown>): void {
  if (Object.keys(args).length > 0) throw new Error("share_status_payload_unsupported");
}

function shareProposalMetadata(
  proposal: PendingShareProposal | null,
): PendingShareProposalMetadata | null {
  return proposal
    ? {
        id: proposal.id,
        createdAt: proposal.createdAt,
        expiresAt: proposal.expiresAt,
      }
    : null;
}

function getPendingShareProposalForIntegration(integration: string): PendingShareProposal | null {
  const handoff = getPendingEdgeActionHandoff();
  return isMobileShareHandoff(handoff) && handoff.integration === integration
    ? handoff.payload
    : null;
}

function isMobilePlatform(): boolean {
  return Platform.OS === "ios" || Platform.OS === "android";
}

function isMobileShareHandoff(
  handoff: ReturnType<typeof getPendingEdgeActionHandoff>,
): handoff is NonNullable<ReturnType<typeof getPendingEdgeActionHandoff>> & {
  payload: PendingShareProposal;
} {
  const proposal = handoff?.payload as PendingShareProposal | undefined;
  return (
    proposal?.kind === "mobile-share-sheet" &&
    typeof proposal.integration === "string" &&
    typeof proposal.id === "string" &&
    typeof proposal.text === "string"
  );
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
