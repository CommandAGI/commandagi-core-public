/**
 * THE PART A STUDY NAMES, built as the 3D editor builds it: its file run in the code sandbox (its code parts too), its
 * solids rebuilt by the 3D service through the editor's own store (a headless one, as the 3D app's preview does), and
 * its tessellation read as faces the study mode picks (`./model.ts` `bodyFaces`). The STEP the study runs on is
 * exported from the document this rebuild evaluated (`docText`), so the faces picked here are the faces meshed there.
 */
import { runInWorker, workerCodeRun } from "@commandagi/document/code";
import { serializeDocument } from "@commandagi/3d-core/io";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import type { BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import { codeDocument } from "../ui/model/code-document";
import { emptyThreeD } from "../ui/model/code-source";
import { linkedPartSource } from "../ui/model/linkedPartSource";
import { renderMeshes } from "../ui/model/render-meshes";
import { createDocumentStore } from "../ui/store/document";
import { buildRequest, createThreeDPartHostBridge } from "../ui/store/hostBridge";
import { pagePlacedFiles } from "../ui/model/page-placed-files";
import type { LinkedParts } from "../ui/model/placed-parts";
import { bodyFaces, type PartBody } from "./model";

export interface BuiltPart {
  bodies: PartBody[];
  /** The document the 3D service rebuilt, as its text. */
  docText: string;
  /**
   * What the service's operations on the part are sent (`export` turns it into the STEP, `faces` answers the picks):
   * the document and the files it places. Asked once; throws when a placed file cannot be read or given to the kernel.
   */
  request(): Promise<{ docText: string; parts?: LinkedParts }>;
  /** The part file's text (its content id goes into the sweep's evidence). */
  text: string;
  /** Each feature the rebuild could not make, with the kernel's reason. */
  errors: string[];
}

type Observe = (docText: string, digest: string, signal?: AbortSignal) => Promise<{ observation: DocumentObservation; meshes: BodyMeshTransfer[] } | null>;

/**
 * Build the part `name` (a path from the study's folder) whose file holds `text`. `readSibling` reads beside the study;
 * `observe` is the 3D service's rebuild. Throws the rebuild's own reason when it fails; `bodies` is empty when the part
 * has no solid.
 */
export async function buildPart(
  name: string,
  text: string,
  readSibling: (path: string) => Promise<ArrayBuffer | null>,
  observe: Observe | undefined,
  /** The address and version of a file by a path from the study's folder: a placed STEP file then goes to a cloud place by its address. */
  naming: { addressOf?: (path: string) => string | null; versionOf?: (path: string) => Promise<string | null> | string | null } = {},
): Promise<BuiltPart> {
  const dir = name.includes("/") ? name.slice(0, name.lastIndexOf("/") + 1) : "";
  const besidePart = async (path: string) => {
    const b = await readSibling(dir + path).catch(() => null);
    return b ? new Uint8Array(b) : null;
  };
  // Opening never writes: the part is only read here.
  const refuse = async () => {};
  const doc = await codeDocument({
    fileName: name,
    read: async () => text,
    write: refuse,
    readFile: besidePart,
    writeFile: refuse,
    evaluate: async (source) => (await runInWorker({ path: name.split("/").pop() ?? name, source, inputs: {} })).graph,
    codeRun: workerCodeRun((path) => readSibling(dir + path)),
    current: () => emptyThreeD("part"),
    show: () => {},
    refused: () => {},
    failed: () => {},
  }).open();
  const parts = linkedPartSource({ readSibling: (path: string) => readSibling(dir + path) });
  const store = createDocumentStore(createThreeDPartHostBridge());
  store.hostBridge.set({
    resolvePart: parts.resolvePart,
    resolveCompanion: (ref, uri) => parts.resolveCompanionByPath(ref, uri),
    runCode: async (source, fileName) => (await runInWorker({ path: fileName.split("/").pop() ?? fileName, source, inputs: {} })).graph,
    ...(observe ? { observe } : {}),
  });
  try {
    store.setState({ doc });
    await store.getState().init();
    await store.getState().loadParts();
    const s = store.getState();
    if (s.kernelStatus === "error" && s.kernelError) throw new Error(s.kernelError);
    if (s.rebuildFailure) throw new Error(s.rebuildFailure.message);
    const result = s.rebuildResult;
    if (!result) return { bodies: [], docText: serializeDocument(doc), request: async () => ({ docText: serializeDocument(doc) }), text, errors: [] };
    const bodies = renderMeshes(result).map(({ id, mesh }) => ({ id, mesh, faces: bodyFaces(id, mesh) }));
    // The service's operations on the part (its STEP, its faces) build it with the files it places, read beside it.
    const placed = { placedFiles: pagePlacedFiles((path: string) => readSibling(dir + path), naming.addressOf && ((path: string) => naming.addressOf!(dir + path)), naming.versionOf && ((path: string) => naming.versionOf!(dir + path))) };
    let asked: ReturnType<typeof buildRequest> | null = null;
    return {
      bodies,
      docText: serializeDocument(result.doc),
      request: () => (asked ??= buildRequest(placed, result.doc)),
      text,
      errors: Object.entries(result.errors ?? {}).map(([id, m]) => `${id}: ${m}`),
    };
  } finally {
    store.dispose();
  }
}
