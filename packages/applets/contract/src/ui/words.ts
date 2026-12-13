/**
 * Pure helpers for the coordination contract's surfaces: how a law change reads, which remedies a filing may ask
 * for, and the kernel's limits applied in the form before the API applies them again (the API is the authority;
 * this only spares a round trip). No React, no translator imports — a translator is passed in.
 */
import type { LawChange, LawParameters, Remedy } from "@commandagi/primitives/contract";

export type Translate = (key: string, values?: Record<string, string | number>) => string;

export const DAY_MS = 86_400_000;

/** Micro-dollars as dollars, to the cent's hundredth where it matters ($0.002, $1.25). */
export function microDollars(micro: number): string {
  const d = micro / 1_000_000;
  return d >= 1 ? d.toFixed(2) : String(Math.round(d * 10_000) / 10_000);
}

/** The deposit raising a case's stakes from `currentCents` to `floorCents` takes (law `stakesRaiseDepositBps`). */
export function stakesRaiseDeposit(currentCents: number, floorCents: number, bps: number): number {
  return floorCents > currentCents ? Math.ceil(((floorCents - currentCents) * bps) / 10_000) : 0;
}

export function days(ms: number): number {
  return Math.round((ms / DAY_MS) * 10) / 10;
}

/** The law parameters a person most often needs, in the order the overview shows them. */
export const SHOWN_PARAMETERS: readonly (keyof LawParameters)[] = [
  "lawRfcWindowMs",
  "engineRfcWindowMs",
  "extractionContestMs",
  "rfcDepositCents",
  "caseResponseMs",
  "caseEvidenceMs",
  "appealMs",
  "hotDeadlineMs",
  "reviewSamplePermille",
  "poolClaimCapCents",
  "caseDepositCents",
];

/** Every parameter key, for the set_parameter select. */
export const PARAMETER_KEYS: readonly (keyof LawParameters)[] = [
  "lawRfcWindowMs",
  "engineRfcWindowMs",
  "extractionContestMs",
  "rfcDepositCents",
  "rfcRepeatCooldownMs",
  "caseResponseMs",
  "caseEvidenceMs",
  "appealMs",
  "expeditedResponseMs",
  "expeditedEvidenceMs",
  "expeditedAppealMs",
  "routingTemperatureMicroUsd",
  "hotFlowMicroUsdPerSec",
  "hotDeadlineMs",
  "reviewSamplePermille",
  "stakesRaiseDepositBps",
  "rfcStanceStakesCents",
  "interimFreezeMs",
  "criminalConfidencePermille",
  "penaltyMultiplePermille",
  "exclusionMaxMs",
  "poolPremiumBps",
  "poolClaimCapCents",
  "commonsFeeBps",
  "rfcConcurrenceSample",
  "caseDepositCents",
  "reopenWindowMs",
  "unprocessableAfterMs",
  "openCasesPerClaimant",
  "creditServicingBps",
  "creditGraceMs",
];

export type ParameterUnit = "ms" | "cents" | "permille" | "bps" | "count" | "microUsd" | "microUsdPerSec";

export function parameterUnit(key: string): ParameterUnit {
  if (key === "openCasesPerClaimant" || key === "rfcConcurrenceSample") return "count";
  if (key.endsWith("MicroUsdPerSec")) return "microUsdPerSec";
  if (key.endsWith("MicroUsd")) return "microUsd";
  if (key.endsWith("Ms")) return "ms";
  if (key.endsWith("Cents")) return "cents";
  if (key.endsWith("Permille")) return "permille";
  return "bps";
}

/** A parameter's value in the unit a person reads: days, dollars, ‰ or basis points. */
export function parameterValue(key: string, value: number, money: (cents: number) => string, t: Translate): string {
  switch (parameterUnit(key)) {
    case "ms":
      // Expedited windows and deadlines run in seconds; procedure windows in days.
      return value < DAY_MS ? t("unitSeconds", { n: Math.round(value / 100) / 10 }) : t("unitDays", { n: days(value) });
    case "microUsd":
      return t("unitMicroUsd", { n: microDollars(value) });
    case "microUsdPerSec":
      return t("unitMicroUsdPerSec", { n: microDollars(value) });
    case "cents":
      return money(value);
    case "permille":
      return t("unitPermille", { n: value });
    case "bps":
      return t("unitBps", { n: value });
    case "count":
      return String(value);
  }
}

/** One law change, as a sentence. `t` is the `app.contract.changes` translator; `param` names a parameter. */
export function describeLawChange(c: LawChange, t: Translate, param: (key: string) => string, value: (key: string, v: number) => string): string {
  switch (c.op) {
    case "add_duty":
      return t("addDuty", { title: c.duty.title, id: c.duty.id });
    case "amend_duty":
      return t("amendDuty", { title: c.duty.title, id: c.duty.id });
    case "repeal_duty":
      return t("repealDuty", { id: c.id });
    case "set_parameter":
      return t("setParameter", { name: param(c.key), value: value(c.key, c.value) });
    case "recognize_people":
      return t("recognizePeople", { kind: c.kind.kind, rule: c.kind.uniqueness });
    case "unrecognize_people":
      return t("unrecognizePeople", { kind: c.kind });
    case "set_evidence_modalities":
      return t("setEvidenceModalities", { modalities: c.modalities.join(", ") });
  }
}

