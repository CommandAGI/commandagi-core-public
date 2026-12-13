// A SERVER rebuild failure — no place of the 3D design service here (`unconfigured`), none answering,
// a refusal, a dropped connection — is not a broken editor. It used to be recorded as a KERNEL failure
// (`kernelStatus: "error"`), which covered the whole editor with an error card and then, because init()
// refused anything but "idle", made the NEXT open of any document fail the same way. Found in a real
// headless browser on 2026-09-11: one Extrude with no service locked the user out of their own document.
//
// These pin the split: a server failure keeps the editor, the last good geometry (or the kernel-free
// result) and a per-feature error; Retry is exactly one more attempt; a new open starts clean; and a
// genuinely poisoned kernel still resets, with a way back that is not blocked by its own gate.
//
// Run: cd packages/applets/3d-design && node --import tsx --test src/ui/store/rebuildFailure.test.ts
import assert from "node:assert/strict";
import test from "node:test";

import { useStore } from "./document";
import { setThreeDPartHost } from "./hostBridge";
import { addFeature, newDocument, BASE_PLANE_IDS } from "@commandagi/3d-core/document";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import type { ThreeDDocument } from "@commandagi/3d-core/types";

/** The server's own sentence when no place can ever run the kernel here (deployments/platform/cloudflare/web-app-worker threeDObserve throws it). */
const UNCONFIGURED =
  "no place ran 3d observe: cloud: no account of the pool (aws, gcp) holds a place of the 3D design service (THREED_URL, THREED_TOKEN)";

/** A share link's door refusing the document itself (docs/shares.md § a part that does not run is refused by name). */
const DENIED = "this link does not rebuild the document: Bracket.3d.tsx: bracket.part.ts cannot be read";

/** A PlaneGCS stub that solves everything — the sketch half must work with no server at all. */
function gcs() {
  return {
    createGroup: () => ({}),
    addPoint2d: () => 1,
    addLine2d: () => 2,
    addCircle2d: () => 3,
    addArc2d: () => 4,
    solve: () => ({ status: "ok", dof: 0, conflicting: [], redundant: [] }),
    freeGroup: () => {},
    destroyGroup: () => {},
    getPoint2d: () => null,
  } as never;
}

/** A sketch (local) and two boxes (b-rep: the server builds them). */
function part(boxSize = 10): ThreeDDocument {
  let doc = addFeature(newDocument("part"), {
    id: "feat_sketch",
    name: "Sketch1",
    type: "sketch",
    plane: { type: "datum", plane: BASE_PLANE_IDS.XY },
    sketch: emptySketch(),
  } as never);
  doc = addFeature(doc, {
    id: "box",
    name: "Box",
    type: "box",
    operation: "new",
    center: [0, 0, 0],
    size: [boxSize, boxSize, boxSize],
  } as never);
  return addFeature(doc, {
    id: "box2",
    name: "Box2",
    type: "box",
    operation: "new",
    center: [30, 0, 0],
    size: [5, 5, 5],
  } as never);
}

/** What a healthy service answers: one body built from both boxes. */
function served(doc: ThreeDDocument) {
  return {
    observation: {
      documentId: doc.id,
      digest: "",
      bodies: [
        {
          id: "body_0",
          featureIds: ["box", "box2"],
          bounds: { min: [-5, -5, -5], max: [32.5, 5, 5] },
          mass: {},
          faces: [],
          edges: [],
          vertices: [],
        },
      ],
      errors: {},
      rebuildMs: 7,
    },
    meshes: [],
  } as never;
}

/** A host whose answers are scripted per call; counts calls so a retry loop cannot hide. */
function host(answers: Array<"served" | "refused" | "unconfigured" | "fatal" | "denied">) {
  const calls = { n: 0 };
  const release = setThreeDPartHost({
    observe: async () => {
      const answer = answers[Math.min(calls.n, answers.length - 1)];
      calls.n++;
      switch (answer) {
        case "served":
          return served(useStore.getState().doc);
        case "refused":
          return null;
        case "unconfigured":
          throw new Error(UNCONFIGURED);
        case "fatal":
          throw new Error("RuntimeError: memory access out of bounds");
        case "denied":
          // What backend.js observeVia throws for a share link's 422: the door's own sentence, final.
          throw Object.assign(new Error(DENIED), { retryable: false });
      }
      throw new Error(`unscripted answer ${String(answer)}`);
    },
  });
  return { calls, release };
}

