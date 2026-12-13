// Moved here from old commandagi's sim-core (deleted in wave G finish, sim): declared preconditions of a computation and the facts they are checked against.
/**
 * A DECLARED, CHECKABLE PRECONDITION — the enforcement half of "the general method is the default and
 * a specialised one must EARN its use".
 *
 * ── Why this is a mechanism and not a paragraph ─────────────────────────────────────────────────────
 *
 * [[2026-09-02-three-d-solving-is-the-baseline-and-the-closed-form-is-earned]] inverts a default: a 3D
 * solve over the real geometry is what an unqualified question gets, and a cheaper closed form is an
 * optimisation that must prove its precondition. A ladder with no declared default resolves in practice
 * to *whichever rung was implemented first*, and this repository has the measured case: `parasitics.ts`
 * applied Hammerstad–Jensen microstrip closed forms to whatever it was handed, with the validity window
 * COMPUTED, recorded as provenance, and read by nothing.
 *
 * That is the specific failure this file exists to end, and it is worth being precise about it: the
 * file was precondition-INERT, not precondition-free. Someone had already worked out what had to be
 * true. Nothing acted on it. An unchecked predicate is a comment with a type.
 *
 * ── Why a CLAUSE LIST rather than a boolean function ────────────────────────────────────────────────
 *
 * A predicate that returns `false` says a method may not be used and cannot say why, so the caller
 * either widens it or ignores it — both of which are how a guard becomes decoration. A refusal must
 * name what failed, which means the clauses have to be separable, and separable clauses buy three more
 * things that a closure does not:
 *
 *   • They are ENUMERABLE. `preconditionWindow()` renders the same list that decides admissibility, so
 *     the window a result records as provenance and the window that refuses are one text and cannot
 *     drift. A reporting surface can publish what a method requires before anything runs.
 *   • The MISSING-FACT case is handled once, here, rather than in each clause. A clause names the facts
 *     it reads; a fact that is absent is a REFUSAL naming the fact, never an assumed value. This is
 *     `parasitics.ts`'s own `requireNumber` idiom hoisted to where every method can have it — "a
 *     LayerStack carries no default values on purpose" generalised.
 *   • A NEW SOURCE OF FACTS costs nothing. The eventual planar rule is *unwrap isometric AND a single
 *     flat face AND a return plane at fixed height ⇒ the closed form is admissible* — a distortion
 *     field supplies those three facts under their own names and the clause list reads them. No policy
 *     table, no second mechanism, no branch on where a fact came from.
 *
 * ── What a fact is ──────────────────────────────────────────────────────────────────────────────────
 *
 * A named, primitive statement about the problem being handed over — `widthOverHeight`, `epsR`,
 * `coplanar`, `electricalLength`. Facts are DERIVED by the caller from the geometry it holds, because
 * only the caller knows it. A clause never reaches for geometry; it reads numbers and booleans. That is
 * what keeps this file free of any domain and makes the same mechanism serve a microstrip fit, a
 * quasi-static field solve and a rigid-body contact model without one of them appearing here.
 *
 * PURE: no IO, no globals, no clock. Zero imports on purpose — it sits below the solver registry, which
 * declares preconditions, and below every domain that supplies facts.
 */

/** A primitive statement about the problem. Absent is a refusal, never a default. */
export type FactValue = number | boolean | string;

/** What a caller knows about the problem it is handing over, by name. */
export type PreconditionFacts = Readonly<Record<string, FactValue | undefined>>;

/** One separable condition a specialised method requires. */
export interface PreconditionClause {
  /** Stable, kebab-case, and NAMED IN THE REFUSAL. This is the thing a reader goes and fixes. */
  id: string;
  /**
   * The condition in the form it is published in, so it can be looked up rather than trusted —
   * `"0.05 <= W/h <= 20"`, not `"the width is reasonable"`. This text is also what
   * {@link preconditionWindow} renders, so the window recorded as provenance is the window that
   * refuses.
   */
  requires: string;
  /**
   * The facts this clause reads.
   *
   * Declared rather than discovered from the body, because the absence of a fact must be a refusal that
   * NAMES it. A clause that read `facts.epsR` directly would see `undefined`, compare it, get `false`,
   * and report the window as violated when the truth is that nobody stated the dielectric constant.
   * Those are different defects with different fixes.
   */
  reads: readonly string[];
  /** `true` when this clause is satisfied; otherwise WHY NOT, in terms of the facts it read. */
  holds(facts: PreconditionFacts): true | string;
}

