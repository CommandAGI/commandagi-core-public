"use client";

// The unified LAYOUT-REGION model. There is ONE primitive — a Region (see ./Region.tsx) — instantiated
// for the left sidebar and the right dock. Everything shown in a region is a Panel:
// pure data { region, scope, label, icon, content }. There are NO per-panel code branches anywhere —
// a panel's behavior is entirely its `scope`, and scope is INHERITED from where the panel is
// contributed (ambient), so no caller ever hardcodes "this is the terminal" / "this is the nav".
//
//   - PanelScopeContext defaults to `global` at the app root → the nav + plain-route panels are global.
//   - A tabbed surface (WorkspaceTabsHost) wraps each tab body in `{tab, key: tabId}` → an editor's
//     panels are tab-scoped automatically.
//   - A workspace host wraps itself in `{workspace, key}` → the IDE's tree/terminal/preview inherit
//     workspace scope with zero config.
//
// One evaluator (isScopeActive) decides visibility against the active context the surface publishes.
// Mounted = contributed (a panel's content lives as long as its contributor is mounted, so e.g. the IDE
// terminal's socket survives while the workspace is open); shown = its scope is active AND it's its
// region's active sub-tab.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DependencyList,
  type ReactNode,
} from "react";
import type { PanelControl } from "./panelActions";

export type Region = "left" | "right";

/** When a panel is shown + how long it persists. `global` = always; `workspace` = while its workspace
 *  is the active one (mounted the whole time its workspace is open); `tab` = only while its tab is active. */
export type PanelScope =
  | { kind: "global" }
  | { kind: "workspace"; key: string }
  | { kind: "tab"; key: string };

/** What the active main-content tab is, published by the surface (WorkspaceTabsHost). Off any surface
 *  it's all-null so only global panels show. */
export type ActiveCtx = { tabId: string | null; workspaceKey: string | null };

export type Panel = {
  id: string;
  region: Region;
  scope: PanelScope;
  label: string;
  /** A node, or a string: the name of a shell icon (the workbench's dock tab draws that glyph). */
  icon?: ReactNode;
  content: ReactNode;
  /** Optional NODE label for the region strip tab (e.g. the sidebar Nav tab renders the brand mark
   *  instead of the word "Nav"). Falls back to the text {@link label} when absent, so plain panels
   *  (email folders, editor Layers) keep their string labels with zero changes. */
  tabLabel?: ReactNode;
  /** Sort within a region (lower first). The nav uses a low order so it leads the left strip. */
  order?: number;
  /**
   * Let the REGION scroll this panel's body (`cagi-scroll` + `overflow-y-auto`), instead of the panel
   * doing it itself.
   *
   * Every inspector wants exactly the same wrapper, and before this flag every contributor spelled it
   * out: FocusFrame had a `wrapRight` helper, Files repeated the same six classes inside each of its
   * four panel bodies, and each copy was free to drift (and did). It is opt-IN because the other half of
   * the panels must NOT be scrolled by their host — a terminal, a node graph, a timeline own their
   * viewport and would get a second scrollbar around it.
   */
  scroll?: boolean;
  /** A dot on the region strip's tab: something in the panel waits on the person (a thread's Needs you). */
  dot?: boolean;
  /** Optional dismiss (a dock/drawer close affordance). */
  onClose?: () => void;
  /** Called when this panel becomes the active sub-tab (the strip is clicked to it). Lets a contributor
   *  that shares one content node across sibling panels — an editor whose inspector `right` renders the
   *  active `rightTab` — swap that content in sync with the region strip. */
  onActivate?: () => void;
};

/** A panel as authored by a caller — scope optional (defaults to the ambient PanelScopeContext). */
export type PanelInput = Omit<Panel, "scope"> & { scope?: PanelScope };

