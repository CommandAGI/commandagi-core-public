"use client";

/**
 * The right dock's two domain panes plus the bottom Compare pane — the whole RHS of every experiment
 * studio besides the Agent tab (docs/product/EXPERIMENT_STUDIOS.md).
 *
 *  - **Trial** — everything about the SELECTED trial, as a DATASHEET: a ruled table with column heads,
 *    grouped by the section each readout declares, then the trial's definition, then whatever extras the
 *    studio adds. Human Body's Monitor, Probes and Timeline; Chemistry's Properties; Geo's Scenario
 *    results and Activity all land here, because all six were "facts about the selected trial" rendered
 *    as separate tabs.
 *  - **Entity** — what the user picked INSIDE a view. Geo's Inspect is the canonical case; an atom and an
 *    organ are the same question. The tab is always present and says "nothing selected" when nothing is,
 *    so the tab strip never reflows under the cursor.
 *  - **Compare** — the bottom region, because comparison is about ALL trials and fits neither of the
 *    above. A right-dock tab would be too narrow for a cohort table and a modal would hide the grid you
 *    are comparing against.
 *
 * ## Three rules this file exists to keep
 *
 * **NOTHING IS TRUNCATED.** No ellipsis, no character budget, no `whitespace-nowrap` on anything a studio
 * authored. A probe called "Enteral fluid awaiting absorption" wraps onto two lines and a 140-character
 * caveat gets a row of its own ({@link StudioFact.note}) — set in the body face across the full width,
 * because a sentence in a right-aligned tabular mono column is unreadable at any width. The mono column
 * is for numbers.
 *
 * **STRUCTURE THE STUDIO ALREADY DECLARED IS USED.** Every physiology probe names the system it belongs
 * to and the band it is normally read against; the old flat grid of 25 identical boxes threw both away.
 * A readout with no group sorts first, in emission order, so a studio that groups nothing is unchanged.
 *
 * **A VALUE IS NEVER MARKED UNUSUAL AGAINST A REFERENCE THE READER CANNOT SEE.** The right column is a
 * chosen comparison ({@link StudioReference}) — a declared band, a Δ against another trial, a z against
 * the cohort, a percentile within a mounted dataset — and whichever it is, the pane names it in a footer
 * strap directly under the numbers it produced. A reference with nothing to say produces no column at
 * all rather than an empty one.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createTranslator, useTranslations } from "../messages";
import { cn, Icons } from "@commandagi/ui";
import {
  compareMatrix,
  DEFAULT_STUDIO_REFERENCE,
  referenceCells,
  type StudioDocument,
  type StudioEntity,
  type StudioFact,
  type StudioReadout,
  type StudioRecord,
  type StudioReference,
  type StudioTrial,
} from "@commandagi/primitives";
import { usePanelActions } from "../regions/panels";
import { InspectorSubhead } from "./creative/Inspector";
import type { PanelAction, PanelChoice } from "../regions/panelActions";
import type { StudioDefinition } from "./types";

/**
 * A dataset mounted into this experiment whose columns can serve as a reference distribution.
 *
 * `samples` is keyed by READOUT ID, not by the CSV's own column names: matching them is the studio's
 * job, because only the studio knows that its `heart-rate` readout is the file's "HR_bpm". A column it
 * cannot match simply is not offered, which is the honest failure — a percentile against the wrong
 * column is worse than no percentile.
 */
export interface StudioDataset {
  path: string;
  label: string;
  samples: Record<string, number[]>;
}

