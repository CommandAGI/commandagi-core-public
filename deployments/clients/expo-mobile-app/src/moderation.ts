/**
 * Report and block from the phone (docs/moderation.md; Apple App Review guideline 1.2).
 *
 * The phone's capture-bounty browse shows another account's words, so it carries the same two controls the shell puts
 * beside content: a report sends the content's ref and a reason to the operator's moderation queue, and a block puts
 * the account behind the content in the person's own `people.blocked` setting, after which the platform hides that
 * account's bounties and refuses its contact. The platform resolves who a ref belongs to; the phone never names the
 * account itself. A person's key and an agent's key report and block alike (owner decision 2026-10-31); a program's
 * token does not block, and the API answers `named_principal_required`.
 */
import { getApiKey, getBaseUrl } from "./config";
import { l10n } from "./i18n";

export type ReportReason = "spam" | "harassment" | "hate" | "sexual" | "violence" | "illegal" | "copyright" | "privacy" | "other";

/** The reasons `POST /reports` accepts, in the order the sheet shows them. */
export const REPORT_REASONS: Array<{ id: ReportReason; label: () => string }> = [
  { id: "spam", label: () => l10n("phone.ui.report-reason-spam", "spam or a scam") },
  { id: "harassment", label: () => l10n("phone.ui.report-reason-harassment", "harassment or bullying") },
  { id: "hate", label: () => l10n("phone.ui.report-reason-hate", "hate speech") },
  { id: "sexual", label: () => l10n("phone.ui.report-reason-sexual", "sexual content") },
  { id: "violence", label: () => l10n("phone.ui.report-reason-violence", "violence or threats") },
  { id: "illegal", label: () => l10n("phone.ui.report-reason-illegal", "illegal content") },
  { id: "copyright", label: () => l10n("phone.ui.report-reason-copyright", "copyright infringement") },
  { id: "privacy", label: () => l10n("phone.ui.report-reason-privacy", "a privacy violation") },
  { id: "other", label: () => l10n("phone.ui.report-reason-other", "something else") },
];

/** The ref a capture bounty is reported and blocked by: the API resolves it to the poster's account. */
export const bountyRef = (id: string): string => `bounty:${id}`;

/** The API's refusal, kept whole: the screen shows its code (`named_principal_required`, `too_many_reports`). */
export interface PlatformError extends Error {
  code?: string;
  status?: number;
}

async function authHeaders(): Promise<Record<string, string>> {
  const key = await getApiKey();
  return key ? { authorization: `Bearer ${key}` } : {};
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const base = await getBaseUrl();
  const res = await fetch(`${base.replace(/\/$/, "")}/v1${path}`, {
    method,
    headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(await authHeaders()) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const why = typeof json.error === "string" ? json.error : typeof json.detail === "string" ? json.detail : `HTTP ${res.status}`;
    throw Object.assign(new Error(why), { code: json.error, status: res.status }) as PlatformError;
  }
  return json as T;
}

/** File a report about the content `ref` names. A report decides nothing: a person reviews every one. */
export const reportContent = (input: { ref: string; reason: ReportReason; note?: string }) =>
  call<{ caseId: string; status: string }>("POST", "/reports", { ref: input.ref, reason: input.reason, note: input.note ?? "" });

/** Block the account behind `ref`; the answer is the list now, with names. */
export const blockAccountOf = (ref: string) =>
  call<{ account: string; blocked: Array<{ account: string; name: string | null }>; leftThreads: number }>("POST", "/me/blocked", { ref });

/** Unblock an account by its `acct:` principal. */
export const unblockAccount = (account: string) =>
  call<{ blocked: Array<{ account: string; name: string | null }> }>("DELETE", `/me/blocked/${encodeURIComponent(account)}`);

/** The accounts this person blocked, with names. */
export const blockedAccounts = () => call<{ blocked: Array<{ account: string; name: string | null }> }>("GET", "/me/blocked").then((o) => o.blocked);

/** What the sheet says when the API refuses: a program's token, the report cap, or the API's own words. */
export function refusalWords(e: unknown): string {
  const err = e as PlatformError;
  if (err?.code === "named_principal_required") return l10n("phone.ui.block-needs-your-own-key", "A program's token cannot block an account. Use your own key or your agent's.");
  if (err?.code === "too_many_reports") return l10n("phone.ui.too-many-reports-today", "You sent many reports today. Write to hello@commandagi.com.");
  if (err?.code === "cannot_block_yourself") return l10n("phone.ui.this-is-your-own-content", "This is your own content.");
  return err?.message || l10n("phone.ui.the-platform-could-not-take-that", "The platform could not take that.");
}