/** The one function that interprets scope. No other code branches on scope kind. */
export function isScopeActive(scope: PanelScope, ctx: ActiveCtx): boolean {
  switch (scope.kind) {
    case "global":
      return true;
    case "tab":
      return scope.key === ctx.tabId;
    case "workspace":
      return scope.key === ctx.workspaceKey;
  }
}

const GLOBAL_SCOPE: PanelScope = { kind: "global" };
const scopeDep = (s: PanelScope) => (s.kind === "global" ? "global" : `${s.kind}:${s.key}`);

/** The ambient scope panels inherit. Default global (app root). Surfaces override it around tab bodies
 *  / workspace hosts, so panels get their scope purely from position — never a per-call flag. */
export const PanelScopeContext = createContext<PanelScope>(GLOBAL_SCOPE);
export function PanelScopeProvider({
  scope,
  children,
}: {
  scope: PanelScope;
  children: ReactNode;
}) {
  return <PanelScopeContext.Provider value={scope}>{children}</PanelScopeContext.Provider>;
}

/**
 * WHICH PANEL A BODY IS BEING RENDERED AS.
 *
 * Provided by `RegionBodies` around each panel's content, so anything inside it can publish tools for
 * the row its region already draws (see `./panelActions.ts` for why the body publishes them rather than
 * the contributor). Absent ⇒ this subtree is not a panel body — a full-page editor route, a test — and
 * `usePanelActions` says so instead of pretending a row exists.
 */
export type PanelIdentity = { region: Region; panelId: string };
const PanelIdentityContext = createContext<PanelIdentity | null>(null);
export function PanelIdentityProvider({
  identity,
  children,
}: {
  identity: PanelIdentity;
  children: ReactNode;
}) {
  return <PanelIdentityContext.Provider value={identity}>{children}</PanelIdentityContext.Provider>;
}
export function usePanelIdentity(): PanelIdentity | null {
  return useContext(PanelIdentityContext);
}

type RegistryState = {
  panels: Panel[];
  activeCtx: ActiveCtx;
};
type RegistryActions = {
  register: (ownerId: string, panels: Panel[]) => void;
  unregister: (ownerId: string) => void;
  setActiveCtx: (ctx: ActiveCtx) => void;
  /** Focus a specific sub-tab in a region (the region strip's own clicks, a theater's "Thread details"
   *  button, an editor's ⓘ Details toggle). The Region falls back to the first shown panel otherwise. */
  setRegionActive: (region: Region, id: string) => void;
  /** Publish (or, with `null`, withdraw) one panel's row controls. See `./panelActions.ts`. */
  setPanelActions: (panelId: string, actions: PanelControl[] | null) => void;
};
const EMPTY_STATE: RegistryState = {
  panels: [],
  activeCtx: { tabId: null, workspaceKey: null },
};
const PanelRegistryState = createContext<RegistryState>(EMPTY_STATE);
const PanelRegistryActions = createContext<RegistryActions | null>(null);
/**
 * WHICH SUB-TAB each region is showing — ITS OWN context, for the same reason {@link PanelActionsState}
 * is: the sets of readers are disjoint, and folding them together makes one side's churn the other's
 * re-render.
 *
 * Several surfaces read only the active id (FocusFrame, the theaters) while never
 * caring what the panel LIST is. Sharing `PanelRegistryState` with `panels` re-rendered every one of
 * them on every registration — and a reader that also renders a panel CONTRIBUTOR turns that into a
 * loop. Splitting it is what makes "I only care which tab is up" cost nothing.
 */
const EMPTY_ACTIVE_BY_REGION: Partial<Record<Region, string>> = {};
const PanelRegionActiveState =
  createContext<Partial<Record<Region, string>>>(EMPTY_ACTIVE_BY_REGION);
/**
 * A SEPARATE context from the panel state, deliberately.
 *
 * A live readout is an action (the graph's zoom percentage), so this map changes on every wheel tick.
 * Folding it into `PanelRegistryState` would re-render every consumer of the panel list — the whole
 * shell — once per frame of a pinch. Only the region strip reads this one.
 */
