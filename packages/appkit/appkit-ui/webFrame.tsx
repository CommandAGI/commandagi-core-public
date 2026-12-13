/**
 * **PageFrame** — an old commandagi web-app page, framed as an editor.
 *
 * Old app pages (the experiment studios, Geoeconomics, Graph, Node Graph, Cloud Architect) did not
 * use {@link FocusFrame}: they contributed their chrome to the Next.js AppShell through its hooks — the
 * header slot and described header controls (`@/components/appHeader`), left and right panels (the panel
 * registry, `./regions/panels`). In the workbench those pages mount in a pane, and there is exactly one seam
 * for chrome: FocusFrame, which the workbench host maps onto its own docks and pane header
 * (`packages/appkit/workbench/react/host.jsx`).
 *
 * So this module is the AppShell's page-facing half, re-implemented over FocusFrame: the page keeps calling
 * `usePanels`, `useHeaderActions`, `useSetHeaderSlot`, … exactly as it did, and the frame
 * hoists what it collects —
 *
 *   left   panels     → FocusFrame `leftPanels` (each a left-dock tab)
 *   right  panels     → `rightTabs` + the active one's content (`setRegionActive("right", id)` picks it)
 *   header slot       → `headerExtra`;  described header controls → `headerActions`
 *
 * Cinema, immersive and fixed-layout claims are accepted and ignored: a pane is always fixed-height, and the
 * workbench owns cinema.
 */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type DependencyList,
  type ReactNode,
} from "react";
import { FocusFrame, type FocusFrameProps } from "./frame";
import {
  PanelRegistryProvider,
  useRegionActiveId,
  useRegionPanels,
  useSetRegionActive,
  type Panel,
} from "./regions/panels";
import type { PanelControl } from "./regions/panelActions";

type HeaderSetters = {
  setSlot: (slot: ReactNode | null) => void;
  setActions: (actions: PanelControl[] | null) => void;
  setTitle: (title: ReactNode | null) => void;
};
const HeaderContext = createContext<HeaderSetters | null>(null);

export type PageFrameProps = {
  /** What FocusFrame calls the surface (`kind`), and the file it shows (`fileName`). */
  kind: string;
  fileName: string;
  onExit: () => void;
  children: ReactNode;
  /** Anything else FocusFrame takes (save state, menu, …); the collected chrome wins over these. */
  frame?: Partial<Omit<FocusFrameProps, "children">>;
};

/** Frames a page: provides the AppShell hooks below and hoists what they collect into FocusFrame. */
export function PageFrame(props: PageFrameProps) {
  return (
    <PanelRegistryProvider>
      <HeaderStore {...props} />
    </PanelRegistryProvider>
  );
}

function HeaderStore(props: PageFrameProps) {
  const [slot, setSlot] = useState<ReactNode | null>(null);
  const [actions, setActions] = useState<PanelControl[] | null>(null);
  const [title, setTitle] = useState<ReactNode | null>(null);
  const setters = useMemo<HeaderSetters>(() => ({ setSlot, setActions, setTitle }), []);
  return (
    <HeaderContext.Provider value={setters}>
      <Hoist {...props} slot={slot} actions={actions} title={title} />
    </HeaderContext.Provider>
  );
}

function Hoist({
  kind,
  fileName,
  onExit,
  children,
  frame,
  slot,
  actions,
  title,
}: PageFrameProps & { slot: ReactNode | null; actions: PanelControl[] | null; title: ReactNode | null }) {
  const left = useRegionPanels("left");
  const right = useRegionPanels("right");
  const rightActive = useRegionActiveId("right");
  const setActive = useSetRegionActive();
  const activeRight = right.find((p) => p.id === rightActive) ?? right[0];
  const headerExtra =
    slot || title || frame?.headerExtra ? (
      <>
        {frame?.headerExtra}
        {slot ?? (typeof title === "string" ? <span className="text-muted text-xs">{title}</span> : title)}
      </>
    ) : undefined;
  return (
    <FocusFrame
      {...frame}
      kind={kind}
      fileName={fileName}
      onExit={onExit}
      leftPanels={left.length ? left.map((p) => ({ id: p.id, label: p.label, icon: p.icon, content: p.content })) : frame?.leftPanels}
      right={activeRight?.content ?? frame?.right}
      rightTabs={right.length ? right.map((p) => ({ id: p.id, label: p.label, icon: typeof p.icon === "string" ? p.icon : undefined })) : frame?.rightTabs}
      rightActiveTab={activeRight?.id ?? frame?.rightActiveTab}
      onRightTabChange={(id) => setActive("right", id)}
      headerExtra={headerExtra}
      headerActions={actions ?? frame?.headerActions}
    >
      {children}
    </FocusFrame>
  );
}

// ── the AppShell hooks a page calls (`@/components/appHeader`) ─────────────────────────────────────────────

export function useSetHeaderSlot(): (slot: ReactNode | null) => void {
  return useContext(HeaderContext)?.setSlot ?? noop;
}
export function useReportPageTitle(): (title: ReactNode | null) => void {
  return useContext(HeaderContext)?.setTitle ?? noop;
}
export function useHeaderActions(actions: PanelControl[] | null, deps: DependencyList): void {
  const setActions = useContext(HeaderContext)?.setActions;
  useEffect(() => {
    if (!setActions) return;
    setActions(actions);
    return () => setActions(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setActions, ...deps]);
}
/** A pane is always a fixed, internally scrolling surface; the workbench owns cinema and immersion. */
export function useFixedLayout(_active = true): void {}
export function useCinemaCapable(_active = true): void {}
export function useImmersive(_active = true): void {}
/** Revealing the right dock is the shell's (a pane's right tabs show while it has focus). */
export function revealRightDock(): void {}

const noop = () => {};
