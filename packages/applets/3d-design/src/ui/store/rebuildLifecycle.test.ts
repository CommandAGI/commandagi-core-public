import assert from "node:assert/strict";
import test from "node:test";
import { useStore } from "./document";
import { getThreeDPartHost, setThreeDPartHost } from "./hostBridge";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
test("releasing a surface aborts its pending observation", async () => {
  let signal: AbortSignal | undefined;
  const release = setThreeDPartHost({
    observe: async (_text, _digest, next) => {
      signal = next;
      return null;
    },
  });
  await getThreeDPartHost()!.observe!("doc", "digest");
  release();
  assert.equal(signal?.aborted, true);
});
test("an old failed observation cannot overwrite a newer rebuild", async () => {
  const previous = useStore.getState();
  const doc = addFeature(newDocument("box"), {
    id: "box",
    name: "Box",
    type: "box",
    operation: "new",
    center: [0, 0, 0],
    size: [10, 10, 10],
  });
  let finish!: (value: null) => void;
  const release = setThreeDPartHost({
    observe: async () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  useStore.setState({
    doc,
    kernel: { gcs: {} } as any,
    kernelStatus: "ready",
    kernelError: null,
    animPreview: null,
  });
  try {
    const pending = useStore.getState().rebuildNow();
    while (!finish) await new Promise((resolve) => setTimeout(resolve, 0));
    useStore.setState({ doc: newDocument("empty") });
    await useStore.getState().rebuildNow();
    finish(null);
    await pending;
    assert.equal(useStore.getState().kernelStatus, "ready");
    assert.equal(useStore.getState().kernelError, null);
  } finally {
    release();
    useStore.setState(previous, true);
  }
});

test("a successful local rebuild clears a prior remote failure", async () => {
  const previous = useStore.getState();
  useStore.setState({
    doc: newDocument("empty"),
    kernel: { gcs: {} } as any,
    kernelStatus: "error",
    kernelError: "old remote failure",
    animPreview: null,
  });
  try {
    await useStore.getState().rebuildNow();
    assert.equal(useStore.getState().kernelStatus, "ready");
    assert.equal(useStore.getState().kernelError, null);
  } finally {
    useStore.setState(previous, true);
  }
});

test("a host failure after unmount cannot poison the next surface", async () => {
  const previous = useStore.getState();
  const doc = addFeature(newDocument("box"), {
    id: "box",
    name: "Box",
    type: "box",
    operation: "new",
    center: [0, 0, 0],
    size: [10, 10, 10],
  });
  let fail!: (error: Error) => void;
  const release = setThreeDPartHost({
    observe: async () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
  });
  useStore.setState({
    doc,
    kernel: { gcs: {} } as any,
    kernelStatus: "ready",
    kernelError: null,
    animPreview: null,
  });
  try {
    const pending = useStore.getState().rebuildNow();
    while (!fail) await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    fail(new Error("memory access out of bounds"));
    await pending;
    assert.equal(useStore.getState().kernelStatus, "ready");
    assert.ok(useStore.getState().kernel);
  } finally {
    release();
    useStore.setState(previous, true);
  }
});
