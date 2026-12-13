/**
 * The contract editor's two file kinds (docs/formats.md § RFCs and cases): code in the person's folder
 * (`<name>.rfc.tsx`, `<name>.case.tsx`; ./code-source.ts), declaring the draft the person is writing and, once
 * submitted, the id the contract gave it.
 *
 * The file holds only what the person owns. Nothing the contract decides (status, tally, interpretation, judgments) is
 * ever written into it; that is read from the contract each time the file is opened. An empty file is a blank draft.
 * The drafts, their blanks and the requests they make. Pure: no React, no I/O.
 */
import type { InputPart, LawChange, LawParameters, Modality, ProtectedInterest } from "@commandagi/primitives/contract";
import { isAddress } from "@commandagi/world/addresses.js";import { validateSelector, windowAt, type Bundle, type Selector } from "@commandagi/world/samples.js";
import { canonical } from "@commandagi/world/seals.js";
import { centsOf, parseElements, toRemedies, type RemedyKind } from "./words";

/** A media part the contract stored (`POST /contract/media`), cited in a response or a submission. */
export type MediaPart = Extract<InputPart, { type: "ref" }>;

/**
 * A window of a stream named as evidence (docs/integrity.md § evidence). The contract proves and checks it, and keeps
 * the facts as a text part labelled `stream <address>`. `bundle` is a ref: the path of a proof bundle file
 * (`commandagi stream prove`) from this file's folder. The editor reads that file when it submits and sends its
 * contents; the draft never copies them.
 */
export interface StreamPart {
  type: "stream";
  stream: string;
  selector: Selector;
  bundle?: string;
  trust?: string[];
}

/** What a draft cites besides its typed text: stored media, and stream windows. */
export type EvidencePart = MediaPart | StreamPart;

/** The trust lists a stream part may restrict its certificates to (global/trust). Absent: all of them. */
export const TRUST_LISTS = ["commandagi-device", "commandagi-device-dev", "c2pa", "c2pa-interim", "android-attestation", "apple-app-attest"] as const;
export const PICKS = ["last", "first", "all"] as const;

export type FileKind = "rfc" | "case";

export const UNIQUENESS = ["identity_fingerprint", "lineage", "registration", "custodial_individual"] as const;
export type Uniqueness = (typeof UNIQUENESS)[number];

export interface ChangeDraft {
  op: LawChange["op"];
  key: keyof LawParameters;
  value: string;
  dutyId: string;
  title: string;
  text: string;
  protects: ProtectedInterest[];
  harm: string;
  /** The elements of a breach, one per line: `id: what must be shown`. */
  elements: string;
  criminal: boolean;
  kind: string;
  uniqueness: Uniqueness;
  issuers: string;
  /** set_evidence_modalities. */
  modalities: Modality[];
}

export interface OptionDraft {
  title: string;
  summary: string;
  changes: ChangeDraft[];
}

export interface RfcDraft {
  procedure: "deliberative" | "binding_score";
  title: string;
  body: string;
  target: "law" | "engine";
  options: OptionDraft[];
  /** A proposed engine, as pasted JSON (target `engine`). */
  engineJson: string;
}

export interface HarmDraft {
  /** A short id the remedies name (lowercase, e.g. paid). */
  id: string;
  interest: ProtectedInterest;
  description: string;
  /** Dollars as typed. */
  amount: string;
}

export interface ReliefDraft {
  kind: RemedyKind;
  description: string;
  /** The harm items it answers. */
  harmIds: string[];
  /** Dollars as typed. */
  amount: string;
  /** Days as typed (exclusion). */
  days: string;
}

export interface CaseDraft {
  respondent: string;
  filedFor: string;
  criminal: boolean;
  source: "law" | "kernel" | "agreement";
  dutyId: string;
  article: string;
  agreementId: string;
  term: string;
  act: string;
  /** YYYY-MM-DD. */
  actDate: string;
  harms: HarmDraft[];
  relief: ReliefDraft[];
  evidence: string;
  /** Media evidence already stored by the contract, and stream windows (sent as stream parts). */
  media: EvidencePart[];
  /** A final case of the same matter this filing reopens (once, with new evidence). */
  reopens: string;
}

