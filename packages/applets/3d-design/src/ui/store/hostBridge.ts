import type { StreamedBody } from "./streamed-bodies";
import type { ExternalPartRef, ThreeDDocument } from "@commandagi/3d-core/types";
import { serializeDocument } from "@commandagi/3d-core/io";
import { placedRequest, placesFiles, type LeftOutPlacement, type LinkedParts, type PlacedFiles } from "../model/placed-parts";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import type { BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import { decodeOffThread } from "../model/mesh-off-thread";
import { encodeAnswer } from "@commandagi/3d-core/build-binary";
import { DocumentSession, SessionUnavailable, type SessionAsk, type SessionConnect } from "./session-client";

/** What `observe` answers the store: the observation and each body's triangles. */
export interface ObserveAnswer {
  observation: DocumentObservation;
  meshes: BodyMeshTransfer[];
  /**
   * The last build kept before the document's files changed, not the files as they are (a share link's door:
   * docs/shares.md § the last build while the next one builds). `fresh` is the build of the files as they are.
   */
  stale?: true;
  fresh?: Promise<ObserveAnswer | null>;
  /** The document session's revision this is the build of (`./session-client.ts`): absent from a stateless observe. */
  rev?: number;
}

/**
 * What the store asks with an observe beside the text (`./session-client.ts` `SessionAsk`): `revision`, its number of
 * the text, which the answer echoes (`DocumentObservation.revision`); `focus`, the bodies (by id or by a feature of
 * theirs) the edit can reach: only those come back whole, the others as their box (`../model/focus.ts`).
 */
export type ObserveAsk = SessionAsk;
import type { CheckDevices } from "@commandagi/3d-core/design-checks";
import type { EngineeringMaterial } from "@commandagi/3d-core/engineering";
import { materialRows, type MaterialTable } from "../model/search-path";

/** What `preview` answers (the page engine's `PreviewAnswer`, eval/src/engine.ts). */
export interface PreviewAnswer {
  /** The triangles of each body the draft changed or made. */
  bodies: BodyMeshTransfer[];
  /** The bodies whose shapes are the ones the document's last observe built. */
  unchanged: string[];
  /** The features that failed, by id, with why. */
  errors: Record<string, string>;
  ms?: { rebuild: number; mesh: number };
}

export interface ThreeDPartHost {
  /** The tab's linked selection (the shell's linked-selection.js) and this pane's name on it. Absent outside the workbench. */
  linked?: import("@commandagi/appkit-ui/contract").LinkedChannel;
  linkedFrom?: string;
  decodeDocument?: import("../model/linkedAsset").LinkedDocumentDecoder;
  optimize?: import("@commandagi/appkit-ui/contract").EditorSurfaceProps["optimizeThreeD"];
  /** Read a Drive file's raw bytes by id (a linked part's geometry). Absent → parts can't resolve. */
  readFileById?: (id: string) => Promise<ArrayBuffer | null>;
  /** Resolve a linked model by its complete reference. Supports path/name refs which have no Drive id. */
  resolvePart?: (ref: ExternalPartRef) => Promise<ArrayBuffer | null>;
  /** Read a URI referenced from inside a linked source (e.g. glTF's .bin/texture companions). */
  resolveCompanion?: (ref: ExternalPartRef, uri: string) => Promise<ArrayBuffer | null>;
  /** The largest texture a linked source's import carries at full size (the `3d.textureCapMiB` setting, in bytes). */
  maxTextureBytes?: number;
  /**
   * Which previews draw an edit before its build (`../model/provisional.ts`), read when an edit is drawn: the
   * `3d.predictedPreview` and `3d.meshBooleanPreview` settings. Absent: both off.
   */
  previewGates?: () => { predict: boolean; meshBoolean: boolean };
  /** Run a linked 3D document's code (a `.3d.tsx`): the graph it declares. Absent → the page's code worker. */
  runCode?: (source: string, fileName: string, files?: Record<string, string>) => Promise<import("@commandagi/document/graph").OpGraph>;
  /**
   * Start the kernel that `observe` reaches before the observe is asked (`EditorSurfaceProps.prepareThreeD`), and the
   * builds of the placed STEP and IGES files in `parts` (the store sends each placed file as soon as it has read it).
   */
  prepare?: (parts?: LinkedParts) => void;
  /**
   * A document session on the 3D service (`./session-client.ts`; docs/local-platform.md § kernels, the document
   * session): how to reach it, whether the document is private, and whether to guess the next version when idle. Null
   * where the builds do not go to a service that holds sessions. The bridge's observe then goes through it: one splice
   * per edit, and only the bodies that changed come back. A placed part is observed the stateless way.
   */
  session?: () => Promise<{ connect: SessionConnect; private: boolean; predict: boolean } | null>;
  /**
   * REBUILD THIS DOCUMENT SOMEWHERE THAT HAS THE B-REP KERNEL, and hand back what it observed.
   *
   * Injected rather than called directly because this package is the portable ENGINE: it may not
   * import `next`, `@/` web internals, or anything that assumes a browser origin (`make
   * check-app-layout` fails the build otherwise). Where the request goes — the api worker, a dev
   * server, a test double — is the host's business and changes per surface; what comes back is this
   * contract, and it is the same everywhere.
   *
   * Absent means no server rebuild is available. That is a real state, not a misconfiguration: an
   * embedded viewer showing a mesh-only document needs no kernel at all ({@link needsServerRebuild}),
   * and routing it through a round trip to be told there was nothing to do would be pure latency.
   * A document that DOES contain solids and finds this absent must fail visibly rather than render
   * as empty — an empty viewport reads as "your part is gone".
   */
  observe?: (
    docText: string,
    digest: string,
    signal?: AbortSignal,
    /** The files the document places ({@link buildRequest}): the service builds them as the document's own bodies. */
    parts?: LinkedParts,
    /**
     * The placement whose file this is, when a placed part is observed on its own: a host that reads through a link
     * observes it by its own path, so its build is kept by its own files (docs/shares.md § a shared design is built once).
     */
    placed?: ExternalPartRef,
    /** The store's revision of the text, and the focus ({@link ObserveAsk}); a host passes both on to the kernel's `observe`. */
    ask?: ObserveAsk,
    /** Each body as soon as the build made it final, before the answer (`./streamed-bodies.ts`): where the place streams. */
    onBody?: (chunk: StreamedBody) => void,
  ) => Promise<ObserveAnswer | StaleBuild | { build: Uint8Array } | null>;
  /**
   * THE LIVE PREVIEW of a draft on the page's own kernel (an operation's panel before Apply): the triangles of the
   * bodies the draft changed since this document's last observe. No round trip and no observation; null where the
   * page cannot run its kernel. `assembly`: the document places files, which the page's kernel kept from the observe `of`
   * names (null when it did not build that observe). Absent → an operation's panel shows no preview.
   */
  preview?: (docText: string, signal?: AbortSignal, of?: string, assembly?: boolean) => Promise<PreviewAnswer | null>;
  /**
   * One of the service's NAMED OPERATIONS — what an observation cannot answer because the answer is unbounded or
   * query-dependent (`eval/src/kernel-ops.ts`): `export` (STEP/IGES), `measure` (exact distance, angle, radius,
   * closest points between entities addressed by body id + index), `drawing` (a hidden-line view). Absent → the
   * editor says the operation needs the 3D service rather than computing a plausible substitute.
   */
  op?: import("@commandagi/appkit-ui/contract").EditorSurfaceProps["threeDOp"];
  /**
   * The semantic diff of the document's file against a version of it (`EditorSurfaceProps.designDiff`): the changes
   * tab lists it and the viewport paints its marks. Absent where the file's drive has neither a host nor the platform to ask.
   */
  designDiff?: import("@commandagi/appkit-ui/contract").EditorSurfaceProps["designDiff"];
  /**
   * The files an assembly places, read from the open document's folder (`../model/page-placed-files.ts`): sent with
   * each named operation ({@link buildRequest}), so an assembly of linked parts is checked, measured and exported
   * whole. Absent → an operation on a document that places files says it cannot read them.
   */
  placedFiles?: PlacedFiles;
  /**
   * `observe` answers through a share link: the link names the document and its placed files and the platform reads
   * them, so the page sends neither (`backend.js` `byLink`). The build is asked for before the placed parts' code runs.
   */
  observeByLink?: boolean;
  /**
   * The materials tables along the open document's search path (`../model/search-path.ts`): its folder's
   * `materials/*.csv`, each folder above it, the user level's. Absent → only the shipped table is known.
   */
  materialTables?: () => Promise<MaterialTable[]>;
  /**
   * A file by a ref from the open document (`../model/search-path` readRef: a path from its folder, the user level's
   * or `cloud://home/user-commandagi/global`): the captured places a `<capture src>` names. Absent → only CommandAGI's capture folders,
   * through the ground door, are drawn.
   */
  readRef?: (ref: string) => Promise<Uint8Array | null>;
  /**
   * Create or replace a file by a path from the open document's folder (the host's `writeSibling`): a font a person
   * adds for a sketch's text. Absent → nothing can be added beside the document.
   */
  writeSibling?: (path: string, data: Uint8Array, contentType?: string) => Promise<void>;
  /** The names of the files in a folder by a path from the document's folder (the host's `listFolder`); absent where it cannot list. */
  listFolder?: (path: string) => Promise<string[] | null>;
  /**
   * The device definitions the document's checks name, each read as its `process` block (the `check` op's `devices`).
   * `parts`: the files it places, whose parts its process check judges where they are placed.
   */
  checkDevices?: (doc: ThreeDDocument, parts?: LinkedParts) => Promise<CheckDevices>;
  /**
   * THE ROLL-UP OF EACH DESIGN THIS DOCUMENT NAMES, priced by the drive's host (`commandagi check`'s own function):
   * each `<item ref>` (a ref by this document's folder) and each process flow, at the quantities its roll-up needs.
   * Absent → those lines stay pending, and the Checks tab says how many.
   */
  designRollups?: (
    items: { ref: string; flow?: boolean; quantities: number[] }[],
  ) => Promise<import("@commandagi/appkit-ui/contract").DesignRollupAnswer[]>;
}

/**
 * What one of the service's named operations is sent to build `doc`: its text, and the files it places
 * (`../model/placed-parts.ts`, the rule the api worker and the local host's tools follow too). Throws the reason when a
 * placed file cannot be read or given to the kernel.
 */
export async function buildRequest(host: Pick<ThreeDPartHost, "placedFiles"> | null | undefined, doc: ThreeDDocument): Promise<{ docText: string; parts?: LinkedParts }> {
  const docText = serializeDocument(doc);
  if (!placesFiles(doc)) return { docText };
  if (!host?.placedFiles) throw new Error("this document places files as parts, and this surface cannot read them for the 3D service");
  return placedRequest(doc, host.placedFiles);
}

/**
 * What the `check` op is sent to judge `doc` (`buildRequest`, and the device definitions its manufacturability checks
 * name and the rows of the search path's materials tables, as `commandagi check` sends them): the service has no files.
 */
export async function buildCheckRequest(
  host: Pick<ThreeDPartHost, "placedFiles" | "checkDevices" | "materialTables"> | null | undefined,
  doc: ThreeDDocument,
): Promise<{ docText: string; parts?: LinkedParts; devices?: CheckDevices; materials?: EngineeringMaterial[]; notMeasured?: LeftOutPlacement[] }> {
  // A placed mesh is left out of the check's build and named in its report (`withNotMeasured`), never a refusal.
  const leftOut: LeftOutPlacement[] = [];
  const request = !placesFiles(doc) ? { docText: serializeDocument(doc) } : host?.placedFiles ? await placedRequest(doc, host.placedFiles, undefined, leftOut) : await buildRequest(host, doc);
  const devices = host?.checkDevices ? await host.checkDevices(doc, request.parts) : {};
  const materials = host?.materialTables ? materialRows(await host.materialTables().catch(() => [])).rows : [];
  return { ...request, ...(Object.keys(devices).length ? { devices } : {}), ...(materials.length ? { materials } : {}), ...(leftOut.length ? { notMeasured: leftOut } : {}) };
}

/**
 * A host's `observe` answer as the store reads it: a share door's compact build decoded (docs/embeds.md § the build
 * answer), off the page's thread where a mesh worker runs (`../model/mesh-off-thread.ts`). The build is of the file the
 * page read, at its path: the digest is the page's own. `placed`: the answer is a placed part's, which the store draws
 * from its meshes and its errors only (`loadParts`), so its observation is decoded without its bodies.
 */
export async function observedAnswer(answer: ObserveAnswer | StaleBuild | { build: Uint8Array } | null, digest: string, placed = false): Promise<ObserveAnswer | null> {
  if (!answer) return answer;
  const stale = "stale" in answer && answer.stale ? { stale: true as const, ...(answer.fresh ? { fresh: Promise.resolve(answer.fresh).then((a) => observedAnswer(a, digest, placed)) } : {}) } : {};
  if (!("build" in answer)) return { ...answer, ...stale } as ObserveAnswer;
  const { observation, meshes } = await decodeOffThread(answer.build, { bodies: !placed });
  return { observation: { ...observation, digest }, meshes, ...stale };
}

/**
 * A kept build (`packages/appkit/workbench/kept-builds.js`: the 3D service's compact build of a model that ships) as the
 * `observe` answer `observedAnswer` reads: a share door's answer, its manifest empty. Handed over bare, every kept build
 * was refused as "not a 3D build answer", and a factory drew only the units whose models it built itself (Factory C: 29
 * of 188, 2026-11-22).
 */
export const keptAnswer = (build: Uint8Array | null): { build: Uint8Array } | null => (build ? { build: encodeAnswer([], build) } : null);

/** A share door's last build as the page's client answers it (backend.js `observeShared`): the second ask is `fresh`. */
type StaleBuild = { build: Uint8Array; stale?: true; fresh?: Promise<ObserveAnswer | { build: Uint8Array } | null> };

/** The host as the store reads it: `observe` answers decoded (a binary build is decoded by the bridge). */
export type BridgedHost = Omit<ThreeDPartHost, "observe"> & {
  observe?: (docText: string, digest: string, signal?: AbortSignal, parts?: LinkedParts, placed?: ExternalPartRef, ask?: ObserveAsk, onBody?: (chunk: StreamedBody) => void) => Promise<ObserveAnswer | null>;
};

/** A pane owns its host lifetime; closing another pane cannot cancel its requests. */
export function createThreeDPartHostBridge() {
  let host: BridgedHost | null = null;
  let hostLifetime: AbortController | null = null;

  function setThreeDPartHost(next: ThreeDPartHost | null): () => void {
    hostLifetime?.abort();
    const lifetime = new AbortController();
    hostLifetime = lifetime;
    // The pane's document session, opened by its first observe; after it could not be reached, the stateless observe
    // for a while (each dial waits its backoff).
    let session: Promise<DocumentSession | null> | null = null;
    let downUntil = 0;
    const sessionOf = (): Promise<DocumentSession | null> => {
      if (!next?.session || Date.now() < downUntil) return Promise.resolve(null);
      return (session ??= next.session().then(
        (c) => (c && !lifetime.signal.aborted ? new DocumentSession(c.connect, { private: c.private, predict: c.predict, attempts: 3, backoff: [50, 200] }) : null),
        () => null,
      ));
    };
    lifetime.signal.addEventListener("abort", () => void session?.then((s) => s?.close()), { once: true });
    const registered = next
      ? {
          ...next,
          ...(next.optimize
            ? {
                optimize: async (text: string, signal?: AbortSignal) => {
                  const combined = signal
                    ? AbortSignal.any([signal, lifetime.signal])
                    : lifetime.signal;
                  combined.throwIfAborted();
                  const result = await next.optimize!(text, combined);
                  combined.throwIfAborted();
                  return result;
                },
              }
            : {}),
          ...(next.observe
            ? {
                // A share's door answers one compact build (docs/embeds.md § the build answer), decoded here.
                observe: async (text: string, digest: string, signal?: AbortSignal, parts?: LinkedParts, placed?: ExternalPartRef, ask?: ObserveAsk, onBody?: (chunk: StreamedBody) => void): Promise<ObserveAnswer | null> => {
                  const held = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
                  const s = placed || next.observeByLink ? null : await sessionOf();
                  if (s)
                    try {
                      return await s.observe(text, digest, held, parts, ask, onBody);
                    } catch (e) {
                      // A private document's refusal stands: it is not sent another way.
                      if (!(e instanceof SessionUnavailable) || e.reason === "private") throw e;
                      s.close();
                      session = null;
                      downUntil = Date.now() + 30_000;
                    }
                  return observedAnswer(await next.observe!(text, digest, held, parts, placed, ask, onBody), digest, !!placed);
                },
              }
            : {}),
        }
      : null;
    // `observe` is the wrapped one above, which decodes.
    host = registered as BridgedHost | null;
    return () => {
      lifetime.abort();
      if (host === registered) host = null;
    };
  }

  function getThreeDPartHost(): BridgedHost | null {
    return host;
  }

  return { set: setThreeDPartHost, get: getThreeDPartHost };
}
export type ThreeDPartHostBridge = ReturnType<typeof createThreeDPartHostBridge>;

/** Default bridge for headless callers. React panes create their own bridge. */
export const defaultThreeDPartHostBridge = createThreeDPartHostBridge();
export const setThreeDPartHost = defaultThreeDPartHostBridge.set;
export const getThreeDPartHost = defaultThreeDPartHostBridge.get;
