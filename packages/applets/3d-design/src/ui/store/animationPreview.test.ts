import assert from "node:assert/strict";
import test from "node:test";
import { useStore } from "./document";
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import { newAnimation, ensureTrack, addKey } from "@commandagi/3d-core/animation";
import { deserializeDocument } from "@commandagi/3d-core/io";
import { setThreeDPartHost } from "./hostBridge";
import type { DocumentObservation } from "@commandagi/3d-core/observation";

function animated(parameter = false) {
  let doc = addFeature(newDocument("Animation"), {
    id: "box",
    name: "Box",
    type: "box",
    operation: "new",
    center: [0, 0, 0],
    size: [10, 10, 10],
  });
  const target = parameter
    ? { kind: "parameter" as const, name: "width" }
    : { kind: "body" as const, bodyId: "body_0" };
  const tracked = ensureTrack(newAnimation(), target, "Moving");
  let animation = addKey(tracked.anim, tracked.trackId, parameter ? "value" : "px", 0, 0, "linear");
  animation = addKey(animation, tracked.trackId, parameter ? "value" : "px", 5, 30, "linear");
  return { ...doc, animation };
}
const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** Wait for a state by the clock, not by a count of ticks: a gate under load runs the kernel's promises late. */
const until = async (done: () => boolean, ms = 30000) => {
  for (const end = Date.now() + ms; !done() && Date.now() < end; ) await new Promise((resolve) => setTimeout(resolve, 5));
};

test("transform preview samples immediately without changing source or waiting for a geometry kernel", () => {
  const previous = useStore.getState(),
    doc = animated();
  useStore.setState({
    doc,
    kernel: null,
    animPreview: null,
    rebuildSampledDoc: null,
    rebuilding: false,
    past: [],
  });
  try {
    useStore.getState().previewAnimAt(2.5);
    assert.equal(
      useStore.getState().rebuildSampledDoc?.bodyMeta?.body_0?.transform?.position[0],
      15,
    );
    assert.equal(useStore.getState().doc, doc);
    assert.equal(useStore.getState().past.length, 0);
    assert.equal(useStore.getState().rebuilding, false);
    useStore.getState().clearAnimPreview();
    assert.equal(useStore.getState().rebuildSampledDoc, null);
    assert.equal(useStore.getState().doc, doc);
  } finally {
    useStore.setState(previous, true);
  }
});

test("parameter playback accepts an in-flight sample then evaluates the latest requested sample", async () => {
  const previous = useStore.getState(),
    doc = animated(true);
  const requests: Array<{ width: number; signal?: AbortSignal; finish: (value: any) => void }> = [];
  const release = setThreeDPartHost({
    observe: async (text, _digest, signal) =>
      new Promise((resolve) => {
        const parsed = deserializeDocument(text);
        requests.push({ width: parsed.parameters!.width!.value, signal, finish: resolve });
      }),
  });
  useStore.setState({
    doc,
    kernel: { gcs: {} } as any,
    animPreview: null,
    rebuildSampledDoc: null,
    rebuildResult: null,
    rebuilding: false,
    kernelStatus: "ready",
  });
  const answer = (i: number) => {
    const r = requests[i]!;
    const observation: DocumentObservation = {
      documentId: doc.id,
      digest: "test",
      errors: {},
      rebuildMs: 1,
      bodies: [],
    };
    r.finish({ observation, meshes: [] });
  };
  try {
    useStore.getState().previewAnimAt(1);
    await until(() => requests.length >= 1);
    await settle();
    assert.equal(requests.length, 1);
    useStore.getState().previewAnimAt(2);
    useStore.getState().previewAnimAt(3);
    await settle();
    assert.equal(
      requests[0]!.signal?.aborted,
      false,
      "advancing the clock must not starve the active sample",
    );
    assert.equal(requests.length, 1, "only one remote sample is in flight");
    answer(0);
    await until(() => requests.length >= 2);
    await settle();
    assert.equal(
      useStore.getState().rebuildResult?.doc.parameters?.width?.value,
      6,
      "completed geometry retains its own source sample",
    );
    assert.equal(requests.length, 2);
    assert.equal(requests[1]!.width, 18, "intermediate requests coalesce to the newest time");
    answer(1);
    await until(() => useStore.getState().rebuildResult?.doc.parameters?.width?.value === 18);
    assert.equal(useStore.getState().rebuildResult?.doc.parameters?.width?.value, 18);
    assert.equal(useStore.getState().doc, doc);
  } finally {
    release();
    useStore.setState(previous, true);
  }
});

