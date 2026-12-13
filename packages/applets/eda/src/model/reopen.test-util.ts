// A CIRCUIT SAVED AND OPENED AGAIN, for tests that assert what the load step makes of the graph.
//
// A circuit is two code files (`<stem>.sch.tsx`, `<stem>.pcb.tsx`): saving splits it (`splitCircuit`) and
// opening joins the halves back (`joinCircuit`), which normalizes the board artwork and is where a
// circuit the files cannot say is refused. Tests use this instead of a file codec, so they exercise the
// same split/join the editor does.
import { joinCircuit, splitCircuit } from "./files";
import type { EdaDocument } from "./package";

/** The circuit as the editor reads it after the files it wrote are opened again. */
export function reopenEda(graph: EdaDocument): EdaDocument {
  const { schematic, board } = splitCircuit(graph);
  return joinCircuit(schematic, board);
}
