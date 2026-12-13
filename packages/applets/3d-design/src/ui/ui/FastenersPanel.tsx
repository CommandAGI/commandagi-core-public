"use client";
import { useEffect, useMemo, useState } from "react";
import type { CheckReport, Finding } from "@commandagi/3d-core/design-checks";
import type { FastenerFit, FastenerStack } from "@commandagi/3d-core/check-elements";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { FieldRow } from "@commandagi/appkit-ui/studio/creative";
import { AddIcon, IconButton, Icons } from "@commandagi/ui";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import { buildCheckRequest } from "../store/hostBridge";
import { useTranslations } from "../../messages";
import { effectiveBodyMeta } from "../model/body-meta";
import type { PickHit } from "../store/document";
import { rimOfHit } from "./rimPick";
import {
  NUT_STANDARDS,
  SCREW_STANDARDS,
  WASHER_STANDARD,
  depthAlong,
  hasThread,
  nextStackId,
  stackFromPoint,
  stackFromRim,
  stackOf,
  suggestLength,
  threadsOf,
  type FastenerDraft,
  type ScrewStandard,
} from "../model/fastener-draft";

const fmt = (v: readonly number[] | undefined) => (v ? `(${v.map((n) => Number(n.toFixed(2))).join(", ")})` : "");
const FITS: FastenerFit[] = ["close", "normal", "loose"];

/** A finding of one stack: the fastener check's (its `data.stack`), or one that names the stack's pieces. */
const ofStack = (f: Finding, id: string) =>
  (f.data as { stack?: string } | undefined)?.stack === id || [f.body?.id, f.other?.id].some((b) => b === id || b?.startsWith(`${id}.`));

/** The document with a stack placed, and a fasteners check when the document declares checks but not that one. */
function withStack(doc: ThreeDDocument, stack: FastenerStack): ThreeDDocument {
  const checks = doc.checks?.length && !doc.checks.some((c) => c.kind === "fasteners") ? [...doc.checks, { id: "fasteners", kind: "fasteners" }] : doc.checks;
  return { ...doc, fasteners: [...(doc.fasteners ?? []), stack], ...(checks ? { checks } : {}) };
}

/**
 * FASTENER STACKS (docs/formats.md § design checks, `<fastener>`): the stacks the design places, and "Insert fastener":
 * a screw of the library put in a hole picked in the view (or at a point picked on a face, where no hole is yet),
 * clamping the part picked and screwed into the receiver picked (or held by a nut), with or without a washer. While the stack is drafted the fastener check runs on the
 * document as it would be with it, so the person sees whether the hole, the length and the thread engagement are
 * right before the stack is written. Insert writes one `<fastener>` into the code.
 */