export function TrialDetails({
  trial,
  doc,
  definition,
  reference = DEFAULT_STUDIO_REFERENCE,
  onReference,
  datasets,
}: {
  trial: StudioTrial | null;
  doc: StudioDocument;
  definition: StudioDefinition;
  /** Which comparison the right column is showing. Defaults to each readout's own declared band. */
  reference?: StudioReference;
  /** Change it. Omitted makes the picker read-only — the column still resolves, it just cannot move. */
  onReference?: (next: StudioReference) => void;
  /** Datasets mounted in this experiment that can stand as a reference. */
  datasets?: StudioDataset[];
}) {
  const t = useTranslations("editors.kit.studio.panes");

  /**
   * WHERE ON ITS OWN TIMELINE this trial is being read — null meaning "the live end".
   *
   * Local to the pane, not written to the document, because scrubbing is a READING act. Two people with
   * the same experiment open can be looking at different instants of the same run without either of them
   * editing anything, and a scrub that dirtied the file would make reading it a save.
   */
  const [at, setAt] = useState<number | null>(null);
  // A moment on one trial's timeline means nothing on another's; changing trial returns you to live.
  useEffect(() => setAt(null), [trial?.id]);

  // How far this trial's recording runs (the shell's recording, held in memory for the session); a studio
  // that declares no clock has no recording and gets no rail.
  const record = trial ? (definition.record?.(trial, doc) ?? null) : null;
  // Scrubbed past the end of a record that has since grown, or a record that vanished on a reset: read
  // live rather than pinning to an instant that is no longer in it.
  const scrubbed = record && at !== null && at >= record.t0 && at < record.t1 ? at : null;

  const readouts = trial ? definition.readouts(trial, doc, scrubbed ?? undefined) : [];

  /**
   * Every trial's readouts, HIDDEN ONES INCLUDED.
   *
   * Hiding a trial is a grid-density choice. A Δ or a σ computed over only the visible ones would change
   * answer when someone tidied the grid, which is the one thing a comparison must never do — the same
   * rule Compare already keeps.
   */
  const cohort = useMemo(
    () =>
      doc.trials.map((tr) => ({
        trialId: tr.id,
        // At the SAME instant as the trial being read. A Δ between two different moments of two
        // different runs is a number with no meaning, and it would look exactly like a real one.
        readouts: definition.readouts(tr, doc, scrubbed ?? undefined),
      })),
    [doc, definition, scrubbed],
  );

  const dataset =
    reference.kind === "dataset" ? datasets?.find((d) => d.path === reference.path) : undefined;

  // The reference resolves against THIS trial's readouts. An empty map means the studio declared nothing
  // this reference can use — physics has no normal band for a peak temperature — so the column is
  // dropped rather than drawn full of dashes.
  const cells = trial
    ? referenceCells(reference, readouts, { cohort, samples: dataset?.samples })
    : new Map();
  const showReference = cells.size > 0;
  const columns = showReference ? 3 : 2;

  const copy = referenceWording(reference, doc, dataset);

  // The picker is published from inside the panel body, which is how every panel contributes to the row
  // its region already draws (`../regions/panelActions`). It is a plain choice with a column layout —
  // `describeAction` reads it as "vs: Normal", so an agent can see what these numbers are measured
  // against without knowing anything about menus.
  const picker = useMemo<PanelChoice | null>(() => {
    if (!onReference) return null;
    return referencePicker(reference, doc, datasets ?? []);
  }, [reference, doc, datasets, onReference, t]);

  usePanelActions(
    picker ? [{ ...picker, onChange: (v: string) => onReference?.(parseReferenceValue(v)) }] : [],
    [picker, onReference],
  );

  if (!trial) {
    return (
      <PaneScroll>
        <Stated title={t("noTrialSelectedTitle")}>
          {t("noTrialSelected", { noun: definition.trialNoun.singular })}
        </Stated>
      </PaneScroll>
    );
  }

  const facts = definition.definitionFacts(trial, doc) as StudioFact[];
  const meta = definition.captionMeta(trial, doc);

  return (
    <PaneScroll>
      <header className="border-line flex flex-col gap-0.5 border-b px-[var(--rdock-inset,14px)] py-2.5">
        <div className="flex items-center gap-2">
          <span
            className="h-[7px] w-[7px] shrink-0 rounded-full"
            style={{ background: trial.color }}
            aria-hidden
          />
          <h2 className="text-text-strong min-w-0 text-[13px] font-semibold">{trial.name}</h2>
        </div>
        {meta && <p className="text-muted pl-[15px] text-[11px] leading-4">{meta}</p>}
      </header>

      {record && <TimeRail record={record} at={scrubbed} onScrub={setAt} />}

      <table className="w-full table-fixed border-collapse">
        <colgroup>
          <col style={{ width: showReference ? "50%" : "58%" }} />
          <col style={{ width: showReference ? "29%" : "42%" }} />
          {showReference && <col style={{ width: "21%" }} />}
        </colgroup>
        <thead>
          <tr>
            <ColumnHead>{t("readoutHeader")}</ColumnHead>
            <ColumnHead align="right">{t("valueHeader")}</ColumnHead>
            {showReference && <ColumnHead align="right">{copy.header}</ColumnHead>}
          </tr>
        </thead>
        <tbody>
          {groupReadouts(readouts).map((group) => (
            <GroupRows key={group.name ?? "__ungrouped"} name={group.name} span={columns}>
              {group.readouts.map((r) => (
                <ReadoutRow key={r.id} readout={r} cell={cells.get(r.id)} span={columns} />
              ))}
            </GroupRows>
          ))}

          {facts.length > 0 && (
            <GroupRows name={t("definitionLabel")} span={columns}>
              {facts.map((f) =>
                f.note ? (
                  <NoteRows key={f.label} fact={f} span={columns} />
                ) : (
                  <tr key={f.label}>
                    <LabelCell>{f.label}</LabelCell>
                    <ValueCell span={columns - 1}>{f.value}</ValueCell>
                  </tr>
                ),
              )}
            </GroupRows>
          )}
        </tbody>
      </table>

      {showReference && <Strap label={copy.strapLabel}>{copy.strap}</Strap>}

      {/* A studio's own footer (its notes and actions) sits on the dock's inset like every other row. */}
      {definition.renderTrialExtras && (
        <div className="flex flex-col gap-1.5 px-[var(--rdock-inset,14px)] py-2.5">
          {definition.renderTrialExtras(trial, doc, (readoutId, count) =>
            definition.series ? definition.series(trial, readoutId, count) : [],
          )}
        </div>
      )}
    </PaneScroll>
  );
}

