/**
 * W7/W8 CLAUSE 3 — THE JSX THAT CARRIES A POINTER GESTURE TO A SAVED FILE.
 *
 * A SOURCE SCAN, for the same reason `board3d-surface.test.ts` is one: the claim is about a React
 * tree with three.js under it and there is no DOM here. Everything that can be a value is one —
 * `ui/lib/pcb-drag.ts` holds the surface and the commit and `pcb-drag.test.ts` drives them against a
 * real KiCad board — so what is left in `Board3D.tsx` is wiring, and wiring is precisely what has
 * been measured broken twice in this file already (a diff computed and discarded, a refusal eaten by
 * a bare `catch {}`).
 *
 * Every assertion carries a POSITIVE CONTROL or a COUNT: a scan that finds nothing is
 * indistinguishable from a scan run against the wrong file.
 */

import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (name: string): string =>
  readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const board = read("./Board3D.tsx");
const panel = read("./PcbModePanel.tsx");
const occurrences = (source: string, needle: string): number => source.split(needle).length - 1;

/** The slice of a file between two literals — how a claim is confined to ONE function. */
function between(source: string, from: string, to: string): string {
  const start = source.indexOf(from);
  assert.notEqual(start, -1, `not found: ${from}`);
  const end = source.indexOf(to, start);
  assert.notEqual(end, -1, `not found after ${from}: ${to}`);
  return source.slice(start, end);
}

test("POSITIVE CONTROL — this is the file that mounts the scene, and it arms the drag on it", () => {
  assert.match(board, /<ThreeDScene/);
  assert.match(board, /import \{ pcbDragCommit, pcbDragSurface \} from "\.\.\/lib\/pcb-drag"/);
  assert.equal(occurrences(board, "planarDrag={planarDrag}"), 1);
});

test("THE SURFACE IS BUILT FROM THE HELD DOCUMENT, and only when this embed can write", () => {
  // `pcbMode.doc` — the document the MODE holds — and not `sceneDocument`, which carries this embed's
  // own view preferences (the layer eyes, the ghost toggle). The mates are the same in both; the
  // commit must be taken from the one the mode holds.
  assert.match(
    board,
    /pcbDragSurface\(canEdit && onSave \? pcbMode\.doc : null, projection\.components\)/,
  );
  // A read-only embed gets NO gesture rather than a gesture that saves nothing.
  assert.match(
    board,
    /dragSurface\.targets\.size > 0\n\s+\? \{ targetOf: dragSurface\.targetOf, onCommit: commitDrag \}\n\s+: undefined/,
  );
});

test("THE COMMIT GOES THROUGH THE ONE DOOR, and answers the viewport synchronously", () => {
  assert.match(board, /const result = pcbDragCommit\(\{/);
  assert.match(
    board,
    /doc: pcbMode\.doc,\n\s+graph: circuit,\n\s+component,\n\s+translation,\n\s+placementOf: placementOf\.part,/,
  );
  // The boolean the viewport needs: `saveBoard` returns whether the save STARTED, so the preview
  // can stand until the repaint. `await`ing first would answer a frame late.
  assert.match(board, /return saveBoard\(result\.graph, \(\) =>/);
  // A REFUSAL RETURNS FALSE and is shown. `return false` in the catch is what puts the previewed
  // bodies back; swallowing it would leave a component sitting where no document put it.
  //
  // ASSERTED OVER THE EXTRACTED CALLBACK, not over the file — and that is a repair, not a
  // preference. The first version of this matched the catch block's shape anywhere in `Board3D.tsx`,
  // and `commitMates`'s catch has the IDENTICAL shape including its own `return false`, so a
  // mutation flipping THIS one to `return true` SURVIVED all 14 tests (D2-B5). A regex that can be
  // satisfied by a different function is a green tick meaning "not examined".
  const commitDrag = between(
    board,
    "const commitDrag = useCallback(",
    "[pcbMode.doc, placementOf, saveBoard, t, circuit],",
  );
  assert.match(commitDrag, /setPlacementStatus\(\{\n\s+kind: "error",/);
  assert.equal(occurrences(commitDrag, "return true;"), 0, "a refusal must never report success");
  // Two: the `pcbMode.doc` guard and the catch. Both mean "the viewport must put the preview back".
  assert.equal(occurrences(commitDrag, "return false;"), 2);

  // ONE WRITE PATH for every gesture: the numeric fields and the autoplacer still go through
  // `commitMates`, and `commitMates` and the drag share `saveBoard`. Three gestures, one save.
  assert.equal(occurrences(board, "commitMates("), 2); // moveComponent + autoplaceOn
  assert.equal(occurrences(board, "saveBoard("), 2); // commitMates + commitDrag
  assert.equal(
    occurrences(board, "onSave(graph)"),
    1,
    "there must be exactly one call to onSave",
  );
});

test("THE COMPONENTS THE DRAG WILL NOT REACH ARE HANDED TO THE PANEL, by name", () => {
  assert.equal(occurrences(board, "draggable={dragSurface.targets.size}"), 1);
  assert.equal(occurrences(board, "undraggable={dragSurface.excluded}"), 1);
  // …and the panel renders each one's own sentence rather than a count.
  assert.match(panel, /undraggable\.map\(\(entry\) => \(/);
  assert.match(panel, /\{entry\.label\}: \{entry\.reason\}/);
  // MUST-FAIL CONTROL for this file: a pattern that is NOT in either source, proving the matcher is
  // not inert against any string at all.
  assert.doesNotMatch(board, /undraggable=\{\[\]\}/);
  assert.doesNotMatch(panel, /undraggable\.length/);
});

test("THE PANEL'S OWN COMMENT NO LONGER CLAIMS THE GESTURE IS MISSING", () => {
  // `PcbModePanel.tsx`'s docblock was the file that correctly named this gap — the brief quotes it.
  // Leaving that sentence standing after closing the gap would be a file telling the next reader the
  // work was not done, so it is now a QUOTATION with its correction attached. Both halves are
  // asserted, because deleting the sentence outright would lose why the panel exists at all.
  const source = readFileSync(
    fileURLToPath(new URL("./PcbModePanel.tsx", import.meta.url)),
    "utf8",
  );
  assert.match(source, /This comment used to say that a 3D drag/);
  assert.match(source, /That gap is closed: `ui\/lib\/pcb-drag\.ts`/);
  // And the OTHER thing it said, which was simply false, is corrected rather than deleted: this
  // embed's document IS in the editor store — `ThreeDScene` pushes it there on every render.
  assert.match(source, /"A store this\n \* embed's document is not in" is false/);
  // POSITIVE CONTROL: the docblock is still there and still explains the panel.
  assert.match(source, /W7's MODE, ON SCREEN/);
});