export type ContractFile =
  | { kind: "rfc"; id: string }
  | { kind: "rfc"; draft: RfcDraft }
  | { kind: "case"; id: string }
  | { kind: "case"; draft: CaseDraft };

export const blankChange = (): ChangeDraft => ({
  op: "set_parameter",
  key: "rfcDepositCents",
  value: "",
  dutyId: "",
  title: "",
  text: "",
  protects: [],
  harm: "",
  elements: "",
  criminal: false,
  kind: "",
  uniqueness: "lineage",
  issuers: "",
  modalities: ["text"],
});

export const blankOption = (): OptionDraft => ({ title: "", summary: "", changes: [blankChange()] });

export const blankRfcDraft = (): RfcDraft => ({ procedure: "deliberative", title: "", body: "", target: "law", options: [blankOption()], engineJson: "" });

/** Today in the viewer's own calendar (YYYY-MM-DD) — not UTC's, which may already be tomorrow. */
export function localDay(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const blankCaseDraft = (today = localDay()): CaseDraft => ({
  respondent: "",
  filedFor: "",
  criminal: false,
  source: "law",
  dutyId: "",
  article: "",
  agreementId: "",
  term: "",
  act: "",
  actDate: today,
  harms: [blankHarm(0)],
  relief: [{ kind: "restitution", description: "", harmIds: ["harm-1"], amount: "", days: "" }],
  evidence: "",
  media: [],
  reopens: "",
});

export const blankHarm = (i: number): HarmDraft => ({ id: `harm-${i + 1}`, interest: "property", description: "", amount: "" });

const CONTRACT_FILE = /\.(rfc|case)\.(tsx|jsx|py|rs)$/i;
/** The kind of an RFC or case file in code (`.rfc.tsx`, `.case.py`, `.rfc.rs`). */
export function kindOfName(name: string): FileKind | null {
  const m = CONTRACT_FILE.exec(name);
  return m ? (m[1]!.toLowerCase() as FileKind) : null;
}

const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** A draft as the form edits it: what the file says, and the blank's value for each field it does not say. */
export function draftFile(kind: FileKind, draft: Record<string, unknown>): ContractFile {
  if (kind === "rfc") {
    const base = blankRfcDraft();
    const options = Array.isArray(draft.options) && draft.options.length
      ? draft.options.filter(isObject).map((o) => ({
          ...blankOption(),
          ...o,
          changes: Array.isArray(o.changes) && o.changes.length ? o.changes.filter(isObject).map((c) => ({ ...blankChange(), ...c })) : [blankChange()],
        }))
      : base.options;
    return { kind, draft: { ...base, ...draft, options } as RfcDraft };
  }
  const base = blankCaseDraft();
  const relief = Array.isArray(draft.relief) && draft.relief.length ? draft.relief.filter(isObject).map((r) => ({ ...base.relief[0]!, ...r })) : base.relief;
  const harms = Array.isArray(draft.harms) && draft.harms.length ? draft.harms.filter(isObject).map((h, i) => ({ ...blankHarm(i), ...h })) : base.harms;
  const media = Array.isArray(draft.media) ? draft.media.filter(isObject).map(evidencePartOf) : [];
  return { kind, draft: { ...base, ...draft, harms, relief, media } as CaseDraft };
}

/** A draft's media entry: a stream part keeps a whole selector (a missing field takes the blank's); others pass. */
function evidencePartOf(x: Record<string, unknown>): EvidencePart {
  if (x.type !== "stream") return x as unknown as MediaPart;
  const blank = blankStreamPart(0);
  const selector = isObject(x.selector) ? ({ ...blank.selector, ...x.selector } as Selector) : blank.selector;
  return { ...(x as unknown as StreamPart), stream: typeof x.stream === "string" ? x.stream : "", selector };
}

/** The law changes an RFC draft's option means. */
export function toLawChange(c: ChangeDraft, now: number): LawChange {
  switch (c.op) {
    case "set_parameter":
      return { op: "set_parameter", key: c.key, value: Number.parseInt(c.value, 10) };
    case "add_duty":
    case "amend_duty":
      return {
        op: c.op,
        duty: { id: c.dutyId.trim(), title: c.title.trim(), text: c.text.trim(), protects: c.protects, harm: c.harm.trim(), elements: parseElements(c.elements), criminal: c.criminal, effectiveFrom: now },
      };
    case "repeal_duty":
      return { op: "repeal_duty", id: c.dutyId };
    case "recognize_people":
      return { op: "recognize_people", kind: { kind: c.kind.trim(), uniqueness: c.uniqueness, issuers: c.issuers.split(",").map((s) => s.trim()).filter(Boolean) } };
    case "unrecognize_people":
      return { op: "unrecognize_people", kind: c.kind.trim() };
    case "set_evidence_modalities":
      return { op: "set_evidence_modalities", modalities: c.modalities.includes("text") ? c.modalities : ["text", ...c.modalities] };
  }
}

export function optionSlug(title: string, i: number): string {
  const x = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return x && x !== "status-quo" ? x : `option-${i + 1}`;
}

/** What `POST /contract/rfcs` takes, from a draft; or `engine_json` when the pasted engine is not JSON. */
export function rfcRequest(d: RfcDraft, now: number): { request: unknown } | { refusal: "engine_json" } {
  if (d.target === "engine") {
    let engine: unknown;
    try {
      engine = JSON.parse(d.engineJson);
    } catch {
      return { refusal: "engine_json" };
    }
    const o = d.options[0];
    return { request: { procedure: d.procedure, title: d.title.trim(), body: d.body.trim(), options: [{ id: optionSlug(o?.title ?? "", 0), target: "engine", title: o?.title.trim() || optionSlug("", 0), summary: o?.summary.trim() ?? "", engine }] } };
  }
  return {
    request: {
      procedure: d.procedure,
      title: d.title.trim(),
      body: d.body.trim(),
      options: d.options.map((o, i) => ({ id: optionSlug(o.title, i), target: "law", title: o.title.trim() || optionSlug(o.title, i), summary: o.summary.trim(), changes: o.changes.map((c) => toLawChange(c, now)) })),
    },
  };
}

/** The harm items of a draft as the kernel's checks read them (amounts in cents; −1 when not a valid amount). */
export function harmRowsOf(d: CaseDraft) {
  return d.harms.map((h) => ({ id: h.id.trim(), description: h.description, amountCents: centsOf(h.amount || "0") ?? -1 }));
}

/** The relief rows of a draft as the kernel's checks read them. */
export function reliefRowsOf(d: CaseDraft) {
  return d.relief.map((r) => ({
    kind: r.kind,
    description: r.description,
    harmIds: r.harmIds,
    ...(r.amount ? { amountCents: centsOf(r.amount) ?? -1 } : {}),
    ...(r.days ? { durationDays: Number(r.days) } : {}),
  }));
}

/**
 * What `POST /contract/cases` takes, from a draft. The claimant is added by the contract (whoever is signed in). The act
 * is dated noon UTC of the chosen day, never later than now: the contract refuses an act that has not happened yet.
 * `bundles` are the proof bundles the stream parts name, read by {@link readBundles}.
 */
export function caseRequest(d: CaseDraft, now = Date.now(), bundles: Record<string, Bundle> = {}): unknown {
  const duty =
    d.source === "law" ? { source: "law", dutyId: d.dutyId } : d.source === "kernel" ? { source: "kernel", article: d.article } : { source: "agreement", agreementId: d.agreementId.trim(), term: d.term.trim() };
  const evidence = [...(d.evidence.trim() ? [{ type: "text" as const, text: d.evidence.trim() }] : []), ...partsRequest(d.media, bundles)];
  return {
    respondent: d.respondent.trim(),
    ...(d.filedFor.trim() ? { filedFor: d.filedFor.trim() } : {}),
    criminal: d.criminal,
    duty,
    act: { description: d.act.trim(), at: Math.min(Date.parse(`${d.actDate}T12:00:00Z`), now) },
    harms: harmRowsOf(d).map((h, i) => ({ id: h.id, interest: d.harms[i]!.interest, description: h.description.trim(), amountCents: Math.max(0, h.amountCents) })),
    relief: toRemedies(reliefRowsOf(d)),
    evidence,
    ...(d.reopens.trim() ? { reopens: d.reopens.trim() } : {}),
  };
}

/** Whether a draft is still untouched (an opened RFC or case may be written over it). */
export function isBlankDraft(file: ContractFile): boolean {
  if ("id" in file) return false;
  if (file.kind === "rfc") return !file.draft.title.trim() && !file.draft.body.trim() && !file.draft.engineJson.trim();
  return !file.draft.respondent.trim() && !file.draft.act.trim() && file.draft.harms.every((h) => !h.description.trim());
}

// ─── stream parts ───────────────────────────────────────────────────────────────

/** A new stream part: the last record of the minute before `now`. */
export function blankStreamPart(now = Date.now()): StreamPart {
  return { type: "stream", stream: "", selector: { from: new Date(now - 60_000).toISOString(), to: new Date(now).toISOString(), pick: "last" } };
}

/** An ISO time as a `datetime-local` input's value, in the viewer's own clock (to the millisecond). */
export function localInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

/** A `datetime-local` value (the viewer's clock) as an ISO time; "" when it is not a time. */
export function isoOfInput(v: string): string {
  const t = Date.parse(v);
  return v && Number.isFinite(t) ? new Date(t).toISOString() : "";
}

/** A window around a moment (an ISO time), `beforeMs` and `afterMs` either side: the ontology's `windowAt`. */
export function windowAround(at: string, beforeMs: number, afterMs: number): { from: string; to: string } | null {
  try {
    return windowAt(at, { beforeMs, afterMs });
  } catch {
    return null;
  }
}

export type StreamProblem = "stream_address" | "stream_window" | "stream_needs_bundle";

/** Why the contract would refuse this stream part before it reads anything, or null. */
export function streamProblem(p: StreamPart): StreamProblem | null {
  if (!isAddress(p.stream.trim())) return "stream_address";
  try {
    validateSelector(p.selector);
  } catch {
    return "stream_window";
  }
  // Only the cloud is read by the contract itself; a host's stream is proven by its owner's host.
  if (!p.stream.trim().startsWith("cloud://") && !p.bundle) return "stream_needs_bundle";
  return null;
}

/** A proof bundle file's contents, or null when it is not one. */
export function bundleOf(bytes: ArrayBuffer | Uint8Array): Bundle | null {
  try {
    const b = JSON.parse(new TextDecoder().decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))) as Bundle;
    return isObject(b) && typeof b.stream === "string" && isObject(b.selector) && Array.isArray(b.span) && Array.isArray(b.picks) && Array.isArray(b.seals) ? b : null;
  } catch {
    return null;
  }
}

