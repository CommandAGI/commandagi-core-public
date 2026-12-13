/**
 * Fumbl on the phone: the member flow's API client.
 *
 * Fumbl is mobile-app first (the charter, owner 2026-10-25). The app is the product; the site is the landing page,
 * the legal pages and the store links. A member is a CommandAGI account (sign-in is the app's own OAuth, `src/oauth.ts`),
 * and these are the account's `/fumbl/*` calls (deployments/platform/cloudflare/api-worker/src/routes/fumbl.ts).
 *
 * This module holds no native import on purpose: the screens pass `getBaseUrl()` and `getApiKey()`, and the journey
 * test drives the same code over HTTP against the real routes.
 */

export type Gender = "woman" | "man" | "nonbinary";
export type Meet = "everyone" | "woman" | "man" | "nonbinary";
export type Looking = "long-term" | "casual" | "not-sure" | "friends";
export type Reason = "minor" | "threat" | "intimate-image" | "sexual-exploitation" | "scam" | "fake" | "hate" | "other";

export interface Prompt {
  q: string;
  a: string;
}

/** The member's profile, a file in their own Drive (`Fumbl/profile.json`). */
export interface Profile {
  firstName: string;
  pronouns: string;
  gender: Gender;
  meet: Meet;
  looking: Looking;
  prompts: Prompt[];
  consent: { matching: string };
}

/** What another member sees: never the gender, "who I want to meet" or any account detail. */
export interface Shown {
  id: string;
  firstName: string;
  pronouns: string;
  looking: Looking;
  prompts: Prompt[];
  verifiedAdult: true;
}

export interface Match extends Shown {
  last: { mine: boolean; body: string; at: number } | null;
}

export interface Message {
  id: string;
  mine: boolean;
  body: string;
  at: number;
}

export interface Removal {
  report: string | null;
  rule: string | null;
  reason: string | null;
  decidedAt: number | null;
  appeal: { id: string; status: string; outcome: string | null; reason: string | null } | null;
}

/** `GET /fumbl/me`: what the app must ask the member for next, and what they have made. */
export interface Me {
  member: { status: "active" | "refused_minor" | "suspended" | "removed"; paused: boolean; joinedAt: number } | null;
  ageCheck: "adult" | "minor" | null;
  ageCheckedAt: string | null;
  profile: Profile | null;
  removal: Removal | null;
  reviewer: boolean;
}

/** A report the member filed, and how it was decided: the rule and the plain reason. */
export interface FiledReport {
  id: string;
  reason: Reason;
  status: string;
  action: string | null;
  rule: string | null;
  reason_given: string | null;
  createdAt: number;
  decidedAt: number | null;
}

/** A refused call. The app shows the plain words for `code` (`flow.ts` § refusalWords), never a status number. */
export class FumblError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(`${code} (${status})`);
    this.name = "FumblError";
  }
}

export interface FumblApiOptions {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}

export interface FumblApi {
  me(): Promise<Me>;
  join(dateOfBirth: string): Promise<{ member: NonNullable<Me["member"]> }>;
  /** Start Stripe Identity's check; returns the hosted session's URL to open. */
  ageCheck(returnUrl: string): Promise<{ url: string }>;
  writeProfile(input: {
    firstName: string;
    pronouns?: string;
    gender: Gender;
    meet: Meet;
    looking: Looking;
    prompts?: Prompt[];
  }): Promise<{ profile: Profile }>;
  setPaused(paused: boolean): Promise<{ paused: boolean }>;
  discover(): Promise<{ profile: Shown | null }>;
  decide(to: string, like: boolean): Promise<{ matched: boolean }>;
  matches(): Promise<{ matches: Match[] }>;
  messages(match: string): Promise<{ messages: Message[] }>;
  send(match: string, body: string): Promise<{ message: Message }>;
  unmatch(match: string): Promise<{ unmatched: true }>;
  block(user: string): Promise<{ blocked: true }>;
  report(input: {
    subject: string;
    reason: Reason;
    note?: string;
    includeMessages?: boolean;
    block?: boolean;
  }): Promise<{ report: { id: string; reason: Reason; urgent: boolean; status: string } }>;
  myReports(): Promise<{ reports: FiledReport[] }>;
  exportMine(): Promise<Record<string, unknown>>;
  deleteMine(): Promise<{ deleted: true; kept: { status: string } | null }>;
  appeal(text: string): Promise<{ appeal: { id: string; status: string } }>;
}

/** The client for a member's account. Every call carries the account key; the routes refuse an agent's key. */
export function createFumblApi(opts: FumblApiOptions): FumblApi {
  const base = opts.baseUrl.replace(/\/$/, "");
  const doFetch = opts.fetchImpl ?? fetch;
  const request = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const res = await doFetch(`${base}${path}`, {
      method,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${opts.apiKey}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new FumblError(typeof json.error === "string" ? json.error : "failed", res.status);
    return json as T;
  };
  const at = (id: string) => `/fumbl/matches/${encodeURIComponent(id)}`;

  return {
    me: () => request("GET", "/fumbl/me"),
    join: (dateOfBirth) => request("POST", "/fumbl/join", { dateOfBirth }),
    ageCheck: (returnUrl) => request("POST", "/fumbl/age-check", { returnUrl }),
    writeProfile: (input) => request("PUT", "/fumbl/me/profile", { ...input, consentToMatching: true }),
    setPaused: (paused) => request("PUT", "/fumbl/me/paused", { paused }),
    discover: () => request("GET", "/fumbl/discover"),
    decide: (to, like) => request("POST", "/fumbl/likes", { to, like }),
    matches: () => request("GET", "/fumbl/matches"),
    messages: (match) => request("GET", `${at(match)}/messages`),
    send: (match, body) => request("POST", `${at(match)}/messages`, { body }),
    unmatch: (match) => request("DELETE", at(match)),
    block: (user) => request("POST", "/fumbl/blocks", { user }),
    report: (input) => request("POST", "/fumbl/reports", input),
    myReports: () => request("GET", "/fumbl/me/reports"),
    exportMine: () => request("GET", "/fumbl/me/export"),
    deleteMine: () => request("DELETE", "/fumbl/me"),
    appeal: (text) => request("POST", "/fumbl/me/appeal", { text }),
  };
}