export type RemedyKind = Remedy["kind"];

/** What a filing may ask for (kernel k8): a penalty and an exclusion only on a criminal claim. */
export function reliefKindsFor(criminal: boolean): RemedyKind[] {
  const civil: RemedyKind[] = ["restitution", "compensation", "performance", "correction"];
  return criminal ? [...civil, "penalty", "exclusion"] : civil;
}

export interface HarmRow {
  id: string;
  description: string;
  amountCents: number;
}

export interface ReliefRow {
  kind: RemedyKind;
  description: string;
  harmIds: string[];
  amountCents?: number;
  durationDays?: number;
}

const isMoney = (k: RemedyKind) => k === "restitution" || k === "compensation";

/**
 * Problems with the harm items and relief rows the kernel would refuse, as `app.contract.caseForm` keys. The API checks
 * the same rules (`filingRefusals` in the core) and is the one that decides; this is the form telling you before you
 * send. Each money remedy answers exactly one harm item, and together they never repair a harm twice; there is one
 * penalty, capped by the law's multiple of the total harm.
 */
export function reliefProblems(
  harms: readonly HarmRow[],
  rows: readonly ReliefRow[],
  criminal: boolean,
  p: Pick<LawParameters, "penaltyMultiplePermille" | "exclusionMaxMs">,
): string[] {
  const out = new Set<string>();
  const ids = new Set<string>();
  if (harms.length === 0) out.add("problemNoHarm");
  for (const h of harms) {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(h.id) || ids.has(h.id)) out.add("problemHarmId");
    ids.add(h.id);
    if (!h.description.trim()) out.add("problemHarmDescription");
    if (!Number.isInteger(h.amountCents) || h.amountCents < 0) out.add("problemAmount");
  }
  if (rows.length === 0) out.add("problemNoRelief");
  const perHarm = new Map<string, number>();
  let penalties = 0;
  let exclusions = 0;
  let penaltyCents = 0;
  for (const r of rows) {
    if (!r.description.trim()) out.add("problemDescription");
    if (r.harmIds.length === 0 || r.harmIds.some((id) => !ids.has(id))) out.add("problemNoHarmForRemedy");
    if ((r.kind === "penalty" || r.kind === "exclusion") && !criminal) out.add("problemCriminalOnly");
    if ((isMoney(r.kind) || r.kind === "penalty") && !(Number.isInteger(r.amountCents) && (r.amountCents ?? -1) >= 0)) out.add("problemAmount");
    if (isMoney(r.kind)) {
      if (r.harmIds.length !== 1) out.add("problemOneHarm");
      else perHarm.set(r.harmIds[0]!, (perHarm.get(r.harmIds[0]!) ?? 0) + (r.amountCents ?? 0));
    }
    if (r.kind === "penalty") {
      penalties++;
      penaltyCents += r.amountCents ?? 0;
    }
    if (r.kind === "exclusion") {
      exclusions++;
      if (!r.durationDays || r.durationDays * DAY_MS > p.exclusionMaxMs) out.add("problemExclusionCap");
    }
  }
  for (const [id, sum] of perHarm) if (sum > (harms.find((h) => h.id === id)?.amountCents ?? 0)) out.add("problemExceedsHarm");
  if (penalties > 1 || exclusions > 1) out.add("problemOnePenalty");
  const total = harms.reduce((s, h) => s + Math.max(0, h.amountCents), 0);
  if (penaltyCents * 1000 > total * p.penaltyMultiplePermille) out.add("problemPenaltyCap");
  return [...out];
}

/** Relief rows as the API's `Remedy[]`. */
export function toRemedies(rows: readonly ReliefRow[]): Remedy[] {
  return rows.map((r) => ({
    kind: r.kind,
    harmIds: [...r.harmIds],
    description: r.description.trim(),
    ...(r.amountCents !== undefined ? { amountCents: r.amountCents } : {}),
    ...(r.durationDays !== undefined ? { durationMs: Math.round(r.durationDays * DAY_MS) } : {}),
  }));
}

/** An RFC interpretation's score (−2…+2) → the `app.contract.respond.stance` key. */
export function scoreKey(score: number): "strongly_oppose" | "oppose" | "neutral" | "support" | "strongly_support" {
  if (score <= -2) return "strongly_oppose";
  if (score === -1) return "oppose";
  if (score >= 2) return "strongly_support";
  if (score === 1) return "support";
  return "neutral";
}

/** Duty elements typed one per line, `id: what must be shown`. Lines without an id get `element-<n>`. */
export function parseElements(text: string): Array<{ id: string; text: string }> {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l, i) => {
      const m = /^([a-z0-9][a-z0-9_-]*)\s*:\s*(.+)$/.exec(l);
      return m ? { id: m[1]!, text: m[2]!.trim() } : { id: `element-${i + 1}`, text: l };
    });
}

