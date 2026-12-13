/**
 * A refusal from the contract, in words. Each code the catalog knows is said plainly; a kernel code (`k6.interest`)
 * is said as the article it breaches; the route's own detail follows as data, so nothing the contract said is lost.
 */
import { useTranslations } from "./intl";
import type { Refusal } from "./api";
import { refusalKey } from "./words";

export function Refusals({ refusals }: { refusals: Refusal[] }) {
  const t = useTranslations("app.contract.refusals");
  if (!refusals.length) return null;
  return (
    <ul role="alert" className="border-bad/40 bg-bad/5 flex flex-col gap-1 rounded-2xl border px-4 py-3 text-sm">
      {refusals.map((r, i) => {
        const key = refusalKey(r.code);
        return (
          <li key={i}>
            <span className="text-text-strong">{key && t.has(`${key}`) ? t(`${key}`) : t("unknown", { code: r.code })}</span>
            {r.detail ? <span className="text-muted ml-2 text-xs">{r.detail}</span> : null}
            <span className="text-muted ml-2 font-mono text-xs">{r.code}</span>
          </li>
        );
      })}
    </ul>
  );
}
