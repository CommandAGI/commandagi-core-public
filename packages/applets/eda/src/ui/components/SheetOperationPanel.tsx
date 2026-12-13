"use client";

import { useMemo, useRef, type ReactNode } from "react";
import { Activity, AudioWaveform, Cable, CircuitBoard, Cpu, Layers, Library, ScanLine, Workflow } from "lucide-react";
import { OpPanel, openOpPanel } from "@commandagi/appkit-ui";
import { useTranslations as useFullKeys } from "@commandagi/appkit-ui/i18n";
import { OperationPanelBody, useDeclaredCommands, type PickContext } from "@commandagi/appkit-ui/operations";
import { useCommands } from "@commandagi/appkit-ui/studio/creative";
import { sheetOperation, type SheetOperation, type SheetOperationContext } from "../../operations";

const ICONS: Record<string, typeof Workflow> = {
  analyze: Activity,
  excitation: AudioWaveform,
  pins: Cable,
  createBoard: CircuitBoard,
  assignFootprint: Cpu,
  libraryFootprint: Library,
  surfaceStack: Layers,
  surfaceCheck: ScanLine,
};

/** One schematic operation as a view offers it (operations.ts `SHEET_OPERATIONS`). */
export interface SheetOperationUse {
  id: string;
  pick?: PickContext;
  disabled?: boolean;
  /** What a run answered (an analysis, the violations of a check). */
  onResult?: (result: Record<string, unknown>) => void;
}

/**
 * A view's schematic operations: `button(id)` is an operation's button for the tool row, and `panels` goes once in
 * the view itself. The panel is the view's, so the command palette opens it also while the tool row has moved its
 * button into "More tools". Each panel is made from its operation's declaration.
 */
export function useSheetOperations(
  uses: readonly SheetOperationUse[],
  ctx: SheetOperationContext,
  canEdit: boolean,
  /** False while the view that offers them is not shown: no panel, no palette entry. */
  shown = true,
): { button(id: string): ReactNode; panels: ReactNode } {
  const tf = useFullKeys("");
  const told = useRef(uses);
  told.current = uses;
  const mark = useRef<HTMLSpanElement>(null);
  const ids = uses.map((u) => u.id).join(",");
  // Each operation, telling its view what a run answered. A failed run is the panel's to show.
  const operations = useMemo(
    () =>
      ids.split(",").filter(Boolean).map((id): SheetOperation => {
        const declared = sheetOperation(id);
        if (!declared) throw new Error(`no schematic operation ${id}`);
        return {
          ...declared,
          run: (params, c) => {
            const out = declared.run(params, c);
            void Promise.resolve(out).then((result) => told.current.find((u) => u.id === id)?.onResult?.(result), () => {});
            return out;
          },
        };
      }),
    [ids],
  );
  const off = (op: SheetOperation) => !!uses.find((u) => u.id === op.id)?.disabled || (!canEdit && !op.readOnly) || (op.when ? !op.when(ctx) : false);
  const panel = (op: SheetOperation, withButton: boolean) => {
    const Icon = ICONS[op.id] ?? Workflow;
    return (
      <OpPanel
        key={op.id}
        id={op.id}
        name={tf(op.label)}
        {...(withButton ? {} : { button: false as const })}
        label={
          <>
            <Icon size={16} />
            <span>{tf(op.label)}</span>
          </>
        }
        title={tf.raw(`${op.label.replace(/\.label$/, "")}.description`)}
        disabled={off(op)}
        render={(close) => <OperationPanelBody op={op} ctx={ctx} pick={uses.find((u) => u.id === op.id)?.pick} onDone={close} />}
      />
    );
  };
  const commands = useDeclaredCommands<SheetOperationContext>({
    operations: shown ? operations.filter((op) => !off(op)) : [],
    ctx,
    open: (op) => void openOpPanel(mark.current, op.id),
  });
  useCommands(
    commands.map((c) => ({ ...c, bind: false })),
    { scope: mark },
  );
  return {
    button: (id) => {
      const op = operations.find((o) => o.id === id);
      return op ? panel(op, true) : null;
    },
    panels: (
      <span ref={mark} hidden>
        {shown && operations.map((op) => panel(op, false))}
      </span>
    ),
  };
}