function arm(doc: ThreeDDocument, extra: Record<string, unknown> = {}) {
  useStore.setState({
    doc,
    kernel: { gcs: gcs() } as never,
    kernelStatus: "ready",
    kernelError: null,
    rebuildResult: null,
    rebuildFailure: null,
    rebuilding: false,
    animPreview: null,
    past: [],
    future: [],
    ...extra,
  });
}

async function isolated(fn: () => Promise<void>) {
  const previous = useStore.getState();
  try {
    await fn();
  } finally {
    useStore.setState(previous, true);
  }
}

test("an unconfigured service leaves the editor usable: kernel-free result, per-feature error", () =>
  isolated(async () => {
    const { release } = host(["unconfigured"]);
    try {
      arm(part());
      await useStore.getState().rebuildNow();
      const s = useStore.getState();
      // THE EDITOR IS STILL THE USER'S. "error" is what raised the full-screen card.
      assert.equal(s.kernelStatus, "ready");
      assert.equal(s.kernelError, null);
      assert.ok(s.kernel, "the sketch solver survives a server failure — it never needed the server");
      assert.equal(s.rebuilding, false);
      // The failure names the server's own sentence and the features it is about.
      assert.equal(s.rebuildFailure?.message, UNCONFIGURED);
      assert.deepEqual([...s.rebuildFailure!.features].sort(), ["box", "box2"]);
      assert.equal(s.rebuildFailure?.retryable, true);
      assert.equal(s.rebuildFailure?.dismissed, false);
      // Kernel-free result: the sketch renders, each b-rep feature carries the reason.
      assert.ok(s.rebuildResult?.sketches.has("feat_sketch" as never));
      assert.equal(s.rebuildResult?.errors["feat_sketch" as never], undefined);
      assert.equal(s.rebuildResult?.errors["box" as never], UNCONFIGURED);
      assert.equal(s.rebuildResult?.errors["box2" as never], UNCONFIGURED);
    } finally {
      release();
    }
  }));

test("a refused rebuild keeps the LAST GOOD solids and marks only the feature that changed", () =>
  isolated(async () => {
    const { release } = host(["served", "refused"]);
    try {
      arm(part(10));
      await useStore.getState().rebuildNow();
      assert.equal(useStore.getState().rebuildResult?.bodies.length, 1, "the healthy build");
      assert.equal(useStore.getState().rebuildFailure, null);

      // The user edits one box; the service refuses the rebuild.
      useStore.setState({ doc: part(20) });
      await useStore.getState().rebuildNow();
      const s = useStore.getState();
      assert.equal(s.kernelStatus, "ready");
      assert.equal(s.rebuildResult?.bodies.length, 1, "the last good solids stay on screen");
      assert.deepEqual(s.rebuildFailure?.features, ["box"], "only the edited feature is waiting");
      assert.match(s.rebuildResult!.errors["box" as never]!, /could not rebuild/);
      assert.equal(s.rebuildResult?.errors["box2" as never], undefined);
      assert.ok(s.rebuildResult?.sketches.has("feat_sketch" as never));
    } finally {
      release();
    }
  }));

test("a second failure measures against the last GOOD build, not the previous failure", () =>
  isolated(async () => {
    const { release } = host(["served", "refused", "refused"]);
    try {
      arm(part(10));
      await useStore.getState().rebuildNow();
      useStore.setState({ doc: part(20) });
      await useStore.getState().rebuildNow();
      // Retry on the unchanged document: box is still the one that differs from what was built.
      await useStore.getState().retryRebuild();
      const s = useStore.getState();
      assert.deepEqual(s.rebuildFailure?.features, ["box"]);
      assert.equal(s.rebuildResult?.bodies.length, 1);
      assert.equal(s.rebuildResult?.errors["box2" as never], undefined);
    } finally {
      release();
    }
  }));

test("Retry is exactly one more attempt, and success clears the failure", () =>
  isolated(async () => {
    const { calls, release } = host(["unconfigured", "served"]);
    try {
      arm(part());
      await useStore.getState().rebuildNow();
      assert.equal(calls.n, 1);
      // No auto-retry: time passing asks nothing of the server.
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(calls.n, 1, "a failure must not schedule its own retry");

      await useStore.getState().retryRebuild();
      assert.equal(calls.n, 2, "one Retry = one request");
      const s = useStore.getState();
      assert.equal(s.rebuildFailure, null);
      assert.equal(s.rebuildResult?.errors["box" as never], undefined);
      assert.equal(s.rebuildResult?.bodies.length, 1);
      assert.equal(s.kernelStatus, "ready");
    } finally {
      release();
    }
  }));

