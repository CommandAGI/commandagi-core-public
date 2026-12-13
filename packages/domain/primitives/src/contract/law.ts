/**
 * Law: the mutable rules of the contract, changed only by adopted RFC (kernel k4).
 *
 * Law holds the recognized kinds of people, the duties (each harm-based and general, kernel k5), and the parameters
 * (windows, fees, pool limits, case tiers). A {@link LawChange} is checked structurally against the kernel here; the
 * engine checks the semantic part (is this really harm-based? does it single anyone out?) as a veto ground when the
 * RFC is decided. Pure.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { KERNEL_FLOORS, PROTECTED_INTERESTS } from "./kernel";
import { Modality } from "./engine";
import { HUMAN_KIND, PeopleKind } from "./people";
import { contractHash } from "./hash";

export const Duty = lazySchema(() => z.object({
  id: z.string().min(1).regex(/^[a-z0-9][a-z0-9_.-]*$/),
  title: z.string().min(1),
  /** The rule, in words, binding everyone alike. */
  text: z.string().min(1),
  /** The protected interests it protects (kernel k5: at least one). */
  protects: z.array(z.enum(PROTECTED_INTERESTS)).min(1),
  /** The harm it forbids, to a being who did not consent. */
  harm: z.string().min(1),
  /**
   * The elements of a breach (kernel k5). A case determines each one separately, the claimant bearing the burden of
   * every element; liability is all of them established (k7).
   */
  elements: z
    .array(z.object({ id: z.string().min(1).regex(/^[a-z0-9][a-z0-9_-]*$/), text: z.string().min(1) }))
    .min(1),
  /** Breach is a criminal matter (penalties and exclusion become available, the top tier and its standard apply). */
  criminal: z.boolean().default(false),
  /** In force for acts at or after this instant (kernel k6: law in force at the time of the act). */
  effectiveFrom: z.number().int(),
}));
export type Duty = z.infer<typeof Duty>;

/** Parameters. Every bound that the kernel fixes is checked in {@link lawViolations}. Money in minor units (cents). */
export const LawParameters = lazySchema(() => z.object({
  lawRfcWindowMs: z.number().int().positive(),
  engineRfcWindowMs: z.number().int().positive(),
  extractionContestMs: z.number().int().positive(),
  /** Refundable deposit to open an RFC; returned unless the engine finds the RFC abusive (a duplicate within the cooldown). */
  rfcDepositCents: z.number().int().nonnegative(),
  /** An RFC with the same options as a rejected one may not reopen within this period. */
  rfcRepeatCooldownMs: z.number().int().nonnegative(),
  /** How many responses (drawn by seed) the concurrence question reads in full, besides the whole tally record. */
  rfcConcurrenceSample: z.number().int().min(1).max(200),
  caseResponseMs: z.number().int().positive(),
  caseEvidenceMs: z.number().int().positive(),
  /** Refundable cost deposit to file a case: the claimant's share of the engine's costs if the claim fails (loser pays). */
  caseDepositCents: z.number().int().nonnegative(),
  /** A matter may be reopened once, with new evidence, within this period after its judgment became final. */
  reopenWindowMs: z.number().int().nonnegative(),
  /** A matter the engine could not seat or process for this long closes without a merits outcome (k7). */
  unprocessableAfterMs: z.number().int().positive(),
  /** At most this many open cases per claimant at once (the engine's capacity is shared by everyone). */
  openCasesPerClaimant: z.number().int().min(1),
  appealMs: z.number().int().positive(),
  /** Expedited procedure (kernel k7, a civil matter on an agreement whose every party accepted it): the times to answer, to submit evidence and to appeal. */
  expeditedResponseMs: z.number().int().positive(),
  expeditedEvidenceMs: z.number().int().positive(),
  expeditedAppealMs: z.number().int().positive(),
  /** Routing (docs/coordination-contract.md § routing): τ, the softness of the seat preference, in micro-dollars. */
  routingTemperatureMicroUsd: z.number().int().nonnegative(),
  /** κ for questions on the transaction path (agreement propositions, expedited cases): value blocked per second, µ$. */
  hotFlowMicroUsdPerSec: z.number().int().nonnegative(),
  /** The default deadline (p99 of the whole path) for an agreement proposition, unless its agreement sets one. */
  hotDeadlineMs: z.number().int().positive(),
  /** The share of fast determinations (below the top tier) the top tier reviews later, per mille. */
  reviewSamplePermille: z.number().int().min(0).max(1000),
  /** Raising a matter's stakes floor takes a cost deposit of this many basis points of the raise (loser pays). */
  stakesRaiseDepositBps: z.number().int().min(0).max(10_000),
  /** The stakes an RFC response's interpretation is routed with (one voice moves no money directly). */
  rfcStanceStakesCents: z.number().int().nonnegative(),
  interimFreezeMs: z.number().int().positive(),
  criminalConfidencePermille: z.number().int().min(0).max(1000),
  penaltyMultiplePermille: z.number().int().nonnegative(),
  exclusionMaxMs: z.number().int().nonnegative(),
  /** Premium on bond issuance paid into the protection pool, in basis points of face value. */
  poolPremiumBps: z.number().int().min(0).max(10_000),
  /** The most the pool pays on one uncollected judgment. */
  poolClaimCapCents: z.number().int().nonnegative(),
  /** Protocol fee on settled transfers that funds the commons, in basis points. */
  commonsFeeBps: z.number().int().min(0).max(10_000),
  /** Servicing fee on each credit repayment, in basis points, paid to the commons for running the facility. */
  creditServicingBps: z.number().int().min(0).max(10_000),
  /** Days past due after which an unpaid credit installment is a default (and a case is filed). */
  creditGraceMs: z.number().int().nonnegative(),
}));
export type LawParameters = z.infer<typeof LawParameters>;

