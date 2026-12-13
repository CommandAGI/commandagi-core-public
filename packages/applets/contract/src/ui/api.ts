/**
 * The contract editor's one door to the coordination contract (`deployments/platform/cloudflare/api-worker/src/routes/contract.ts`).
 *
 * Every call is `fetch("/platform/v1/<path>")`: the host (the local host, or the hosted workbench) forwards it to the API as
 * the signed-in person, so this module holds no credential. A refusal is an OUTCOME, relayed whole: the routes answer
 * with typed codes (`k6.interest`, `rfc.deposit`, `not_a_person`, …) and `Refusals.tsx` says each in words. Nothing
 * here decides whether an act is permitted — the contract does, and says why.
 */
import type {
  Case,
  ContractState,
  Determination,
  Engine,
  Extraction,
  Facility,
  InputPart,
  KernelArticle,
  Law,
  MandateRecord,
  Rendering,
  Rfc,
  RfcDecision,
  Tally,
  publicCase,
} from "@commandagi/primitives/contract";
import type { MediaPart } from "./files";

export interface ContractOverview {
  kernel: { hash: string; articles: KernelArticle[]; floors: Record<string, number>; interests: string[] };
  version: number;
  law: Law;
  engine: Engine;
  engineHash: string;
  lawHistory: Array<{ effectiveAt: number; version: number }>;
  engineHistory: ContractState["engineHistory"];
  lastRfc: string | null;
}

export interface RfcRow {
  id: string;
  title: string;
  target: string;
  status: string;
  openedAt: number;
  closesAt: number;
  adopted: string | null;
}

/** Where an RFC's concurrence stands: the outgoing (pinned) engine first, then — for an engine RFC — the proposed one. */
export interface ConcurrenceProgress {
  deliberation?: string;
  outgoing?: string;
  outgoingUnavailableSince?: number;
  incoming?: string;
  incomingUnavailableSince?: number;
  fallback?: boolean;
  grounds?: string;
}

export interface MyResponse {
  id: string;
  digest: string;
  at: number;
  confirmedAt: number | null;
  parts: InputPart[];
}

export interface RfcDetail {
  rfc: Rfc;
  status: string;
  responses: number;
  decision: RfcDecision | null;
  decisionHash: string | null;
  concurrence: ConcurrenceProgress | null;
  tally: Tally | null;
  myResponses: MyResponse[];
  myExtraction: Extraction | null;
}

export interface CaseRow {
  id: string;
  claimant: string;
  respondent: string;
  criminal: boolean;
  stage: string;
  filedAt: number;
}

export type PublicCase = ReturnType<typeof publicCase>;

/** A case as its parties see it: the record, its determinations and the renderings of its media. */
export interface CaseRecordView {
  case: Case;
  role: "claimant" | "respondent";
  pendingInterim: { by: string; amountCents: number; at: number } | null;
  agreementId: string | null;
  execution: Record<string, unknown> | null;
  determinations: Determination[];
  renderings: Record<string, Rendering>;
}

/** Anyone else sees the public projection only (kernel k11). */
export type CaseDetail = CaseRecordView | { public: PublicCase };

export interface Notice {
  id: string;
  recipient: string;
  subject: string;
  kind: string;
  body: string;
  deliveredAt: number;
  readAt: number | null;
}

export interface MyCredit {
  borrowed: string[];
  held: Array<{ facilityId: string; units: number }>;
  offers: TransferOffer[];
}

export interface TransferOffer {
  id: string;
  facilityId: string;
  fromHolder: string;
  toHolder: string;
  units: number;
  priceCents: number;
  state: string;
  createdAt: number;
}

export type FacilityView = { facility: Facility; offers: TransferOffer[] } | { public: Pick<Facility, "insurance" | "id" | "mandateId" | "principalCents" | "rateBps" | "state" | "drawnAt" | "schedule"> & { outstandingCents: number } };

export interface Me {
  entity: string;
  voice: string | null;
  why?: string;
  /** The person's identity verification: none | processing | requires_input | verified | canceled (null for an agent). */
  verification?: string | null;
  cases: CaseRow[];
  unreadNotices?: number;
  credit?: MyCredit;
}

/** One refusal as the routes name it: a code, and the route's detail (data, not prose to translate). */
export interface Refusal {
  code: string;
  detail?: string;
}

export type ContractActionResult<T = object> = ({ ok: true } & T) | { ok: false; refusals: Refusal[] };

const edge = (path: string) => `/platform/v1${path}`;

