/**
 * One determination, round by round: which tier sat, which seats answered what with how much confidence (or failed,
 * and why), how the answers aggregated, and the outcome — decided, unresolved (a tie or below the band at the top
 * tier: never a winner by label order) or unavailable. The record a person can check the contract against.
 */
import { Badge } from "@commandagi/ui";
import type { Determination } from "@commandagi/primitives/contract";
import { useTranslations } from "./intl";

/** The soft preference a routed seat was drawn from, when its group had a choice ("clef 86%, clef-flash 14%"). */
function preferenceOf(d: Determination, tier: number, seat: string) {
  const plan = tier === 2 || tier === 3 ? d.routing?.plan.tiers[tier] : undefined;
  const pick = plan?.groups.find((g) => g.seat === seat);
  if (!pick || Object.keys(pick.preference).length < 2) return null;
  return <PreferenceNote choices={Object.entries(pick.preference).map(([id, p]) => `${id} ${Math.round(p / 10)}%`).join(", ")} />;
}

function PreferenceNote({ choices }: { choices: string }) {
  const t = useTranslations("app.contract.determination");
  return <span className="text-muted">{t("preference", { choices })}</span>;
}

export function DeterminationView({ d }: { d: Determination }) {
  const t = useTranslations("app.contract.determination");
  const o = d.outcome;
  return (
    <details className="border-line rounded-xl border px-4 py-3" id={`d-${d.id}`}>
      <summary className="cursor-pointer text-sm">
        <span className="text-text-strong font-medium">{d.kind}</span>{" "}
        <span className="text-muted">
          {o.status === "decided" && o.label !== null
            ? t("outcomeDecided", { label: o.label, tier: o.tier ?? 0, confidence: o.confidence })
            : o.status === "unresolved"
              ? t("outcomeUnresolved", { tier: o.tier ?? 0, confidence: o.confidence })
              : t("outcomeUnavailable")}
        </span>{" "}
        {o.status === "unresolved" ? <Badge tone="warn">{t("unresolved")}</Badge> : null}
      </summary>
      <p className="text-muted mt-2 font-mono text-xs break-all">{t("id", { id: d.id })}</p>
      <p className="text-muted font-mono text-xs break-all">{t("package", { digest: d.packageDigest })}</p>
      {d.routing ? (
        <p className="text-muted mt-1 text-xs">
          {d.routing.plan.infeasible
            ? t("routedInfeasible")
            : t("routed", { start: d.routing.plan.startTier, top: d.routing.plan.maxTier, stakes: `$${(d.routing.input.stakesMicroUsd / 1_000_000).toFixed(2)}` })}
          {d.routing.input.deadlineMs !== null ? ` ${t("routedDeadline", { ms: d.routing.input.deadlineMs })}` : ""}
        </p>
      ) : null}
      <ol className="mt-3 flex flex-col gap-3">
        {d.rounds.map((r, i) => (
          <li key={i} className="text-sm">
            <p className="text-text-strong font-medium">
              {t("tier", { tier: r.tier })}
              <span className="text-muted ml-2 text-xs font-normal">{r.note}</span>
            </p>
            <ul className="mt-1 flex flex-col gap-0.5">
              {r.answers.map((a) => (
                <li key={a.seat} className="text-text-soft flex flex-wrap gap-x-2 text-xs">
                  <span className="font-mono">{a.seat}</span>
                  {a.error ? <span className="text-bad">{t("seatError", { error: a.error })}</span> : <span>{t("seatAnswer", { label: a.label ?? "", confidence: a.confidence })}</span>}
                  {typeof a.ms === "number" ? <span className="text-muted">{t("seatMs", { ms: a.ms })}</span> : null}
                  {preferenceOf(d, r.tier, a.seat)}
                </li>
              ))}
            </ul>
            <p className="text-muted mt-1 text-xs">
              {r.aggregate
                ? r.aggregate.label === null
                  ? t("aggregateTie", { groups: r.aggregate.groups })
                  : t("aggregate", { label: r.aggregate.label, confidence: r.aggregate.confidence, groups: r.aggregate.groups })
                : t("noAnswer")}
            </p>
          </li>
        ))}
      </ol>
    </details>
  );
}