export const Law = lazySchema(() => z.object({
  version: z.number().int().nonnegative(),
  /** Kinds recognized as people. Removing human is a kernel violation (k2), reported by lawViolations. */
  people: z.array(PeopleKind),
  duties: z.array(Duty),
  parameters: LawParameters,
  /** Media kinds admitted as evidence and RFC responses. The engine must render each with ≥ 2 independent renderers (k10). */
  evidenceModalities: z.array(Modality).min(1),
}));
export type Law = z.infer<typeof Law>;

export const LawChange = lazySchema(() => z.discriminatedUnion("op", [
  z.object({ op: z.literal("add_duty"), duty: Duty }),
  z.object({ op: z.literal("amend_duty"), duty: Duty }),
  z.object({ op: z.literal("repeal_duty"), id: z.string().min(1) }),
  z.object({ op: z.literal("set_parameter"), key: LawParameters.keyof(), value: z.number().int() }),
  z.object({ op: z.literal("recognize_people"), kind: PeopleKind }),
  z.object({ op: z.literal("unrecognize_people"), kind: z.string().min(1) }),
  z.object({ op: z.literal("set_evidence_modalities"), modalities: z.array(Modality).min(1) }),
]));
export type LawChange = z.infer<typeof LawChange>;

/** The law a new contract starts with. Parameters are the kernel floors or modest values above them. */
export function genesisLaw(humanIssuers: string[]): Law {
  return Law.parse({
    version: 0,
    people: [{ kind: HUMAN_KIND, uniqueness: "identity_fingerprint", issuers: humanIssuers }],
    duties: GENESIS_DUTIES,
    parameters: {
      lawRfcWindowMs: 14 * 86_400_000,
      engineRfcWindowMs: 28 * 86_400_000,
      extractionContestMs: 3 * 86_400_000,
      rfcDepositCents: 1_000,
      rfcRepeatCooldownMs: 90 * 86_400_000,
      rfcConcurrenceSample: 24,
      caseResponseMs: 7 * 86_400_000,
      caseEvidenceMs: 7 * 86_400_000,
      caseDepositCents: 500,
      reopenWindowMs: 180 * 86_400_000,
      unprocessableAfterMs: 14 * 86_400_000,
      openCasesPerClaimant: 20,
      appealMs: 7 * 86_400_000,
      expeditedResponseMs: 60_000,
      expeditedEvidenceMs: 60_000,
      expeditedAppealMs: 60_000,
      routingTemperatureMicroUsd: 2_000,
      hotFlowMicroUsdPerSec: 10_000,
      hotDeadlineMs: 2_000,
      reviewSamplePermille: 50,
      stakesRaiseDepositBps: 100,
      rfcStanceStakesCents: 10_000,
      interimFreezeMs: KERNEL_FLOORS.interimFreezeMaxMs,
      criminalConfidencePermille: KERNEL_FLOORS.criminalConfidencePermille,
      penaltyMultiplePermille: 2_000,
      exclusionMaxMs: 180 * 86_400_000,
      poolPremiumBps: 50,
      poolClaimCapCents: 1_000_000,
      commonsFeeBps: 10,
      creditServicingBps: 25,
      creditGraceMs: 7 * 86_400_000,
    },
    evidenceModalities: ["text", "image", "audio"],
  });
}

