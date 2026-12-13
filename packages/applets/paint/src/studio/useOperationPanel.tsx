"use client";

/**
 * The op panel of a painting's or a photo's operations (docs/operations-and-tools.md): one panel at a time, opened from
 * the editor's menu, its Layers dock or Ctrl+K, drawn from the operation's declaration (OperationPanelBody in OpPanel).
 * An operation without a form (Curves, Invert) runs at once with its declared defaults.
 */

import { useCallback, useState, type ReactNode } from "react";
import { OpPanel } from "@commandagi/appkit-ui";
import { OperationPanelBody, initialParams, useDeclaredCommands, type PickContext } from "@commandagi/appkit-ui/operations";
import { useTranslations } from "@commandagi/appkit-ui/i18n";
import type { StudioCommand } from "@commandagi/appkit-ui/studio/creative";
import type { ImageOperation, ImageOperationContext } from "../operations";

export function useOperationPanel({
  operations,
  ctx,
  pick,
  shortcuts,
}: {
  operations: readonly ImageOperation[];
  ctx: ImageOperationContext;
  pick?: PickContext;
  /** The editor's key for an operation, by its id: the key of its one command. */
  shortcuts?: Readonly<Record<string, string>>;
}): {
  open: (id: string) => void;
  /** An operation's name, for a menu entry. */
  label: (id: string) => string;
  commands: StudioCommand[];
  panel: ReactNode;
} {
  const t = useTranslations("");
  const [op, setOp] = useState<ImageOperation | null>(null);
  const openOp = useCallback(
    (o: ImageOperation) => {
      if (o.form !== false) return setOp(o);
      try {
        o.run(initialParams(o, ctx), ctx);
      } catch {
        /* the operation says why in the editor (a toast) */
      }
    },
    [ctx],
  );
  const open = (id: string) => {
    const o = operations.find((x) => x.id === id);
    if (o) openOp(o);
  };
  const declared = useDeclaredCommands({ operations, ctx, open: openOp });
  // An operation without a form is a one-click command: nothing to set before it runs.
  const commands = [
    ...declared.map((c) => {
      const key = shortcuts?.[c.id.replace(/^operation\./, "")];
      return key ? { ...c, shortcut: key } : c;
    }),
    ...operations.filter((o) => o.form === false).map((o): StudioCommand => ({ id: `operation.${o.id}`, label: t(o.label), ...(o.group ? { group: t(o.group) } : {}), run: () => openOp(o) })),
  ];
  const panel = (
    <OpPanel
      {...(op ? { id: op.id } : {})}
      open={!!op}
      button={false}
      onOpenChange={(o) => !o && setOp(null)}
      label={op ? t(op.label) : ""}
      render={(close) => op && <OperationPanelBody key={op.id} op={op} ctx={ctx} {...(pick ? { pick } : {})} onDone={close} />}
    />
  );
  const label = (id: string) => {
    const o = operations.find((x) => x.id === id);
    return o ? t(o.label) : id;
  };
  return { open, label, commands, panel };
}
