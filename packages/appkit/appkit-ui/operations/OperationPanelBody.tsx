"use client";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useTranslations } from "../messages";
import { useTranslations as useFullKeys } from "../i18n";
import { SchemaForm } from "./SchemaForm";
import { initialParams, operationMessages, type Operation } from "./define";
import { formState, pickPlan, type FormPreview, type PickContext } from "./form";

/** What a panel's `aside` is given beside the params shown. */
export interface OperationPanelState {
  /**
   * The operation's `preview` of the params shown: `pending` while it is made, then its `value`, or why it `failed`.
   * Absent when the operation declares none, or while the values do not fit.
   */
  preview?: FormPreview;
  /** What the last Apply answered, in a panel that stays open (`keepOpen`). */
  result?: unknown;
  /** Set one field of the form (a token put in at the caret). */
  set(field: string, value: unknown): void;
}

/**
 * The body of an op panel (OpPanel's `render(close)`): the operation's form and Apply. The form's state is the
 * model's (./form.ts `formState`: the values, the check, Apply, the failure, the preview, a panel that stays open);
 * this component draws it. It opens with the schema's defaults, the operation's defaults for this document and what
 * is picked now; Apply runs the operation with the shown fields and closes (an operation with `keepOpen` stays, and
 * its `aside` is given the result). Apply is off while the values do not fit; a failed run says why and stays open.
 * `values` are what the place that opened it says (Distribute horizontally opens Distribute with its axis set; Header
 * & footer opens on what the file holds), over the rest. `revision` is the document the preview is of: when it
 * changes, the preview is made again. `applyLabel` names the button for what the operation does ("Send").
 * `pickInTurn`: the picked fields the selection did not fill are asked for in the editor's view one after another as
 * the panel opens (`FormState.askInTurn`): the tool first, then its inputs. `askAlso`: fields the place that opened it
 * asks for after those, picked or not required (a plane through three points asks for its three points).
 */
export function OperationPanelBody<C>({
  op,
  ctx,
  pick,
  values,
  onDone,
  aside,
  actions,
  revision,
  applyLabel,
  pickInTurn = false,
  askAlso,
  onCancel,
}: {
  op: Operation<any, C, any, any>;
  ctx: C;
  pick?: PickContext;
  values?: Readonly<Record<string, unknown>>;
  onDone?: () => void;
  /** What the panel shows above Apply for the values now (the preview of the result, the last result, a hint). */
  aside?: (params: Record<string, unknown>, state: OperationPanelState) => ReactNode;
  /** One-click commands that belong beside this operation (Remove, for what it added): drawn above Apply. */
  actions?: ReactNode;
  /** The document the preview is of: when it changes, the preview is made again. */
  revision?: unknown;
  applyLabel?: string;
  pickInTurn?: boolean;
  askAlso?: readonly string[];
  /** A Cancel button beside Apply, for an editor whose panels end with both (the panel's close button stays). */
  onCancel?: () => void;
}) {
  const k = useTranslations("editors.kit.operations");
  const t = useFullKeys("");
  const { root, prefix } = operationMessages(op);
  const [{ form, ask }] = useState(() => {
    const plan = pickPlan(op, pick);
    // A field the place that opened it set is not asked for.
    return { form: formState<C>(op, { ctx, initial: { ...initialParams(op, ctx, plan.values), ...values }, revision }), ask: [...plan.ask, ...(askAlso ?? []).filter((f) => !plan.ask.includes(f))].filter((f) => !(values && f in values)) };
  });
  useSyncExternalStore(form.subscribe, () => form.version, () => 0);
  // The model runs with what this render has: the document now, and who hears a run.
  useLayoutEffect(() => form.update({ ctx, revision, onApplied: () => void (op.keepOpen || onDone?.()) }));
  useEffect(() => {
    const stop = form.start();
    if (pickInTurn && ask.length) form.askInTurn(pick, ask);
    return stop;
    // The turn is asked once, as the panel opens, of what could be picked then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form]);

  const state: OperationPanelState = {
    ...(form.preview ? { preview: form.preview } : {}),
    ...(form.result !== undefined ? { result: form.result } : {}),
    set: form.set,
  };
  return (
    <div data-operation={op.id} title={t.raw(`${prefix}.description`)} className="flex flex-col gap-1">
      <SchemaForm schema={op.params} value={form.value} onChange={form.setValue} pick={pick} labels={{ root, prefix, fields: "params" }} issues={form.issues} arming={form.arming} />
      {aside?.(form.params, state)}
      {form.failure && (
        <p role="alert" className="text-bad text-[11px]">
          {k("failed", { message: form.failure })}
        </p>
      )}
      {actions && (
        <div className="flex flex-wrap items-center gap-1.5 pt-1" data-actions="">
          {actions}
        </div>
      )}
      <div className="flex justify-end gap-1.5 pt-1">
        {onCancel && (
          <button type="button" onClick={onCancel} data-cancel="">
            {k("cancel")}
          </button>
        )}
        <button type="button" className="primary" disabled={!form.ready} aria-busy={form.running || undefined} onClick={form.apply} data-apply="">
          {applyLabel ?? k("apply")}
        </button>
      </div>
    </div>
  );
}