/** A specialised method's admissibility, as a list of separable clauses. */
export type Precondition = readonly PreconditionClause[];

export type PreconditionVerdict =
  | { admissible: true }
  | {
      admissible: false;
      /** The FIRST failing clause's id. */
      clause: string;
      /** That clause's published condition. */
      requires: string;
      /** Why it failed, in terms of the facts. */
      because: string;
      /** Every failing clause's id, first included — so one call reports the whole gap. */
      failed: readonly string[];
    };

/**
 * Check every clause against the facts. The first failure is NAMED; the rest are listed.
 *
 * Every clause is evaluated even after one has failed, because a caller fixing an admissibility gap
 * needs to know whether it is one clause or four. Evaluation is safe after a failure: a clause never
 * runs unless every fact it declared is present.
 */
export function checkPrecondition(
  clauses: Precondition,
  facts: PreconditionFacts,
): PreconditionVerdict {
  const failed: { id: string; requires: string; because: string }[] = [];
  for (const c of clauses) {
    const missing = c.reads.filter((k) => facts[k] === undefined);
    if (missing.length) {
      failed.push({
        id: c.id,
        requires: c.requires,
        because:
          `the problem handed over states ${missing.join(", ")} nowhere. Absent is MISSING and not ` +
          `"fine": a method admitted on a fact nobody supplied is admitted on nothing`,
      });
      continue;
    }
    const verdict = c.holds(facts);
    if (verdict !== true) failed.push({ id: c.id, requires: c.requires, because: verdict });
  }
  if (failed.length === 0) return { admissible: true };
  const first = failed[0]!;
  return {
    admissible: false,
    clause: first.id,
    requires: first.requires,
    because: first.because,
    failed: failed.map((f) => f.id),
  };
}

/**
 * The window a precondition describes, as one text — the same list that decides admissibility.
 *
 * Provenance and enforcement read this rather than two hand-kept strings. `parasitics.ts` had exactly
 * that pair, and the recorded window ("0.05 <= W/h <= 20 and epsR <= 16") outlived every attempt to act
 * on it precisely because nothing consumed it.
 */
export function preconditionWindow(clauses: Precondition): string {
  return clauses.map((c) => c.requires).join("; ");
}

/**
 * Refuse a specialised method whose precondition does not hold, naming the clause.
 *
 * The message is deliberately the same shape as `laneProtocolFor`'s: it says what was asked for, what
 * is actually true, and why substituting is worse than stopping. A closed form outside its window does
 * not return a slightly worse answer — it returns a confident answer to a different problem, which is
 * the failure class this repository keeps finding and the reason "fallback" is its alarm word.
 */
export function refusePrecondition(
  /** The method being asked for, by its own name — "Hammerstad–Jensen microstrip", never "the fit". */
  method: string,
  verdict: PreconditionVerdict,
): void {
  if (verdict.admissible) return;
  const also =
    verdict.failed.length > 1
      ? ` (${verdict.failed.length} clauses fail here: ${verdict.failed.join(", ")})`
      : "";
  throw new Error(
    `"${method}" is a SPECIALISED method and its precondition does not hold: the clause ` +
      `"${verdict.clause}" requires ${verdict.requires}, and ${verdict.because}${also}. The general ` +
      `method is the default; a closed form has to earn its use. Applying it here would not be a ` +
      `coarser answer — it would be a confident answer to a different problem.`,
  );
}

/**
 * Check and refuse in one step, for the common call site.
 *
 * Returns the facts it checked, so a caller can record exactly what admitted the method as provenance
 * rather than re-deriving a second copy of them.
 */
export function requirePrecondition(
  method: string,
  clauses: Precondition,
  facts: PreconditionFacts,
): PreconditionFacts {
  refusePrecondition(method, checkPrecondition(clauses, facts));
  return facts;
}
