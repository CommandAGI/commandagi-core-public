// The 3D ProjectResolver — pure + server-safe, self-registering on import (the registration
// convention in docs/architecture/platform/EDITORS.md: a resolver that parses text only lives next to its model and
// registers itself). It turns an assembly's linked-part references into typed `FileRef`s so the
// resolution engine pulls the part files into the editor's ProjectBundle.
//
// An assembly (a `.3d.tsx`) references part files two ways:
//   • 3D documents in code (`.3d.tsx`) → `FileRef { role:"part" }` (resolved + read by this same resolver)
//   • linked foreign solids → `FileRef { role:"part", importer:"step" }` (resolved, then imported)
// Both come from the document's `ExternalPartRef` features (so they round-trip through the feature
// graph + the agent's `threed_*` tools). Parts re-resolve on open — editing a part propagates everywhere.

import {
  registerResolver,
  type FileRef,
  type ProjectResolver,
  type RefFileMeta,
} from "@commandagi/document/references";
import type { ThreeDDocument, ExternalPartRef } from "@commandagi/3d-core/types";
import { fabricationRefs } from "@commandagi/3d-core/fabrication";
import { featureList } from "@commandagi/3d-core/feature-graph";
import { isForeignLinkedModel, linkedModelFormat } from "@commandagi/3d-core/linked-assets";
import { linkedPartPath } from "./ui/model/linkedPartSource";

import { scanJsx } from "@commandagi/document/code/jsx-source";
import { sourceLanguage } from "@commandagi/document/code/source-map";

/**
 * What a `.3d.tsx`'s text says about other files, read from its elements' LITERAL attributes without running it:
 * each `<externalPart>` element (a linked part) and the `<slot name="fabrication">` (its outputs). `null` when the
 * text is not JSX this can read.
 *
 * Read, not run, because a resolver is pure and synchronous (`resolveProject` runs it on every file of kind `3d`
 * it reads blind). An attribute the code computes is not a literal and is not seen here; the OPEN path runs the
 * file for real and has somewhere to put an error. "This text declares no references" is a real answer, and the
 * caller's response to it (declare none) is correct rather than a guess.
 *
 * It is also the layer that cannot be loud even if it wanted to be — a throw is swallowed by
 * `resolveProject`'s `catch`, as {@link partRefToFileRef} documents.
 *
 * Only a JSX file is read here. Where a Python or Rust file's elements are is known only from its run (its map is
 * `graph.meta.sourceMap`, made by Python's `ast` or Rust's `syn` in the sandbox), and a resolver does not run code:
 * a `.3d.py` or `.3d.rs` declares no references to this read. The OPEN path runs it and resolves its linked parts.
 */
function parseDoc(text: string | null): ThreeDDocument | null {
  if (!text) return null;
  try {
    const features: Record<string, ExternalPartRef> = {};
    let fabrication: unknown;
    for (const el of scanJsx(text)) {
      const props = Object.fromEntries(el.props.filter((p) => p.literal).map((p) => [p.name, p.value]));
      if (el.tag === "externalPart" && typeof props.id === "string")
        features[props.id] = { ...props, type: "externalPart" } as unknown as ExternalPartRef;
      else if (el.tag === "slot" && props.name === "fabrication") fabrication = props.value;
    }
    return { features, ...(fabrication ? { fabrication } : {}) } as unknown as ThreeDDocument;
  } catch {
    return null;
  }
}

/**
 * Build the typed FileRef for one linked-part feature.
 *
 * Foreign inputs carry an importer (solid or mesh interchange, or a KiCad board converted on open);
 * a link to a 3D document is to its `.3d.tsx`. The format is inferred from the filename so path-only EDA/KiCad
 * model refs do not need to duplicate format metadata — but an extension nothing recognises yields NO
 * `kind` and NO `importer` rather than a guess. A kind-less ref still pulls the bytes into the
 * bundle (the engine classifies the resolved file from its own name); what it no longer does is TELL the
 * bundle those bytes are a 3D document. The refusal itself lands one layer down, in `resolveLinkedModel`
 * via `requireLinkedModelFormat`, and surfaces per component through the store's `partLoadIssues`.
 *
 * This function does NOT throw on an unknown format, and that is not timidity: `resolveProject`
 * (`@commandagi/document/references`) wraps `resolver.references()` in `try { … } catch { refs = [] }`,
 * so a throw here would be swallowed AND would drop every other component's reference with it — the same
 * silent failure this change exists to remove, amplified from one component to the whole assembly.
 */
export function partRefToFileRef(part: ExternalPartRef): FileRef {
  const format = linkedModelFormat(part);
  // A reference is a path from the folder of the file that holds it: a `fileName` that is a path
  // (`../models/board.step`, `tiles/R1.3d.tsx`) is read from there, as `path` is, at every depth of a nest
  // (`resolveProject` resolves each file's references from that file). A bare name is looked up by name.
  const relative = part.path ?? (part.fileName?.includes("/") ? linkedPartPath({ fileName: part.fileName }) : null);
  const base = {
    role: "part",
    locator: relative
      ? ({ by: "relative", path: relative } as const)
      : ({ by: "name", name: part.fileName ?? "", scope: "accessible" } as const),
    // Missing-is-OK is about the FILE not being found (the engine reports it in `bundle.unresolved`).
    // It never stood in for an unreadable format, and now it cannot: an unknown format is an error on
    // the component itself, whether or not the file resolves.
    optional: true,
  };
  if (!format) return base;
  const foreign = isForeignLinkedModel(format);
  return {
    ...base,
    kind: foreign ? "model" : "3d",
    ...(foreign ? { importer: format } : {}),
  };
}

/** Extract every reference a 3D document declares: its linked assembly parts (upstream inputs) AND its
 *  fabrication outputs (downstream `.gcode`/`.cam.tsx`/mesh links, role "fabrication"). */
export function threeDReferences(doc: ThreeDDocument): FileRef[] {
  const refs: FileRef[] = [];
  // Presentation order, because this list is READ by a human in the references panel and a stable,
  // authored sequence is the useful one. It is a projection either way — a reference set has no order
  // of its own, and nothing downstream depends on this one.
  for (const f of featureList(doc)) {
    if (f.type === "externalPart") refs.push(partRefToFileRef(f));
  }
  refs.push(...fabricationRefs(doc));
  return refs;
}

export const threeDResolver: ProjectResolver = {
  kinds: ["3d"],
  references(file: RefFileMeta, text: string | null): FileRef[] {
    // The design call of 2026-10-25, kept: the scan stays JSX-only, and a JavaScript reader of Python or Rust would
    // be a second parser of a language its SDK already parses. The run is the scan there; the open path resolves the
    // parts (read beside the file). `docs/next.md` §12; `references.test.ts` holds both halves.
    const language = sourceLanguage(file.name ?? "");
    if (language === "py" || language === "rs") return [];
    const doc = parseDoc(text);
    if (!doc) return [];
    return threeDReferences(doc);
  },
};

registerResolver(threeDResolver);
