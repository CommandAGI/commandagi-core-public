/**
 * THE WIRING OF THE 3D-VIEWPORT DRAG — a source scan, and the reasons it is one.
 *
 * `Viewport.tsx` is 6.5k lines that mount a `WebGLRenderer`; nothing in this repo can run it. So the
 * rule this arc already wrote for `Board3D.tsx` applies unchanged: everything that can be a VALUE is
 * one — `model/planar-drag-gesture.ts` holds the geometry and `planar-drag-gesture.test.ts` calls it,
 * `model/pad-projection.ts` holds the commit and `planar-drag-commit.test.ts` calls it, and
 * `app-eda/ui/lib/pcb-drag.ts` holds the surface. What is LEFT here is the pointer wiring, and a scan
 * is the only instrument that reaches it.
 *
 * A scan that finds nothing is indistinguishable from a scan run against the wrong file, so every
 * assertion below carries a POSITIVE CONTROL or a COUNT, and the load-bearing one — that the drag's
 * per-frame path evaluates NOTHING — is asserted over the extracted body of the method rather than
 * over the file, because "the file mentions no rebuild" is a claim about 6.5k lines that is false.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const viewport = stripComments(read("./Viewport.tsx"));
const scene = stripComments(read("../ThreeDScene.tsx"));
const store = stripComments(read("../store/document.ts"));
const occurrences = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

/** The body of a class method, from its signature to the first line that closes at method indent. */
function methodBody(source: string, signature: string): string {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `no method matching ${signature}`);
  const end = source.indexOf("\n  }\n", start);
  assert.notEqual(end, -1, `unterminated ${signature}`);
  return source.slice(start + signature.length, end);
}

