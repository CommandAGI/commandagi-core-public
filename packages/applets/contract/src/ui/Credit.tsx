/**
 * Credit under the contract, as a dock panel: an investor's mandate escrows capital on their terms; a borrower draws a
 * facility on it (the issuance premium goes to the protection pool); the contract collects each installment from the
 * borrower's balance and pays the holders; a holder may sell participations (the bond) to anyone who accepts; a
 * missed installment past the grace period files each holder's case. The contract sets no rate and refuses no
 * exchange — it keeps the agreement. Committing money (a mandate, a facility, a sale) needs a person, not an agent key.
 */
import { useCallback, useEffect, useState, useTransition } from "react";
import { Badge, Button, Chip, Input } from "@commandagi/ui";
import type { MandateRecord } from "@commandagi/primitives/contract";
import { useTranslations } from "./intl";
import {
  acceptOffer,
  closeMandate,
  createMandate,
  drawFacility,
  listMandates,
  loadFacility,
  loadMyCredit,
  offerTransfer,
  repayFacility,
  withdrawOffer,
  type ContractActionResult,
  type FacilityView,
  type MyCredit,
  type Refusal,
} from "./api";
import { day, money, when } from "./fmt";
import { Refusals } from "./Refusals";
import { DockSection } from "./Section";
import { blankMandateForm, centsOf, days, mandateRequest, type MandateForm } from "./words";

