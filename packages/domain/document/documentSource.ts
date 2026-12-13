// WHERE A DOCUMENT'S BYTES LIVE — the seam that stops "a document" and "a Drive file" being the same
// idea.
//
// ## The framing this replaces
//
// Every way of getting at a document was expressed as an ADDRESS in one specific store:
//
//   • `EditorSurfaceProps` (appkit-ui) requires `fileId`, an authenticated Drive content `url`, a
//     `fileName` and a `dir`, and reads neighbours with `readSibling(name)` / `readFileById(id)`. An
//     editor therefore CANNOT be mounted on a document that has not been saved to Drive — there is no
//     path through the contract that does not go through a Drive file id.
//   • `references.ts` locates every cross-document reference `by: "id" | "name" | "path" | "glob" |
//     "stem"` within a `RefScope` of `folder | project | owner | accessible`. Every one of those is a
//     PLACE. A document referring to another document it holds in memory has no locator at all.
//
// None of that is required by what those consumers actually do. An editor needs to READ its bytes,
// WRITE them back, and reach the documents it references. Which store answers is the host's business.
//
// The precedent is already in this package and got it right: `stage/representation-resolver.ts` keys
// deferred assets by `source:key` (`totalsegmentator:liver`) through an INJECTED registry, with no path
// anywhere — which is exactly why the same stage plan resolves identically in the browser and headlessly
// in an eval Lambda. This module is that shape, applied to documents.
//
// ## What a source is
//
// A {@link DocumentSource} is READ + optionally WRITE + optionally RESOLVE-A-NEIGHBOUR. Three methods,
// no ids, no paths, no owners. A Drive-backed host implements it over Drive; a script implements it over
// a `Map`; an eval Lambda implements it over the filesystem — and the editor cannot tell.

/** Raw document bytes. Text is encoded/decoded by the caller that knows the kind. */
export type DocumentBytes = Uint8Array;

/**
 * A reference from one document to another, as the REFERRER states it.
 *
 * Deliberately NOT a locator. `role` is what the target IS to the referrer ("schematic", "part",
 * "texture") and `name` is the referrer's own word for it. Turning that into wherever the bytes actually
 * are is the source's job, and it is the only thing that knows — which is what lets the same document
 * resolve its neighbours from Drive in the browser, from a Map in a script, and from disk in a Lambda.
 */
export interface DocumentRef {
  /** Semantic role — what this document is TO the referrer. Open vocabulary, matches `references.ts`. */
  role: string;
  /** The referrer's own name for the target (a filename it wrote, a logical id it minted). */
  name: string;
}

/**
 * WHERE A DOCUMENT'S BYTES COME FROM, AND GO.
 *
 * Every method is async because some implementations are I/O and none of the callers can tell which.
 * `write` and `resolve` are optional and their ABSENCE IS A REAL STATE, not a degraded one: a read-only
 * source genuinely cannot be written, and a source with no neighbourhood genuinely has none. A caller
 * checks for the method and says so in the UI, rather than calling and interpreting a thrown error —
 * that is the difference between "this document is read-only" and "saving is broken", and the two must
 * never render the same.
 */
export interface DocumentSource {
  /** A stable identity for this source's document, for caching and for telling two sources apart. */
  readonly id: string;
  /** The document's own name, when it has one. Absent for a document that has never been named. */
  readonly name?: string;
  /** Read the document's bytes. Throws if the document cannot be read — never returns empty for absent. */
  read(): Promise<DocumentBytes>;
  /**
   * Write bytes back over the same document. Absent = this source is READ-ONLY, positively.
   *
   * `etag` carries the concurrency token the caller loaded with, where the store has one; a store
   * without them ignores it. A conflicting write REJECTS — it must never silently overwrite, which is
   * the invariant `apps/platform/cloudflare/web-app-worker`'s Code app already enforces with `If-Match` and a 412.
   */
  write?(bytes: DocumentBytes, etag?: string): Promise<{ etag?: string }>;
  /**
   * Resolve a document this one REFERENCES, as another source. Absent = no neighbourhood.
   *
   * Returns `null` when the reference does not resolve, which is distinct from throwing: an optional
   * reference that is simply absent is ordinary (EDA's schematic tab exists only when the `.sch` does),
   * while a reference that exists but cannot be READ is a failure the caller must surface.
   */
  resolve?(ref: DocumentRef): Promise<DocumentSource | null>;
}

/**
 * An in-memory source over a `Map` of name → bytes.
 *
 * The reason this is in the substrate rather than in a test helper: a script that generates documents
 * and passes them to one another is a FIRST-CLASS use of this package, not a testing convenience. With
 * this, a generated document is as complete and as openable as a saved one, and nothing had to touch a
 * filesystem to make it so.
 *
 * The map is shared by every source `resolve` hands back, so a set of generated documents referring to
 * one another resolves exactly as a folder of saved ones would.
 */
export function memoryDocumentSource(
  name: string,
  store: Map<string, DocumentBytes>,
): DocumentSource {
  return {
    id: "memory:" + name,
    name,
    async read() {
      const bytes = store.get(name);
      // Absent is an ERROR, not an empty document. An editor handed zero bytes renders an empty canvas,
      // which reads as "your work is gone" — the failure this package refuses to produce anywhere.
      if (!bytes) throw new Error("no document named " + JSON.stringify(name) + " in this source");
      return bytes;
    },
    async write(bytes) {
      store.set(name, bytes);
      return {};
    },
    async resolve(ref) {
      return store.has(ref.name) ? memoryDocumentSource(ref.name, store) : null;
    },
  };
}

/**
 * A read-only source over one fixed buffer, with no neighbourhood.
 *
 * For a document that arrived as bytes and belongs to nothing — an upload being previewed, a decoded
 * attachment, a fixture. It declares its limits by omitting `write` and `resolve` rather than by
 * throwing from them.
 */
export function bytesDocumentSource(id: string, bytes: DocumentBytes, name?: string): DocumentSource {
  return {
    id,
    ...(name === undefined ? {} : { name }),
    async read() {
      return bytes;
    },
  };
}

/** Can this source be written back to? Ask before offering a Save affordance. */
export function isWritable(source: DocumentSource): boolean {
  return typeof source.write === "function";
}

/** Does this source have a neighbourhood to resolve references against? */
export function hasNeighbourhood(source: DocumentSource): boolean {
  return typeof source.resolve === "function";
}