/** The duties a contract starts with: the ones every market needs. Each is harm-based and general (k5). */
export const GENESIS_DUTIES: Duty[] = [
  {
    id: "fraud",
    title: "no fraud",
    text:
      "No one may obtain property or an agreement from another by a representation of fact they know to be false, or " +
      "make with reckless disregard for its truth, that the other relied on.",
    protects: ["property", "agreement"],
    harm: "loss of property or entry into an agreement induced by a knowingly or recklessly false representation of fact",
    elements: [
      { id: "representation", text: "The respondent made a representation of fact to the claimant." },
      { id: "falsity", text: "The representation was false when made." },
      { id: "knowledge", text: "The respondent knew it was false, or made it with reckless disregard for whether it was true." },
      { id: "reliance", text: "The claimant relied on the representation." },
      { id: "harm", text: "The reliance caused the claimant a loss of property or entry into an agreement." },
    ],
    criminal: true,
    effectiveFrom: 0,
  },
  {
    id: "theft",
    title: "no theft",
    text: "No one may take or use another's holdings or property without the owner's consent.",
    protects: ["property"],
    harm: "loss of holdings or property taken or used without the owner's consent",
    elements: [
      { id: "taking", text: "The respondent took or used holdings or property." },
      { id: "ownership", text: "The holdings or property belonged to the claimant." },
      { id: "no_consent", text: "The claimant did not consent to the taking or use." },
      { id: "harm", text: "The taking or use caused the claimant a loss." },
    ],
    criminal: true,
    effectiveFrom: 0,
  },
  {
    id: "violence",
    title: "no violence",
    text: "No one may use the contract to arrange, pay for or carry out physical harm to a person.",
    protects: ["life", "bodily_integrity"],
    harm: "death or bodily injury arranged, paid for or carried out through the contract",
    elements: [
      { id: "act", text: "The respondent used the contract to arrange, pay for or carry out an act." },
      { id: "harm", text: "The act caused death or bodily injury to a person." },
    ],
    criminal: true,
    effectiveFrom: 0,
  },
  {
    id: "coercion",
    title: "no coercion",
    text: "No one may compel another's labor, agreement or response to an RFC by threat of harm.",
    protects: ["liberty", "agreement", "voice"],
    harm: "labor, agreement or an RFC response extracted by threat of harm",
    elements: [
      { id: "threat", text: "The respondent threatened the claimant with harm." },
      { id: "extraction", text: "Labor, an agreement or an RFC response was obtained from the claimant." },
      { id: "causation", text: "It was obtained because of the threat." },
    ],
    criminal: true,
    effectiveFrom: 0,
  },
  {
    id: "breach",
    title: "keep agreements",
    text: "Whoever accepted an agreement must perform its terms or answer for the loss its breach causes.",
    protects: ["agreement"],
    harm: "loss caused to a party by another party's failure to perform an accepted term",
    elements: [
      { id: "agreement", text: "The respondent accepted an agreement containing the term." },
      { id: "nonperformance", text: "The respondent did not perform the term, and no term excused it." },
      { id: "harm", text: "The nonperformance caused the claimant a loss." },
    ],
    criminal: false,
    effectiveFrom: 0,
  },
  {
    id: "privacy",
    title: "no exposure",
    text: "No one may publish another person's private information obtained through the contract without consent.",
    protects: ["privacy"],
    harm: "publication of a person's private information obtained through the contract, without their consent",
    elements: [
      { id: "private", text: "The information was the claimant's private information." },
      { id: "source", text: "The respondent obtained it through the contract." },
      { id: "publication", text: "The respondent published it." },
      { id: "no_consent", text: "The claimant did not consent to the publication." },
    ],
    criminal: false,
    effectiveFrom: 0,
  },
];

export type LawViolation = { code: string; detail: string };