/** Whether a bundle proves exactly the part's stream and window (the contract refuses any other). */
export const bundleMatches = (p: StreamPart, b: Bundle) => b.stream === p.stream.trim() && canonical(b.selector) === canonical(p.selector);

/**
 * Read the proof bundles the stream parts name (`read` takes a path from this file's folder). A missing or foreign
 * bundle is a refusal here, before anything is sent.
 */
export async function readBundles(
  parts: readonly EvidencePart[],
  read: (ref: string) => Promise<ArrayBuffer | Uint8Array | null>,
): Promise<{ bundles: Record<string, Bundle> } | { refusal: { code: string; detail: string } }> {
  const bundles: Record<string, Bundle> = {};
  for (const p of parts) {
    if (p.type !== "stream" || !p.bundle) continue;
    const bytes = await read(p.bundle).catch(() => null);
    const b = bytes ? bundleOf(bytes) : null;
    if (!b) return { refusal: { code: "bundle_unreadable", detail: p.bundle } };
    if (!bundleMatches(p, b)) return { refusal: { code: "bundle_mismatch", detail: p.bundle } };
    bundles[p.bundle] = b;
  }
  return { bundles };
}

/** The parts a request sends: media as stored, stream parts with their bundle's contents (POST /contract/cases, …/submissions). */
export function partsRequest(parts: readonly EvidencePart[], bundles: Record<string, Bundle> = {}): unknown[] {
  return parts.map((p) => {
    if (p.type !== "stream") return p;
    const b = p.bundle ? bundles[p.bundle] : undefined;
    return { type: "stream", stream: p.stream.trim(), selector: p.selector, ...(b ? { bundle: b } : {}), ...(p.trust?.length ? { trust: p.trust } : {}) };
  });
}
