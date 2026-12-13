import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { deserializeDocument, serializeDocument } from "@commandagi/3d-core/io";
import { admitSceneSolution } from "@commandagi/3d-core/scene-constraints";
type Solve = NonNullable<EditorSurfaceProps["solveThreeDScene"]>;
/** One current request and one commit. Cancellation also invalidates hosts that ignore AbortSignal. */
export function createSceneSolveTask() {
  let generation = 0,
    controller: AbortController | null = null;
  const cancel = () => {
    generation++;
    controller?.abort();
    controller = null;
  };
  return {
    cancel,
    async run(
      source: ThreeDDocument,
      solve: Solve,
      current: () => ThreeDDocument,
      commit: (doc: ThreeDDocument) => void,
    ) {
      cancel();
      const mine = generation,
        abort = new AbortController();
      controller = abort;
      try {
        const result = await solve(serializeDocument(source), abort.signal);
        if (generation !== mine || abort.signal.aborted || current() !== source) return null;
        if (result.sceneStatus === "satisfied") {
          const doc = deserializeDocument(result.docText);
          commit(admitSceneSolution(source, doc));
        }
        return result;
      } catch (error) {
        if (generation !== mine || abort.signal.aborted || current() !== source) return null;
        throw error;
      } finally {
        if (generation === mine) controller = null;
      }
    },
  };
}