export function FastenersPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.fastenersPanel");
  const doc = useStore((s) => s.doc);
  const rebuildResult = useStore((s) => s.rebuildResult);
  const commitDoc = useStore((s) => s.commitDoc);
  const armPick = useStore((s) => s.armPick);
  const armed = useStore((s) => s.armedPick);
  const [draft, setDraft] = useState<FastenerDraft | null>(null);
  const [picking, setPicking] = useState<"hole" | "point" | "clamped" | "receiver" | null>(null);
  const [live, setLive] = useState<{ key: string; findings?: Finding[]; error?: string; running?: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const stacks = doc.fasteners ?? [];
  const names = useMemo(() => effectiveBodyMeta(doc, rebuildResult), [doc, rebuildResult]);
  /** A body as a stack names it: its name when it has one, else its id. */
  const label = (bodyId: string) => names[bodyId]?.name ?? bodyId;
  const boxOf = (name: string) => {
    const body = rebuildResult?.bodies.find((b) => b.id === name || names[b.id]?.name === name);
    return body && rebuildResult ? rebuildResult.occ.getBoundingBox(body.shape) : null;
  };
  // A pick that ends (a click elsewhere, Escape) leaves nothing armed here.
  useEffect(() => {
    if (!armed) setPicking(null);
  }, [armed]);

  const clampDepth = draft?.at && draft.axis ? depthAlong(draft.at, draft.axis, draft.clamped.flatMap((c) => boxOf(c) ?? [])) : 0;
  const built = draft ? stackOf(draft) : null;
  const stack = built && "stack" in built ? built.stack : null;
  const key = stack ? JSON.stringify(stack) : "";

  // The fastener check on the document with the draft in it, 0.4 s after the draft stops changing.
  useEffect(() => {
    if (!stack) return;
    const host = useStore.hostBridge.get();
    if (!host?.op) {
      setLive({ key, error: t("noService") });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setLive({ key, running: true });
      buildCheckRequest(host, withStack(doc, stack))
        .then((request) => host.op!("check", request, controller.signal) as Promise<CheckReport>)
        .then(
          (report) => !controller.signal.aborted && setLive({ key, findings: report.findings.filter((f) => ofStack(f, stack.id)) }),
          (e) => !controller.signal.aborted && setLive({ key, error: e instanceof Error ? e.message : String(e) }),
        );
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, doc]);

  const start = () => {
    const thread = threadsOf("iso-4762").includes("M4") ? "M4" : threadsOf("iso-4762")[0]!;
    setDraft({ id: nextStackId(stacks.map((s) => s.id)), standard: "iso-4762", thread, clamped: [], washer: false, fit: "normal" });
    setLive(null);
    setProblem(null);
  };
  const update = (patch: Partial<FastenerDraft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  /** Arm a pick in the view; `read` makes the draft's change of what was clicked, or says why it is not usable. */
  const pick = (what: "hole" | "point" | "clamped" | "receiver", kind: "edge" | "face", read: (hit: PickHit) => Partial<FastenerDraft> | string) => {
    setProblem(null);
    setPicking(what);
    armPick({
      kind,
      take: (hit) => {
        const out = read(hit);
        if (typeof out === "string") {
          setProblem(out);
          return false;
        }
        setDraft((d) => (d ? { ...d, ...out } : d));
        return true;
      },
      end: () => setPicking(null),
    });
  };
  const bodyOfHit = (hit: PickHit): string => ("edge" in hit ? hit.edge.bodyId : "face" in hit ? hit.face.bodyId : "body" in hit ? hit.body : "");
  const pickHole = () =>
    pick("hole", "edge", (hit) => {
      const r = useStore.getState().rebuildResult;
      if (!r) return t("pickRim");
      const curve = rimOfHit(r, hit);
      if (curve === "several") return t("pickOneRim");
      const body = curve ? r.bodies.find((b) => b.id === curve.bodyId) : undefined;
      if (!curve || !body) return t("pickRim");
      const { at, axis } = stackFromRim(curve, r.occ.getBoundingBox(body.shape), useStore.viewport.get()?.getViewVectors().toViewer.map((c) => -c));
      return { at, axis, clamped: [label(body.id)] };
    });
  // A free point: where on a face the person clicks, the shank into the face (no hole there yet).
  const pickPoint = () =>
    pick("point", "face", (hit) => {
      if (!("face" in hit) || !hit.point || !hit.normal) return t("pickFace");
      const { at, axis } = stackFromPoint(hit.point, hit.normal);
      return { at, axis, clamped: [label(hit.face.bodyId)] };
    });
  const pickClamped = () =>
    pick("clamped", "face", (hit) => {
      const name = label(bodyOfHit(hit));
      return draft?.clamped.includes(name) ? t("alreadyClamped", { name }) : { clamped: [...(draft?.clamped ?? []), name] };
    });
  const pickReceiver = () =>
    pick("receiver", "face", (hit) => {
      const name = label(bodyOfHit(hit));
      return draft?.clamped.includes(name) ? t("receiverIsClamped", { name }) : { receiver: name, nut: undefined, grip: undefined };
    });

  const insert = () => {
    if (!stack) return;
    commitDoc(withStack(doc, stack), "insert a fastener");
    setDraft(null);
    setLive(null);
  };
  const suggested = draft && draft.at ? suggestLength(draft.nut ? { ...draft, grip: draft.grip ?? clampDepth } : draft, clampDepth) : undefined;
  const result = live && live.key === key ? live : null;

  return (
    <Section
      id="fasteners"
      title={t("title")}
      bodyClassName="section-body threed-eng"
      actions={
        !draft ? (
          <button type="button" aria-label={t("insert")} title={t("insert")} onClick={start} disabled={!rebuildResult?.bodies.length}>
            <AddIcon glyph={Icons.Fastener} />
          </button>
        ) : null
      }
    >
      {stacks.length === 0 && !draft && <div className="hintline">{t("none")}</div>}
      <ul className="checks-list" data-fasteners="">
        {stacks.map((s) => (
          <li key={s.id} data-fastener={s.id}>
            <strong>{s.id}</strong> {s.part} × {s.length}
            {s.washer ? ` + ${s.washer}` : ""}
            {s.nut ? ` + ${s.nut}` : ""} — {t("clamps", { clamped: s.clamped.join(", "), into: s.receiver ?? s.nut ?? "" })}
            <IconButton size="xs" aria-label={t("remove")} title={t("remove")} onClick={() => commitDoc({ ...doc, fasteners: stacks.filter((x) => x.id !== s.id) }, "remove a fastener")}>
              <Icons.Trash className="h-4 w-4" />
            </IconButton>
          </li>
        ))}
      </ul>
      {draft && (
        <form
          className="fastener-draft"
          data-fastener-draft={draft.id}
          onSubmit={(e) => {
            e.preventDefault();
            insert();
          }}
        >
          <FieldRow label={t("screw")}>
            <select
              aria-label={t("screw")}
              value={draft.standard}
              onChange={(e) => {
                const standard = e.target.value as ScrewStandard;
                const threads = threadsOf(standard);
                update({ standard, thread: threads.includes(draft.thread) ? draft.thread : threads[0]!, ...(standard === "iso-10642" ? { washer: false } : {}) });
              }}
            >
              {SCREW_STANDARDS.map((s) => (
                <option key={s.id} value={s.id}>
                  {t(`standards.${s.id}`)}
                </option>
              ))}
            </select>
          </FieldRow>
          <FieldRow label={t("thread")}>
            <select aria-label={t("thread")} value={draft.thread} onChange={(e) => update({ thread: e.target.value })}>
              {threadsOf(draft.standard).map((th) => (
                <option key={th} value={th}>
                  {th}
                </option>
              ))}
            </select>
          </FieldRow>
          <FieldRow label={t("hole")}>
            <button type="button" className="btn sm" aria-pressed={picking === "hole"} onClick={pickHole}>
              {picking === "hole" ? t("picking") : draft.at ? t("repick") : t("pickHole")}
            </button>
            <button type="button" className="btn sm" aria-pressed={picking === "point"} onClick={pickPoint}>
              {picking === "point" ? t("picking") : t("pickPoint")}
            </button>
          </FieldRow>
          {draft.at && <div className="hintline" data-stack-at="">{t("at", { at: fmt(draft.at), axis: fmt(draft.axis) })}</div>}
          <FieldRow label={t("clamped")}>
            <span data-clamped="">{draft.clamped.join(", ") || "—"}</span>
            <button type="button" className="btn sm" disabled={!draft.at} aria-pressed={picking === "clamped"} onClick={pickClamped}>
              {picking === "clamped" ? t("picking") : t("pickClamped")}
            </button>
          </FieldRow>
          <FieldRow label={t("receiver")}>
            <span data-receiver="">{draft.nut ? t("nutInstead") : (draft.receiver ?? "—")}</span>
            <button type="button" className="btn sm" disabled={!draft.at} aria-pressed={picking === "receiver"} onClick={pickReceiver}>
              {picking === "receiver" ? t("picking") : t("pickReceiver")}
            </button>
          </FieldRow>
          <FieldRow label={t("nut")}>
            <select
              aria-label={t("nut")}
              value={draft.nut ?? ""}
              onChange={(e) => {
                const nut = (e.target.value || undefined) as FastenerDraft["nut"];
                update(nut ? { nut, receiver: undefined, grip: clampDepth || undefined } : { nut: undefined, grip: undefined });
              }}
            >
              <option value="">{t("noNut")}</option>
              {NUT_STANDARDS.filter((n) => hasThread(n, draft.thread)).map((n) => (
                <option key={n} value={n}>
                  {t(`standards.${n}`)}
                </option>
              ))}
            </select>
          </FieldRow>
          <FieldRow label={t("washer")}>
            <input
              type="checkbox"
              aria-label={t("washer")}
              checked={draft.washer}
              disabled={draft.standard === "iso-10642" || !hasThread(WASHER_STANDARD, draft.thread)}
              onChange={(e) => update({ washer: e.target.checked })}
            />
          </FieldRow>
          <FieldRow label={t("fit")}>
            <select aria-label={t("fit")} value={draft.fit} onChange={(e) => update({ fit: e.target.value as FastenerFit })}>
              {FITS.map((f) => (
                <option key={f} value={f}>
                  {t(`fits.${f}`)}
                </option>
              ))}
            </select>
          </FieldRow>
          <FieldRow label={t("length")}>
            <input
              type="number"
              aria-label={t("length")}
              min={1}
              step={1}
              value={draft.length ?? ""}
              onChange={(e) => update({ length: e.target.value === "" ? undefined : Number(e.target.value) })}
            />
            {suggested !== undefined && suggested !== draft.length && (
              <button type="button" className="btn sm" onClick={() => update({ length: suggested })}>
                {t("useSuggested", { length: suggested })}
              </button>
            )}
          </FieldRow>
          {draft.at && <div className="hintline">{t("clampDepth", { depth: Number(clampDepth.toFixed(2)) })}</div>}
          {problem && (
            <div className="hintline" role="alert">
              {problem}
            </div>
          )}
          <div className="fastener-live" role="status" data-fastener-check={result?.running ? "running" : result?.error ? "not-run" : result?.findings ? (result.findings.some((f) => f.severity === "error") ? "failed" : "passed") : "waiting"}>
            {built && "needs" in built && <div className="hintline">{t(`needs.${built.needs}`)}</div>}
            {result?.running && <div className="hintline">{t("checking")}</div>}
            {result?.error && <div className="hintline">{t("notRun", { reason: result.error })}</div>}
            {result?.findings &&
              (result.findings.length === 0 ? (
                <div className="hintline">{t("passes", { id: draft.id })}</div>
              ) : (
                <ul className="checks-findings">
                  {result.findings.map((f, i) => (
                    <li key={i} className={`checks-finding is-${f.severity}`}>
                      [{f.rule}] {f.message}
                    </li>
                  ))}
                </ul>
              ))}
          </div>
          <button type="submit" className="btn sm" disabled={!stack}>
            {t("insertConfirm")}
          </button>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              useStore.getState().cancelArmedPick();
              setDraft(null);
            }}
          >
            {t("cancel")}
          </button>
        </form>
      )}
    </Section>
  );
}
