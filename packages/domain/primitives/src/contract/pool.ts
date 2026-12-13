/**
 * The protection pool (kernel k9): victims of uncollectable judgments are paid, and the pool takes over the claim.
 *
 * Funded by a premium on every bond issuance (law `poolPremiumBps`) and by criminal penalties' pool share; it never
 * takes anyone's holdings outside a judgment. A claim is the victim shortfall of a final judgment, capped per claim by
 * law; when the pool cannot pay every open claim in full, it pays them pro rata in one canonical order (no first-come
 * advantage); what the pool cannot pay yet stays an open claim, paid in later epochs as the pool is funded, and the rest
 * beyond the cap stays owed by the respondent. Integer cents throughout. Pure.
 */

export function issuancePremiumCents(faceCents: number, premiumBps: number): number {
  if (!Number.isInteger(faceCents) || faceCents < 0) throw new Error("face must be nonnegative integer cents");
  return Math.ceil((faceCents * premiumBps) / 10_000);
}

/** A penalty is split: the victim's half, the pool's half (odd cent to the victim). */
export function splitPenalty(penaltyCents: number): { victimCents: number; poolCents: number } {
  const pool = Math.floor(penaltyCents / 2);
  return { victimCents: penaltyCents - pool, poolCents: pool };
}

/** An open claim on the pool: a final judgment's victim shortfall, persisting until paid to its cap. */
export interface PoolClaim {
  caseId: string;
  victim: string;
  respondent: string;
  /** The victim shortfall when the judgment executed. */
  shortfallCents: number;
  /** Paid by the pool so far, across epochs. */
  paidCents: number;
}

export interface PoolPayout {
  caseId: string;
  victim: string;
  /** Paid in this epoch. The pool takes over this much of the claim against the respondent (subrogation). */
  paidCents: number;
  /** Still owed to the victim after this epoch: by the pool up to the cap, by the respondent beyond. */
  residualCents: number;
  /** The claim reached its cap or was paid in full: it leaves the queue. */
  closed: boolean;
}

/**
 * One allocation epoch over EVERY open claim (k9: equal proportion with every other unpaid victim). Each claim's need
 * is its capped shortfall minus what it has been paid; when the balance is short every need is paid the same fraction,
 * by cumulative floor over claims sorted by case id (exact conservation, independent of arrival order). Unpaid needs
 * persist into the next epoch, when the pool is funded again.
 */
export function allocateEpoch(claims: readonly PoolClaim[], balanceCents: number, capCents: number): { payouts: PoolPayout[]; remainingCents: number } {
  const sorted = [...claims].sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0));
  const need = sorted.map((c) => Math.max(0, Math.min(c.shortfallCents, capCents) - c.paidCents));
  const total = need.reduce((s, x) => s + x, 0);
  const budget = Math.min(total, Math.max(0, balanceCents));
  let cumulative = 0;
  let allocated = 0;
  const payouts = sorted.map((c, i) => {
    cumulative += need[i]!;
    const target = total === 0 ? 0 : Math.floor((cumulative * budget) / total);
    const paid = target - allocated;
    allocated = target;
    return { caseId: c.caseId, victim: c.victim, paidCents: paid, residualCents: c.shortfallCents - c.paidCents - paid, closed: paid === need[i]! };
  });
  return { payouts, remainingCents: balanceCents - allocated };
}
