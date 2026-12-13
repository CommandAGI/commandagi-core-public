// <CloudArchitectApplet/> — the applet ROOT. In the web app it was mounted by `/app/cloud-architect/<node…>` once the
// document shell resolved the folder the URL addressed (docs/product/APP_URLS.md A18); in the workbench a `.tf`
// opened in a pane mounts it over that file's folder. It mounts INSIDE the shell (does not replace it), through
// PageFrame (FocusFrame onto the shell):
//   • LHS tabs (Files / Resources / Providers) → the shell's left region  (navigation · assets)
//   • Center  (the architecture diagram)       → this component's own content (primary canvas)
//   • RHS tabs (Properties / AI / Docs)         → the right dock          (inspector → detail)
//   • Bottom  (Plan & diagnostics)              → the shell's bottom pane (logs · execution)
// Holistic→detailed, left→right. Terraform `.tf` files are the source of truth; every surface is a
// projection of the parsed graph. The applet adds no auth/org/persistence of its own.

import { useEffect, useMemo, useRef } from "react";
import { useTranslations } from "./intl";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import {
  PageFrame,
  useFixedLayout,
  useSetHeaderSlot,
} from "@commandagi/appkit-ui/webFrame";
import { usePanels } from "@commandagi/appkit-ui/regions/panels";
import { Button, Icons, LogoLoader } from "@commandagi/ui";
import { useCloud, createCloudStore, CloudStoreProvider } from "./lib/store";
import { ArchitectureCanvas } from "./components/ArchitectureCanvas";
import { FilesPanel } from "./components/left/FilesPanel";
import { ResourcesPanel } from "./components/left/ResourcesPanel";
import { ProvidersPanel } from "./components/left/ProvidersPanel";
import { ImportPanel } from "./components/left/ImportPanel";
import { InspectorPanel } from "./components/right/InspectorPanel";
import { AiPanel } from "./components/right/AiPanel";
import { DocsPanel } from "./components/right/DocsPanel";
import { PlanPanel } from "./components/bottom/PlanPanel";

/** The workbench editor: a `.tf` opened in a pane shows the Terraform stack of its folder (apps.json → `cloud-architect`). */
export default function CloudArchitectEditor(props: EditorSurfaceProps) {
  const latest = useRef(props);
  latest.current = props;
  // This pane's own store, over this pane's files (lib/host.ts): two panes show two stacks without sharing state.
  const store = useMemo(() => createCloudStore({ surface: () => latest.current }), []);
  const path = props.fileId;
  const slash = path.lastIndexOf("/");
  const dir = slash < 0 ? "" : path.slice(0, slash);
  return (
    <CloudStoreProvider store={store}>
      <PageFrame kind="cloud-architect" fileName={props.fileName} onExit={props.onClose}>
        <CloudArchitectApplet
          key={dir}
          project={{ id: `stack:${dir}`, name: dir.split("/").pop() || "project", dir }}
        />
      </PageFrame>
    </CloudStoreProvider>
  );
}

/** The stack a pane shows: the folder's project path (`dir`, `""` for the project itself) and a display name. */
type StackFolder = { id: string; name: string; dir: string };

export function CloudArchitectApplet({ project }: { project: StackFolder }) {
  const t = useTranslations("app.cloud.applet");
  const status = useCloud((s) => s.status);
  const loadError = useCloud((s) => s.loadError);
  const open = useCloud((s) => s.open);
  const persistAll = useCloud((s) => s.persistAll);

  // The folder is the project's: the explorer renames it, and a renamed folder is a different file path, so the
  // pane reopens (the key above) rather than re-pointing a live host.
  const name = project.name;
  const dir = project.dir;

  useFixedLayout(true);

  useEffect(() => {
    void open({ id: project.id, name, dir });
  }, [open, project.id, name, dir]);
  useEffect(
    () => () => {
      void persistAll();
    },
    [persistAll],
  );

  const setHeaderSlot = useSetHeaderSlot();
  useEffect(() => {
    setHeaderSlot(
      <span className="flex min-w-0 items-center gap-2">
        <Icons.Building className="text-muted h-4 w-4 shrink-0" />
        <span className="text-text min-w-0 truncate text-xs">{dir || name}</span>
      </span>,
    );
    return () => setHeaderSlot(null);
  }, [setHeaderSlot, dir, name]);

  // LHS → left region (navigation · explorer · assets).
  usePanels(
    [
      { region: "left", id: "cloud-files", label: t("tabs.files"), content: <FilesPanel /> },
      {
        region: "left",
        id: "cloud-resources",
        label: t("tabs.resources"),
        content: <ResourcesPanel />,
      },
      {
        region: "left",
        id: "cloud-providers",
        label: t("tabs.providers"),
        content: <ProvidersPanel />,
      },
      { region: "left", id: "cloud-import", label: t("tabs.import"), content: <ImportPanel /> },
    ],
    [],
  );

  // RHS → right dock (inspector · AI · docs).
  usePanels(
    [
      {
        region: "right",
        id: "cloud-props",
        label: t("tabs.properties"),
        content: <InspectorPanel />,
      },
      { region: "right", id: "cloud-ai", label: t("tabs.ai"), content: <AiPanel /> },
      { region: "right", id: "cloud-docs", label: t("tabs.docs"), content: <DocsPanel /> },
    ],
    [],
  );

  // The plan (logs · execution · diagnostics) is a right dock tab beside the inspector.
  usePanels(
    [{ region: "right", id: "cloud-plan", label: t("tabs.plan"), content: <PlanPanel /> }],
    [],
  );

  return (
    <div className="h-full min-w-0">
      {status === "ready" ? (
        <ArchitectureCanvas />
      ) : status === "failed" ? (
        // A project that could not be read is NOT an empty project. Saying so — with the reason and a
        // retry — is the difference between "this folder has nothing in it" and "we never looked".
        <div className="grid h-full place-items-center px-6 text-center">
          <div className="flex max-w-sm flex-col items-center gap-3">
            <Icons.Building className="text-muted h-8 w-8" />
            <h1 className="text-text-strong text-base font-semibold">{t("error.title")}</h1>
            <p className="text-text-soft text-sm">{loadError ?? t("error.body")}</p>
            <Button type="button" onClick={() => void open({ id: project.id, name, dir })}>
              {t("error.retry")}
            </Button>
          </div>
        </div>
      ) : (
        <div role="status" aria-label={t("loading")} className="grid h-full min-h-[45vh] place-items-center">
          <LogoLoader size={36} className="text-brand" />
        </div>
      )}
    </div>
  );
}