const EMPTY_ACTIONS: Readonly<Record<string, PanelControl[]>> = {};
const PanelActionsState = createContext<Readonly<Record<string, PanelControl[]>>>(EMPTY_ACTIONS);

/**
 * How many times ONE owner may re-register inside one BURST before we call it a loop.
 *
 * TWELVE, and the number is the whole point. It was 32, and 32 never fired against the real loop:
 * React aborts a runaway at 50 NESTED updates, and that loop had two writers alternating (this
 * registry and the app header's `setActions`), so each of them was only around 25 when React gave up
 * — the guard sat just above the ceiling it was supposed to catch things below. A threshold set
 * without checking what it has to beat is decoration.
 *
 * Twelve is still far above anything legitimate: one owner registering twelve times in a single frame
 * means it re-rendered twelve times in that frame, which is not a workspace opening tabs — it is a
 * dependency array rebuilt on every render.
 */
const REGISTER_STORM = 12;

/**
 * The burst window, and it is a CLOCK rather than a frame — which is the whole of a bug that took
 * `/app/email` down after a few minutes in a background tab.
 *
 * The window used to be "until the next `requestAnimationFrame`". **A hidden tab is never painted, so
 * that callback never runs** — and because scheduling was latched behind a `scheduled` flag, no later
 * registration re-armed it either. The counter therefore stopped being per-frame the moment the user
 * switched tabs and became per-LIFETIME: every legitimate re-registration accumulated, and the
 * thirteenth threw. On `/app/email` the mail client re-registers its folder rail whenever the thread
 * counts change (`useEmailLive` refreshes on every socket nudge and every 15s poll), so thirteen
 * arrived in about three minutes of being backgrounded — the page the user came back to had already
 * thrown into `(app)/error.tsx`. The same starvation applies to a frozen, occluded or minimized tab.
 *
 * 100ms is far longer than the synchronous nested-update storm this catches (React aborts at 50 nested
 * updates, all inside one task) and far shorter than any interval at which live data legitimately
 * arrives. Measuring elapsed time needs nothing scheduled, so there is nothing left to starve.
 */
const STORM_WINDOW_MS = 100;

/**
 * THE LOOP BREAKER, and the reason it throws rather than warns.
 *
 * `usePanels` is a controlled effect: it re-registers when the caller's declared `deps` change. Give it
 * a dep that is rebuilt every render — a label bundle, an inline `onActivate`, a `ReactNode` prop — and
 * the registration re-renders every registry consumer, several of which are the contributors
 * themselves (`useRegionShown`, `useRegionActiveId`), which rebuilds the dep, which registers again.
 * The loop is self-sustaining and it cost this shell two live incidents: React eventually throws
 * "Maximum update depth exceeded" from inside {@link flush}, pointing at the registry rather than at
 * the caller whose deps are wrong, and until it does the main thread is pinned — which is what makes
 * clicks and router transitions appear dead.
 *
 * So the registry names the culprit itself. There is no recovery path here on purpose: a shell that
 * silently absorbed the storm would leave the bad deps in place and the page merely slow.
 */
export function newRegisterStorm(now: () => number = Date.now) {
  const bursts = new Map<string, { n: number; startedAt: number }>();
  return {
    count(ownerId: string, list: Panel[]) {
      const t = now();
      const prev = bursts.get(ownerId);
      const burst =
        prev && t - prev.startedAt <= STORM_WINDOW_MS
          ? { n: prev.n + 1, startedAt: prev.startedAt }
          : { n: 1, startedAt: t };
      bursts.set(ownerId, burst);
      // Nothing sweeps this map, so prune the owners whose burst has expired once it grows past any
      // plausible live contributor count. (`unregister` calls `forget`, but a contributor that never
      // unmounts — the shell's own panels — would otherwise sit here forever.)
      if (bursts.size > 256)
        for (const [id, b] of bursts) if (t - b.startedAt > STORM_WINDOW_MS) bursts.delete(id);
      if (burst.n > REGISTER_STORM) {
        bursts.delete(ownerId);
        throw new Error(
          `panel registry: owner "${ownerId}" re-registered ${burst.n} times in ` +
            `${STORM_WINDOW_MS}ms (panels: ${list.map((p) => p.id).join(", ") || "none"}). ` +
            `Its usePanels/usePanel deps change on every render — memoize them.`,
        );
      }
    },
    /** Drop an owner's burst when it unmounts, so its count can never be inherited by a later one. */
    forget(ownerId: string) {
      bursts.delete(ownerId);
    },
  };
}