test("leaving parameter preview cancels the sample and restores the authored geometry", async () => {
  const previous = useStore.getState();
  const doc = { ...animated(true), parameters: { width: { name: "width", value: 12 } } };
  const requests: Array<{ width: number; signal?: AbortSignal; finish: (value: any) => void }> = [];
  const release = setThreeDPartHost({
    observe: async (text, _digest, signal) =>
      new Promise((resolve) => {
        const parsed = deserializeDocument(text);
        requests.push({ width: parsed.parameters!.width!.value, signal, finish: resolve });
      }),
  });
  useStore.setState({
    doc,
    kernel: { gcs: {} } as any,
    animPreview: null,
    rebuildSampledDoc: null,
    rebuildResult: null,
    rebuilding: false,
    kernelStatus: "ready",
  });
  const answer = (i: number) =>
    requests[i]!.finish({
      observation: { documentId: doc.id, digest: "test", errors: {}, rebuildMs: 1, bodies: [] },
      meshes: [],
    });
  try {
    useStore.getState().previewAnimAt(1);
    await until(() => requests.length >= 1);
    useStore.getState().clearAnimPreview();
    await until(() => requests.length >= 2);
    await settle();
    assert.equal(requests[0]!.signal?.aborted, true);
    assert.equal(requests[1]!.width, 12);
    answer(1);
    await settle();
    answer(0);
    await settle();
    assert.equal(useStore.getState().rebuildResult?.doc.parameters?.width?.value, 12);
    assert.equal(useStore.getState().animPreview, null);
    assert.equal(useStore.getState().rebuildSampledDoc, null);
    assert.equal(useStore.getState().doc, doc);
    assert.equal(requests.length, 2);
  } finally {
    release();
    useStore.setState(previous, true);
  }
});

test("a failed older parameter sample still drains the latest paused sample once", async () => {
  const previous = useStore.getState();
  const doc = animated(true);
  const requests: Array<{ width: number; finish: (value: any) => void }> = [];
  const release = setThreeDPartHost({
    observe: async (text) =>
      new Promise((resolve) => {
        requests.push({
          width: deserializeDocument(text).parameters!.width!.value,
          finish: resolve,
        });
      }),
  });
  useStore.setState({
    doc,
    kernel: { gcs: {} } as any,
    animPreview: null,
    rebuildSampledDoc: null,
    rebuildResult: null,
    rebuilding: false,
    kernelStatus: "ready",
  });
  try {
    useStore.getState().previewAnimAt(1);
    await settle();
    useStore.getState().previewAnimAt(3);
    requests[0]!.finish(null);
    await settle();
    assert.equal(requests.length, 2, "the changed latest sample must survive an older failure");
    assert.equal(requests[1]!.width, 18);
    requests[1]!.finish(null);
    await settle();
    assert.equal(requests.length, 2, "a failed unchanged sample must not retry forever");
    assert.equal(useStore.getState().rebuilding, false);
  } finally {
    release();
    useStore.setState(previous, true);
  }
});

test("invalid authored or sampled placements refuse preview without changing source or geometry", () => {
  const previous = useStore.getState();
  const valid = animated();
  const transform = {
    position: [0, 0, 0] as [number, number, number],
    quaternion: [0, 0, 0, 1] as [number, number, number, number],
    pivot: [0, 0, 0] as [number, number, number],
    scale: 0,
  };
  for (const invalidSource of [false, true]) {
    const doc = invalidSource ? valid : { ...valid, bodyMeta: { body_0: { transform } } };
    const result = {
      doc: invalidSource ? { ...valid, bodyMeta: { body_0: { transform } } } : valid,
    } as any;
    useStore.setState({
      doc,
      rebuildResult: result,
      kernel: null,
      rebuilding: false,
      animPlaying: true,
      animPreview: null,
      rebuildSampledDoc: null,
      kernelStatus: "ready",
      kernelError: null,
    });
    assert.equal(useStore.getState().previewAnimAt(1), false);
    assert.equal(useStore.getState().animPlaying, false);
    assert.equal(useStore.getState().animPreview, null);
    assert.equal(useStore.getState().rebuildSampledDoc, null);
    assert.equal(useStore.getState().doc, doc);
    assert.equal(useStore.getState().rebuildResult, result);
    // A refused PREVIEW, not a broken kernel: the full-screen kernel card must not come up.
    assert.equal(useStore.getState().kernelStatus, "ready");
    assert.equal(useStore.getState().kernelError, null);
    assert.match(useStore.getState().animPreviewRefusal!.message, /invalid body placement/);
    assert.equal(useStore.getState().animPreviewRefusal!.time, 1);
  }
  useStore.setState({ doc: valid, rebuildResult: null, kernel: null, rebuilding: false });
  assert.equal(useStore.getState().previewAnimAt(1), true);
  assert.equal(useStore.getState().animPreviewRefusal, null, "a clean sample answers the refusal");
  assert.equal(useStore.getState().kernelStatus, "ready");
  useStore.setState(previous, true);
});