/**
 * **The time rail** — a trial's own recorded timeline, and a handle for reading it at any instant.
 *
 * It is deliberately not a media transport: the speed pill in the toolbar already owns play and pause
 * for the whole grid, and duplicating that here would give one experiment two clocks. This moves the
 * READING HEAD only. Dragging it back does not pause anything; the run keeps going and the rail keeps
 * growing under a handle that stays where it was put.
 *
 * The bar under it states which instant is being read, and says LIVE when it is the latest one, because
 * the failure this whole control invites is looking at a two-minute-old number and believing it is now.
 */
function TimeRail({
  record,
  at,
  onScrub,
}: {
  record: StudioRecord;
  /** The instant being read, or null for the live end. */
  at: number | null;
  onScrub: (next: number | null) => void;
}) {
  const t = useTranslations("editors.kit.studio.panes");
  const span = record.t1 - record.t0;
  const value = at ?? record.t1;
  const live = at === null;

  return (
    <div className="border-line flex flex-col gap-1 border-b px-[var(--rdock-inset,14px)] py-2">
      <div className="flex items-center gap-2">
        <span className="text-muted shrink-0 font-mono text-[9.5px] tabular-nums">
          {formatClock(record.t0)}
        </span>
        <input
          type="range"
          min={record.t0}
          max={record.t1}
          // CONTINUOUS handle, SNAPPED reading. This used to derive a step from the sample count —
          // `span / (count - 1)` — which is only the interval between samples if they are evenly
          // spaced, and they are not: a trial records when its clock MOVES, so a run that was paused,
          // slowed, or stepped by hand has a denser stretch and a sparser one. Quantising the handle to
          // an average interval put it between real samples in both stretches. The handle is free; the
          // value read is the nearest recorded frame, which is where the guarantee actually belongs.
          step="any"
          value={value}
          aria-label={t("time.scrub")}
          onChange={(e) => {
            const next = Number(e.target.value);
            onScrub(next >= record.t1 ? null : next);
          }}
          className="accent-accent h-1 min-w-0 flex-1 cursor-pointer"
          disabled={span <= 0}
        />
        <span className="text-muted shrink-0 font-mono text-[9.5px] tabular-nums">
          {formatClock(record.t1)}
        </span>
      </div>
      <div className="flex items-baseline gap-2">
        <span
          className={cn(
            "shrink-0 text-[10.5px] font-medium",
            live ? "text-muted" : "text-warn",
          )}
        >
          {live ? t("time.live") : t("time.scrubbed")}
        </span>
        <span className="text-text-soft font-mono text-[10.5px] tabular-nums">
          {formatClock(value)}
        </span>
        {!live && (
          <button
            type="button"
            onClick={() => onScrub(null)}
            className="text-muted hover:text-text-strong ml-auto shrink-0 text-[10px] underline underline-offset-2"
          >
            {t("time.toLive")}
          </button>
        )}
        {live && (
          <span className="text-muted ml-auto shrink-0 text-[10px]">
            {record.truncated
              ? t("time.samplesTruncated", { count: record.count })
              : t("time.samples", { count: record.count })}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * Seconds as a clock. Not locale-formatted on purpose: this is a SIMULATED elapsed time, not a moment in
 * anyone's day, and the studios already write their own clocks this way.
 */
function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds)) return "—";
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = whole % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(rest).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

// ─── The reference picker ─────────────────────────────────────────────────────
//
// One encoding, used in three places: the menu's option values, what the choice reports as its current
// value, and what comes back from a pick. Kept as a string because that is what a `PanelChoice` is —
// a closed set of named values — and a string an agent can read beats an opaque object it cannot.

/** `band` | `cohort` | `none` | `trial:<id>` | `dataset:<path>` */
function referenceValue(reference: StudioReference): string {
  switch (reference.kind) {
    case "trial":
      return `trial:${reference.trialId}`;
    case "dataset":
      return `dataset:${reference.path}`;
    default:
      return reference.kind;
  }
}

function parseReferenceValue(value: string): StudioReference {
  if (value.startsWith("trial:")) return { kind: "trial", trialId: value.slice("trial:".length) };
  if (value.startsWith("dataset:"))
    return { kind: "dataset", path: value.slice("dataset:".length) };
  return value === "band" || value === "cohort" ? { kind: value } : { kind: "none" };
}

/** How many trials stay inline before the rest move into a submenu. See {@link PanelChoiceColumn}. */
const INLINE_TRIALS = 8;

/**
 * The picker as a describable control: the flat option set is the truth, the columns are how it reads.
 *
 * The left column is this experiment's trials; the right is every comparison that is not a trial — the
 * declared band, the cohort's own spread, a mounted dataset, none. They are different KINDS of thing,
 * and one stacked list would present the eighth trial and "no dataset mounted" as peers.
 */
function referencePicker(
  reference: StudioReference,
  doc: StudioDocument,
  datasets: StudioDataset[],
): PanelChoice {
  // Its OWN translator rather than one threaded in from the caller. `createTranslator` is the non-hook
  // binder and reads the locale lazily, so it is identical at runtime — but a `t` passed as a parameter
  // is invisible to `check-catalog-freshness`, which ties a `t("…")` call to the namespace bound in the
  // same scope. Twelve live keys were reported as orphans because of it, and the guard's own advice for
  // an orphan is to DELETE it. See notes/ — this trap has now cost two people an investigation.
  const t = createTranslator("editors.kit.studio.panes");
  const trialOptions = doc.trials.map((tr) => ({
    value: `trial:${tr.id}`,
    label: tr.name,
    ...(tr.visible ? {} : { hint: t("hiddenBadge") }),
  }));
  const distribution = [
    { value: "band", label: t("reference.optBand"), hint: t("reference.hintBand") },
    { value: "cohort", label: t("reference.optCohort"), hint: t("reference.hintCohort") },
    { value: "none", label: t("reference.optNone") },
  ];
  const measured = datasets.length
    ? datasets.map((d) => ({ value: `dataset:${d.path}`, label: d.label }))
    : // Not an "Upload dataset…" row that opens nothing: an affordance that cannot act is worse than a
      // stated absence, and the Data tab is where a dataset actually arrives.
      [{ value: "dataset:", label: t("reference.noDataset"), disabled: true }];

  return {
    kind: "choice",
    id: "studio-reference",
    label: t("reference.label"),
    hint: t("reference.hint"),
    value: referenceValue(reference),
    options: [...trialOptions, ...distribution, ...measured],
    onChange: () => {},
    columns: [
      {
        heading: t("reference.colTrials"),
        options: trialOptions.map((o) => o.value),
        inlineLimit: INLINE_TRIALS,
        moreLabel: t("reference.moreTrials"),
      },
      {
        heading: t("reference.colDistribution"),
        options: [...distribution.map((o) => o.value), ...measured.map((o) => o.value)],
      },
    ],
  };
}

/** The column head and the strap under it — the pane's language over core's arithmetic. */
function referenceWording(
  reference: StudioReference,
  doc: StudioDocument,
  dataset: StudioDataset | undefined,
): { header: string; strapLabel: string; strap: string } {
  // Same reason as {@link referencePicker} — see the comment there.
  const t = createTranslator("editors.kit.studio.panes");
  switch (reference.kind) {
    case "trial": {
      const name = doc.trials.find((tr) => tr.id === reference.trialId)?.name ?? reference.trialId;
      return {
        header: t("reference.headTrial", { name }),
        strapLabel: t("reference.strapLabelTrial"),
        strap: t("reference.strapTrial", { name }),
      };
    }
    case "cohort":
      return {
        header: t("reference.headCohort"),
        strapLabel: t("reference.strapLabelCohort"),
        strap: t("reference.strapCohort", { count: doc.trials.length }),
      };
    case "dataset": {
      const label = dataset?.label ?? reference.path;
      // HOW MANY measurements, stated with the number they produced. A percentile against eleven rows
      // and one against eleven thousand are different claims, and the column renders them identically.
      const n = dataset ? Math.max(...Object.values(dataset.samples).map((v) => v.length), 0) : 0;
      return {
        header: t("reference.headDataset", { label }),
        strapLabel: t("reference.strapLabelDataset"),
        strap: t("reference.strapDataset", { label, count: n }),
      };
    }
    case "none":
      return { header: "", strapLabel: "", strap: "" };
    case "band":
    default:
      return {
        header: t("reference.headBand"),
        strapLabel: t("reference.strapLabelBand"),
        strap: t("reference.strapBand"),
      };
  }
}

/**
 * Readouts in their declared sections, in first-appearance order.
 *
 * Ungrouped readouts come FIRST and keep the studio's own order — a studio that groups nothing (physics
 * emits five flat scalars) renders exactly as it did, with no band above it announcing a structure it
 * does not have.
 */
function groupReadouts(
  readouts: StudioReadout[],
): Array<{ name?: string; readouts: StudioReadout[] }> {
  const ungrouped: StudioReadout[] = [];
  const order: string[] = [];
  const byGroup = new Map<string, StudioReadout[]>();
  for (const r of readouts) {
    if (!r.group) {
      ungrouped.push(r);
      continue;
    }
    if (!byGroup.has(r.group)) {
      byGroup.set(r.group, []);
      order.push(r.group);
    }
    byGroup.get(r.group)!.push(r);
  }
  return [
    ...(ungrouped.length ? [{ readouts: ungrouped }] : []),
    ...order.map((name) => ({ name, readouts: byGroup.get(name)! })),
  ];
}

function GroupRows({ name, span, children }: { name?: string; span: number; children: ReactNode }) {
  return (
    <>
      {name && (
        <tr>
          <td colSpan={span} className="px-[var(--rdock-inset,14px)] pt-1.5">
            <InspectorSubhead>{name}</InspectorSubhead>
          </td>
        </tr>
      )}
      {children}
    </>
  );
}

function ReadoutRow({
  readout,
  cell,
  span,
}: {
  readout: StudioReadout;
  cell?: { text: string; out?: boolean };
  span: number;
}) {
  return (
    <tr>
      <LabelCell>{readout.label}</LabelCell>
      <ValueCell tone={readout.tone} out={cell?.out}>
        {readout.value}
        {readout.unit && (
          <span className="text-muted ml-1 text-[9.5px] font-normal">{readout.unit}</span>
        )}
      </ValueCell>
      {span === 3 && (
        <td className="border-line-soft text-muted border-b px-[var(--rdock-inset,14px)] py-[3px] text-right font-mono text-[10px] tabular-nums leading-4">
          {cell?.text ?? ""}
        </td>
      )}
    </tr>
  );
}

/**
 * A fact whose value is a SENTENCE. It takes its own label row and then the pane's full width in the body
 * face — the one shape that keeps a caveat readable, which is the only reason a caveat is written.
 */
function NoteRows({ fact, span }: { fact: StudioFact; span: number }) {
  return (
    <>
      <tr>
        <td colSpan={span} className="text-muted px-[var(--rdock-inset,14px)] pt-[3px] text-[11.5px] leading-4">
          {fact.label}
        </td>
      </tr>
      <tr>
        <td
          colSpan={span}
          className="border-line-soft text-muted border-b px-[var(--rdock-inset,14px)] pb-[7px] pt-[3px] text-[10.5px] leading-[15px]"
        >
          {fact.value}
        </td>
      </tr>
    </>
  );
}

function ColumnHead({
  children,
  align = "left",
}: {
  children: ReactNode;
  align?: "left" | "right";
}) {
  return (
    <th
      className={cn(
        // The kit's subhead (InspectorSubhead): a group's name inside a section, small and muted, never shouted.
        "border-line text-muted border-b px-[var(--rdock-inset,14px)] py-1 text-[10.5px] font-medium",
        align === "right" ? "text-right" : "text-left",
      )}
    >
      {children}
    </th>
  );
}

function LabelCell({ children }: { children: ReactNode }) {
  return (
    <td className="border-line-soft text-text-soft border-b px-[var(--rdock-inset,14px)] py-[3px] text-[11.5px] leading-4">
      {children}
    </td>
  );
}

function ValueCell({
  children,
  tone,
  out,
  span = 1,
}: {
  children: ReactNode;
  tone?: StudioReadout["tone"];
  /** The reference says this value is outside what it calls ordinary. */
  out?: boolean;
  span?: number;
}) {
  return (
    <td
      colSpan={span}
      className={cn(
        "border-line-soft border-b px-[var(--rdock-inset,14px)] py-[3px] text-right font-mono text-[11.5px] font-medium tabular-nums leading-4",
        tone === "good"
          ? "text-good"
          : tone === "warn"
            ? "text-warn"
            : tone === "bad"
              ? "text-bad"
              : out
                ? "text-warn"
                : "text-text-strong",
      )}
    >
      {children}
    </td>
  );
}

export function EntityDetails({
  entity,
  doc,
  /**
   * Why this studio has nothing to pick, when that is the truth rather than "you have not clicked yet".
   * Physics draws a continuum slice and Biology a kernel field: promising "click an atom, an organ, a
   * country" in a studio where no click can ever resolve is the pane lying about its own capability.
   */
  unpickable,
}: {
  entity: StudioEntity | null;
  doc: StudioDocument;
  unpickable?: string;
}) {
  const t = useTranslations("editors.kit.studio.panes");
  const trial = entity ? doc.trials.find((tr) => tr.id === entity.trialId) : null;

  if (!entity) {
    return (
      <PaneScroll>
        {unpickable ? (
          <Stated title={t("nothingToPickTitle")}>{unpickable}</Stated>
        ) : (
          <Stated title={t("nothingSelectedTitle")}>{t("nothingSelected")}</Stated>
        )}
      </PaneScroll>
    );
  }

  return (
    <PaneScroll>
      <header className="border-line flex flex-col gap-0.5 border-b px-[var(--rdock-inset,14px)] py-2.5">
        {entity.kind && (
          <InspectorSubhead>{entity.kind}</InspectorSubhead>
        )}
        <h2 className="text-text-strong text-[16px] font-semibold leading-5">{entity.label}</h2>
        {trial && (
          <p className="text-muted text-[11px] leading-4">
            {t.rich("inTrial", {
              trialName: trial.name,
              styled: (chunks) => <span className="text-text-soft font-medium">{chunks}</span>,
            })}
          </p>
        )}
      </header>

      {entity.picks && entity.picks.length > 1 && (
        <table className="w-full table-fixed border-collapse">
          <colgroup>
            <col style={{ width: "44%" }} />
            <col style={{ width: "56%" }} />
          </colgroup>
          <thead>
            <tr>
              <ColumnHead>{t("factHeader")}</ColumnHead>
              <ColumnHead align="right">{t("valueHeader")}</ColumnHead>
            </tr>
          </thead>
          <tbody>
            {entity.picks.map((pick) => (
              <GroupRows key={pick.id} name={pick.label} span={2}>
                {pick.facts.map((f) => (
                  <tr key={`${pick.id}:${f.label}`}>
                    <LabelCell>{f.label}</LabelCell>
                    <td
                      className={cn(
                        "border-line-soft text-text-strong border-b px-[var(--rdock-inset,14px)] py-[3px] text-right text-[11.5px] leading-4",
                        f.mono !== false && "font-mono font-medium tabular-nums",
                      )}
                    >
                      {f.value}
                    </td>
                  </tr>
                ))}
              </GroupRows>
            ))}
            {/* What is true of the WHOLE selection goes last, under its own band — a fact that belongs
                to all of them stated once rather than repeated into every section. */}
            {entity.facts.length > 0 && (
              <GroupRows name={t("allPicked", { count: entity.picks.length })} span={2}>
                {entity.facts.map((f) => (
                  <tr key={f.label}>
                    <LabelCell>{f.label}</LabelCell>
                    <td
                      className={cn(
                        "border-line-soft text-text-strong border-b px-[var(--rdock-inset,14px)] py-[3px] text-right text-[11.5px] leading-4",
                        f.mono !== false && "font-mono font-medium tabular-nums",
                      )}
                    >
                      {f.value}
                    </td>
                  </tr>
                ))}
              </GroupRows>
            )}
          </tbody>
        </table>
      )}

      {!(entity.picks && entity.picks.length > 1) && entity.facts.length > 0 && (
        <table className="w-full table-fixed border-collapse">
          <colgroup>
            <col style={{ width: "44%" }} />
            <col style={{ width: "56%" }} />
          </colgroup>
          <thead>
            <tr>
              <ColumnHead>{t("factHeader")}</ColumnHead>
              <ColumnHead align="right">{t("valueHeader")}</ColumnHead>
            </tr>
          </thead>
          <tbody>
            {entity.facts.map((f) => (
              <tr key={f.label}>
                <LabelCell>{f.label}</LabelCell>
                <td
                  className={cn(
                    "border-line-soft text-text-strong border-b px-[var(--rdock-inset,14px)] py-[3px] text-right text-[11.5px] leading-4",
                    f.mono !== false && "font-mono font-medium tabular-nums",
                  )}
                >
                  {f.value}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {entity.provenance && <Strap label={t("sourceLabel")}>{entity.provenance}</Strap>}
    </PaneScroll>
  );
}

/**
 * The cross-trial comparison table — one row per readout, one column per trial, INCLUDING hidden ones.
 * Hiding a trial is a grid-density choice; excluding it from the comparison would silently change the
 * answer, which is the one thing a comparison must never do.
 *
 * A trial that does not emit a readout renders an em dash, not a zero: missing and zero are different
 * facts and a cohort table that conflates them is worse than no table.
 */
export function ComparePane({
  doc,
  definition,
  selectedId,
  onSelect,
}: {
  doc: StudioDocument;
  definition: StudioDefinition;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations("editors.kit.studio.panes");
  const matrix = compareMatrix(doc.trials, (trial) => definition.readouts(trial, doc));

  if (!matrix.columns.length || !matrix.rows.length) {
    return (
      <div className="grid h-full place-items-center px-4 text-center">
        <p className="text-muted max-w-sm text-[12px] leading-5">
          {t("compareShowsEvery", { noun: definition.trialNoun.singular })}
        </p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto">
      <table className="w-full min-w-[28rem] border-collapse text-[12px]">
        <thead className="bg-glass-raise sticky top-0 z-10 backdrop-blur">
          <tr>
            <th className="border-line text-muted border-b px-3 py-1.5 text-left text-[10.5px] font-medium">
              {t("readoutHeader")}
            </th>
            {matrix.columns.map((col) => (
              <th key={col.id} className="border-line border-b px-3 py-1.5 text-right">
                <button
                  type="button"
                  onClick={() => onSelect(col.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 text-[11px] font-semibold",
                    col.id === selectedId
                      ? "text-text-strong"
                      : "text-muted hover:text-text-strong",
                  )}
                >
                  <span
                    className="h-[6px] w-[6px] rounded-full"
                    style={{ background: col.color }}
                    aria-hidden
                  />
                  <span>{col.name}</span>
                  {!col.visible && (
                    <span className="text-muted text-[9px] font-normal uppercase tracking-wide">
                      {t("hiddenBadge")}
                    </span>
                  )}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.rows.map((row) => (
            <tr key={row.id}>
              <th
                scope="row"
                className="border-line-soft text-muted border-b px-3 py-1 text-left font-normal"
              >
                {row.label}
                {row.unit && <span className="ml-1 text-[10px]">{row.unit}</span>}
              </th>
              {row.cells.map((cell, i) => (
                <td
                  key={matrix.columns[i]!.id}
                  className={cn(
                    "border-line-soft border-b px-3 py-1 text-right font-mono text-[11px] tabular-nums",
                    cell?.tone === "good"
                      ? "text-good"
                      : cell?.tone === "warn"
                        ? "text-warn"
                        : cell?.tone === "bad"
                          ? "text-bad"
                          : "text-text-strong",
                  )}
                >
                  {cell ? cell.value : <span className="text-muted">—</span>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PaneScroll({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>;
}

/**
 * An empty state that STATES ITS CASE first and explains second. A pane whose whole content is one grey
 * sentence reads as a pane that failed to load; a stated condition reads as an answer.
 */
function Stated({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 px-[var(--rdock-inset,14px)] py-3">
      <InspectorSubhead>{title}</InspectorSubhead>
      <p className="text-muted text-[11.5px] leading-[17px]">{children}</p>
    </div>
  );
}

/** A labelled sentence under a table — a provenance, or what the reference column was measured against. */
function Strap({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-line flex gap-2.5 border-t px-[var(--rdock-inset,14px)] py-2">
      <span className="text-muted w-[58px] shrink-0 text-[10.5px] font-medium leading-[15px]">
        {label}
      </span>
      <span className="text-muted flex-1 text-[10.5px] leading-[15px]">{children}</span>
    </div>
  );
}

/** A studio's own extras often want the same small readout list; export it so they do not re-style one. */
export function ReadoutRows({ readouts }: { readouts: StudioReadout[] }) {
  return (
    <>
      {readouts.map((r) => (
        <div
          key={r.id}
          className="border-line-soft flex items-baseline justify-between gap-2 border-b py-1 text-[12px] last:border-b-0"
        >
          <span className="text-muted">{r.label}</span>
          <span className="text-text-strong min-w-0 text-right font-mono text-[11px] tabular-nums">
            {r.value}
            {r.unit && <span className="text-muted ml-1">{r.unit}</span>}
          </span>
        </div>
      ))}
    </>
  );
}
