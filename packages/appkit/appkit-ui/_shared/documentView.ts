"use client";

/**
 * **THE THREE-LAYER VIEW CONFIG, wired.** The client half of `@commandagi/core`'s `document-view.ts`
 * and the one place an editor mounts all three layers.
 *
 * > Jacob: "we shold support sharing the view configs because its nice to open a doc and view it with
 * > the same UX you had on your other machine. the view config should be both in the user-level
 * > always-present app config as well as in view config overrides presented as metadata in the
 * > Document"
 *
 * | layer | fetched from | written by |
 * | --- | --- | --- |
 * | **1** how I like this surface to open, everywhere | `views.defaults[surfaceId]` (settings.json) | {@link UseDocumentView.saveAsMyDefault} |
 * | **2** how the AUTHOR means this document to open | the document's own bytes (`doc.view`) | the editor, via `authorDocumentView` |
 * | **3** where I left off in THIS document | `GET /drive/:id/view-state` | {@link UseDocumentView.change}, debounced |
 *
 * The RESOLUTION is not here — it is `openDocumentView` in `@commandagi/core`, pure and tested. This
 * module is transport plus the effect that runs it, which is the only division that keeps the rule
 * ("layer 2 seeds layer 3 exactly once, and never again") in one testable place.
 *
 * ## A failed read is NOT a first open
 *
 * `null` from the layer-3 read is the SEEDING SIGNAL, so a transport failure that returned `null`
 * would re-apply the author's view over where the user left off, and the next save would persist that
 * loss. So {@link fetchDocumentViewState} THROWS on a non-2xx, the hook records the failure in
 * {@link UseDocumentView.error}, and while it is set nothing seeds and nothing saves. (The api throws
 * too, on a stored row that no longer parses — `deployments/platform/cloudflare/api-worker/src/data/document-view.ts`.)
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DocumentViewConfig,
  EMPTY_VIEW_CONFIG,
  authorDocumentView,
  applyDocumentViewChange,
  mergeDocumentViewConfig,
  openDocumentView,
  parseDocumentView,
  resetDocumentViewState,
  withDocumentView,
  type DocumentView,
  type DocumentViewState,
} from "@commandagi/primitives/document-view";

/** How long a burst of view changes settles before layer 3 is written. A camera drag is many events. */
const SAVE_DEBOUNCE_MS = 800;

// ─── Transport ────────────────────────────────────────────────────────────────
//
// The BFF proxy, exactly as `assets/pins.ts` uses it. These three routes are `/drive/:id/view-state`
// GET/PUT/DELETE on the api worker (`deployments/platform/cloudflare/api-worker/src/index.ts`).

/**
 * Where the layers live, when not on the web app's BFF. The workbench (packages/appkit/workbench/react/host.jsx)
 * installs its own: layer 1 is its `views.defaults` setting (settings.json, one settings model) and layer 3 is this
 * browser's, keyed by the project and the file's path — a workbench file has no drive id and no drive to keep it in.
 * The same contract as the functions below: reads return null for "never saved" and THROW on failure.
 */
export interface DocumentViewTransport {
  readState(fileId: string): Promise<DocumentViewState | null>;
  writeState(fileId: string, state: DocumentViewState): Promise<void>;
  forgetState(fileId: string): Promise<void>;
  readPreference(surfaceId: string): Promise<unknown>;
  savePreference(surfaceId: string, view: DocumentViewConfig): Promise<void>;
}
let transport: DocumentViewTransport | null = null;
export function setDocumentViewTransport(next: DocumentViewTransport | null): void {
  transport = next;
}

/** This viewer's saved state for a document, or null the FIRST time they open it. Throws on failure. */
export async function fetchDocumentViewState(fileId: string): Promise<DocumentViewState | null> {
  if (transport) return transport.readState(fileId);
  const res = await fetch(`/platform/v1/drive/${encodeURIComponent(fileId)}/view-state`);
  if (!res.ok) throw new Error(`view-state read failed (${res.status})`);
  const body = (await res.json()) as { state: DocumentViewState | null };
  return body.state ?? null;
}

/** Save this viewer's state. The server re-parses, so the vocabulary cannot widen from here. */
export async function putDocumentViewState(
  fileId: string,
  state: DocumentViewState,
): Promise<void> {
  if (transport) return transport.writeState(fileId, state);
  const res = await fetch(`/platform/v1/drive/${encodeURIComponent(fileId)}/view-state`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ view: state.view, seededFrom: state.seededFrom }),
  });
  if (!res.ok) throw new Error(`view-state write failed (${res.status})`);
}

