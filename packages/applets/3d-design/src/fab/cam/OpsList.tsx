"use client";
/**
 * THE PROGRAM — an ORDERED LIST of operations, and the single biggest difference between this
 * workspace and the slicing one next door.
 *
 * A slicing setup is one question with one answer: this mesh, this profile, one program. A milled part
 * is not that shape. It is faced flat, then roughed, then its pockets are cut, then its edges are
 * broken, and only then is its outline cut free — different tools, different depths, different feeds. So
 * the document is a list, this is the list, and the order is a fact about the part rather than a
 * presentation of it.
 *
 * ## Ordering is authored, and CHECKED — not imposed
 *
 * `sortToCuttingOrder` is offered as an action because two of its claims are structural (facing makes
 * the datum; the contour frees the part) and the rest is convention, and the person building the list
 * knows which pocket has to be open before which bore. What is NOT optional is being told when the order
 * is wrong: `orderProblems` runs on every change and its findings land on the ROW they are about, in the
 * reader's own language, because a warning in a banner at the top is a warning about a list rather than
 * about a step.
 *
 * ## One selection drives three columns
 *
 * Selecting a row selects the toolpath in the centre and the parameters on the right. That is the whole
 * navigation model of this workspace and it is why the rows are buttons rather than a table: a person
 * walks the program, and each step of the walk answers "what does this cut, and with what".
 *
 * ## Disabling is not deleting
 *
 * A disabled operation stays in the list and is not sent. Deleting a step to skip it once throws away
 * the numbers somebody tuned for it, which is the same loss as not having the document.
 */
import { Button, Chip, Dot, Icons, Select } from "@commandagi/ui";
import {
  CAM_OPS,
  orderProblemsFor,
  type CamDoc,
  type CamOpId,
  type CamOperation,
  type OrderProblem,
} from "@commandagi/fab/cam/doc";
import { useTranslations } from "./messages";

type T = ReturnType<typeof useTranslations>;

/** What generating produced for one operation, or why it did not. */
export type OpResult =
  | { status: "ok"; lines: number }
  | { status: "failed"; detail: string }
  | { status: "skipped" };

function orderProblemText(t: T, p: OrderProblem): string {
  switch (p.code) {
    case "after-part-is-free":
      return t("orderProblem.after-part-is-free");
    case "face-not-first":
      return t("orderProblem.face-not-first");
    case "contour-without-tabs":
      return t("orderProblem.contour-without-tabs");
  }
}

export interface OpsListProps {
  doc: CamDoc;
  canEdit: boolean;
  selectedId: string | null;
  /** Everything wrong with the ORDER right now. Rendered on the rows it is about. */
  orderIssues: readonly OrderProblem[];
  /** What the last generate produced, per operation id. */
  results: Readonly<Record<string, OpResult>>;
  /** The kind chosen in the "add" control — held by the editor so it survives a re-render. */
  addKind: CamOpId;
  onChangeAddKind: (op: CamOpId) => void;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onRemove: (id: string) => void;
  onMove: (id: string, delta: number) => void;
  onToggle: (id: string, enabled: boolean) => void;
  onSortToCuttingOrder: () => void;
}