test("dismissing hides the banner but the per-feature errors stay until a rebuild succeeds", () =>
  isolated(async () => {
    const { release } = host(["unconfigured"]);
    try {
      arm(part());
      await useStore.getState().rebuildNow();
      useStore.getState().dismissRebuildFailure();
      const s = useStore.getState();
      assert.equal(s.rebuildFailure?.dismissed, true);
      assert.equal(s.rebuildResult?.errors["box" as never], UNCONFIGURED);
    } finally {
      release();
    }
  }));

test("with no service on the surface at all, the failure is shown but not offered as retryable", () =>
  isolated(async () => {
    const release = setThreeDPartHost({});
    try {
      arm(part());
      await useStore.getState().rebuildNow();
      const s = useStore.getState();
      assert.equal(s.kernelStatus, "ready");
      assert.equal(s.rebuildFailure?.retryable, false);
      assert.match(s.rebuildFailure!.message, /no service is configured/);
      assert.ok(s.rebuildResult?.sketches.has("feat_sketch" as never));
    } finally {
      release();
    }
  }));

test("a refusal of the document itself is shown with its sentence and not offered as retryable", () =>
  isolated(async () => {
    const { release } = host(["denied"]);
    try {
      arm(part());
      await useStore.getState().rebuildNow();
      const s = useStore.getState();
      assert.equal(s.kernelStatus, "ready");
      assert.equal(s.rebuildFailure?.message, DENIED);
      assert.equal(s.rebuildFailure?.retryable, false, "the same request would get the same answer");
    } finally {
      release();
    }
  }));

test("opening a document after a failure starts clean and rebuilds normally", () =>
  isolated(async () => {
    const { release } = host(["unconfigured", "served"]);
    try {
      arm(part());
      await useStore.getState().rebuildNow();
      assert.ok(useStore.getState().rebuildFailure);

      // What ThreeDEditor / ThreeDScene do on every open, before the new document lands.
      useStore.getState().resetForOpen();
      assert.equal(useStore.getState().rebuildFailure, null, "the old document's banner is not this one's");
      useStore.setState({ doc: part(12), rebuildResult: null });
      await useStore.getState().rebuildNow();
      const s = useStore.getState();
      assert.equal(s.rebuildFailure, null);
      assert.equal(s.kernelStatus, "ready");
      assert.equal(s.rebuildResult?.bodies.length, 1);
    } finally {
      release();
    }
  }));

test("a stale kernel error does not block the next open: resetForOpen + init() load again", () =>
  isolated(async () => {
    useStore.setState({ kernel: null, kernelStatus: "error", kernelError: "an earlier document's fault" });
    useStore.getState().resetForOpen();
    assert.equal(useStore.getState().kernelStatus, "idle");
    assert.equal(useStore.getState().kernelError, null);

    // And init() itself no longer treats "error" as "already done" — the gate that made a fault in
    // one document the next document's fault.
    useStore.setState({ kernel: null, kernelStatus: "error", kernelError: "stale" });
    const loading = useStore.getState().init();
    assert.equal(useStore.getState().kernelStatus, "loading", "init() must start a load from error");
    assert.equal(useStore.getState().kernelError, null);
    await loading; // No solver hosting under node; whatever it concludes, it tried.
  }));

test("a POISONED kernel still resets — and Undo + reload is a way back its gate does not block", () =>
  isolated(async () => {
    const { release } = host(["fatal"]);
    try {
      const before = part(10);
      const faulting = part(99);
      arm(faulting, { past: [before] });
      await useStore.getState().rebuildNow();
      let s = useStore.getState();
      assert.equal(s.kernel, null, "the poisoned instance is dropped");
      assert.equal(s.kernelStatus, "error");
      assert.match(s.kernelError!, /reset/);
      assert.equal(s.rebuildFailure, null, "a poisoned kernel is not a server failure");

      const recovering = useStore.getState().recoverKernel({ undo: true });
      s = useStore.getState();
      assert.equal(s.doc, before, "Undo restored the document before the faulting change");
      assert.deepEqual(s.future, [faulting], "and the faulting change is redoable, not lost");
      assert.equal(s.kernelStatus, "loading", "the reload started — not refused by the error gate");
      await recovering;
    } finally {
      release();
    }
  }));
