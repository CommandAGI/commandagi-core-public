/**
 * `<GeoeconomicsApplet/>` — the applet ROOT, an experiment studio (docs/product/EXPERIMENT_STUDIOS.md), as a
 * workbench editor.
 *
 * It is mounted on ONE file: the `.geo.tsx` project manifest a pane opened (in the web app, the node
 * `/app/geoeconomics/<node…>` addressed, resolved by `AppDocumentRoute`). The folder containing that manifest is
 * the project root, and everything in it stays a real file of the project.
 *
 * What this file does is exactly three things: boot the store on this document (over the pane's files,
 * `WorkbenchGeoHost`), put the project's name in the pane header, and mount {@link GeoStudio} inside
 * `PageFrame` (FocusFrame onto the shell) so the studio's left/right/bottom panels become the pane's dock tabs.
 * Renaming is the explorer's (the pane follows the file), so there is no in-header rename field.
 */
import { useEffect, useMemo, useRef } from "react";
import { Icons } from "@commandagi/ui";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { PageFrame } from "@commandagi/appkit-ui/webFrame";
import { registerStudioTemplates } from "@commandagi/studio";
import { GEO_TEMPLATES } from "./lib/templates";
import {
  useGeo,
  useGeoStore,
  createGeoStore,
  activateGeoStore,
  GeoStoreProvider,
} from "./lib/store";
import { WorkbenchGeoHost } from "./lib/host";
import { GeoStudio } from "./GeoStudio";

// The studio's templates, offered on an empty project (the shell reads the registry).
registerStudioTemplates(GEO_TEMPLATES);

/** The workbench editor: one `.geo.tsx` geo project in a pane (apps.json → bundled `geoeconomics`). */
export default function GeoeconomicsApplet(props: EditorSurfaceProps) {
  // One store per pane (two panes may show two projects, or one project twice); the pane last used is the one the
  // agent tools act on. React events bubble through the frame's portals (the docked panels), so any press counts.
  const store = useMemo(() => createGeoStore(), []);
  return (
    <GeoStoreProvider store={store}>
      <div
        className="contents"
        onPointerDownCapture={() => activateGeoStore(store)}
        onFocusCapture={() => activateGeoStore(store)}
      >
        <PageFrame
          kind="geoeconomics"
          fileName={props.fileName}
          onExit={props.onClose}
          frame={{
            headerExtra: (
              <span className="flex min-w-0 items-center gap-2">
                <Icons.Globe className="text-muted hidden h-4 w-4 shrink-0 sm:block" />
              </span>
            ),
          }}
        >
          <GeoProjectSurface surface={props} />
        </PageFrame>
      </div>
    </GeoStoreProvider>
  );
}

function GeoProjectSurface({ surface }: { surface: EditorSurfaceProps }) {
  const init = useGeo((s) => s.init);
  const geoStore = useGeoStore();
  const latest = useRef(surface);
  latest.current = surface;
  // The store names its manifest by the path it opened with, for as long as it is mounted. A first save or a rename
  // changes the file's name and not this id: the manifest is read and written through the pane's own doors
  // (`source.read`, `onSave`), which follow the file, and every other file by its path from the manifest's folder.
  const path = useRef(surface.fileId).current;
  const root = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const host = useMemo(() => new WorkbenchGeoHost(() => latest.current, path, root), [path, root]);

  // Boot the store on THIS document (read the manifest, restore its workspace, start the fs watch).
  useEffect(() => {
    void init({
      nodeId: path,
      name: surface.fileName,
      path,
      root,
      // A read-only project is not the viewer's to save into (the workspace write is skipped, as it was
      // for somebody else's project).
      foreign: surface.canEdit === false || !surface.writeSibling,
      host,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [init, host]);

  // Persist the workspace when leaving the applet.
  useEffect(() => () => void geoStore.getState().persistWorkspace(), [geoStore]);

  return <GeoStudio fileId={path} fileName={surface.fileName} ownerScope={undefined} surface={surface} />;
}
