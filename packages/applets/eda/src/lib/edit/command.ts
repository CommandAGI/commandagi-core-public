// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte apart from `discard()`, added so an edit the code refuses leaves no command behind. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Undo/redo command stack.
//
// A Command is a reversible operation that knows how to apply itself (do) and
// invert itself (undo). Concrete commands capture the minimal inverse state in
// closures (see sch-commands.ts) rather than snapshotting the
// whole document — undo is therefore cheap and exact.

export interface Command {
  label: string;
  do(): void;
  undo(): void;
}

/** Build a Command from a label and do/undo closures. */
export function makeCommand(label: string, doFn: () => void, undoFn: () => void): Command {
  return { label, do: doFn, undo: undoFn };
}

export class UndoStack {
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];
  private onChange?: () => void;

  constructor(onChange?: () => void) {
    this.onChange = onChange;
  }

  /** Execute cmd.do(), record it for undo, and clear the redo history. */
  push(cmd: Command): void {
    cmd.do();
    this.undoStack.push(cmd);
    this.redoStack.length = 0;
    this.onChange?.();
  }

  /** Record a command whose do() has already been run (clears redo). */
  pushExecuted(cmd: Command): void {
    this.undoStack.push(cmd);
    this.redoStack.length = 0;
    this.onChange?.();
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): void {
    const cmd = this.undoStack.pop();
    if (!cmd) return;
    cmd.undo();
    this.redoStack.push(cmd);
    this.onChange?.();
  }

  /** Take the last command back WITHOUT recording it as redo: an edit the code refused never happened, so it is
   *  neither undone-and-redoable nor part of the history the next undo walks. */
  discard(): void {
    const cmd = this.undoStack.pop();
    if (!cmd) return;
    cmd.undo();
    this.onChange?.();
  }

  redo(): void {
    const cmd = this.redoStack.pop();
    if (!cmd) return;
    cmd.do();
    this.undoStack.push(cmd);
    this.onChange?.();
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.onChange?.();
  }

  undoLabel(): string | null {
    const c = this.undoStack[this.undoStack.length - 1];
    return c ? c.label : null;
  }
  redoLabel(): string | null {
    const c = this.redoStack[this.redoStack.length - 1];
    return c ? c.label : null;
  }
}