/** "Reset to the document's view" — FORGET the row, so the next open seeds from the document again. */
export async function deleteDocumentViewState(fileId: string): Promise<void> {
  if (transport) return transport.forgetState(fileId);
  const res = await fetch(`/platform/v1/drive/${encodeURIComponent(fileId)}/view-state`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error(`view-state reset failed (${res.status})`);
}

/** The account's settings chain on the platform: the merged `views.defaults` and the person's own level's. */
async function readViewDefaults(): Promise<{ merged: Record<string, unknown>; own: Record<string, unknown> }> {
  const res = await fetch(`/platform/v1/accounts/me/settings`, { cache: "no-store" });
  if (!res.ok) throw new Error(`settings read failed (${res.status})`);
  const body = (await res.json()) as {
    account?: string;
    settings?: Record<string, { value?: unknown }>;
    levels?: Array<{ account: string | null; file: Record<string, unknown> | null }>;
  };
  const map = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const own = body.levels?.find((l) => l.account === body.account)?.file ?? {};
  return { merged: map(body.settings?.["views.defaults"]?.value), own: map(own["views.defaults"]) };
}

/** Layer 1 for one surface: its entry of the setting `views.defaults`. Throws on failure. */
export async function fetchUserViewPreference(
  surfaceId: string,
): Promise<DocumentViewConfig | null> {
  let raw: unknown;
  if (transport) raw = await transport.readPreference(surfaceId);
  else raw = (await readViewDefaults()).merged[surfaceId];
  if (raw === undefined) return null;
  const parsed = DocumentViewConfig.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Write layer 1 for one surface. A surface's config REPLACES — half a picture is not a smaller one. */
export async function saveUserViewPreference(
  surfaceId: string,
  view: DocumentViewConfig,
): Promise<void> {
  if (transport) return transport.savePreference(surfaceId, DocumentViewConfig.parse(view));
  // The person's own entries, and this surface's: a broader level's views stay at that level.
  const { own } = await readViewDefaults();
  const res = await fetch(`/platform/v1/accounts/me/settings`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ "views.defaults": { ...own, [surfaceId]: DocumentViewConfig.parse(view) } }),
  });
  if (!res.ok) throw new Error(`settings write failed (${res.status})`);
}

// ─── The hook ─────────────────────────────────────────────────────────────────

export interface UseDocumentView {
  /** True once all three layers have been consulted. Nothing should be applied before it. */
  ready: boolean;
  /** What the surface should render: layer 1 under layer 3. Null until {@link ready}. */
  effective: DocumentViewConfig | null;
  /** True on the open that SEEDED layer 3 from the document — i.e. this viewer's first. */
  seeded: boolean;
  /** Set when a layer could not be read or written. While set, nothing seeds and nothing saves. */
  error: string | null;
  /** Record a change the user made (camera moved, tab switched). Persisted, debounced. */
  change: (patch: DocumentViewConfig) => void;
  /**
   * LAYER 2 authoring — "save the current view as the document's view". Hand it the document's
   * METADATA RECORD and it returns a copy with the `view` block attached; the editor then saves its own
   * file as it always does. Deliberately NOT "give me a block and I'll trust you to store it": routing
   * every layer-2 write through `withDocumentView` is what makes its `DocumentView.parse` the one gate a
   * layer-3 state has to get past, and it refuses by name (`layer`, `seededFrom`).
   */
  attachToDocument: <T extends object>(meta: T) => T;
  /** The layer-2 block itself, for a caller that needs to inspect what would be written. */
  authorFromCurrent: () => DocumentView;
  /** LAYER 1 — "make this how this editor opens for me, everywhere". */
  saveAsMyDefault: () => Promise<void>;
  /** LAYER 3 RESET — forget my state, then seed again from whatever the document suggests NOW. */
  resetToDocumentView: () => Promise<void>;
}

/**
 * Resolve and persist the three layers for one open document.
 *
 * `surfaceId` keys layer 1 (an editor id — `"3d-design"`, `"eda"`). `documentView` is the document's
 * OWN metadata, handed in raw: the hook parses it with `parseDocumentView`, which REFUSES a layer-3
 * state or a computational field by name rather than salvaging it.
 */
