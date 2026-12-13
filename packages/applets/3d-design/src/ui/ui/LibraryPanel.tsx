import { useCallback, useEffect, useRef, type DragEvent } from "react";
import { addExternalPart } from "@commandagi/3d-core/assembly";
import { identityPlacement } from "@commandagi/3d-core/types";
import { LINKED_MODEL_EXTENSIONS, linkedModelFormat } from "@commandagi/3d-core/linked-assets";
import { toastError } from "@commandagi/appkit-ui";
import { LIBRARY_DEVICE_TYPE, LIBRARY_DRAG_TYPE, libraryPartName } from "../../../../../domain/world/library.js";
import { isPerson, placePerson } from "../model/personPlacement";
import { useDocumentStore } from "../store/context";
import { useThreeDHost } from "./host";
import { useTranslations } from "../../messages";

/** What the 3D document places by ref: every format a linked part is read as. */
const ACCEPTS = LINKED_MODEL_EXTENSIONS.map((e) => `.${e}`);

/** How long a placement is watched for its outcome (a large linked part is read and built in this time). */
const OUTCOME_MS = 180_000;

/**
 * Place the file at `address` in the document by its ref (docs/regions.md § the library): an `<externalPart>` whose
 * `path` is the ref from this document's folder, or the address on another drive. Never a copy: the part is read
 * where it is, and a change of that file shows here. A drop places it where it meets the ground under the pointer.
 *
 * A device whose definition is a person (its base floats and it declares a skinned model's look: personPlacement
 * isPerson) is placed as a person instead (docs/formats.md § a person in the scene): a robot of the document's scene
 * with its humanoid routine, its feet where it was dropped, facing the view. Play moves it; the view draws it skinned.
 *
 * A placement never draws nothing silently: what the editor cannot place (not a model, a device with no 3D model)
 * is refused by name, and a placed part that cannot be read or built says why in a toast, as the part's properties do.
 */