/** Dollars typed by a person → integer cents, or null when it is not a non-negative amount. */
export function centsOf(text: string): number | null {
  const s = text.trim().replace(/^\$/, "");
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

/** A refusal code → the `app.contract.refusals` key for it, when the catalog has one; null when it does not. */
export function refusalKey(code: string): string | null {
  const known = new Set([
    "rfc.deposit",
    "rfc.repeat",
    "rfc.malformed",
    "rfc.status_quo_reserved",
    "rfc.mixed_targets",
    "rfc.duplicate_option",
    "case.malformed",
    "not_a_person",
    "duplicate_voice",
    "kind_not_people",
    "issuer_not_accepted",
    "expired",
    "revoked",
    "closed",
    "not_open",
    "already_contested",
    "contest_window_closed",
    "rfc_still_open",
    "no_interpretation_yet",
    "not_a_party",
    "only_the_claimant",
    "already_requested",
    "appeal_pending",
    "final",
    "not_decided",
    "window_closed",
    "malformed_parts",
    "unauthorized",
    "network",
    "engine_json",
    "excluded_by_judgment",
    "rfc.duplicate_effect",
    "rfc.no_change",
    "case.capacity",
    "case.evidence",
    "case.deposit",
    "law.modality",
    "kind_not_recognized_at_open",
    "digest_mismatch",
    "media_not_stored",
    "media_reference",
    "too_large",
    "unsupported_media_type",
    "media_storage_unavailable",
    "not_found",
    "busy_retry",
    "only_the_respondent_counters",
    "malformed_counter",
    "empty_submission",
    "record_closed",
    "not_served",
    "already_appealed",
    "named_principal_required",
    "insufficient_balance",
    "no_ledger",
    "not_the_investor",
    "not_the_buyer",
    "mandate_not_found",
    "mandate_closed",
    "self_dealing",
    "outside_mandate_size",
    "mandate_exhausted",
    "borrower_not_a_person",
    "not_active",
    "not_completed",
    "insufficient_units",
    "same_holder",
    "units_positive",
    "amount",
    "malformed",
    // anonymous voice
    "respond_anonymously",
    "no_anonymity_set_at_open",
    "not_the_pinned_tree",
    "wrong_scope",
    "wrong_message",
    "proof_does_not_verify",
    "proof_missing",
    "malformed_proof",
    "malformed_nonce",
    "malformed_commitment",
    "commitment_taken",
    "already_registered",
    "anonymous_media_must_be_uploaded",
    "tree_mismatch",
    "not_in_pinned_tree",
    "malformed_identity_file",
    "proof_failed",
    // stream evidence (docs/integrity.md § evidence)
    "stream_evidence",
    "bundle_unreadable",
    "bundle_mismatch",
  ]);
  if (known.has(code)) return code.replace(/\./g, "_");
  const article = /^(k\d+)\./.exec(code);
  if (article) return `kernel_${article[1]}`;
  return null;
}

export interface MandateForm {
  insurance: "uninsured" | "insured-1";
  /** Dollars as typed. */
  capital: string;
  min: string;
  max: string;
  /** Annual interest, percent as typed. */
  ratePercent: string;
  termDays: string;
  installments: string;
  borrowers: "anyone" | "persons";
  /** How long the mandate takes new facilities, days as typed. */
  openDays: string;
}

export const blankMandateForm = (): MandateForm => ({ insurance: "uninsured", capital: "", min: "", max: "", ratePercent: "", termDays: "360", installments: "12", borrowers: "persons", openDays: "30" });

/**
 * What `POST /contract/mandates` takes, or the `app.contract.credit` keys of what is wrong with the form. The contract
 * checks again and decides; the investor's capital is escrowed when it accepts.
 */
export function mandateRequest(f: MandateForm, now: number): { request: Record<string, unknown> } | { problems: string[] } {
  const problems: string[] = [];
  const capital = centsOf(f.capital);
  const min = centsOf(f.min);
  const max = centsOf(f.max);
  const rate = /^\d+(\.\d{1,2})?$/.test(f.ratePercent.trim()) ? Math.round(Number(f.ratePercent) * 100) : null;
  const term = Number(f.termDays);
  const n = Number(f.installments);
  const open = Number(f.openDays);
  if (!capital) problems.push("problemCapital");
  if (!min || !max || min > max || (capital && max > capital)) problems.push("problemBounds");
  if (rate === null) problems.push("problemRate");
  if (!Number.isInteger(term) || term <= 0) problems.push("problemTerm");
  if (!Number.isInteger(n) || n < 1 || n > 360) problems.push("problemInstallments");
  if (!Number.isFinite(open) || open <= 0) problems.push("problemOpen");
  if (problems.length) return { problems };
  return {
    request: {
      insurance: f.insurance,
      capitalCents: capital,
      minFacilityCents: min,
      maxFacilityCents: max,
      rateBps: rate,
      termMs: term * DAY_MS,
      installments: n,
      borrowers: f.borrowers,
      openUntil: now + Math.round(open * DAY_MS),
    },
  };
}