export function CreditPanel({ me }: { me: string | null }) {
  const t = useTranslations("app.contract.credit");
  const [mandates, setMandates] = useState<MandateRecord[]>([]);
  const [mine, setMine] = useState<MyCredit | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [facility, setFacility] = useState<FacilityView | null>(null);
  const [form, setForm] = useState<MandateForm>(blankMandateForm());
  const [problems, setProblems] = useState<string[]>([]);
  const [draw, setDraw] = useState<{ id: string; amount: string; purpose: string } | null>(null);
  const [repay, setRepay] = useState("");
  const [offer, setOffer] = useState({ to: "", units: "", price: "" });
  const [refusals, setRefusals] = useState<Refusal[]>([]);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const load = useCallback(() => {
    void listMandates().then(setMandates);
    void loadMyCredit().then(setMine);
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    if (open) void loadFacility(open).then(setFacility);
    else setFacility(null);
  }, [open]);

  const act = (run: () => Promise<ContractActionResult>, doneKey: string, after?: () => void) =>
    start(async () => {
      setRefusals([]);
      setDone(null);
      const r = await run();
      if (r.ok) {
        setDone(doneKey);
        after?.();
        load();
        if (open) void loadFacility(open).then(setFacility);
      } else setRefusals(r.refusals);
    });

  const set = (patch: Partial<MandateForm>) => setForm({ ...form, ...patch });
  const submitMandate = () => {
    const r = mandateRequest(form, Date.now());
    if ("problems" in r) return setProblems(r.problems);
    setProblems([]);
    act(() => createMandate(r.request), "mandateCreated", () => setForm(blankMandateForm()));
  };

  const f = facility && "facility" in facility ? facility.facility : null;
  const pub = facility && "public" in facility ? facility.public : null;

  return (
    <div className="flex flex-col gap-2">
      <DockSection title={t("mandatesTitle")} description={t("mandatesNote")}>
        {mandates.length === 0 ? <p className="text-text-soft text-[12px]">{t("noMandates")}</p> : null}
        <ul className="divide-line divide-y">
          {mandates.map((m) => (
            <li key={m.id} className="flex flex-col gap-1 py-2 text-[12px]">
              <span className="text-muted">{t(`insurance.${m.insurance}`)}</span>
              <span className="text-text-strong">{t("mandateLine", { available: money(m.availableCents), rate: m.rateBps / 100, days: days(m.termMs), n: m.installments })}</span>
              <span className="text-muted text-[11px]">
                {t("mandateBounds", { min: money(m.minFacilityCents), max: money(m.maxFacilityCents), until: day(m.openUntil) })} · {t(`borrowers.${m.borrowers}`)}
              </span>
              <span className="flex gap-2">
                {m.investor === me ? (
                  <Button size="sm" variant="ghost" disabled={pending} onClick={() => act(() => closeMandate(m.id), "mandateClosed")}>
                    {t("closeMandate")}
                  </Button>
                ) : (
                  <Button size="sm" variant="secondary" disabled={pending} onClick={() => setDraw({ id: m.id, amount: "", purpose: "" })}>
                    {t("draw")}
                  </Button>
                )}
              </span>
              {draw?.id === m.id ? (
                <div className="bg-panel-2 flex flex-col gap-2 rounded-lg p-3">
                  <Input inputMode="decimal" value={draw.amount} onChange={(e) => setDraw({ ...draw, amount: e.target.value })} placeholder={t("principal")} aria-label={t("principal")} />
                  <Input value={draw.purpose} onChange={(e) => setDraw({ ...draw, purpose: e.target.value })} placeholder={t("purpose")} aria-label={t("purpose")} />
                  <p className="text-muted text-[11px]">{t("drawNote")}</p>
                  <Button
                    size="sm"
                    className="self-start"
                    disabled={pending || !centsOf(draw.amount) || !draw.purpose.trim()}
                    onClick={() => act(() => drawFacility(m.id, centsOf(draw.amount) ?? 0, draw.purpose.trim()), "drawn", () => setDraw(null))}
                  >
                    {t("drawConfirm")}
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </DockSection>

      <DockSection title={t("newMandateTitle")} description={t("newMandateNote")}>
        <div className="flex flex-col gap-2">
          <div className="flex gap-2">{(["uninsured", "insured-1"] as const).map((insurance) => <Chip key={insurance} selected={form.insurance === insurance} onClick={() => set({ insurance })}>{t(`insurance.${insurance}`)}</Chip>)}</div>
          <p className="text-text-soft text-[12px]">{t("insuranceNote")}</p>
          <Input inputMode="decimal" value={form.capital} onChange={(e) => set({ capital: e.target.value })} placeholder={t("capital")} aria-label={t("capital")} />
          <div className="flex gap-2">
            <Input inputMode="decimal" value={form.min} onChange={(e) => set({ min: e.target.value })} placeholder={t("min")} aria-label={t("min")} />
            <Input inputMode="decimal" value={form.max} onChange={(e) => set({ max: e.target.value })} placeholder={t("max")} aria-label={t("max")} />
          </div>
          <div className="flex gap-2">
            <Input inputMode="decimal" value={form.ratePercent} onChange={(e) => set({ ratePercent: e.target.value })} placeholder={t("rate")} aria-label={t("rate")} />
            <Input inputMode="numeric" value={form.termDays} onChange={(e) => set({ termDays: e.target.value })} placeholder={t("term")} aria-label={t("term")} />
            <Input inputMode="numeric" value={form.installments} onChange={(e) => set({ installments: e.target.value })} placeholder={t("installments")} aria-label={t("installments")} />
          </div>
          <Input inputMode="numeric" value={form.openDays} onChange={(e) => set({ openDays: e.target.value })} placeholder={t("openDays")} aria-label={t("openDays")} />
          <div className="flex gap-2">
            {(["persons", "anyone"] as const).map((b) => (
              <Chip key={b} selected={form.borrowers === b} onClick={() => set({ borrowers: b })}>
                {t(`borrowers.${b}`)}
              </Chip>
            ))}
          </div>
          {problems.length ? (
            <ul className="text-warn text-[12px]">
              {problems.map((k) => (
                <li key={k}>{t(`${k}`)}</li>
              ))}
            </ul>
          ) : null}
          <Button size="sm" className="self-start" disabled={pending} onClick={submitMandate}>
            {t("createMandate")}
          </Button>
        </div>
      </DockSection>

      <DockSection title={t("mineTitle")}>
        {!mine || (!mine.borrowed.length && !mine.held.length) ? <p className="text-text-soft text-[12px]">{t("noFacilities")}</p> : null}
        <ul className="flex flex-col gap-1 text-[12px]">
          {mine?.borrowed.map((id) => (
            <li key={id}>
              <button type="button" className="text-text-strong hover:underline" onClick={() => setOpen(id)}>
                {t("borrowedLine", { id: id.slice(0, 12) })}
              </button>
            </li>
          ))}
          {mine?.held.map((h) => (
            <li key={h.facilityId}>
              <button type="button" className="text-text-strong hover:underline" onClick={() => setOpen(h.facilityId)}>
                {t("heldLine", { id: h.facilityId.slice(0, 12), units: h.units, value: money(h.units) })}
              </button>
            </li>
          ))}
        </ul>
        {mine?.offers.length ? (
          <div className="mt-3 flex flex-col gap-2">
            <p className="text-text-strong text-[12px]">{t("offersToYou")}</p>
            {mine.offers.map((o) => (
              <div key={o.id} className="flex flex-wrap items-center gap-2 text-[12px]">
                <span className="text-text-soft">{t("offerLine", { from: o.fromHolder, units: o.units, id: o.facilityId.slice(0, 12), price: money(o.priceCents) })}</span>
                <Button size="sm" variant="secondary" disabled={pending} onClick={() => act(() => acceptOffer(o.id), "offerAccepted")}>
                  {t("accept")}
                </Button>
              </div>
            ))}
          </div>
        ) : null}
      </DockSection>

      {open ? (
        <DockSection title={t("facilityTitle", { id: open.slice(0, 12) })}>
          <Button size="sm" variant="ghost" onClick={() => setOpen(null)}>
            {t("closeFacility")}
          </Button>
          {f || pub ? (
            <div className="flex flex-col gap-2">
              <p className="text-text-soft text-[12px]">{t(`insurance.${(f ?? pub)!.insurance}`)}</p>
              <p className="flex items-center gap-2 text-[12px]">
                <Badge tone={(f ?? pub)!.state === "defaulted" ? "bad" : (f ?? pub)!.state === "repaid" ? "good" : "neutral"}>{t(`state.${(f ?? pub)!.state}`)}</Badge>
                <span className="text-text-soft">{t("terms", { principal: money((f ?? pub)!.principalCents), rate: (f ?? pub)!.rateBps / 100, drawn: when((f ?? pub)!.drawnAt) })}</span>
              </p>
              {f ? (
                <p className="text-muted text-[11px]">{t("issuance", { premium: money(f.premiumCents), disbursed: money(f.disbursedCents) })}</p>
              ) : null}
              <table className="text-[11px]">
                <thead>
                  <tr className="text-muted text-left">
                    <th>{t("colDue")}</th>
                    <th>{t("colPrincipal")}</th>
                    <th>{t("colInterest")}</th>
                    <th>{t("colPaid")}</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {(f ?? pub)!.schedule.map((i) => (
                    <tr key={i.n} className="text-text-soft">
                      <td>{day(i.due)}</td>
                      <td>{money(i.principalCents)}</td>
                      <td>{money(i.interestCents)}</td>
                      <td>{money(i.paidCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {f ? (
                <>
                  <p className="text-muted text-[11px]">{t("holders", { holders: Object.entries(f.holders).map(([h, u]) => `${h}: ${u}`).join(", ") })}</p>
                  {Object.keys(f.defaultCases).length ? <p className="text-bad text-[11px]">{t("defaultCases", { cases: Object.values(f.defaultCases).map((c) => c.slice(0, 12)).join(", ") })}</p> : null}
                  {f.borrower === me && f.state === "active" ? (
                    <div className="flex gap-2">
                      <Input inputMode="decimal" value={repay} onChange={(e) => setRepay(e.target.value)} placeholder={t("repayAmount")} aria-label={t("repayAmount")} />
                      <Button size="sm" variant="secondary" disabled={pending || !centsOf(repay)} onClick={() => act(() => repayFacility(f.id, centsOf(repay) ?? 0), "repaid", () => setRepay(""))}>
                        {t("repay")}
                      </Button>
                    </div>
                  ) : null}
                  {me && (f.holders[me] ?? 0) > 0 && f.state === "active" ? (
                    <div className="bg-panel-2 flex flex-col gap-2 rounded-lg p-3">
                      <p className="text-text-strong text-[12px]">{t("sellTitle")}</p>
                      <Input value={offer.to} onChange={(e) => setOffer({ ...offer, to: e.target.value })} placeholder={t("buyer")} aria-label={t("buyer")} />
                      <div className="flex gap-2">
                        <Input inputMode="numeric" value={offer.units} onChange={(e) => setOffer({ ...offer, units: e.target.value.replace(/[^0-9]/g, "") })} placeholder={t("units")} aria-label={t("units")} />
                        <Input inputMode="decimal" value={offer.price} onChange={(e) => setOffer({ ...offer, price: e.target.value })} placeholder={t("price")} aria-label={t("price")} />
                      </div>
                      <Button
                        size="sm"
                        className="self-start"
                        disabled={pending || !offer.to.trim() || !Number(offer.units) || centsOf(offer.price || "0") === null}
                        onClick={() => act(() => offerTransfer(f.id, offer.to.trim(), Number(offer.units), centsOf(offer.price || "0") ?? 0), "offered", () => setOffer({ to: "", units: "", price: "" }))}
                      >
                        {t("offer")}
                      </Button>
                    </div>
                  ) : null}
                  {facility && "offers" in facility
                    ? facility.offers
                        .filter((o) => o.fromHolder === me)
                        .map((o) => (
                          <div key={o.id} className="flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="text-text-soft">{t("myOffer", { to: o.toHolder, units: o.units, price: money(o.priceCents) })}</span>
                            <Button size="sm" variant="ghost" disabled={pending} onClick={() => act(() => withdrawOffer(o.id), "withdrawn")}>
                              {t("withdraw")}
                            </Button>
                          </div>
                        ))
                    : null}
                </>
              ) : null}
            </div>
          ) : (
            <p className="text-text-soft text-[12px]">{t("loading")}</p>
          )}
        </DockSection>
      ) : null}

      {done ? <p role="status" className="text-muted text-[11px]">{t(`done.${done}`)}</p> : null}
      <Refusals refusals={refusals} />
    </div>
  );
}