export function useLibraryInsert(): {
  insert: (address: string, at?: [number, number, number], device?: string, feet?: [number, number, number]) => void;
  dragOver: (e: DragEvent) => void;
  drop: (e: DragEvent) => void;
} {
  const useStore = useDocumentStore();
  const host = useThreeDHost();
  const t = useTranslations("editors.3d-design.library");
  const placeModel = useCallback(
    (address: string, at?: [number, number, number]) => {
      if (!host.canEdit) return;
      const fileName = address.split("/").pop() ?? address;
      const importer = linkedModelFormat({ fileName });
      if (!importer) {
        toastError(/(^|\/)definition\.[a-z]+$/i.test(fileName) ? t("noModel", { name: libraryPartName(address) }) : t("notAModel", { name: fileName }));
        return;
      }
      const name = libraryPartName(address);
      const st = useStore.getState();
      const placed = addExternalPart(st.doc, {
        path: host.refTo ? host.refTo(address) : address,
        importer,
        name,
        ...(at ? { placement: { ...identityPlacement(), position: at.map((v) => Math.round(v)) as [number, number, number] } } : {}),
      });
      st.commitDoc(placed.doc);
      watchOutcome(useStore, placed.feature.id, (reason) => toastError(t("notDrawn", { name, reason })));
    },
    [host, useStore, t],
  );
  const insert = useCallback(
    (address: string, at?: [number, number, number], device?: string, feet?: [number, number, number]) => {
      if (!host.canEdit) return;
      const read = device ? host.designRuns?.definition?.(device) : undefined;
      if (!device || !read) return placeModel(address, at);
      void read.then(
        (definition) => {
          if (!isPerson(definition)) return placeModel(address, at);
          const st = useStore.getState();
          const m3 = (feet ?? at ?? [0, 0, 0]).map((v) => v / 1000) as [number, number, number];
          st.commitDoc(placePerson(st.doc, { device: host.refTo ? host.refTo(device) : device, at: m3, yaw: towardViewer(useStore) }).doc);
        },
        () => placeModel(address, at),
      );
    },
    [host, useStore, placeModel],
  );
  const dragOver = useCallback(
    (e: DragEvent) => {
      if (!host.canEdit || !e.dataTransfer.types.includes(LIBRARY_DRAG_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "link";
    },
    [host.canEdit],
  );
  const drop = useCallback(
    (e: DragEvent) => {
      const address = e.dataTransfer.getData(LIBRARY_DRAG_TYPE);
      if (!address) return;
      e.preventDefault();
      const device = e.dataTransfer.getData(LIBRARY_DEVICE_TYPE) || undefined;
      const views = useStore.viewport.all();
      const at = views.map((v) => v.groundPointAt(e.clientX, e.clientY)).find(Boolean) ?? undefined;
      // A person stands on what is under the pointer (a floor, a table); a part meets the ground.
      const feet = device ? (views.map((v) => v.surfacePointAt(e.clientX, e.clientY)).find(Boolean) ?? undefined) : undefined;
      insert(address, at, device, feet);
    },
    [insert, useStore],
  );
  return { insert, dragOver, drop };
}

/** The heading (radians about z) from the document's origin toward the view's camera: a placed person faces the viewer. */
function towardViewer(useStore: ReturnType<typeof useDocumentStore>): number {
  const v = useStore.viewport.all()[0]?.getViewVectors().toViewer;
  return v && Math.hypot(v[0], v[1]) > 1e-6 ? Math.atan2(v[1], v[0]) : 0;
}

/**
 * Watch a placed part until it is drawn or it is known that it will not be: a linked file that does not read or
 * decode (`partLoadIssues`), or a part the rebuild refused (`rebuildResult.errors`), is said by `fail(reason)`.
 */
function watchOutcome(useStore: ReturnType<typeof useDocumentStore>, id: string, fail: (reason: string) => void) {
  type S = ReturnType<typeof useStore.getState>;
  let done = false;
  const stop = () => {
    done = true;
    unsubscribe();
    clearTimeout(timer);
  };
  const decide = (s: S) => {
    if (done) return;
    if (!s.doc.features[id]) return stop();
    const issue = s.partLoadIssues?.[id];
    const error = s.rebuildResult?.errors?.[id];
    if (issue?.severity === "error") {
      stop();
      return fail(issue.message);
    }
    if (error && !/not loaded yet/.test(error)) {
      stop();
      return fail(error);
    }
    const drawn = s.rebuildResult && !error && (s.rebuildResult.meshBodies.some((m) => m.featureId === id || m.id.startsWith(`${id}/`)) || s.rebuildResult.meshes.some((m) => m.featureIds.includes(id)));
    if (drawn) stop();
  };
  const unsubscribe = useStore.subscribe(decide);
  const timer = setTimeout(stop, OUTCOME_MS);
  decide(useStore.getState());
}

/** The Library tab: the shell's library (folders from the settings, files from their drives), taking 3D models. */
export function LibraryPanel() {
  const host = useThreeDHost();
  const t = useTranslations("editors.3d-design.library");
  const { insert } = useLibraryInsert();
  const el = useRef<HTMLDivElement>(null);
  const insertRef = useRef(insert);
  insertRef.current = insert;
  // The open document is not offered to itself: its ref from its own folder is its name.
  const self = useRef<(address: string) => boolean>(() => false);
  self.current = (address) => !!host.refTo && host.refTo(address) === host.fileName;
  const mount = host.mountLibrary;
  useEffect(() => {
    if (!mount || !el.current) return;
    return mount(el.current, { accepts: ACCEPTS, onInsert: (address, o) => insertRef.current(address, undefined, o?.device), hide: (address) => self.current(address) });
  }, [mount]);
  if (!mount) return <div className="muted p-2 text-xs">{t("unavailable")}</div>;
  return <div ref={el} className="threed-library" />;
}
