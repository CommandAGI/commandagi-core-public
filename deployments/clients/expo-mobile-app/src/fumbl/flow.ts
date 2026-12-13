/**
 * Fumbl's member flow, as pure decisions: which step the app shows next, the bottom tabs, what a swipe on the card
 * means, and where a tapped match or message notification goes. No React and no native import, so the journey test
 * and the screens read the same rules (`src/fumbl/journey.test.ts`, `flow.test.ts`).
 */
import { l10n } from "../i18n";
import type { Me, Reason } from "./api";

/** The step the app puts in front of the member; each is one screen. */
export type MemberStep = "sign-in" | "join" | "refused" | "held" | "age-check" | "profile" | "removed" | "ready";

/**
 * What the app asks for next. A self-declared date of birth is not enough (charter rule 1): until the age check says
 * `adult`, the member writes no profile and sees nobody. A removal is shown with its rule and reason, and the appeal.
 */
export function stepFor(me: Me | null, signedIn: boolean): MemberStep {
  if (!signedIn) return "sign-in";
  if (!me) return "join";
  if (me.member?.status === "removed") return "removed";
  if (me.member?.status === "refused_minor" || me.ageCheck === "minor") return "refused";
  // A suspension is an urgent report's hold until a person decides (charter rule 3): show the hold, never the tabs.
  if (me.member?.status === "suspended") return "held";
  if (!me.member) return "join";
  if (me.ageCheck !== "adult") return "age-check";
  if (!me.profile) return "profile";
  return "ready";
}

/** The native bottom tabs, in order. The chat is not one: it opens from a match. */
export const TABS = ["browse", "matches", "me"] as const;
export type Tab = (typeof TABS)[number];

/** A decisive swipe: far enough, or fast enough, sideways. Nothing else on the card acts (no hidden button). */
export function swipeAction(
  move: { dx: number; vx?: number; width: number },
): "like" | "pass" | null {
  const far = move.width * 0.3;
  const flick = Math.abs(move.vx ?? 0) > 0.6;
  if (move.dx > far || (flick && move.dx > 0)) return "like";
  if (move.dx < -far || (flick && move.dx < 0)) return "pass";
  return null;
}

/** The reason a report names, in plain words (charter rule 3). The list is the server's (`REASONS`). */
export const REPORT_REASONS: readonly Reason[] = [
  "minor",
  "threat",
  "intimate-image",
  "sexual-exploitation",
  "scam",
  "fake",
  "hate",
  "other",
];

export function reasonWords(reason: Reason): string {
  switch (reason) {
    case "minor":
      return l10n("phone.ui.fumbl.reason-minor", "They are under 18");
    case "threat":
      return l10n("phone.ui.fumbl.reason-threat", "Harassment or threats");
    case "intimate-image":
      return l10n("phone.ui.fumbl.reason-intimate-image", "An intimate image shared without consent");
    case "sexual-exploitation":
      return l10n("phone.ui.fumbl.reason-sexual-exploitation", "Sexual exploitation or trafficking");
    case "scam":
      return l10n("phone.ui.fumbl.reason-scam", "A scam or a request for money");
    case "fake":
      return l10n("phone.ui.fumbl.reason-fake", "A fake profile or impersonation");
    case "hate":
      return l10n("phone.ui.fumbl.reason-hate", "Hate");
    case "other":
      return l10n("phone.ui.fumbl.reason-other", "Something else");
  }
}

export type ProfileChoice = "woman" | "man" | "nonbinary" | "everyone" | "long-term" | "casual" | "not-sure" | "friends";

/** A profile choice in the member's words. Literal keys on purpose: the catalogs are checked from them. */
export function choiceWords(choice: ProfileChoice): string {
  switch (choice) {
    case "woman":
      return l10n("phone.ui.fumbl.choice-woman", "A woman");
    case "man":
      return l10n("phone.ui.fumbl.choice-man", "A man");
    case "nonbinary":
      return l10n("phone.ui.fumbl.choice-nonbinary", "Non-binary");
    case "everyone":
      return l10n("phone.ui.fumbl.choice-everyone", "Everyone");
    case "long-term":
      return l10n("phone.ui.fumbl.choice-long-term", "A long-term partner");
    case "casual":
      return l10n("phone.ui.fumbl.choice-casual", "Something casual");
    case "not-sure":
      return l10n("phone.ui.fumbl.choice-not-sure", "I am not sure yet");
    case "friends":
      return l10n("phone.ui.fumbl.choice-friends", "Friends");
  }
}

/** Why a call was refused, in the member's words. An unknown code is shown by its code, never as a success. */
export function refusalWords(code: string): string {
  switch (code) {
    case "minor":
      return l10n("phone.ui.fumbl.refused-minor", "Fumbl is for adults. We cannot let you join.");
    case "not_open_in_your_country":
      return l10n("phone.ui.fumbl.refused-country", "Fumbl is open in the United States only for now.");
    case "age_check_required":
      return l10n("phone.ui.fumbl.refused-age-check", "Finish the age check first.");
    case "profile_required":
      return l10n("phone.ui.fumbl.refused-profile", "Write your profile first.");
    case "paused":
      return l10n("phone.ui.fumbl.refused-paused", "You are paused. Resume to see people.");
    case "slow_down":
      return l10n("phone.ui.fumbl.refused-slow-down", "That is a lot of messages at once. Wait a minute.");
    case "no_match":
      return l10n("phone.ui.fumbl.refused-no-match", "This conversation is closed.");
    case "not_a_member":
      return l10n("phone.ui.fumbl.refused-not-a-member", "Join Fumbl first.");
    case "agents_do_not_date":
      return l10n("phone.ui.fumbl.refused-agent", "This key belongs to an agent. Fumbl's agents do not date.");
    case "removed":
      return l10n("phone.ui.fumbl.refused-removed", "This account was removed. You can appeal in the app.");
    default:
      return l10n("phone.ui.fumbl.refused-other", "That did not work. Try again.");
  }
}

/**
 * Where a tapped Fumbl notification goes: a match or a message opens that conversation. Strict on shape, so a
 * notification from anywhere else never opens a member's chat. The server sets `fumbl` to the match's id.
 */
export function fumblNotificationRoute(data: unknown): string | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const match = (data as Record<string, unknown>).fumbl;
  if (typeof match !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(match)) return null;
  return `/fumbl/chat/${match}`;
}