/** Holds every contributor's panels (keyed by owner) + the active context. One instance at the app root. */
export function PanelRegistryProvider({ children }: { children: ReactNode }) {
  const ownersRef = useRef<Map<string, Panel[]>>(new Map());
  const [panels, setPanels] = useState<Panel[]>([]);
  const [activeCtx, setActive] = useState<ActiveCtx>(EMPTY_STATE.activeCtx);
  const [activeByRegion, setActiveByRegion] = useState<Partial<Record<Region, string>>>({});
  const [panelActions, setPanelActionsState] = useState<Record<string, PanelControl[]>>({});

  // Re-flatten every owner's list — but keep the PREVIOUS array when the result is element-for-element
  // identical. `panels` is the value of a context every dock reads, so a fresh array with the same
  // contents re-renders the whole shell for nothing; and because a contributor's own re-render is what
  // calls `register`, "for nothing" was self-sustaining. Shallow identity is the right comparison: a
  // panel object is rebuilt only when its owner's declared deps changed, which is exactly when the
  // shell does need to re-render.
  const flush = useCallback(() => {
    const all: Panel[] = [];
    for (const list of ownersRef.current.values()) all.push(...list);
    setPanels((prev) =>
      prev.length === all.length && prev.every((p, i) => p === all[i]) ? prev : all,
    );
  }, []);
  const storm = useRef(newRegisterStorm());
  const register = useCallback(
    (ownerId: string, list: Panel[]) => {
      storm.current.count(ownerId, list);
      ownersRef.current.set(ownerId, list);
      flush();
    },
    [flush],
  );
  const unregister = useCallback(
    (ownerId: string) => {
      storm.current.forget(ownerId);
      if (ownersRef.current.delete(ownerId)) flush();
    },
    [flush],
  );
  const setActiveCtx = useCallback(
    (ctx: ActiveCtx) =>
      setActive((prev) =>
        prev.tabId === ctx.tabId && prev.workspaceKey === ctx.workspaceKey ? prev : ctx,
      ),
    [],
  );
  const setRegionActive = useCallback(
    (region: Region, id: string) =>
      setActiveByRegion((prev) => (prev[region] === id ? prev : { ...prev, [region]: id })),
    [],
  );
  const setPanelActions = useCallback((panelId: string, list: PanelControl[] | null) => {
    setPanelActionsState((prev) => {
      if (list === null) {
        if (!(panelId in prev)) return prev;
        const next = { ...prev };
        delete next[panelId];
        return next;
      }
      if (prev[panelId] === list) return prev;
      return { ...prev, [panelId]: list };
    });
  }, []);

  const actions = useMemo<RegistryActions>(
    () => ({ register, unregister, setActiveCtx, setRegionActive, setPanelActions }),
    [register, unregister, setActiveCtx, setRegionActive, setPanelActions],
  );
  const state = useMemo<RegistryState>(() => ({ panels, activeCtx }), [panels, activeCtx]);
  return (
    <PanelRegistryActions.Provider value={actions}>
      <PanelRegistryState.Provider value={state}>
        <PanelRegionActiveState.Provider value={activeByRegion}>
          <PanelActionsState.Provider value={panelActions}>{children}</PanelActionsState.Provider>
        </PanelRegionActiveState.Provider>
      </PanelRegistryState.Provider>
    </PanelRegistryActions.Provider>
  );
}