async function get<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(edge(path), { cache: "no-store", headers: { accept: "application/json" } });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function post<T>(path: string, body: unknown, pick: (data: Record<string, unknown>) => T): Promise<ContractActionResult<T>> {
  try {
    const res = await fetch(edge(path), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return { ok: true, ...pick(data) };
    const refused = Array.isArray(data.refused) ? (data.refused as Refusal[]) : null;
    // Some routes name several refusals in one error ("mandate_closed, outside_mandate_size").
    const error = typeof data.error === "string" ? data.error : res.status === 401 ? "unauthorized" : `http_${res.status}`;
    return { ok: false, refusals: refused ?? error.split(/,\s*/).map((code) => ({ code })) };
  } catch {
    return { ok: false, refusals: [{ code: "network" }] };
  }
}

/** What needs the signed-in principal's voice (`GET /contract/awaiting`). */
export interface Awaiting {
  entity: string;
  at: number;
  voice: string | null;
  why: string | null;
  rfcs: Array<{ id: string; title: string; target: string; procedure: string; options: number; closesAt: number; unconfirmed: boolean; anonymous: boolean }>;
  contests: Array<{ rfcId: string; title: string; contestUntil: number; scores: Record<string, number> }>;
  cases: Array<{ id: string; duty: string; role: "claimant" | "respondent"; stage: string; act: "answer" | "evidence" | "appeal" | "wait"; due: number | null }>;
  decisions: Array<{ id: string; subject: string; kind: string; body: string; at: number }>;
}

export const loadOverview = () => get<ContractOverview>("/public/contract");
export const loadAwaiting = () => get<Awaiting>("/contract/awaiting");
export const listRfcs = async (): Promise<RfcRow[]> => (await get<{ rfcs: RfcRow[] }>("/public/contract/rfcs"))?.rfcs ?? [];
export const loadMe = () => get<Me>("/contract/me");
export const loadRfc = (id: string) => get<RfcDetail>(`/contract/rfcs/${encodeURIComponent(id)}`);
export const loadDetermination = async (id: string): Promise<Determination | null> =>
  (await get<{ determination: Determination }>(`/public/contract/determinations/${encodeURIComponent(id)}`))?.determination ?? null;
export const listMyCases = async (): Promise<CaseRow[]> => (await get<{ cases: CaseRow[] }>("/contract/cases"))?.cases ?? [];
export const loadCase = (id: string) => get<CaseDetail>(`/contract/cases/${encodeURIComponent(id)}`);

export const openRfc = (draft: unknown) =>
  post("/contract/rfcs", draft, (d) => ({ id: String((d.rfc as { id?: string } | undefined)?.id ?? "") }));
/** A response is received with a receipt; it counts only once confirmed by its digest (`confirmResponse`). */
export const respondToRfc = (id: string, parts: InputPart[]) =>
  post(`/contract/rfcs/${encodeURIComponent(id)}/responses`, { parts }, (d) => ({ receipt: d.receipt as { id: string; digest: string } }));
export const confirmResponse = (id: string, responseId: string, digest: string) =>
  post(`/contract/rfcs/${encodeURIComponent(id)}/responses/${encodeURIComponent(responseId)}/confirm`, { digest }, () => ({}));
export const contestInterpretation = (id: string) => post(`/contract/rfcs/${encodeURIComponent(id)}/contest`, {}, () => ({}));
export const fileCase = (filing: unknown) =>
  post("/contract/cases", filing, (d) => ({ id: String((d.case as { id?: string } | undefined)?.id ?? "") }));
/** `parts` may hold stream parts (files.ts `partsRequest`): the contract proves and checks them into text and frames. */
export const submitEvidence = (id: string, parts: unknown[], counter?: Record<string, number>) =>
  post(`/contract/cases/${encodeURIComponent(id)}/submissions`, { parts, ...(counter ? { counter } : {}) }, () => ({}));
export const appealCase = (id: string) => post(`/contract/cases/${encodeURIComponent(id)}/appeal`, {}, () => ({}));
/** Raise a case's stakes floor for its next hearing (k7): both sides get the engine that much would buy. */
export const raiseStakes = (id: string, floorCents: number) => post(`/contract/cases/${encodeURIComponent(id)}/stakes`, { floorCents }, () => ({}));
export const requestFreeze = (id: string, amountCents: number) =>
  post(`/contract/cases/${encodeURIComponent(id)}/interim`, { amountCents }, () => ({}));

/** Store a media file with the contract (once, by its sha256); the returned part is what a response or submission cites. */
export async function uploadMedia(file: File): Promise<ContractActionResult<{ part: MediaPart }>> {
  try {
    const res = await fetch(edge("/contract/media"), { method: "POST", headers: { "content-type": file.type || "application/octet-stream", accept: "application/json" }, body: file, cache: "no-store" });
    const data = (await res.json().catch(() => ({}))) as { part?: MediaPart; error?: string };
    return res.ok && data.part ? { ok: true, part: data.part } : { ok: false, refusals: [{ code: data.error ?? `http_${res.status}` }] };
  } catch {
    return { ok: false, refusals: [{ code: "network" }] };
  }
}

/** Register (or rotate) this person's Semaphore identity commitment — the one signed-in act of anonymous voice. */
export const registerCommitment = (commitment: string) =>
  post("/contract/anonymity/commitment", { commitment }, (d) => ({ rotated: d.rotated === true }));
export const loadMyCommitment = async (): Promise<{ commitment: string; kind: string; at: number } | null> =>
  (await get<{ commitment: { commitment: string; kind: string; at: number } | null }>("/contract/anonymity/commitment"))?.commitment ?? null;

/** One intent an agreement's verdict put in motion (api-worker data/contract-intents.ts `intentsFor`). */
export interface IntentRow {
  commandIdHash: string;
  intentId: string;
  intent: Record<string, unknown>;
  on: "pass" | "fail";
  status: string;
  /** The `authorize_command` transaction. */
  tx: string | null;
  receipt: { outcome: string; reason?: string; t: string } | null;
  receiptRoot: string | null;
  /** The `record_execution_root` transaction. */
  rootTx: string | null;
  detail: string | null;
  /** The chain the authorization was sent on (`devnet`, …); null until one was. */
  cluster: string | null;
  /** The `close_command` transaction that returned the rent (docs/coordination-contract.md § evidence after a close). */
  closeTx: string | null;
  closedAt: number | null;
  /** How it was closed, or why it is kept on the chain. */
  close: { reason: string; lamports: string | null; payer: string } | { waiting: string } | null;
}

/** An agreement's intents, as its parties see them; null when the caller may not read them. */
export const loadIntents = async (agreementId: string): Promise<IntentRow[] | null> =>
  (await get<{ intents: IntentRow[] }>(`/services/contracts/${encodeURIComponent(agreementId)}/intents`))?.intents ?? null;

export const listNotices = async (): Promise<Notice[]> => (await get<{ notices: Notice[] }>("/contract/notices"))?.notices ?? [];
export const markNoticeRead = (id: string) => post(`/contract/notices/${encodeURIComponent(id)}/read`, {}, () => ({}));

// credit
export const listMandates = async (): Promise<MandateRecord[]> => (await get<{ mandates: MandateRecord[] }>("/public/contract/mandates"))?.mandates ?? [];
export const createMandate = (mandate: unknown) => post("/contract/mandates", mandate, (d) => ({ id: String((d.mandate as { id?: string } | undefined)?.id ?? "") }));
export const closeMandate = (id: string) => post(`/contract/mandates/${encodeURIComponent(id)}/close`, {}, () => ({}));
export const drawFacility = (mandateId: string, principalCents: number, purpose: string) =>
  post("/contract/facilities", { mandateId, principalCents, purpose }, (d) => ({ id: String((d.facility as { id?: string } | undefined)?.id ?? "") }));
export const loadMyCredit = () => get<MyCredit>("/contract/facilities");
export const loadFacility = (id: string) => get<FacilityView>(`/contract/facilities/${encodeURIComponent(id)}`);
export const repayFacility = (id: string, amountCents: number) => post(`/contract/facilities/${encodeURIComponent(id)}/repay`, { amountCents }, () => ({}));
export const offerTransfer = (id: string, to: string, units: number, priceCents: number) =>
  post(`/contract/facilities/${encodeURIComponent(id)}/offers`, { to, units, priceCents }, () => ({}));
export const acceptOffer = (id: string) => post(`/contract/offers/${encodeURIComponent(id)}/accept`, {}, () => ({}));
export const withdrawOffer = (id: string) => post(`/contract/offers/${encodeURIComponent(id)}/withdraw`, {}, () => ({}));

/**
 * Start identity verification (Stripe Identity: a government ID and a live selfie) and return the hosted flow's URL.
 * The contract keeps only a one-way voice key derived from the verified identity, never the identity.
 */
export async function startIdentityVerification(): Promise<{ url: string } | { error: string }> {
  try {
    const res = await fetch(edge("/identity/verify"), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ origin: window.location.origin, returnPath: "/" }),
      cache: "no-store",
    });
    const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
    return data.url ? { url: data.url } : { error: data.error ?? `http_${res.status}` };
  } catch {
    return { error: "network" };
  }
}