// Found 2026-09-11 beside the server-rebuild fix (docs/records/findings/2026-09-11-a-server-rebuild-failure-
// was-promoted-to-a-kernel-failure-and-took-the-editor.md): a refused sample of the timeline set
// `kernelStatus: "error"`, which is the one state App covers the whole editor for.
test("a preview refused at the viewport boundary leaves the kernel alone and restores the authored geometry", async () => {
  const previous = useStore.getState();
  const doc = { ...animated(true), parameters: { width: { name: "width", value: 12 } } };
  const widths: number[] = [];
  const release = setThreeDPartHost({
    observe: async (text) => {
      widths.push(deserializeDocument(text).parameters!.width!.value);
      return {
        observation: { documentId: doc.id, digest: "test", errors: {}, rebuildMs: 1, bodies: [] },
        meshes: [],
      } as any;
    },
  });
  useStore.setState({
    doc,
    kernel: { gcs: {} } as any,
    animPreview: null,
    animPlaying: true,
    animPreviewRefusal: null,
    rebuildSampledDoc: null,
    rebuildResult: null,
    rebuildFailure: null,
    rebuilding: false,
    kernelStatus: "ready",
    kernelError: null,
    past: [],
  });
  try {
    assert.equal(useStore.getState().previewAnimAt(1), true);
    await settle();
    assert.equal(
      useStore.getState().rebuildResult?.doc.parameters?.width?.value,
      6,
      "the sample had replaced the geometry",
    );
    // The Viewport refuses the placement it was finally handed (Viewport.tsx, animationPlacement).
    useStore.getState().refuseAnimPreview(new Error("invalid body placement: scale must be positive"));
    const s = useStore.getState();
    assert.equal(s.kernelStatus, "ready", "a refused preview is not a broken kernel");
    assert.equal(s.kernelError, null);
    assert.match(s.animPreviewRefusal!.message, /invalid body placement/);
    assert.equal(s.animPreviewRefusal!.time, 1, "the refusal names the time that was refused");
    assert.equal(s.animPlaying, false);
    assert.equal(s.animPreview, null);
    assert.equal(s.rebuildSampledDoc, null);
    assert.equal(s.doc, doc, "the authored document is untouched");
    assert.equal(s.past.length, 0, "and no history was written");
    await settle();
    assert.equal(
      useStore.getState().rebuildResult?.doc.parameters?.width?.value,
      12,
      "nothing half-applied: the authored geometry is back",
    );
    assert.deepEqual(widths, [6, 12], "exactly one restoring rebuild");
    // Editing continues: an edit commits and rebuilds like any other.
    useStore.getState().setParameterValue("width", 14);
    assert.equal(useStore.getState().doc.parameters?.width?.value, 14);
    assert.equal(useStore.getState().kernelStatus, "ready");
  } finally {
    release();
    useStore.setState(previous, true);
  }
});

test("closing the timeline or opening another document clears a refusal", () => {
  const previous = useStore.getState();
  try {
    useStore.setState({ animPreview: null, animPreviewRefusal: { message: "bad key", time: 2 } });
    useStore.getState().clearAnimPreview();
    assert.equal(useStore.getState().animPreviewRefusal, null);
    useStore.setState({ animPreviewRefusal: { message: "bad key", time: 2 } });
    useStore.getState().resetForOpen();
    assert.equal(useStore.getState().animPreviewRefusal, null);
  } finally {
    useStore.setState(previous, true);
  }
});
