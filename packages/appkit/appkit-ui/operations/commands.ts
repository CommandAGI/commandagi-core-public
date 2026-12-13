"use client";
import { useMemo } from "react";
import { useTranslations as useFullKeys } from "../i18n";
import type { StudioCommand } from "../studio/creative/useCommands";
import { operationCommand, toolCommand, type Operation, type Tool } from "./define";

/**
 * The palette entries of an editor's operations and tools, for its `useCommands` list: the one way an app's commands
 * reach Ctrl+K, their shortcuts and the shell's command palette (useCommands → the pane → the palette). An operation's
 * entry opens its panel; a tool's entry makes it active.
 */
export function useDeclaredCommands<C>({
  operations = [],
  tools = [],
  ctx,
  open,
  activate,
}: {
  operations?: readonly Operation<any, C, any>[];
  tools?: readonly Tool<any>[];
  ctx: C;
  open: (op: Operation<any, C, any>) => void;
  activate?: (tool: Tool<any>) => void;
}): StudioCommand[] {
  const t = useFullKeys("");
  return useMemo(
    () => [
      ...operations.flatMap((op) => operationCommand(op, { t, ctx, open }) ?? []),
      ...(activate ? tools.map((tool) => toolCommand(tool, { t, activate })) : []),
    ],
    [operations, tools, ctx, open, activate, t],
  );
}