export function useDocumentView(opts: {
  surfaceId: string;
  fileId?: string | null;
  documentView?: unknown;
}): UseDocumentView {
  const { surfaceId, fileId, documentView } = opts;
  const [ready, setReady] = useState(false);
  const [effective, setEffective] = useState<DocumentViewConfig | null>(null);
  const [seeded, setSeeded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stateRef = useRef<DocumentViewState | null>(null);
  const prefRef = useRef<DocumentViewConfig | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The document's layer 2, parsed once per document identity. A malformed `view` block is a REFUSAL,
  // surfaced as an error rather than dropped, because "the author's view silently did not apply" is
  // indistinguishable from "the author never set one".
  const docViewJson = JSON.stringify(documentView ?? null);

  useEffect(() => {
    let alive = true;
    setReady(false);
    setEffective(null);
    (async () => {
      let docView: DocumentView | null = null;
      try {
        docView = parseDocumentView(JSON.parse(docViewJson));
      } catch (e) {
        if (!alive) return;
        setError(`this document's view metadata is not a valid view: ${String(e)}`);
        setReady(true);
        return;
      }
      let pref: DocumentViewConfig | null = null;
      let saved: DocumentViewState | null = null;
      try {
        pref = await fetchUserViewPreference(surfaceId);
        // No file id ⇒ no layer 3 to read (an unsaved scratch document). Layer 1 still applies.
        saved = fileId ? await fetchDocumentViewState(fileId) : null;
      } catch (e) {
        if (!alive) return;
        setError(String(e));
        setReady(true);
        return;
      }
      if (!alive) return;
      const out = openDocumentView({
        userPreference: pref,
        documentView: docView,
        savedState: saved,
      });
      prefRef.current = pref;
      stateRef.current = out.state;
      setError(null);
      setSeeded(out.seeded);
      setEffective(out.effective);
      setReady(true);
    })();
    return () => {
      alive = false;
    };
  }, [surfaceId, fileId, docViewJson]);

  // One debounced write per burst. The timer is cleared on unmount, and the pending state is flushed
  // first — closing the tab mid-drag must not be the one case where the camera is not remembered.
  const schedule = useCallback(() => {
    if (!fileId) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const s = stateRef.current;
      if (!s) return;
      void putDocumentViewState(fileId, s).catch((e: unknown) => setError(String(e)));
    }, SAVE_DEBOUNCE_MS);
  }, [fileId]);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const change = useCallback(
    (patch: DocumentViewConfig) => {
      const s = stateRef.current;
      // `error` gates the write, not just the read: saving over a row we failed to read would persist
      // a state resolved from an unknown baseline.
      if (!s || error) return;
      // `applyDocumentViewChange` takes a STATE and a patch and returns a state. It cannot reach a
      // document — that absence is what makes a pan structurally unable to become a document edit.
      const next = applyDocumentViewChange(s, patch);
      stateRef.current = next;
      setEffective(mergeDocumentViewConfig(prefRef.current ?? EMPTY_VIEW_CONFIG, next.view));
      schedule();
    },
    [error, schedule],
  );

  const authorFromCurrent = useCallback((): DocumentView => {
    // The BARE config, on purpose: `authorDocumentView` has no overload taking a state, so authoring
    // layer 2 is always a deliberate reach into `state.view` and never an implicit capture of one.
    return authorDocumentView(stateRef.current?.view ?? EMPTY_VIEW_CONFIG);
  }, []);

  const attachToDocument = useCallback(
    <T extends object>(meta: T): T => withDocumentView(meta, authorFromCurrent()),
    [authorFromCurrent],
  );

  const saveAsMyDefault = useCallback(async () => {
    const view = stateRef.current?.view ?? EMPTY_VIEW_CONFIG;
    try {
      await saveUserViewPreference(surfaceId, view);
      prefRef.current = view;
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, [surfaceId]);

  const resetToDocumentView = useCallback(async () => {
    try {
      if (fileId) await deleteDocumentViewState(fileId);
    } catch (e) {
      setError(String(e));
      return;
    }
    // Re-seed from the document as it is NOW, which is the same code path a first open takes — and the
    // reason the reset DELETES the row rather than overwriting it with today's suggested view.
    const docView = parseDocumentView(JSON.parse(docViewJson));
    const next = resetDocumentViewState(docView);
    stateRef.current = next;
    setSeeded(true);
    setError(null);
    setEffective(mergeDocumentViewConfig(prefRef.current ?? EMPTY_VIEW_CONFIG, next.view));
    if (fileId) await putDocumentViewState(fileId, next).catch((e: unknown) => setError(String(e)));
  }, [fileId, docViewJson]);

  // MEMOIZED. Every action above is a stable `useCallback`, so a fresh object literal here would be the
  // one unstable thing this hook hands out — and its consumers are editors whose solver rewrites the
  // document several times a second and whose panel/header registrations key off identity. A hook that
  // is stable in every part and unstable as a whole is the worst of both.
  return useMemo(
    () => ({
      ready,
      effective,
      seeded,
      error,
      change,
      attachToDocument,
      authorFromCurrent,
      saveAsMyDefault,
      resetToDocumentView,
    }),
    [
      ready,
      effective,
      seeded,
      error,
      change,
      attachToDocument,
      authorFromCurrent,
      saveAsMyDefault,
      resetToDocumentView,
    ],
  );
}