test("POSITIVE CONTROL — this is the viewport, and it declares the drag contract", () => {
  assert.match(viewport, /new THREE\.WebGLRenderer\(/, "not the file that mounts the viewport");
  assert.match(viewport, /export interface PlanarDragSurface \{/);
  assert.match(viewport, /export interface PlanarDragTarget \{/);
  assert.match(viewport, /planarDrag\?: PlanarDragSurface;/);
  // The surface is read through a getter on every gesture, so a host that rebuilds it (EDA rebuilds
  // it on every keystroke) does not have to re-create the ctx — which would drop the camera.
  assert.match(viewport, /ctx\.setPlanarDragSurface\(\(\) => planarDragRef\.current \?\? null\)/);
});

test("THE GESTURE IS BOUND TO ALL FOUR POINTER PATHS, and the drag beats orbit to the pointer", () => {
  // pointerdown: it is TRIED FIRST — before the emitter handle and before the LMB becomes an orbit.
  const down = viewport.indexOf('el.addEventListener("pointerdown"');
  const move = viewport.indexOf('el.addEventListener("pointermove"');
  assert.ok(down > 0 && move > down);
  const downHandler = viewport.slice(down, move);
  assert.equal(occurrences(downHandler, "this.beginPlanarDrag(e.clientX, e.clientY)"), 1);
  assert.ok(
    downHandler.indexOf("beginPlanarDrag") < downHandler.indexOf("beginSourceDrag"),
    "the component drag must be offered the pointer before the emitter handle",
  );

  // NOT GATED ON readOnly. A read-only viewport is one that does not write the STORE; the host that
  // supplied the surface is the one that persists the result. This is the whole reason EDA's embed
  // can have a gesture at all, so it is asserted as an ABSENCE with the positive control beside it.
  assert.equal(occurrences(viewport, "!this.readOnly && this.beginPlanarDrag"), 0);
  assert.equal(occurrences(viewport, "!this.readOnly && this.beginSourceDrag"), 1);

  // pointermove owns the pointer while a drag is live — it returns rather than falling through to
  // orbit, which would spin the camera and drag the part at the same time.
  assert.match(
    viewport,
    /if \(this\.planarDrag\) \{\n\s+this\.planarDragMove\(e\.clientX, e\.clientY\);\n\s+return;/,
  );

  // pointerup COMMITS, and it is the only place that does.
  assert.equal(occurrences(viewport, "this.endPlanarDrag(true)"), 1);
  // A cancelled pointer and Escape ABANDON — two call sites, and no others.
  assert.equal(occurrences(viewport, "this.endPlanarDrag(false)"), 2);
  assert.match(viewport, /el\.addEventListener\("pointercancel"/);
  assert.match(viewport, /if \(e\.key === "Escape" && this\.planarDrag\)/);
});

test("INTERACTION PREVIEWS — the per-frame path evaluates NOTHING", () => {
  const body = methodBody(
    viewport,
    "private planarDragMove(clientX: number, clientY: number): void {",
  );
  // POSITIVE CONTROL: it is the method that moves the preview.
  assert.match(body, /body\.object\.position\.set\(/);
  assert.match(body, /rayPlanePoint\(/);
  for (const forbidden of [
    "useStore",
    "commitDoc",
    "rebuild",
    "scheduleRebuild",
    "setState",
    "onCommit",
    "applyPlanarMates",
    "setPlanarMateParams",
  ])
    assert.equal(
      occurrences(body, forbidden),
      0,
      `the drag's per-frame path must not ${forbidden}`,
    );

  // THE AXIS MAPPING IS PINNED, NOT JUST "A position.set CALL EXISTS". A verifier found that the
  // earlier version of this test would not notice translation[0]/[1] swapped onto the wrong screen
  // axis — a horizontal drag would visibly move the preview vertically — because it only checked for
  // the substring `body.object.position.set(`. The whole call, argument order included, is pinned.
  assert.match(
    body,
    /body\.object\.position\.set\(\s*body\.base\.x \+ drag\.translation\[0\],\s*body\.base\.y \+ drag\.translation\[1\],\s*body\.base\.z \+ drag\.translation\[2\],\s*\)/,
    "translation[0]/[1]/[2] must map to x/y/z in that order — a transposed axis moves the preview the wrong way on screen",
  );

  // …and `beginPlanarDrag` is equally document-free: it reads the scene graph and the surface, and
  // that is all. A drag that had to consult a document to start is the same defect one frame earlier.
  const begin = methodBody(
    viewport,
    "private beginPlanarDrag(clientX: number, clientY: number): boolean {",
  );
  assert.match(begin, /surface\.targetOf\(bodyId\)/);
  for (const forbidden of ["useStore", "commitDoc", "rebuild(", "scheduleRebuild"])
    assert.equal(occurrences(begin, forbidden), 0, `beginPlanarDrag must not ${forbidden}`);

  // THE PLANE IS THE TARGET'S OWN, NOT A CAMERA-FACING ONE. This is the load-bearing decision the
  // commit message for this gesture centers its whole design rationale on — the mate discards the
  // normal component of whatever pose it is handed, so a camera-facing plane's discarded residual is
  // >1mm while the component's own is 0 to 1e-12 (see `planar-drag-gesture.ts`'s module comment). A
  // verifier found nothing anywhere constrained `planeOrigin`/`planeNormal` to come from `target`
  // rather than from `this.activeCamera` — the two assignments are pinned verbatim, and the camera is
  // asserted ABSENT from `beginPlanarDrag` entirely (the emitter drag beside it, `beginSourceDrag`,
  // is the positive control that a camera-facing plane in this file looks like `getWorldDirection`).
  assert.match(
    begin,
    /const planeOrigin: \[number, number, number\] = \[\.\.\.target\.planeOrigin\];/,
    "the drag plane's origin must come from the target, verbatim",
  );
  assert.match(
    begin,
    /const planeNormal: \[number, number, number\] = \[\.\.\.target\.planeNormal\];/,
    "the drag plane's normal must come from the target, verbatim — not the camera",
  );
  for (const forbidden of ["getWorldDirection", "activeCamera.", "this.camera"])
    assert.equal(
      occurrences(begin, forbidden),
      0,
      `beginPlanarDrag's plane must not be derived from ${forbidden} — see the module comment in planar-drag-gesture.ts on why a camera-facing plane is wrong for a mated component`,
    );
  // POSITIVE CONTROL: `getWorldDirection` legitimately exists in this file for the OTHER (camera-
  // facing) drag, so the absence above is a fact about this method, not about the file.
  assert.ok(occurrences(viewport, "getWorldDirection") >= 1, "positive control missing from file");

  // THE GRAB POINT IS THE PLANE INTERSECTION, NOT THE RAW RAYCAST SURFACE HIT. `hit.point` is where
  // the ray met whatever mesh was under the cursor — which need not lie on the component's drag
  // plane at all (a through-hole footprint's visible mesh sits off the mate plane by the courtyard
  // offset). Using it in place of `rayPlanePoint(...)` abandons the plane-intersection geometry the
  // whole gesture is built around and reintroduces exactly the residual `planeOrigin`/`planeNormal`
  // exist to zero out.
  assert.match(
    begin,
    /const grabbedAt = rayPlanePoint\(/,
    "the initial grab point must be the ray∩plane intersection",
  );
  for (const forbidden of ["hit.point.x", "hit.point.y", "hit.point.z"])
    assert.equal(
      occurrences(begin, forbidden),
      0,
      `beginPlanarDrag's grab point must not read ${forbidden} — it must come from rayPlanePoint(...) against the target's own plane`,
    );
});

test("THE PREVIEW IS RESTORED unless the host says a repaint is coming", () => {
  const body = methodBody(viewport, "private endPlanarDrag(commit: boolean): void {");
  assert.match(body, /const restore = \(\): void => \{/);
  // `base` rather than an accumulated delta is what makes a cancel exact.
  assert.match(body, /body\.object\.position\.copy\(body\.base\)/);
  // A commit the host did not accept restores too — a preview that outlives a REFUSED commit is a
  // picture of a document nobody has. `!== true` and not `=== false`: `void` is a refusal as well.
  assert.match(body, /onCommit\(drag\.component, drag\.translation\) !== true\) restore\(\)/);
});

test("THE GEOMETRY IS THE MODEL'S, not a second copy inside the viewport", () => {
  assert.match(
    viewport,
    /import \{\s*planarDragTranslation,\s*rayPlanePoint,?\s*\} from "@commandagi\/3d-core\/planar-drag-gesture"/,
  );
  // No `THREE.Plane` anywhere in the drag: the plane is the target's own three numbers, and the
  // intersection is the model's. A `setFromNormalAndCoplanarPoint` here would be a second derivation.
  const begin = methodBody(
    viewport,
    "private beginPlanarDrag(clientX: number, clientY: number): boolean {",
  );
  const move = methodBody(
    viewport,
    "private planarDragMove(clientX: number, clientY: number): void {",
  );
  assert.equal(occurrences(begin + move, "THREE.Plane"), 0);
  assert.equal(occurrences(begin + move, "setFromNormalAndCoplanarPoint"), 0);
  // POSITIVE CONTROL: the emitter drag beside it still uses one, so the absence above is a fact
  // about this gesture rather than about the file.
  assert.equal(occurrences(viewport, "this.sourceDragPlane"), 2);
});

test("ThreeDScene passes the surface through and re-exports its types", () => {
  assert.match(scene, /planarDrag\?: PlanarDragSurface;/);
  assert.match(scene, /planarDrag=\{planarDrag\}/);
  assert.match(scene, /export type \{[^}]*PlanarDragSurface,\s*PlanarDragTarget[,\s]/);
});

test("ONE IMPLEMENTATION — the editor store commits a drag through the same function EDA does", () => {
  assert.match(store, /const held = planarDragCommit\(doc, component, delta\);/);
  assert.match(store, /get\(\)\.commitDoc\(held\.doc, `planar:\$\{component\}`\)/);
  // The pair it replaces is gone from that action: `planarDragBy` is no longer imported at all.
  assert.equal(occurrences(store, "planarDragBy("), 0);
  // POSITIVE CONTROL: the OTHER two planar writers still exist and still project their pad pins, so
  // the count above is about the delta path and not about the store having lost the mechanism.
  assert.equal(occurrences(store, "projectPadPins("), 3);
  assert.match(store, /planarDragTo\(doc, featureId/);
});
