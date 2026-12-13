import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { makeCommand, UndoStack } from "../../lib/edit/command";

/** The history belongs to this assembly draft, so changing editor modes does not lose it. */
export function createAssemblyHistory(initial: ThreeDDocument) {
  let current = initial;
  const stack = new UndoStack();
  return {
    current: () => current,
    canUndo: () => stack.canUndo(),
    canRedo: () => stack.canRedo(),
    change(next: ThreeDDocument) {
      if (next === current) return;
      const before = current;
      stack.push(
        makeCommand(
          "assembly",
          () => {
            current = next;
          },
          () => {
            current = before;
          },
        ),
      );
    },
    replace(next: ThreeDDocument) {
      current = next;
      stack.clear();
    },
    undo() {
      stack.undo();
      return current;
    },
    redo() {
      stack.redo();
      return current;
    },
  };
}
export type AssemblyHistory = ReturnType<typeof createAssemblyHistory>;
