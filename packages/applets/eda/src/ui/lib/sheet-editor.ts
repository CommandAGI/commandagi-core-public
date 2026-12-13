/** Native sheet interaction over the canonical document. No independent drawing or net model. */
import type { OpGraph } from "@commandagi/document/graph";
import type { SchematicHost } from "@commandagi/app-draw/schematic";
import {
  applyPoint,
  hitTestFill,
  hitTestStroke,
  invert,
  type Vec2,
} from "@commandagi/2d-core/2d/geometry";
import { nodeBounds, walkScene, type Scene2D } from "@commandagi/2d-core/2d/scene";
import { makeCommand, UndoStack } from "../../lib/edit/command";
import { sheetHost, type SheetHostOptions } from "../../model/schematic/host";

/** Serialize the existing whole-container persistence port; a failed write must not poison retries. */
export function serialDocumentWriter() {
  let tail: Promise<void> = Promise.resolve();
  return (write: () => Promise<void>): Promise<void> => {
    const result = tail.then(write);
    tail = result.catch(() => {});
    return result;
  };
}

/** A loose import gets exactly one native file. Join before queuing, and keep the completed handoff
 * closed while React finishes unmounting the old tab. A failed create still permits explicit retry. */
export function createSaveAsHandoff() {
  let flight: Promise<void> | null = null;
  let completed = false;
  return {
    run(write: () => Promise<void>): Promise<void> {
      if (completed)
        return Promise.reject(new Error("This import was saved; continue in the new native tab."));
      if (flight) return flight;
      flight = Promise.resolve()
        .then(write)
        .then(
          () => {
            completed = true;
          },
          (error) => {
            flight = null;
            throw error;
          },
        );
      return flight;
    },
  };
}

export function createSheetEditor(opts: {
  graph(): OpGraph;
  canEdit(): boolean;
  publish(next: OpGraph): void;
  persist(next: OpGraph): Promise<void>;
  pendingSymbol: SheetHostOptions["pendingSymbol"];
  changed?(): void;
  /** Why an edit cannot be taken (a schematic in code refuses what it cannot write back), or null. */
  admit?(next: OpGraph): string | null;
}) {
  let saved = opts.graph();
  let expected = saved;
  const history = new UndoStack();
  const writable = opts.canEdit;
  // Another pane can edit the same graph. Never undo over a graph snapshot this controller did not
  // produce: whole-document snapshots would silently discard that pane's work.
  const sync = () => {
    const current = opts.graph();
    if (current !== expected) {
      history.clear();
      expected = current;
    }
  };
  const apply = (next: OpGraph) => {
    expected = next;
    opts.publish(next);
    opts.changed?.();
  };
  const commit = (next: OpGraph) => {
    if (!writable()) throw new Error("This sheet is closed or read-only.");
    sync();
    const refusal = opts.admit?.(next);
    if (refusal) throw new Error(refusal);
    const before = opts.graph();
    history.push(makeCommand("sheet", () => apply(next), () => apply(before)));
    opts.changed?.();
  };
  const producer = sheetHost({
    graph: opts.graph,
    pendingSymbol: opts.pendingSymbol,
    commit,
  });
  const guard =
    <A extends unknown[]>(method: (...args: A) => ReturnType<SchematicHost["remove"]>) =>
    (...args: A): ReturnType<SchematicHost["remove"]> => {
      if (!writable())
        return {
          kind: "refused" as const,
          code: "sheet-read-only",
          detail: "This sheet is closed or read-only.",
        };
      sync();
      try {
        return method(...args);
      } catch (error) {
        // An edit `admit` refused: the gesture says why, where it was made.
        return { kind: "refused" as const, code: "edit-refused", detail: error instanceof Error ? error.message : String(error) };
      }
    };
  const host: SchematicHost = {
    connect: guard(producer.connect),
    placeVertex: guard(producer.placeVertex),
    placeSymbol: guard(producer.placeSymbol),
    nameNet: guard(producer.nameNet),
    remove: guard(producer.remove),
  };
  return {
    host,
    edit(update: (graph: OpGraph) => OpGraph) {
      if (!writable()) throw new Error("This sheet is closed or read-only.");
      sync();
      commit(update(opts.graph()));
    },
    /**
     * Take `next` as the sheet as it is now without an edit of its own. `saved`: the file holds it. History stays for
     * the file's run of an edit this editor wrote back; `clear` drops it for another author's change (an undo here
     * would otherwise take that change back too).
     */
    adopt(next: OpGraph, { saved: isSaved = false, clear = false }: { saved?: boolean; clear?: boolean } = {}) {
      expected = next;
      if (isSaved) saved = next;
      if (clear) history.clear();
      opts.changed?.();
    },
    state() {
      sync();
      return {
        dirty: opts.graph() !== saved,
        canUndo: writable() && history.canUndo(),
        canRedo: writable() && history.canRedo(),
      };
    },
    undo() {
      sync();
      if (!writable() || !history.canUndo()) return false;
      history.undo();
      opts.changed?.();
      return true;
    },
    redo() {
      sync();
      if (!writable() || !history.canRedo()) return false;
      history.redo();
      opts.changed?.();
      return true;
    },
    async save() {
      if (!writable()) throw new Error("This sheet is closed or read-only.");
      const snapshot = opts.graph();
      await opts.persist(snapshot);
      // Saved identity belongs to this ACK, not to whatever the user has edited in the meantime.
      saved = snapshot;
      if (writable()) opts.changed?.();
    },
  };
}

/** Visual selection only. Electrical endpoint resolution remains exclusively in sheetHost/snapAt. */
export function sheetHit(scene: Scene2D, at: Vec2, slop = 0.6): string | null {
  for (const { node, worldTransform } of [...walkScene(scene.nodes)].reverse()) {
    if (!node.source?.node || node.kind === "group") continue;
    const inverse = invert(worldTransform);
    if (!inverse) continue;
    const local = applyPoint(inverse, at);
    if (node.kind === "path") {
      if (
        (node.fill && node.fill.kind !== "none" && hitTestFill(node.path, local)) ||
        (node.stroke &&
          node.stroke.paint.kind !== "none" &&
          hitTestStroke(node.path, local, node.stroke.width, slop))
      )
        return node.source.node;
    } else {
      const b = nodeBounds({ ...node, transform: undefined }).rect;
      if (
        b &&
        local.x >= b.x - slop &&
        local.x <= b.x + b.width + slop &&
        local.y >= b.y - slop &&
        local.y <= b.y + b.height + slop
      )
        return node.source.node;
    }
  }
  return null;
}