/** Structural kernel checks on a whole law. An empty list means the law is admissible as structure. */
export function lawViolations(law: Law): LawViolation[] {
  const v: LawViolation[] = [];
  const p = law.parameters;
  if (!law.people.some((k) => k.kind === HUMAN_KIND))
    v.push({ code: "k2.human_removed", detail: "human must remain a recognized kind of people" });
  const kinds = new Set<string>();
  for (const k of law.people) {
    if (kinds.has(k.kind)) v.push({ code: "k2.duplicate_kind", detail: k.kind });
    kinds.add(k.kind);
  }
  const ids = new Set<string>();
  for (const d of law.duties) {
    if (ids.has(d.id)) v.push({ code: "law.duplicate_duty", detail: d.id });
    ids.add(d.id);
    if (d.protects.length === 0 || !d.harm.trim())
      v.push({ code: "k5.duty_not_harm_based", detail: d.id });
    if (d.elements.length === 0) v.push({ code: "k5.duty_without_elements", detail: d.id });
    if (new Set(d.elements.map((e) => e.id)).size !== d.elements.length) v.push({ code: "law.duplicate_element", detail: d.id });
  }
  const floor = (ok: boolean, code: string, detail: string) => ok || v.push({ code, detail });
  floor(p.lawRfcWindowMs >= KERNEL_FLOORS.lawRfcMinWindowMs, "k4.law_window", "law RFC window below the kernel floor");
  floor(p.engineRfcWindowMs >= KERNEL_FLOORS.engineRfcMinWindowMs, "k4.engine_window", "engine RFC window below the kernel floor");
  floor(p.extractionContestMs >= KERNEL_FLOORS.extractionContestMinMs, "k4.contest_window", "extraction contest window below the kernel floor");
  floor(p.caseResponseMs >= KERNEL_FLOORS.caseResponseMinMs, "k7.response", "case response time below the kernel floor");
  floor(p.appealMs >= KERNEL_FLOORS.appealMinMs, "k7.appeal", "appeal time below the kernel floor");
  floor(p.expeditedResponseMs >= KERNEL_FLOORS.expeditedResponseMinMs, "k7.expedited_response", "expedited response time below the kernel floor");
  floor(p.expeditedAppealMs >= KERNEL_FLOORS.expeditedAppealMinMs, "k7.expedited_appeal", "expedited appeal time below the kernel floor");
  floor(p.interimFreezeMs <= KERNEL_FLOORS.interimFreezeMaxMs, "k8.freeze", "interim freeze above the kernel ceiling");
  floor(p.criminalConfidencePermille >= KERNEL_FLOORS.criminalConfidencePermille, "k7.criminal_standard", "criminal standard below the kernel floor");
  floor(p.penaltyMultiplePermille <= KERNEL_FLOORS.penaltyMaxMultiplePermille, "k8.penalty", "penalty multiple above the kernel ceiling");
  floor(p.exclusionMaxMs <= KERNEL_FLOORS.exclusionMaxMs, "k8.exclusion", "exclusion above the kernel ceiling");
  floor(law.evidenceModalities.includes("text"), "law.text_evidence", "text evidence is always admitted");
  return v;
}

/** Apply changes in order. Throws on a change that cannot apply (unknown duty, duplicate id); kernel checks are separate. */
export function applyLawChanges(law: Law, changes: readonly LawChange[]): Law {
  let next: Law = structuredClone(law);
  for (const c of changes) {
    switch (c.op) {
      case "add_duty":
        if (next.duties.some((d) => d.id === c.duty.id)) throw new Error(`duty ${c.duty.id} already exists`);
        next.duties.push(c.duty);
        break;
      case "amend_duty": {
        const i = next.duties.findIndex((d) => d.id === c.duty.id);
        if (i < 0) throw new Error(`duty ${c.duty.id} does not exist`);
        next.duties[i] = c.duty;
        break;
      }
      case "repeal_duty":
        if (!next.duties.some((d) => d.id === c.id)) throw new Error(`duty ${c.id} does not exist`);
        next.duties = next.duties.filter((d) => d.id !== c.id);
        break;
      case "set_parameter":
        next.parameters = { ...next.parameters, [c.key]: c.value };
        break;
      case "recognize_people": {
        const i = next.people.findIndex((k) => k.kind === c.kind.kind);
        if (i >= 0) next.people[i] = c.kind;
        else next.people.push(c.kind);
        break;
      }
      case "unrecognize_people":
        next.people = next.people.filter((k) => k.kind !== c.kind);
        break;
      case "set_evidence_modalities":
        next.evidenceModalities = [...new Set(c.modalities)];
        break;
    }
  }
  next = Law.parse({ ...next, version: law.version + 1 });
  return next;
}

/** Kernel violations a set of changes would cause, without throwing. */
export function lawChangeViolations(law: Law, changes: readonly LawChange[]): LawViolation[] {
  let next: Law;
  try {
    next = applyLawChanges(law, changes);
  } catch (e) {
    return [{ code: "law.inapplicable", detail: e instanceof Error ? e.message : String(e) }];
  }
  return lawViolations(next);
}

/** The duty an act at `at` is judged under (kernel k6: law in force at the time of the act). */
export function dutyInForce(law: Law, id: string, at: number): Duty | null {
  const d = law.duties.find((x) => x.id === id);
  return d && d.effectiveFrom <= at ? d : null;
}

export function lawHash(law: Law): Promise<string> {
  return contractHash("law", law);
}
