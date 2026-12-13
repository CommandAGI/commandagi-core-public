// The TRANSPORT half of the three-layer view config. The resolution rule itself is pure and lives in
// `@commandagi/core` (`document-view.test.ts`); what is testable here — and what nothing tested before —
// is the one property this module exists to hold:
//
//   **A FAILED READ IS NOT A FIRST OPEN.**
//
// `null` from the layer-3 read is the SEEDING SIGNAL. A transport that swallowed a 500 or a 403 into
// `null` would re-apply the author's suggested view over where the user left off, and the next debounced
// save would persist that loss — a silent overwrite triggered by a transient network failure. So every
// read throws on a non-2xx and the hook refuses to seed or save while its error is set.
//
// Run: cd packages/appkit/appkit-ui && node --import tsx --test _shared/documentView.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { authorDocumentView, withDocumentView } from "@commandagi/primitives";
import {
  deleteDocumentViewState,
  fetchDocumentViewState,
  fetchUserViewPreference,
  putDocumentViewState,
  saveUserViewPreference,
} from "./documentView";

interface Call {
  url: string;
  method: string;
  body?: unknown;
}

/** Stub `fetch` with a fixed response, recording what was asked for. */
function stub(status: number, body: unknown): { calls: Call[]; restore: () => void } {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = original) };
}

test("no saved state reads as null — the seeding signal — and it is the ONLY thing that does", async () => {
  const s = stub(200, { state: null });
  try {
    assert.equal(await fetchDocumentViewState("f1"), null);
    assert.equal(s.calls[0]!.url, "/platform/v1/drive/f1/view-state");
  } finally {
    s.restore();
  }
});

test("a 403 or a 500 THROWS rather than reading as a first open", async () => {
  // A non-member gets 403 from `GET /drive/:id/view-state`; a stored row that no longer parses now makes
  // the api throw (500). Either one arriving as `null` would silently re-seed and then overwrite.
  for (const status of [403, 500, 404]) {
    const s = stub(status, { error: "nope" });
    try {
      await assert.rejects(() => fetchDocumentViewState("f1"), new RegExp(String(status)));
    } finally {
      s.restore();
    }
  }
});

test("a saved state round-trips with its provenance", async () => {
  const s = stub(200, { state: { layer: 3, view: { mode: "pcb" }, seededFrom: "abc12345" } });
  try {
    assert.deepEqual(await fetchDocumentViewState("f1"), {
      layer: 3,
      view: { mode: "pcb" },
      seededFrom: "abc12345",
    });
  } finally {
    s.restore();
  }
});

test("saving layer 3 PUTs the config and its seed provenance, and reports a refusal", async () => {
  const ok = stub(200, { state: {} });
  try {
    await putDocumentViewState("f1", { layer: 3, view: { mode: "pcb" }, seededFrom: "abc" });
    assert.equal(ok.calls[0]!.method, "PUT");
    assert.deepEqual(ok.calls[0]!.body, { view: { mode: "pcb" }, seededFrom: "abc" });
    // `layer: 3` is deliberately NOT on the wire — the server re-asserts it, so a row can never be
    // mistaken for (or promoted to) a layer-2 document view.
    assert.equal((ok.calls[0]!.body as Record<string, unknown>).layer, undefined);
  } finally {
    ok.restore();
  }
  const bad = stub(400, { error: "bad_view" });
  try {
    await assert.rejects(
      () => putDocumentViewState("f1", { layer: 3, view: { mode: "pcb" }, seededFrom: null }),
      /400/,
    );
  } finally {
    bad.restore();
  }
});

test("reset DELETES the row rather than overwriting it with today's suggested view", async () => {
  // Deleting is what keeps the reset honest when the author changes their mind: the next open seeds from
  // whatever the document suggests THEN, through the same code path a first open takes.
  const s = stub(200, { ok: true });
  try {
    await deleteDocumentViewState("f1");
    assert.equal(s.calls[0]!.method, "DELETE");
    assert.equal(s.calls[0]!.url, "/platform/v1/drive/f1/view-state");
  } finally {
    s.restore();
  }
});

test("layer 1 is read per SURFACE, and an entry the vocabulary refuses degrades to no preference", async () => {
  const good = stub(200, { settings: { views: { "3d-design": { mode: "sculpt" } } } });
  try {
    assert.deepEqual(await fetchUserViewPreference("3d-design"), { mode: "sculpt" });
    assert.equal(await fetchUserViewPreference("eda"), null, "a surface with no preference is null");
  } finally {
    good.restore();
  }
  // `.strict()` is what stops a view config becoming a second document — including at layer 1.
  const junk = stub(200, { settings: { views: { "3d-design": { method: "fem" } } } });
  try {
    assert.equal(await fetchUserViewPreference("3d-design"), null);
  } finally {
    junk.restore();
  }
});

test("saving layer 1 patches ONE surface, and a computational field never reaches the wire", async () => {
  const s = stub(200, { settings: {} });
  try {
    await saveUserViewPreference("3d-design", { mode: "object" });
    assert.equal(s.calls[0]!.method, "PATCH");
    assert.deepEqual(s.calls[0]!.body, { views: { "3d-design": { mode: "object" } } });
    await assert.rejects(
      () => saveUserViewPreference("3d-design", { method: "fem" } as never),
      /method|Unrecognized/,
    );
  } finally {
    s.restore();
  }
});


test("layer 2 is attached through the one gate that REFUSES a layer-3 state by name", () => {
  // `attachToDocument` (the hook's layer-2 authoring) is `withDocumentView(meta, authorFromCurrent())`,
  // and this is the property that makes routing through it worth doing rather than letting an editor
  // splice a block onto its own metadata: the parse inside `withDocumentView` is the single place a
  // `view` block can enter a file, so it is the single place the refusal has to fire.
  const meta = { name: "board", planes: [1, 2] };
  const attached = withDocumentView(meta, authorDocumentView({ mode: "pcb" }));
  assert.deepEqual(attached.planes, [1, 2], "the rest of the document is untouched");
  assert.equal((attached as unknown as { view: { view: { mode?: string } } }).view.view.mode, "pcb");
  assert.throws(
    () =>
      withDocumentView(meta, {
        layer: 3,
        view: { mode: "pcb" },
        seededFrom: "abc",
      } as never),
    /layer|seededFrom|Unrecognized/,
  );
});