/**
 * Contribute panels to the shell. Scope defaults to the ambient PanelScopeContext (unless a panel sets
 * its own). `deps` capture what the panels' content/labels render from (a controlled effect: it
 * re-publishes when they change). Cleared on unmount.
 */
export function usePanels(list: PanelInput[], deps: DependencyList): void {
  const ownerId = useId();
  const ambient = useContext(PanelScopeContext);
  const actions = useContext(PanelRegistryActions);
  useEffect(() => {
    const resolved: Panel[] = list.map((p) => ({ ...p, scope: p.scope ?? ambient }));
    actions?.register(ownerId, resolved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerId, actions, scopeDep(ambient), ...deps]);
  // Content updates replace this owner's registration in one flush. Unregister only when the contributor
  // actually unmounts; unregistering and re-registering on every live value (timelines, monitors, media)
  // caused avoidable empty-region flashes and shell churn.
  useEffect(() => () => actions?.unregister(ownerId), [actions, ownerId]);
}

/** Contribute a single panel (or none). */
export function usePanel(panel: PanelInput | null, deps: DependencyList): void {
  usePanels(panel ? [panel] : [], deps);
}

/** Whether a shell/region panel host is mounted above this subtree (so a left rail can hoist into the LHS dock
 *  instead of rendering a second left sidebar inside the main pane). */
export function useHasPanelHost(): boolean {
  return useContext(PanelRegistryActions) !== null;
}

export function useActiveCtx(): ActiveCtx {
  return useContext(PanelRegistryState).activeCtx;
}
export function useSetActiveCtx(): (ctx: ActiveCtx) => void {
  return useContext(PanelRegistryActions)?.setActiveCtx ?? (() => {});
}
/** The registry-remembered active sub-tab id for a region (null → the Region uses the first shown). */
export function useRegionActiveId(region: Region): string | undefined {
  return useContext(PanelRegionActiveState)[region];
}
/** Focus a region's sub-tab from outside (a theater dock button, an editor ⓘ toggle). */
export function useSetRegionActive(): (region: Region, id: string) => void {
  return useContext(PanelRegistryActions)?.setRegionActive ?? (() => {});
}

/**
 * PUBLISH this panel body's controls to the row its region already draws.
 *
 * Returns whether a region CLAIMED them — i.e. whether this subtree is a panel body at all. A surface
 * that mounts the same component outside a region (the full-page `/app/node-graph` route) gets `false`
 * and must draw the same controls itself; the alternative is a component whose toolbar silently
 * disappears depending on where it was mounted. One list of actions, one renderer
 * (`<PanelActionsBar>`), two possible hosts — never two definitions of the toolbar.
 *
 * `deps` follow the same controlled-effect contract as {@link usePanels}: name the values the actions
 * are BUILT from (a camera scale, a toggle), not the array.
 */
export function usePanelActions(actions: PanelControl[], deps: DependencyList): boolean {
  const identity = useContext(PanelIdentityContext);
  const registry = useContext(PanelRegistryActions);
  const panelId = identity?.panelId;
  useEffect(() => {
    if (!panelId || !registry) return;
    registry.setPanelActions(panelId, actions);
    return () => registry.setPanelActions(panelId, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelId, registry, ...deps]);
  return !!identity;
}

/** Every panel's published actions, keyed by panel id (the region strip picks the active one's). */
export function usePanelActionsMap(): Readonly<Record<string, PanelControl[]>> {
  return useContext(PanelActionsState);
}

/** All panels for a region, sorted by order. */
export function useRegionPanels(region: Region): Panel[] {
  const { panels } = useContext(PanelRegistryState);
  return useMemo(
    () => panels.filter((p) => p.region === region).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    [panels, region],
  );
}