function Row({
  t,
  op,
  index,
  total,
  selected,
  canEdit,
  problems,
  result,
  onSelect,
  onRemove,
  onMove,
  onToggle,
}: {
  t: T;
  op: CamOperation;
  index: number;
  total: number;
  selected: boolean;
  canEdit: boolean;
  problems: readonly OrderProblem[];
  result: OpResult | undefined;
  onSelect: () => void;
  onRemove: () => void;
  onMove: (delta: number) => void;
  onToggle: (enabled: boolean) => void;
}) {
  const tone = problems.length ? "warn" : result?.status === "failed" ? "bad" : "neutral";
  return (
    <li className={selected ? "bg-panel-2" : undefined}>
      <div className="flex items-stretch gap-1 px-2 py-1.5">
        <button
          type="button"
          onClick={onSelect}
          aria-current={selected ? "true" : undefined}
          className="hover:bg-panel-2 flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 text-left"
        >
          <span className="text-muted w-5 shrink-0 text-right text-[12px] tabular-nums">
            {index + 1}
          </span>
          <Dot tone={tone === "neutral" ? (op.enabled ? "good" : "neutral") : tone} />
          <span className="min-w-0 flex-1">
            <span
              className={`block truncate text-[14px] ${op.enabled ? "text-text" : "text-muted line-through"}`}
            >
              {t(`opName.${op.op}`)}
            </span>
            <span className="text-muted block truncate text-[12px]">
              {t(`profileName.${op.profile}`)}
              {result?.status === "ok" ? ` · ${t("lines", { lines: result.lines })}` : ""}
            </span>
          </span>
        </button>
        {canEdit && (
          <span className="flex shrink-0 items-center">
            <button
              type="button"
              onClick={() => onMove(-1)}
              disabled={index === 0}
              aria-label={t("moveUp")}
              title={t("moveUp")}
              className="text-muted hover:text-text grid h-11 w-9 place-items-center disabled:opacity-30"
            >
              <Icons.ArrowUp className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => onMove(1)}
              disabled={index === total - 1}
              aria-label={t("moveDown")}
              title={t("moveDown")}
              className="text-muted hover:text-text grid h-11 w-9 place-items-center disabled:opacity-30"
            >
              <Icons.ArrowUp className="h-4 w-4 rotate-180" />
            </button>
          </span>
        )}
      </div>

      {(problems.length > 0 || result?.status === "failed" || (selected && canEdit)) && (
        <div className="space-y-1.5 px-2 pb-2 pl-9">
          {problems.map((p, i) => (
            <p key={i} className="text-warn text-[12px] leading-4" role="status">
              {orderProblemText(t, p)}
            </p>
          ))}
          {result?.status === "failed" && (
            <p className="text-bad text-[12px] leading-4" role="alert">
              {/* The engine's own words. It is the authority on why a solid produced no toolpath. */}
              {t("opFailed", { detail: result.detail })}
            </p>
          )}
          {selected && canEdit && (
            <div className="flex flex-wrap gap-1.5">
              <Chip selected={op.enabled} onClick={() => onToggle(!op.enabled)} className="h-11">
                {op.enabled ? (
                  <Icons.Check className="h-4 w-4" />
                ) : (
                  <Icons.Minus className="h-4 w-4" />
                )}
                {op.enabled ? t("enabled") : t("disabled")}
              </Chip>
              <Button size="md" variant="ghost" onClick={onRemove}>
                <Icons.Trash className="h-4 w-4" />
                {t("remove")}
              </Button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export function OpsList({
  doc,
  canEdit,
  selectedId,
  orderIssues,
  results,
  addKind,
  onChangeAddKind,
  onSelect,
  onAdd,
  onRemove,
  onMove,
  onToggle,
  onSortToCuttingOrder,
}: OpsListProps) {
  const t = useTranslations("editors.cam.opsList");

  return (
    <section className="border-line border-b px-3 py-4 last:border-b-0">
      <h3 className="text-text text-[13px] font-semibold uppercase tracking-wide">{t("title")}</h3>
      <p className="text-muted mt-1 text-[11px] leading-4">{t("hint")}</p>

      {doc.operations.length === 0 ? (
        <p className="text-muted mt-3 text-[13px] leading-5">{t("empty")}</p>
      ) : (
        <ul className="border-line mt-3 divide-y divide-[var(--line)] rounded-md border">
          {doc.operations.map((op, i) => (
            <Row
              key={op.id}
              t={t}
              op={op}
              index={i}
              total={doc.operations.length}
              selected={op.id === selectedId}
              canEdit={canEdit}
              problems={orderProblemsFor(orderIssues, op.id)}
              result={results[op.id]}
              onSelect={() => onSelect(op.id)}
              onRemove={() => onRemove(op.id)}
              onMove={(d) => onMove(op.id, d)}
              onToggle={(e) => onToggle(op.id, e)}
            />
          ))}
        </ul>
      )}

      {canEdit && (
        <div className="mt-3 space-y-2">
          <div className="flex items-center gap-2">
            <Select
              className="h-11 min-w-0 flex-1"
              value={addKind}
              placeholder={t("addKind")}
              aria-label={t("addKind")}
              options={CAM_OPS.map((o) => ({ value: o.id, label: t(`opName.${o.id}`) }))}
              onChange={(v) => onChangeAddKind(v as CamOpId)}
            />
            <Button size="md" variant="secondary" onClick={onAdd} className="shrink-0">
              <Icons.Plus className="h-4 w-4" />
              {t("add")}
            </Button>
          </div>
          <Button
            size="md"
            variant="ghost"
            disabled={doc.operations.length < 2}
            onClick={onSortToCuttingOrder}
            className="w-full"
          >
            <Icons.List className="h-4 w-4" />
            {t("sort")}
          </Button>
          <p className="text-muted text-[11px] leading-4">{t("sortHint")}</p>
        </div>
      )}
    </section>
  );
}
