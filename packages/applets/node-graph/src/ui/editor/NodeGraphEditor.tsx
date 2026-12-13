"use client";

import * as React from "react";
import { useTranslations } from "../intl";
import { Button, Icons, Sheet, cn } from "@commandagi/ui";
import { toastError } from "@commandagi/appkit-ui/host";
import { track } from "@commandagi/appkit-ui/host";
import { useFormatContext } from "@commandagi/appkit-ui/intl";
import { usePanelActions } from "@commandagi/appkit-ui/regions/panels";
import { PanelActionsBar, useActionRowSpace } from "@commandagi/appkit-ui/regions/PanelActionsBar";
import type { PanelAction } from "@commandagi/appkit-ui/regions/panelActions";
import type {
  NGGraph,
  NGNode,
  NGPreview,
  NGSocketRef,
  NGVariadicSet,
  NodeGraphBinding,
  NodeGraphEditorProps,
  SocketDirection,
} from "../types";
import {
  NODE_WIDTH,
  computeLayout,
  connectedInputs as connectedInputsOf,
  graphBounds,
  needsLayout,
  nodeHeight,
  placeOnFirstEdit,
  socketById,
  socketCenter,
} from "./layout";
import { usePanZoom, type Camera } from "./usePanZoom";
import { NodeBox } from "./NodeBox";
import { Noodle } from "./Noodle";
import { AddMenu } from "./AddMenu";
import { Minimap } from "./Minimap";
import { PreviewCard } from "./PreviewCard";
import { GraphBreadcrumb } from "./GraphBreadcrumb";
import { focusAppliesTo, useGraphFocus } from "../graphFocus";
import { socketPreviewModel, wirePreviewModel, type PreviewCopy } from "../wirePreview";
import { showsTypeMarker, wireTypeStyle } from "../wireStyle";
import { editGate, projectionPrompt, type GraphMutation } from "../graphEditability";
import {
  channelDrop,
  resolveResize,
  portIsWired,
  typesCompatible,
  variadicSetOf,
  useVariadicPortsLabels,
  type ConfirmCopy,
} from "../variadicPorts";

// ── Interaction model ─────────────────────────────────────────────────────────────────────────────

type Interaction =
  | { kind: "pan"; lastX: number; lastY: number }
  | {
      kind: "node";
      ids: string[];
      startWorld: { x: number; y: number };
      orig: Map<string, { x: number; y: number }>;
      moved: boolean;
    }
  | { kind: "connect"; from: { node: string; socket: string; dir: SocketDirection; type: string } }
  | { kind: "marquee"; start: { x: number; y: number } };

/**
 * AN EDIT WAITING ON AN ANSWER. The sheet says `copy` verbatim; `run` happens only on confirm.
 *
 * `run` may THROW — the substrate refuses edits it was not explicitly told to make (a resize that would
 * cut a wire without `detach`), and a refusal that arrives after the user pressed the confirm button is
 * still a refusal they have to hear. It is caught at the button and spoken, never swallowed.
 */
interface PendingConfirm {
  copy: ConfirmCopy;
  run: () => void;
  onConfirm?: () => void;
  onCancel?: () => void;
}

/** A port preview the user asked to KEEP (right-click a socket) — it survives other hovers. */
interface PinnedPreview {
  id: string;
  sx: number;
  sy: number;
  node: string;
  socket: string;
  preview: NGPreview | null;
}

/**
 * PREVIEWING A CONNECTION — the editor's one preview gesture.
 *
 * There used to be a persistent viewer strip along the bottom of the editor: it watched the selected
 * node's first output and cost every host surface ~128px of permanent height (worst on a phone, where
 * the dock is already short). It also answered the wrong question — a node has many outputs, while a
 * WIRE is unambiguously one value in transit. So: point at the wire.
 *
 * Hover opens the card after a short intent delay; the delay is what keeps a sweep of the pointer
 * across a dense graph from flashing a stack of cards. Every gesture that manipulates the graph —
 * pan, node drag, wire drag, marquee, zoom — closes it and blocks it from opening, so the preview can
 * never fight the manipulation. Hover does not exist on touch, so a TAP on a wire opens the same card
 * sticky (it also selects the wire, which is what a tap already did), dismissed by its own button or
 * by tapping the canvas.
 */
const HOVER_DELAY_MS = 140;
/** Wire hit-band in SCREEN px — kept constant across zoom, and ≥44px where the pointer is a finger. */
const WIRE_HIT_PX = 18;
const WIRE_HIT_PX_COARSE = 44;
/** How far a touch may travel and still count as a tap rather than a pan. */
const TAP_SLOP_PX = 8;

/**
 * LONG PRESS — the touch replacement for the two gestures a finger does not have.
 *
 * A mouse opens the add palette with a right-click or a double-click, and pins a port's preview with a
 * right-click. Neither exists on a phone, so both were simply missing there: the palette was reachable
 * only from the toolbar, and a PORT could not be inspected at all (only a wire could). Pressing and
 * holding is the gesture every touch platform already uses for "tell me more / give me the menu", and
 * it is forgiving in exactly the way the hover gestures were not — you do not have to be precise, you
 * have to be still.
 */
const LONG_PRESS_MS = 420;
/** How far a finger may drift during a long press before it is a pan instead. */
const LONG_PRESS_SLOP_PX = 12;

/** View preferences that belong to the READER, not the document — so localStorage, never a file write. */
const MINIMAP_KEY = "cagi-nodegraph-minimap";
const COLOR_KEY = "cagi-nodegraph-wire-color";

interface WirePeek {
  edgeId: string;
  sx: number;
  sy: number;
  /** opened by a tap/click: stays put and is interactive. A hover peek is neither. */
  sticky: boolean;
  preview: NGPreview | null;
}

const EMPTY_SET: Set<string> = new Set();

/** Which gesture opened the add palette — the `via` on `graph_add_menu_opened`, preserved from before. */
type AddMenuVia = "toolbar" | "context-menu" | "double-click" | "keyboard" | "long-press";

/**
 * DESCENT — one level of "I am now editing the graph that node holds".
 *
 * The breadcrumb this builds is a path through NODES, not through documents: every crumb but the first
 * is a node in the graph the crumb before it is showing, which is why an inner graph can be reached
 * only from the node that owns it and why leaving one is unambiguous.
 *
 * Each entry carries the camera and selection of the level it was pushed FROM, and returning restores
 * them. Coming back to a graph you were reading and finding it re-fitted and de-selected reads as
 * having lost your place — the graph did not change while you were away, so the view of it should not
 * have either. Going the other way is the opposite: the inner graph is somewhere you have not been, so
 * it gets a fresh fit and an empty selection.
 */
interface Descent {
  nodeId: string;
  title: string;
  binding: NodeGraphBinding;
  parentCamera: Camera;
  parentSelection: Set<string>;
}

/**
 * Wrap every mutation on a binding in one gate.
 *
 * Applied to whichever level the editor is CURRENTLY showing, which covers descent for free: `enter`
 * hands back an ordinary binding, that binding becomes the editor's `rawBinding`, and the same memo
 * wraps it. Wrapping it a second time here would put two gates on every inner edit — and the inner one
 * would open a second sheet behind the first.
 */
function guardBinding(
  binding: NodeGraphBinding,
  gate: (mutation: GraphMutation, run: () => void) => void,
): NodeGraphBinding {
  return {
    ...binding,
    moveNodes: (moves) => gate("move", () => binding.moveNodes(moves)),
    connect: (from, to) => gate("connect", () => binding.connect(from, to)),
    disconnect: (id) => gate("disconnect", () => binding.disconnect(id)),
    setParam: (nodeId, key, value) => gate("setParam", () => binding.setParam(nodeId, key, value)),
    addNode: (type, x, y) => gate("addNode", () => binding.addNode(type, x, y)),
    removeNode: (id) => gate("removeNode", () => binding.removeNode(id)),
    setMuted: (id, muted) => gate("setMuted", () => binding.setMuted(id, muted)),
    ...(binding.setOutput
      ? {
          setOutput: (id: string, v: boolean) => gate("setOutput", () => binding.setOutput!(id, v)),
        }
      : {}),
    ...(binding.setPortCount
      ? {
          setPortCount: (id: string, setId: string, n: number, o?: { detach?: boolean }) =>
            gate("setPortCount", () => binding.setPortCount!(id, setId, n, o)),
        }
      : {}),
    ...(binding.removePort
      ? {
          removePort: (id: string, setId: string, i: number, o?: { detach?: boolean }) =>
            gate("removePort", () => binding.removePort!(id, setId, i, o)),
        }
      : {}),
    ...(binding.movePortBinding
      ? {
          movePortBinding: (id: string, setId: string, from: number, to: number) =>
            gate("movePortBinding", () => binding.movePortBinding!(id, setId, from, to)),
        }
      : {}),
    ...(binding.appendChannel
      ? {
          appendChannel: (from: NGSocketRef, id: string, setId: string) =>
            gate("appendChannel", () => binding.appendChannel!(from, id, setId)),
        }
      : {}),
    ...(binding.runNode
      ? { runNode: (id: string) => gate("runNode", () => void binding.runNode!(id)) }
      : {}),
    ...(binding.wrapNodes
      ? { wrapNodes: (ids: string[]) => gate("wrapNodes", () => binding.wrapNodes!(ids)) }
      : {}),
    // `enter` is carried through UNTOUCHED by the spread — see the note above.
  };
}


export function NodeGraphEditor({
  binding: rootBinding,
  className,
  floatTools,
  onSelectNode,
}: NodeGraphEditorProps) {
  const t = useTranslations("app.nodegraph.tools");
  const tPreview = useTranslations("app.nodegraph.wirePreview");
  const variadicLabels = useVariadicPortsLabels();
  /** Every word the pure preview model puts on a hover card, in the viewer's language. */
  const previewCopy = React.useMemo<PreviewCopy>(
    () => ({
      connection: tPreview("connection"),
      connectionGone: tPreview("connectionGone"),
      port: tPreview("port"),
      portGone: tPreview("portGone"),
      carries: tPreview("carries"),
      moreKinds: (count: number) => tPreview("moreKinds", { count }),
      tookCase: tPreview("tookCase"),
      switchedOn: tPreview("switchedOn"),
      switchedOff: tPreview("switchedOff"),
      nothing: tPreview("nothing"),
      value: tPreview("value"),
      list: tPreview("list"),
      items: (count: number) => tPreview("items", { count }),
      fields: tPreview("fields"),
      of: tPreview("of"),
      keys: tPreview("keys"),
      emptyObject: tPreview("emptyObject"),
      shapeOnlyNote: tPreview("shapeOnlyNote"),
      nothingYet: tPreview("nothingYet"),
      noPreviewFor: (type: string) => tPreview("noPreviewFor", { type }),
    }),
    [tPreview],
  );
  const fmt = useFormatContext();
  // ── Live graph (store is the source of truth) ──
  // A plain subscribe+rerender (rather than useSyncExternalStore) so we render given ANY binding —
  // including adapters whose getGraph() returns a fresh object each call (which the snapshot-caching
  // guard would reject). We re-read on every store notification.
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => rootBinding.subscribe(() => setTick((t) => t + 1)), [rootBinding]);

  // ── Where we are standing (see `Descent`) ──
  const [stack, setStack] = React.useState<Descent[]>([]);
  // A descent is only as valid as the node it went through. Deleting a holder — from another surface,
  // or by an agent editing the same document — must not leave the editor showing a graph that is no
  // longer part of anything, so the path is re-checked against the live document every render and
  // truncated at the first level that has gone.
  const path = React.useMemo(() => {
    for (let i = 0; i < stack.length; i++) {
      const parent = i === 0 ? rootBinding : stack[i - 1]!.binding;
      if (!parent.getGraph().nodes.some((n) => n.id === stack[i]!.nodeId)) return stack.slice(0, i);
    }
    return stack;
    // `tick` is the store notification: a holder can be deleted by anything with the binding, so the
    // path is re-checked whenever the document changes, not only when the stack does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stack, rootBinding, tick]);

  const rawBinding = path.length ? path[path.length - 1]!.binding : rootBinding;
  const readOnly = !!rawBinding.readOnly;
  const readOnlyReason = rawBinding.readOnlyReason;
  const projection = rawBinding.projection ?? null;

  // ── EDITING A GRAPH THAT IS A PROJECTION OF SOMETHING ELSE ────────────────────────────────────
  //
  // The dock's law is that the graph IS the document, and for four editors it literally is. For a
  // derived graph (EDA's circuit, read out of KiCad s-expressions) some edits invert cleanly and some
  // leave another part of the document stale. The first answer to that was to lock the graph, and that
  // was wrong: a projection is a reason to SAY something before the first edit, never a reason to take
  // a document away from the person who owns it.
  //
  // So every mutation goes through one gate (`../graphEditability.ts`, pure + tested). Moving a node is
  // waved through — it changes nothing about what the document means, and a modal in front of a drag is
  // how you teach someone to dismiss modals. Anything that changes the circuit opens the sheet ONCE,
  // naming the consequences the editor declared, and the answer holds for as long as the document is
  // open.
  const [projectionConfirmed, setProjectionConfirmed] = React.useState(false);
  const confirmedRef = React.useRef(false);
  confirmedRef.current = projectionConfirmed;
  // ONE confirm surface, two producers. The projection gate is one (above); resizing an ordered input
  // set over a wired port is the other (`../variadicPorts.ts`) — both are "here is exactly what will be
  // different afterwards, and the decision is yours", so both are the same sheet rather than two.
  const [pendingEdit, setPendingEdit] = React.useState<PendingConfirm | null>(null);
  // A different document is a different decision. (Descending into a node is NOT — it is the same file.)
  React.useEffect(() => {
    setProjectionConfirmed(false);
    setPendingEdit(null);
  }, [rootBinding.id]);

  const binding = React.useMemo<NodeGraphBinding>(
    () =>
      guardBinding(placeOnFirstEdit(rawBinding), (mutation, run) => {
        const gate = editGate({
          readOnly,
          readOnlyReason,
          readOnlyFallback: t("readOnlyFallback"),
          projection,
          confirmed: confirmedRef.current,
          mutation,
        });
        switch (gate.kind) {
          case "allow":
            run();
            return;
          case "refuse":
            // Spoken, never printed (docs/product/DESIGN.md § "Errors are spoken").
            toastError(gate.reason);
            return;
          case "confirm":
            track("graph_projection_prompted", { graph: rawBinding.id, mutation });
            setPendingEdit({
              copy: projectionPrompt(gate.projection, {
                title: t("projection.title"),
                body: t("projection.body", {
                  of: gate.projection.of,
                  summary: gate.projection.summary,
                }),
                footer: t("projection.footer"),
                confirmLabel: t("projection.confirm"),
                cancelLabel: t("projection.cancel"),
              }),
              run,
              onConfirm: () => {
                track("graph_projection_confirmed", { graph: rawBinding.id });
                confirmedRef.current = true;
                setProjectionConfirmed(true);
              },
              onCancel: () => track("graph_projection_declined", { graph: rawBinding.id }),
            });
            return;
        }
      }),
    [rawBinding, readOnly, readOnlyReason, projection, t],
  );

  const graph: NGGraph = binding.getGraph();

  const wrapRef = React.useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = React.useState({ w: 0, h: 0 });
  const { camera, cameraRef, setCamera, screenToWorld, panBy, zoomAt, fitTo } = usePanZoom();

  // ── Selection ──
  const [selNodes, setSelNodes] = React.useState<Set<string>>(new Set());
  const [selEdges, setSelEdges] = React.useState<Set<string>>(new Set());
  const [hoverEdge, setHoverEdge] = React.useState<string | null>(null);

  // The path was truncated because a holder we were inside has gone. Being ejected is still a return:
  // put the reader back where they were standing when they went in, rather than at the outer graph
  // seen through the inner graph's camera.
  React.useEffect(() => {
    if (path === stack) return;
    const dropped = stack[path.length];
    setStack(path);
    if (dropped) {
      setCamera(dropped.parentCamera);
      setSelNodes(new Set(dropped.parentSelection));
      setSelEdges(new Set());
    }
  }, [path, stack, setCamera]);

  // ── Live drag / connect visuals ──
  const [dragOverride, setDragOverride] = React.useState<Map<string, { x: number; y: number }>>(
    new Map(),
  );
  const [rubber, setRubber] = React.useState<{ x: number; y: number } | null>(null);
  const [dropTarget, setDropTarget] = React.useState<{
    node: string;
    socket: string;
    dir: SocketDirection;
  } | null>(null);
  /** A wire over a "+ Channel" row that may land there (see `channelDrop`). */
  const [channelTarget, setChannelTarget] = React.useState<{ node: string; set: string } | null>(null);
  const [marquee, setMarquee] = React.useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);
  const [connectFrom, setConnectFrom] = React.useState<{
    node: string;
    dir: SocketDirection;
    type: string;
  } | null>(null);

  // ── Add menu / previews ──
  // `via` is carried so the pick can be attributed to the gesture that opened the palette — the toolbar
  // button, a right-click, a double-click, a key, or a press-and-hold are five different intentions and
  // the one that actually gets used is not knowable from the add event alone.
  const [addMenu, setAddMenu] = React.useState<{
    sx: number;
    sy: number;
    wx: number;
    wy: number;
    via: AddMenuVia;
  } | null>(null);
  const [hoverTip, setHoverTip] = React.useState<{
    sx: number;
    sy: number;
    node: string;
    socket: string;
    preview: NGPreview | null;
  } | null>(null);
  const [pinned, setPinned] = React.useState<PinnedPreview[]>([]);
  const [wirePeek, setWirePeek] = React.useState<WirePeek | null>(null);
  const [viewerPreviews, setViewerPreviews] = React.useState<Map<string, NGPreview | null>>(
    new Map(),
  );
  // Touch has no hover, so the wire hit-band widens to a real finger target and the gesture becomes a
  // tap. Tracked live because a embodiment can gain/lose a coarse pointer (a tablet with a keyboard case).
  const [coarsePointer, setCoarsePointer] = React.useState(false);
  React.useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(pointer: coarse)");
    const sync = () => setCoarsePointer(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  // ── View preferences: the READER's, not the document's ──
  // Two switches that change how the graph is drawn and nothing about what it is, so they persist per
  // browser and never touch a file (opening a graph to look at it must not edit it for everyone it is
  // shared with — the same rule the bottom pane's own open/closed state follows).
  const [minimap, setMinimap] = React.useState(true);
  const [colored, setColored] = React.useState(false);
  React.useEffect(() => {
    let storedMap: string | null = null;
    let storedColor: string | null = null;
    try {
      storedMap = localStorage.getItem(MINIMAP_KEY);
      storedColor = localStorage.getItem(COLOR_KEY);
    } catch {
      /* private mode — the preferences just don't persist */
    }
    // No stored answer on a touch screen means "no": the overview map's whole cost is the corner of the
    // canvas it covers, and on a phone that corner is a meaningful share of everything there is.
    if (storedMap != null) setMinimap(storedMap === "1");
    else if (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches)
      setMinimap(false);
    if (storedColor != null) setColored(storedColor === "1");
  }, []);

  const toggleMinimap = React.useCallback(() => {
    setMinimap((v) => {
      const next = !v;
      try {
        localStorage.setItem(MINIMAP_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      track("graph_minimap_toggled", { shown: next });
      return next;
    });
  }, []);

  const toggleColored = React.useCallback(() => {
    setColored((v) => {
      const next = !v;
      try {
        localStorage.setItem(COLOR_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      track("graph_wire_color_toggled", { colored: next });
      return next;
    });
  }, []);
  // Collapse is a pure VIEW concern (the contract has no collapse mutation), so we keep it editor-local
  // and XOR it with whatever `node.collapsed` the adapter reports.
  const [collapseOverride, setCollapseOverride] = React.useState<Set<string>>(new Set());

  // ── Auto-layout: the view's own state; the first edit that places a node writes it (`placeOnFirstEdit`) ──
  const autoMap = React.useMemo(() => (needsLayout(graph) ? computeLayout(graph) : null), [graph]);

  // ── Positioned ("effective") nodes: drag override > auto-layout > stored ──
  const enodes: NGNode[] = React.useMemo(() => {
    return graph.nodes.map((n) => {
      const p = dragOverride.get(n.id) ?? autoMap?.get(n.id) ?? { x: n.x, y: n.y };
      const collapsed = collapseOverride.has(n.id) ? !n.collapsed : n.collapsed;
      return { ...n, x: p.x, y: p.y, collapsed };
    });
  }, [graph.nodes, dragOverride, autoMap, collapseOverride]);
  const byId = React.useMemo(() => new Map(enodes.map((n) => [n.id, n])), [enodes]);

  // Latest values available to the imperative window handlers.
  const live = React.useRef({ enodes, byId, graph, binding, readOnly });
  live.current = { enodes, byId, graph, binding, readOnly };

  // Incident-edge / neighbor sets for the "select → highlight, dim rest" behavior.
  const incidentNodes = React.useMemo(() => {
    if (selNodes.size === 0) return null;
    const set = new Set<string>(selNodes);
    for (const e of graph.edges) {
      if (selNodes.has(e.from.node)) set.add(e.to.node);
      if (selNodes.has(e.to.node)) set.add(e.from.node);
    }
    return set;
  }, [selNodes, graph.edges]);

  const connectedByNode = React.useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const n of graph.nodes) m.set(n.id, connectedInputsOf(graph, n.id));
    return m;
  }, [graph]);

  // ── Viewport size tracking ──
  React.useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    // Bail when the size is unchanged. A fresh `{w,h}` object is never `Object.is`-equal to the old
    // one, so an unconditional write re-renders on every ResizeObserver callback — and `viewport` feeds
    // the toolbar callbacks, whose identities feed the published panel actions, whose registration
    // re-renders the shell. One redundant object was enough to keep that ring spinning.
    const measure = () =>
      setViewport((prev) =>
        prev.w === el.clientWidth && prev.h === el.clientHeight
          ? prev
          : { w: el.clientWidth, h: el.clientHeight },
      );
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ── Initial fit-to-content (once we have a viewport + nodes) ──
  const didFit = React.useRef(false);
  React.useEffect(() => {
    if (didFit.current || !viewport.w || !enodes.length) return;
    didFit.current = true;
    fitTo(graphBounds(enodes), viewport.w, viewport.h);
  }, [viewport, enodes, fitTo]);

  // ── "Show me this node" (host → editor), the second half of the graph affordance ──
  //
  // A request from `../graphFocus` both SELECTS and FRAMES, because those are two different actions and
  // an affordance that only opened the dock would land you on an empty canvas. `nonce` is what makes a
  // repeat press work; the ref is what stops the effect re-framing on every unrelated re-render.
  //
  // Ignored unless the request names THIS graph (or names none), because several NodeGraphEditors can be
  // mounted at once — region bodies stay mounted across tab switches — and a node id is unique only
  // within a graph. Also ignored while descended into a subgraph whose nodes do not contain it: the
  // request is for a node in the outer graph, and silently re-framing an inner one would point at
  // something else that happened to share an id.
  const focus = useGraphFocus();
  const lastFocusNonce = React.useRef(0);
  React.useEffect(() => {
    if (!focus || focus.nonce === lastFocusNonce.current) return;
    if (!focusAppliesTo(focus, rootBinding.id)) return;
    const node = byId.get(focus.nodeId);
    if (!node || !viewport.w) return;
    lastFocusNonce.current = focus.nonce;
    setSelEdges(new Set());
    setSelNodes(new Set([focus.nodeId]));
    fitTo(
      {
        minX: node.x,
        minY: node.y,
        maxX: node.x + NODE_WIDTH,
        maxY: node.y + nodeHeight(node),
      },
      viewport.w,
      viewport.h,
    );
  }, [focus, rootBinding.id, byId, viewport, fitTo]);

  // ── Selection change → notify host ──
  const lastNotified = React.useRef<string | null>(null);
  React.useEffect(() => {
    // Only the DOCUMENT's own nodes are reported up. The presentation above this dock highlights by
    // node id against the graph it knows, and an inner id is not in that graph — it could even collide
    // with an unrelated node there. So while we are inside something, the host is told "nothing
    // selected", which is exactly true of the graph it is looking at.
    const inner = path.length > 0;
    const primary = inner
      ? null
      : selNodes.size === 1
        ? [...selNodes][0]!
        : selNodes.size > 1
          ? [...selNodes][selNodes.size - 1]!
          : null;
    if (primary === lastNotified.current) return;
    lastNotified.current = primary;
    onSelectNode?.(primary);
    rootBinding.onSelect?.(primary);
  }, [selNodes, onSelectNode, rootBinding, path.length]);

  // ── External selection sync (host → editor) ──
  React.useEffect(() => {
    const ext = binding.selectedNodeId;
    if (ext === undefined) return;
    setSelNodes((prev) => {
      if (ext === null) return prev.size ? new Set() : prev;
      if (prev.size === 1 && prev.has(ext)) return prev;
      return new Set([ext]);
    });
  }, [binding.selectedNodeId]);

  // ── Preview resolution (sync or async, race-guarded) ──
  const resolvePreview = React.useCallback(
    (ref: NGSocketRef, apply: (p: NGPreview | null) => void) => {
      let cancelled = false;
      try {
        const r = binding.preview(ref);
        if (r && typeof (r as Promise<NGPreview>).then === "function") {
          apply({ type: "", loading: true });
          (r as Promise<NGPreview>).then(
            (p) => !cancelled && apply(p),
            (err) => !cancelled && apply({ type: "", error: String(err?.message ?? err) }),
          );
        } else {
          apply(r as NGPreview);
        }
      } catch (err) {
        apply({ type: "", error: String((err as Error)?.message ?? err) });
      }
      return () => {
        cancelled = true;
      };
    },
    [binding],
  );

  // Primary inbound ref for a viewer node (first input).
  const primaryIn = React.useCallback((node: NGNode | undefined): NGSocketRef | null => {
    if (!node || !node.inputs.length) return null;
    return { node: node.id, socket: node.inputs[0]!.id };
  }, []);

  // ── Wire peek: open / close ────────────────────────────────────────────────────────────────────
  // A hover intent timer + a cancel handle for the in-flight preview, both refs so no gesture handler
  // has to re-render to reach them.
  const peekTimer = React.useRef<number | null>(null);
  const peekCancel = React.useRef<(() => void) | null>(null);

  const closePeek = React.useCallback(() => {
    if (peekTimer.current != null) {
      clearTimeout(peekTimer.current);
      peekTimer.current = null;
    }
    peekCancel.current?.();
    peekCancel.current = null;
    setWirePeek((cur) => (cur ? null : cur));
  }, []);

  /** Open the card for an edge, reading the value leaving its SOURCE port — that is what the wire carries. */
  const openPeek = React.useCallback(
    (edgeId: string, sx: number, sy: number, sticky: boolean) => {
      peekCancel.current?.();
      peekCancel.current = null;
      setWirePeek({ edgeId, sx, sy, sticky, preview: null });
      const edge = live.current.graph.edges.find((e) => e.id === edgeId);
      if (!edge) return;
      peekCancel.current = resolvePreview({ node: edge.from.node, socket: edge.from.socket }, (p) =>
        setWirePeek((cur) => (cur && cur.edgeId === edgeId ? { ...cur, preview: p } : cur)),
      );
    },
    [resolvePreview],
  );

  React.useEffect(() => closePeek, [closePeek]);

  /** A touch that landed on a wire and might still turn out to be a pan — resolved on pointerup. */
  const pendingEdgeTap = React.useRef<{ edgeId: string; x: number; y: number } | null>(null);
  /** The global pointerup handler is installed once; it reaches `openPeek` through this. */
  const openPeekRef = React.useRef(openPeek);
  openPeekRef.current = openPeek;

  // ── Viewer-node bodies: fetch inbound preview for each isViewer node ──
  React.useEffect(() => {
    const viewers = graph.nodes.filter((n) => n.isViewer);
    if (!viewers.length) {
      if (viewerPreviews.size) setViewerPreviews(new Map());
      return;
    }
    const cancels: (() => void)[] = [];
    for (const v of viewers) {
      const ref = primaryIn(byId.get(v.id));
      if (!ref) continue;
      cancels.push(
        resolvePreview(ref, (p) =>
          setViewerPreviews((prev) => {
            const next = new Map(prev);
            next.set(v.id, p);
            return next;
          }),
        ),
      );
    }
    return () => cancels.forEach((c) => c());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, resolvePreview, primaryIn]);

  // ── rAF-coalesced node moves ──
  const pendingMove = React.useRef<Map<string, { x: number; y: number }>>(new Map());
  const moveRaf = React.useRef<number | null>(null);
  const flushMoves = React.useCallback(() => {
    moveRaf.current = null;
    const b = live.current.binding;
    const moves = [...pendingMove.current];
    pendingMove.current.clear();
    b.moveNodes(moves);
  }, []);
  const queueMove = React.useCallback(
    (id: string, x: number, y: number) => {
      pendingMove.current.set(id, { x, y });
      if (moveRaf.current == null) moveRaf.current = requestAnimationFrame(flushMoves);
    },
    [flushMoves],
  );

  // ── Coordinate helper ──
  const eventWorld = React.useCallback(
    (clientX: number, clientY: number) => {
      const rect = wrapRef.current!.getBoundingClientRect();
      return screenToWorld(clientX - rect.left, clientY - rect.top);
    },
    [screenToWorld],
  );
  const lastPointer = React.useRef({ sx: 0, sy: 0, clientX: 0, clientY: 0 });

  /** Validate a live-connect drop against a hovered socket element. Returns the target or null. */
  const validateDrop = React.useCallback(
    (
      from: { node: string; socket: string; dir: SocketDirection; type: string },
      hit: HTMLElement | null,
    ) => {
      if (!hit) return null;
      const node = hit.getAttribute("data-node-id");
      const socket = hit.getAttribute("data-socket-id");
      const dir = hit.getAttribute("data-socket-dir") as SocketDirection | null;
      if (!node || !socket || !dir) return null;
      if (dir === from.dir) return null; // out→out / in→in
      if (node === from.node) return null; // no self-loop
      const targetNode = live.current.byId.get(node);
      const targetSock = targetNode ? socketById(targetNode, socket) : undefined;
      if (!targetSock) return null;
      if (!typesCompatible(from.type, targetSock.type)) return null;
      return { node, socket, dir };
    },
    [],
  );

  /** A wire over a "+ Channel" row: the node and set it would grow, or `null`. */
  const validateChannelDrop = React.useCallback(
    (from: { node: string; socket: string; dir: SocketDirection; type: string }, el: HTMLElement | null) => {
      const row = el?.closest("[data-add-channel]") as HTMLElement | null;
      const nodeId = row?.closest("[data-node-id]")?.getAttribute("data-node-id");
      const setId = row?.getAttribute("data-add-channel");
      if (!row || !nodeId || !setId || live.current.readOnly || !live.current.binding.appendChannel) return null;
      return channelDrop(from, live.current.byId.get(nodeId), setId);
    },
    [],
  );

  // ── Global pointer handlers (attached once; read the interaction ref) ──
  const drag = React.useRef<Interaction | null>(null);

  /**
   * PINCH TO ZOOM.
   *
   * The canvas sets `touch-action: none` (it has to — a one-finger drag is a pan, not a scroll), and the
   * consequence nobody accounted for is that the browser's own pinch never fires either. So a phone had
   * a wheel-zoom it could not reach and a fit button, and that was the whole vocabulary. Two fingers is
   * the gesture every map, photo and document viewer on the embodiment already uses; there is nothing to
   * learn here, only something that was missing.
   *
   * It is implemented from the raw pointers rather than from a gesture library because the editor is
   * already tracking pointers for everything else: a pinch is just "two of them are down", and the
   * moment the second lands, whatever one-finger gesture was in progress is abandoned — a pan that
   * became a pinch was never a pan.
   */
  const pointers = React.useRef(new Map<number, { x: number; y: number }>());
  const pinch = React.useRef<{ dist: number; mid: { x: number; y: number } } | null>(null);

  /** A press that has not yet become a long press: see {@link LONG_PRESS_MS}. */
  const longPress = React.useRef<{ timer: number; x: number; y: number } | null>(null);
  const cancelLongPress = React.useCallback(() => {
    if (longPress.current) {
      clearTimeout(longPress.current.timer);
      longPress.current = null;
    }
  }, []);
  /** Arm a long press for a touch/pen press. A mouse has its own gestures and is left alone. */
  const startLongPress = React.useCallback(
    (e: React.PointerEvent, run: () => void) => {
      if (e.pointerType === "mouse") return;
      cancelLongPress();
      const x = e.clientX;
      const y = e.clientY;
      const timer = window.setTimeout(() => {
        longPress.current = null;
        // The hold WON: whatever drag the same press started (a pan, a wire pull) is abandoned, because
        // the person was not dragging — they were holding still, which is the opposite gesture.
        drag.current = null;
        setDragOverride(new Map());
        setMarquee(null);
        setRubber(null);
        setDropTarget(null);
        setConnectFrom(null);
        pendingEdgeTap.current = null;
        run();
      }, LONG_PRESS_MS);
      longPress.current = { timer, x, y };
    },
    [cancelLongPress],
  );

  React.useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const rect = wrapRef.current?.getBoundingClientRect();
      if (rect) {
        lastPointer.current = {
          sx: e.clientX - rect.left,
          sy: e.clientY - rect.top,
          clientX: e.clientX,
          clientY: e.clientY,
        };
      }
      if (pointers.current.has(e.pointerId))
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      // Moving is not holding.
      const lp = longPress.current;
      if (lp && Math.abs(e.clientX - lp.x) + Math.abs(e.clientY - lp.y) > LONG_PRESS_SLOP_PX)
        cancelLongPress();

      if (pointers.current.size >= 2) {
        const [a, b] = [...pointers.current.values()];
        if (!a || !b) return;
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        if (!pinch.current) {
          // First frame of the pinch: abandon the one-finger gesture, take a baseline, change nothing.
          drag.current = null;
          setDragOverride(new Map());
          setMarquee(null);
          setRubber(null);
          setDropTarget(null);
          setConnectFrom(null);
          pendingEdgeTap.current = null;
          cancelLongPress();
          closePeek();
        } else if (rect && pinch.current.dist > 0) {
          zoomAt(dist / pinch.current.dist, mid.x - rect.left, mid.y - rect.top);
          panBy(mid.x - pinch.current.mid.x, mid.y - pinch.current.mid.y);
        }
        pinch.current = { dist, mid };
        return;
      }

      const it = drag.current;
      if (!it) return;
      switch (it.kind) {
        case "pan": {
          panBy(e.clientX - it.lastX, e.clientY - it.lastY);
          it.lastX = e.clientX;
          it.lastY = e.clientY;
          break;
        }
        case "node": {
          const w = eventWorld(e.clientX, e.clientY);
          const dx = w.x - it.startWorld.x;
          const dy = w.y - it.startWorld.y;
          if (Math.abs(dx) + Math.abs(dy) > 1) it.moved = true;
          const next = new Map<string, { x: number; y: number }>();
          for (const id of it.ids) {
            const o = it.orig.get(id)!;
            const np = { x: o.x + dx, y: o.y + dy };
            next.set(id, np);
            queueMove(id, np.x, np.y);
          }
          setDragOverride(next);
          break;
        }
        case "connect": {
          const w = eventWorld(e.clientX, e.clientY);
          setRubber(w);
          // Find a socket under the cursor and validate as a drop target.
          const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
          const hit = el?.closest("[data-socket-id]") as HTMLElement | null;
          const t = validateDrop(it.from, hit);
          setDropTarget(t);
          setChannelTarget(t ? null : validateChannelDrop(it.from, el));
          break;
        }
        case "marquee": {
          const w = eventWorld(e.clientX, e.clientY);
          setMarquee({ x0: it.start.x, y0: it.start.y, x1: w.x, y1: w.y });
          break;
        }
      }
    };

    const onUp = (e: PointerEvent) => {
      pointers.current.delete(e.pointerId);
      // A pinch ends when it stops being two fingers. Dropping the baseline (rather than keeping it for
      // the surviving finger) is what stops the graph jumping when one hand lifts off.
      if (pointers.current.size < 2) pinch.current = null;
      cancelLongPress();
      // Resolve a pending touch-on-a-wire first: a press that never moved was a tap on the wire, not a
      // pan that happened to start on top of one.
      const tap = pendingEdgeTap.current;
      pendingEdgeTap.current = null;
      if (tap && Math.abs(e.clientX - tap.x) + Math.abs(e.clientY - tap.y) < TAP_SLOP_PX) {
        const rect = wrapRef.current?.getBoundingClientRect();
        setSelNodes(new Set());
        setSelEdges(new Set([tap.edgeId]));
        if (rect)
          openPeekRef.current(tap.edgeId, e.clientX - rect.left, e.clientY - rect.top, true);
      }
      const it = drag.current;
      drag.current = null;
      if (!it) return;
      switch (it.kind) {
        case "node": {
          if (it.moved) {
            if (moveRaf.current != null) {
              cancelAnimationFrame(moveRaf.current);
              flushMoves();
            }
            live.current.binding.moveNodes(
              it.ids.flatMap((id) => {
                const p = live.current.byId.get(id);
                return p ? [[id, { x: p.x, y: p.y }] as const] : [];
              }),
            );
          }
          setDragOverride(new Map());
          break;
        }
        case "connect": {
          const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
          const hit = el?.closest("[data-socket-id]") as HTMLElement | null;
          const t = validateDrop(it.from, hit);
          if (t) {
            const outRef: NGSocketRef =
              it.from.dir === "out"
                ? { node: it.from.node, socket: it.from.socket }
                : { node: t.node, socket: t.socket };
            const inRef: NGSocketRef =
              it.from.dir === "out"
                ? { node: t.node, socket: t.socket }
                : { node: it.from.node, socket: it.from.socket };
            live.current.binding.connect(outRef, inRef);
          } else {
            // Dropped on "+ Channel": the channel is added and wired in one edit.
            const c = validateChannelDrop(it.from, el);
            if (c) {
              try {
                live.current.binding.appendChannel!({ node: it.from.node, socket: it.from.socket }, c.node, c.set);
              } catch (err) {
                toastError(err instanceof Error ? err.message : String(err));
              }
            }
          }
          setRubber(null);
          setDropTarget(null);
          setChannelTarget(null);
          setConnectFrom(null);
          break;
        }
        case "marquee": {
          const w = eventWorld(e.clientX, e.clientY);
          const x0 = Math.min(it.start.x, w.x);
          const x1 = Math.max(it.start.x, w.x);
          const y0 = Math.min(it.start.y, w.y);
          const y1 = Math.max(it.start.y, w.y);
          const picked = new Set<string>();
          for (const n of live.current.enodes) {
            const nx1 = n.x + NODE_WIDTH;
            const ny1 = n.y + nodeHeight(n);
            if (n.x < x1 && nx1 > x0 && n.y < y1 && ny1 > y0) picked.add(n.id);
          }
          setSelNodes(picked);
          setSelEdges(new Set());
          setMarquee(null);
          break;
        }
        case "pan":
          break;
      }
    };

    // A CANCELLED gesture is not a tap — drop the pending wire tap before running the same teardown.
    const onCancel = (e: PointerEvent) => {
      pendingEdgeTap.current = null;
      onUp(e);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }, [panBy, zoomAt, eventWorld, queueMove, flushMoves, validateDrop, validateChannelDrop, cancelLongPress, closePeek]);

  // ── Node / socket / background handlers ──

  const selectNode = React.useCallback((id: string, additive: boolean) => {
    setSelEdges(new Set());
    setSelNodes((prev) => {
      if (additive) {
        const next = new Set(prev);
        next.has(id) ? next.delete(id) : next.add(id);
        return next;
      }
      if (prev.size === 1 && prev.has(id)) return prev;
      return new Set([id]);
    });
  }, []);

  const onNodePointerDown = React.useCallback(
    (e: React.PointerEvent, nodeId: string) => {
      e.stopPropagation();
      if (e.button !== 0) return;
      closePeek(); // manipulating the graph always wins over previewing it
      const additive = e.shiftKey || e.metaKey;
      // Compute the drag set: keep the current multi-selection if this node is already in it.
      let ids: string[];
      if (additive) {
        selectNode(nodeId, true);
        ids = [nodeId];
      } else if (selNodes.has(nodeId) && selNodes.size > 1) {
        ids = [...selNodes];
      } else {
        selectNode(nodeId, false);
        ids = [nodeId];
      }
      if (live.current.readOnly) return;
      const start = eventWorld(e.clientX, e.clientY);
      const orig = new Map<string, { x: number; y: number }>();
      for (const id of ids) {
        const n = live.current.byId.get(id);
        if (n) orig.set(id, { x: n.x, y: n.y });
      }
      drag.current = { kind: "node", ids, startWorld: start, orig, moved: false };
    },
    [selNodes, selectNode, eventWorld, closePeek],
  );

  /**
   * KEEP this port's preview on screen — the deliberate, durable read.
   *
   * Reached two ways, for two hands. A mouse right-clicks the socket. A finger presses and HOLDS it,
   * because a port had no touch gesture at all before: hover does not exist, and the tap was already
   * spoken for by the wire-pull. Same card either way.
   */
  const pinPreview = React.useCallback(
    (clientX: number, clientY: number, nodeId: string, socketId: string) => {
      const node = live.current.byId.get(nodeId);
      const sock = node ? socketById(node, socketId) : undefined;
      if (!sock) return;
      const rect = wrapRef.current!.getBoundingClientRect();
      const id = `${nodeId}:${socketId}:${Date.now()}`;
      setPinned((prev) => [
        ...prev,
        {
          id,
          sx: clientX - rect.left,
          sy: clientY - rect.top,
          node: nodeId,
          socket: socketId,
          preview: null,
        },
      ]);
      resolvePreview({ node: nodeId, socket: socketId }, (p) =>
        setPinned((prev) => prev.map((pp) => (pp.id === id ? { ...pp, preview: p } : pp))),
      );
      setHoverTip(null);
    },
    [resolvePreview],
  );

  const onSocketContextMenu = React.useCallback(
    (e: React.MouseEvent, nodeId: string, socketId: string, _dir: SocketDirection) => {
      e.preventDefault();
      e.stopPropagation();
      pinPreview(e.clientX, e.clientY, nodeId, socketId);
    },
    [pinPreview],
  );

  const onSocketPointerDown = React.useCallback(
    (e: React.PointerEvent, nodeId: string, socketId: string, dir: SocketDirection) => {
      e.stopPropagation();
      if (e.button !== 0) return;
      closePeek();
      // Press and hold to INSPECT the port. Armed before the read-only check, because reading what a
      // pin carries is not editing it — and a graph you may only read is the one you most need to read.
      const cx = e.clientX;
      const cy = e.clientY;
      startLongPress(e, () => pinPreview(cx, cy, nodeId, socketId));
      if (live.current.readOnly) return;
      const node = live.current.byId.get(nodeId);
      const sock = node ? socketById(node, socketId) : undefined;
      drag.current = {
        kind: "connect",
        from: { node: nodeId, socket: socketId, dir, type: sock?.type ?? "any" },
      };
      setConnectFrom({ node: nodeId, dir, type: sock?.type ?? "any" });
      const w = eventWorld(e.clientX, e.clientY);
      setRubber(w);
    },
    [eventWorld, closePeek, startLongPress, pinPreview],
  );

  const onSocketEnter = React.useCallback(
    (e: React.PointerEvent, nodeId: string, socketId: string, dir: SocketDirection) => {
      if (drag.current) return; // suppress tooltip while dragging a wire
      if (e.pointerType === "touch") return; // no hover on touch — the port's wire is the tap target
      const node = live.current.byId.get(nodeId);
      const sock = node ? socketById(node, socketId) : undefined;
      if (!sock) return;
      const rect = wrapRef.current!.getBoundingClientRect();
      setHoverTip({
        sx: e.clientX - rect.left,
        sy: e.clientY - rect.top,
        node: nodeId,
        socket: socketId,
        preview: null,
      });
      resolvePreview({ node: nodeId, socket: socketId }, (p) =>
        setHoverTip((cur) =>
          cur && cur.node === nodeId && cur.socket === socketId ? { ...cur, preview: p } : cur,
        ),
      );
    },
    [resolvePreview],
  );
  const onSocketLeave = React.useCallback(() => setHoverTip(null), []);

  /**
   * OPEN THE PALETTE at a point in canvas coordinates. The ONE path — five gestures reach it, and each
   * names itself, so `graph_add_menu_opened.via` finally covers all of them (it was recorded for the
   * press-and-hold route only, which made the toolbar button look unused).
   */
  const openAddMenu = React.useCallback(
    (sx: number, sy: number, via: AddMenuVia, menu?: { sx: number; sy: number }) => {
      if (live.current.readOnly) return;
      // The node lands at (sx, sy); the panel is normally drawn there too, but a gesture with no real
      // pointer (the toolbar button) aims the node at the centre of the view and the panel around it.
      const w = screenToWorld(sx, sy);
      track("graph_add_menu_opened", { graph: live.current.binding.id, via });
      setAddMenu({ sx: menu?.sx ?? sx, sy: menu?.sy ?? sy, wx: w.x, wy: w.y, via });
    },
    [screenToWorld],
  );

  const onWrapPointerDown = React.useCallback(
    (e: React.PointerEvent) => {
      // Only reaches here for the empty background (nodes/sockets/widgets stop propagation).
      if (e.button === 1 || (e.button === 0 && !e.shiftKey && !e.metaKey)) {
        drag.current = { kind: "pan", lastX: e.clientX, lastY: e.clientY };
      } else if (e.button === 0) {
        const w = eventWorld(e.clientX, e.clientY);
        drag.current = { kind: "marquee", start: w };
        setMarquee({ x0: w.x, y0: w.y, x1: w.x, y1: w.y });
      }
      setSelNodes(new Set());
      setSelEdges(new Set());
      setAddMenu(null);
      closePeek(); // tapping the canvas is how a sticky (touch) peek is dismissed
      // Press and hold the empty canvas = the add palette. A mouse gets there by right-click or
      // double-click, and a finger has neither, so the palette was reachable on a phone only from the
      // toolbar — which meant a new node could never be placed WHERE you wanted it.
      const cx = e.clientX;
      const cy = e.clientY;
      startLongPress(e, () => {
        const rect = wrapRef.current?.getBoundingClientRect();
        if (!rect) return;
        openAddMenu(cx - rect.left, cy - rect.top, "long-press");
      });
    },
    [eventWorld, closePeek, startLongPress, openAddMenu],
  );

  const onWrapContextMenu = React.useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const rect = wrapRef.current!.getBoundingClientRect();
      openAddMenu(e.clientX - rect.left, e.clientY - rect.top, "context-menu");
    },
    [openAddMenu],
  );

  const onWrapDoubleClick = React.useCallback(
    (e: React.MouseEvent) => {
      const rect = wrapRef.current!.getBoundingClientRect();
      openAddMenu(e.clientX - rect.left, e.clientY - rect.top, "double-click");
    },
    [openAddMenu],
  );

  /**
   * WHEEL ZOOMS, SWIPE PANS.
   *
   * Owner decision 2026-10-28: the plain wheel zooms about the pointer (Blender's node editor, Figma),
   * and so does a trackpad pinch, which browsers deliver as a ctrl-wheel. A two-finger trackpad swipe
   * still pans: it is the one gesture whose pixel deltas carry a sideways part, which a mouse wheel
   * (one vertical notch, in lines or in whole pixels) never does. So: a pixel-mode event with
   * deltaX != 0 and no ctrl/meta pans on both axes; everything else zooms.
   *
   * It is a NATIVE listener rather than React's `onWheel` because React registers wheel passively at
   * the root, so `preventDefault()` from a synthetic handler is a no-op — and without it a pinch zooms
   * the browser page and a horizontal swipe triggers back-navigation overscroll.
   *
   * WebKit additionally routes a trackpad pinch through its own `gesture*` events, which carry a real
   * cumulative `scale` and, left alone, zoom the whole page. Those are taken as the zoom source when
   * they appear and the ctrl-wheel is suppressed for the duration — so whether Safari sends one stream
   * or both, the pinch is applied exactly once and never to the browser chrome.
   */
  React.useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;

    /** Cumulative scale of an in-flight WebKit gesture, or null when no gesture is running. */
    const webkitPinch = { scale: null as number | null };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (webkitPinch.scale !== null) return; // WebKit is already driving this pinch
      // Firefox reports lines (or pages) rather than pixels for a real mouse wheel; normalise so one
      // notch means the same distance everywhere.
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      const swipe = !(e.ctrlKey || e.metaKey) && e.deltaMode === 0 && Math.abs(dx) >= 1;
      if (!swipe) {
        const rect = el.getBoundingClientRect();
        // A pinch arrives as many small deltas a frame apart; a mouse notch arrives as one delta of
        // 100+. Clamping is what lets ONE curve serve both — without it a single notch would multiply
        // the scale by e, and the graph would vanish between two clicks of the wheel.
        const step = Math.max(-24, Math.min(24, dy));
        zoomAt(Math.exp(-step * 0.01), e.clientX - rect.left, e.clientY - rect.top);
      } else {
        // The content follows the fingers, so the camera moves against the scroll delta.
        panBy(-dx, -dy);
      }
      closePeek(); // the card is anchored in screen space; the canvas just moved out from under it
    };
    // Not in lib.dom: `GestureEvent` is WebKit-only, so the shape it is used through is declared here.
    type WebKitGestureEvent = UIEvent & { scale: number; clientX: number; clientY: number };
    const onGestureStart = (ev: Event) => {
      ev.preventDefault();
      webkitPinch.scale = (ev as WebKitGestureEvent).scale || 1;
    };
    const onGestureChange = (ev: Event) => {
      ev.preventDefault();
      const e = ev as WebKitGestureEvent;
      const prev = webkitPinch.scale;
      if (prev === null || !e.scale) return;
      webkitPinch.scale = e.scale;
      const rect = el.getBoundingClientRect();
      zoomAt(e.scale / prev, e.clientX - rect.left, e.clientY - rect.top);
      closePeek();
    };
    const onGestureEnd = (ev: Event) => {
      ev.preventDefault();
      webkitPinch.scale = null;
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGestureStart, { passive: false });
    el.addEventListener("gesturechange", onGestureChange, { passive: false });
    el.addEventListener("gestureend", onGestureEnd, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
      el.removeEventListener("gestureend", onGestureEnd);
    };
  }, [zoomAt, panBy, closePeek]);

  // ── Edge (wire) selection + preview ───────────────────────────────────────────────────────────
  // Two pointers, one affordance. A mouse HOVERS a wire to see it and CLICKS to select it. A finger
  // cannot hover, so its tap does both — which is how touch gets the feature at all, instead of it
  // silently not existing on a phone.
  const onEdgeDown = React.useCallback((e: React.PointerEvent, edgeId: string) => {
    if (e.pointerType === "mouse") {
      // A mouse already gets the card from hover, so a click only selects; opening a second, stickier
      // copy of what is already on screen would be noise.
      e.stopPropagation();
      setSelNodes(new Set());
      setSelEdges(new Set([edgeId]));
      return;
    }
    // TOUCH. The wire's hit band is finger-sized, which would turn a large share of the canvas into
    // un-pannable dead zone if a touch on a wire captured the gesture. So it does NOT: the pan starts
    // exactly as it would anywhere else, and only a press that never moved is resolved as a wire tap
    // on pointerup. Panning stays first-class; the preview is what you get when you meant to point.
    pendingEdgeTap.current = { edgeId, x: e.clientX, y: e.clientY };
  }, []);

  const onEdgeEnter = React.useCallback(
    (e: React.PointerEvent, edgeId: string) => {
      setHoverEdge(edgeId);
      if (drag.current) return; // mid-pan / mid-drag: never open
      if (e.pointerType === "touch") return; // touch uses the tap path above
      const rect = wrapRef.current!.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      if (peekTimer.current != null) clearTimeout(peekTimer.current);
      // Intent delay: sweeping the pointer across a dense graph crosses many wires, and firing on each
      // would strobe cards (and fire a preview evaluation per wire) for a gesture that meant nothing.
      peekTimer.current = window.setTimeout(() => {
        peekTimer.current = null;
        if (drag.current) return;
        openPeek(edgeId, sx, sy, false);
      }, HOVER_DELAY_MS);
    },
    [openPeek],
  );

  const onEdgeLeave = React.useCallback((edgeId: string) => {
    setHoverEdge((h) => (h === edgeId ? null : h));
    if (peekTimer.current != null) {
      clearTimeout(peekTimer.current);
      peekTimer.current = null;
    }
    setWirePeek((cur) => (cur && cur.edgeId === edgeId && !cur.sticky ? null : cur));
  }, []);

  // ── Toolbar actions ──
  const doTidy = React.useCallback(() => {
    if (live.current.readOnly) return;
    const pos = computeLayout(live.current.graph);
    live.current.binding.moveNodes(pos);
    setDragOverride(new Map());
    requestAnimationFrame(() => {
      const laid = live.current.graph.nodes.map((n) => ({
        ...n,
        ...(pos.get(n.id) ?? { x: n.x, y: n.y }),
      }));
      if (viewport.w) fitTo(graphBounds(laid), viewport.w, viewport.h);
    });
  }, [viewport, fitTo]);

  const doFit = React.useCallback(() => {
    if (viewport.w && live.current.enodes.length)
      fitTo(graphBounds(live.current.enodes), viewport.w, viewport.h);
  }, [viewport, fitTo]);

  /** Back to 1:1, around the centre of the view — the zoom readout in the toolbar is this button. */
  const resetZoom = React.useCallback(() => {
    const c = cameraRef.current;
    if (c.scale === 1) return;
    zoomAt(1 / c.scale, viewport.w / 2, viewport.h / 2);
  }, [cameraRef, zoomAt, viewport]);

  // ── Descend / return ─────────────────────────────────────────────────────────────────────────
  const descend = React.useCallback(
    (nodeId: string) => {
      const inner = live.current.binding.enter?.(nodeId);
      if (!inner) return;
      const title = live.current.byId.get(nodeId)?.title ?? nodeId;
      setStack((prev) => [
        ...prev,
        {
          nodeId,
          title,
          binding: inner,
          parentCamera: cameraRef.current,
          parentSelection: new Set(selNodes),
        },
      ]);
      setSelNodes(new Set());
      setSelEdges(new Set());
      setDragOverride(new Map());
      closePeek();
      didFit.current = false; // somewhere new: fit it, rather than inheriting a camera aimed elsewhere
    },
    [cameraRef, selNodes, closePeek],
  );

  /** Return to the level `depth` crumbs in (0 = the document), restoring the view it was left with. */
  const ascendTo = React.useCallback(
    (depth: number) => {
      const leaving = path[depth];
      if (!leaving) return;
      setStack(path.slice(0, depth));
      setCamera(leaving.parentCamera);
      setSelNodes(new Set(leaving.parentSelection));
      setSelEdges(new Set());
      setDragOverride(new Map());
      closePeek();
    },
    [path, setCamera, closePeek],
  );

  /** Wrap the selection into one node that holds it. Refusals are the domain's sentence, spoken. */
  const doWrap = React.useCallback(() => {
    const b = live.current.binding;
    if (live.current.readOnly || !b.wrapNodes) return;
    const ids = [...selNodes];
    if (!ids.length) return;
    try {
      b.wrapNodes(ids);
      setSelNodes(new Set());
      setSelEdges(new Set());
      closePeek();
    } catch (err) {
      toastError(err instanceof Error ? err.message : String(err));
    }
  }, [selNodes, closePeek]);

  // ── ORDERED INPUT SETS: resize, remove, restack ───────────────────────────────────────────────
  //
  // Three verbs, three gestures, and only two of them can ever destroy anything. The rule the model
  // states and this obeys: NOTHING here cuts a wire the person was not shown first. `resolveResize`
  // answers that question against the graph on screen; the substrate throws if we ever get it wrong,
  // and that throw is spoken rather than absorbed.

  /** Apply a resize. `detach` is passed ONLY after the sheet below was answered. */
  const applyPortCount = React.useCallback(
    (nodeId: string, set: NGVariadicSet, count: number, detach: boolean) => {
      const b = live.current.binding;
      if (!b.setPortCount) return;
      try {
        b.setPortCount(nodeId, set.id, count, detach ? { detach: true } : undefined);
        track("graph_ports_resized", {
          graph: b.id,
          set: set.id,
          from: set.count,
          to: count,
          detached: detach,
        });
      } catch (err) {
        toastError(err instanceof Error ? err.message : String(err));
      }
    },
    [],
  );

  const changePortCount = React.useCallback(
    (nodeId: string, setId: string, count: number) => {
      const b = live.current.binding;
      const node = live.current.byId.get(nodeId);
      const set = node ? variadicSetOf(node, setId) : undefined;
      if (!b.setPortCount || !set) return;
      const decision = resolveResize(
        set,
        count,
        connectedInputsOf(live.current.graph, nodeId),
        variadicLabels.countError,
      );
      switch (decision.kind) {
        case "apply":
          applyPortCount(nodeId, set, decision.count, false);
          return;
        case "refuse":
          toastError(decision.reason);
          return;
        case "ask":
          // The question is asked BEFORE anything happens, and it names every wire by the port it is
          // plugged into — a count of doomed edges is not something a person can check against what
          // they are looking at.
          track("graph_ports_shrink_blocked", {
            graph: b.id,
            set: set.id,
            from: set.count,
            to: decision.count,
            blocked: decision.blockers.length,
          });
          setPendingEdit({
            copy: {
              title: t("ports.resizeTitle", { count: decision.blockers.length }),
              body: t("ports.resizeBody", {
                from: set.count,
                to: decision.count,
                portName: set.name.toLowerCase(),
                count: decision.blockers.length,
              }),
              consequences: decision.blockers.map((blocker) =>
                t("ports.wireRemoved", { port: blocker.label }),
              ),
              footer: t("ports.resizeFooter"),
              confirmLabel: t("ports.resizeConfirm", { count: decision.blockers.length }),
              cancelLabel: t("ports.resizeCancel"),
            },
            run: () => applyPortCount(nodeId, set, decision.count, true),
          });
          return;
      }
    },
    [applyPortCount, t],
  );

  /** Delete ONE port and compact — a different act from shrinking, because it renumbers the rest. */
  const removePort = React.useCallback(
    (nodeId: string, setId: string, index: number) => {
      const b = live.current.binding;
      const node = live.current.byId.get(nodeId);
      const set = node ? variadicSetOf(node, setId) : undefined;
      if (!b.removePort || !set) return;
      const apply = (detach: boolean) => {
        try {
          b.removePort!(nodeId, setId, index, detach ? { detach: true } : undefined);
          track("graph_port_removed", { graph: b.id, set: setId, index, detached: detach });
        } catch (err) {
          toastError(err instanceof Error ? err.message : String(err));
        }
      };
      if (portIsWired(set, index, connectedInputsOf(live.current.graph, nodeId))) {
        const port = `${set.name} ${index}`;
        setPendingEdit({
          copy: {
            title: t("ports.removeTitle"),
            body: t("ports.removeBody", { port, portName: set.name.toLowerCase() }),
            consequences: [t("ports.wireRemoved", { port })],
            footer: t("ports.removeFooter"),
            confirmLabel: t("ports.removeConfirm"),
            cancelLabel: t("ports.removeCancel"),
          },
          run: () => apply(true),
        });
        return;
      }
      apply(false);
    },
    [t],
  );

  /** Restack: move a binding between numbered ports. Destroys nothing, so it never asks. */
  const movePortBinding = React.useCallback(
    (nodeId: string, setId: string, from: number, to: number) => {
      const b = live.current.binding;
      if (!b.movePortBinding) return;
      try {
        b.movePortBinding(nodeId, setId, from, to);
        track("graph_port_moved", { graph: b.id, set: setId, from, to });
      } catch (err) {
        toastError(err instanceof Error ? err.message : String(err));
      }
    },
    [],
  );

  // The toolbar button has no pointer position to speak of, so the node lands at the centre of the view
  // and the palette opens over it (the clamp in `AddMenu` does the rest).
  const openAddMenuCentered = React.useCallback(() => {
    const sx = viewport.w / 2;
    const sy = viewport.h / 2;
    openAddMenu(sx, sy, "toolbar", { sx: sx - 128, sy: sy - 40 });
  }, [viewport, openAddMenu]);

  // ── The editor's TOOLS, declared once ─────────────────────────────────────────────────────────
  //
  // These used to be a strip inside the editor, directly under the shell's own tab row — two toolbars
  // stacked, on the surface with the least vertical room there is. They are DATA now, published to
  // whichever panel this editor is mounted in, and the region draws them in the row it already has
  // (`components/regions/panelActions.ts`). The pane gets that row back as canvas.
  //
  // `priority` is what survives a narrow row, and it is not the reading order: on a phone the controls
  // that must not disappear are the ones you need to get un-lost (fit, zoom) and the one that makes the
  // editor an editor (add). Wire colouring and the overview map go to the menu first.
  const canWrap = !!binding.wrapNodes && selNodes.size > 0;
  const actions = React.useMemo<PanelAction[]>(() => {
    const list: PanelAction[] = [];
    if (!readOnly) {
      list.push({
        id: "add",
        label: t("addNode"),
        hint: t("addNodeShortcut"),
        icon: <Icons.Plus className="h-4 w-4" />,
        onSelect: openAddMenuCentered,
        priority: 0,
      });
      list.push({
        id: "tidy",
        label: t("tidyLayout"),
        hint: t("tidyDesc"),
        icon: <Icons.Layers className="h-4 w-4" />,
        onSelect: doTidy,
        priority: 3,
      });
      // Wrapping appears only when there is something to wrap and a domain that can hold it.
      if (canWrap) {
        list.push({
          id: "wrap",
          label: t("wrapSelection"),
          hint: t("wrapDesc"),
          icon: <Icons.Box className="h-4 w-4" />,
          onSelect: doWrap,
          priority: 4,
        });
      }
    }
    list.push({
      id: "fit",
      label: t("zoomToFit"),
      icon: <Icons.Crosshair className="h-4 w-4" />,
      onSelect: doFit,
      priority: 1,
    });
    // The zoom readout IS the reset control — the one thing a percentage is good for beyond reading.
    list.push({
      id: "zoom",
      label: t("zoom"),
      hint: t("resetZoom"),
      icon: <Icons.Search className="h-4 w-4" />,
      text: `${Math.round(camera.scale * 100)}%`,
      onSelect: resetZoom,
      priority: 2,
    });
    // Wire type encoding. OFF by default — see `../wireStyle.ts` for why the default is monochrome and
    // why this is a view mode rather than the app growing a palette.
    list.push({
      id: "wire-colour",
      label: t("colourWires"),
      hint: colored ? t("wiresColouredByType") : t("colourWires"),
      icon: <Icons.Tag className="h-4 w-4" />,
      pressed: colored,
      onSelect: toggleColored,
      priority: 6,
    });
    list.push({
      id: "minimap",
      label: t("overviewMap"),
      hint: minimap ? t("hideOverviewMap") : t("showOverviewMap"),
      icon: <Icons.Grid className="h-4 w-4" />,
      pressed: minimap,
      onSelect: toggleMinimap,
      priority: 5,
    });
    return list;
  }, [
    t,
    readOnly,
    canWrap,
    openAddMenuCentered,
    doTidy,
    doWrap,
    doFit,
    resetZoom,
    camera.scale,
    colored,
    toggleColored,
    minimap,
    toggleMinimap,
  ]);

  // Did a region take them? A panel body's tools belong in the panel's row; a full-page node editor has
  // no such row, so it draws the SAME bar itself (one definition of the toolbar, two possible hosts).
  const actionsClaimed = usePanelActions(actions, [actions]);
  // Only used when nobody claimed them: the row this editor then draws for itself. The breadcrumb is
  // what has to keep room (it scrolls, so it can be squeezed, but not to nothing).
  const { ref: ownRowRef, available: ownRowSpace } = useActionRowSpace(96);

  // ── Keyboard ──
  const focused = React.useRef(false);
  React.useEffect(() => {
    const track = (e: PointerEvent) => {
      focused.current = !!wrapRef.current?.contains(e.target as Node);
    };
    window.addEventListener("pointerdown", track, true);
    return () => window.removeEventListener("pointerdown", track, true);
  }, []);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ae = document.activeElement as HTMLElement | null;
      const typing =
        ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.isContentEditable);
      if (e.key === "Escape") {
        setAddMenu(null);
        setSelNodes(new Set());
        setSelEdges(new Set());
        closePeek();
        if (drag.current?.kind === "connect") {
          drag.current = null;
          setRubber(null);
          setDropTarget(null);
          setConnectFrom(null);
        }
        return;
      }
      if (typing || !focused.current) return;
      const b = live.current.binding;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        if (!live.current.readOnly) {
          for (const id of selEdges) b.disconnect(id);
          for (const id of selNodes) {
            const n = live.current.byId.get(id);
            if (n && !n.pinned) b.removeNode(id);
          }
        }
        setSelNodes(new Set());
        setSelEdges(new Set());
        closePeek(); // the wire it was describing may no longer exist
      } else if (e.key === "m" || e.key === "M") {
        if (!live.current.readOnly) {
          for (const id of selNodes) {
            const n = live.current.byId.get(id);
            if (n) b.setMuted(id, !n.muted);
          }
        }
      } else if ((e.key === "g" || e.key === "G") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        doWrap();
      } else if ((e.key === "a" || e.key === "A") && e.shiftKey) {
        e.preventDefault();
        openAddMenuAtPointer();
      } else if (e.key === "Tab") {
        e.preventDefault();
        openAddMenuAtPointer();
      }
    };
    const openAddMenuAtPointer = () => {
      const { sx, sy } = lastPointer.current;
      openAddMenu(sx, sy, "keyboard");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selNodes, selEdges, closePeek, doWrap, openAddMenu]);

  // ── Noodle geometry ──
  const noodles = React.useMemo(() => {
    const out: {
      id: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      muted: boolean;
      type: string;
    }[] = [];
    for (const e of graph.edges) {
      const a = byId.get(e.from.node);
      const b = byId.get(e.to.node);
      if (!a || !b) continue;
      const p1 = socketCenter(a, e.from.socket, "out");
      const p2 = socketCenter(b, e.to.socket, "in");
      if (!p1 || !p2) continue;
      out.push({
        id: e.id,
        x1: p1.x,
        y1: p1.y,
        x2: p2.x,
        y2: p2.y,
        muted: !!(a.muted || b.muted),
        // A wire carries what LEAVES its source. The target port may be a wildcard (`any`), so reading
        // the type off that end would erase the one fact the wire has.
        type: socketById(a, e.from.socket)?.type ?? "any",
      });
    }
    return out;
  }, [graph.edges, byId]);

  const rubberEndpoints = React.useMemo(() => {
    const it = drag.current;
    if (!rubber || !it || it.kind !== "connect") return null;
    const node = byId.get(it.from.node);
    if (!node) return null;
    const p = socketCenter(node, it.from.socket, it.from.dir);
    if (!p) return null;
    // draw out→in orientation regardless of which end we grabbed
    return it.from.dir === "out"
      ? { x1: p.x, y1: p.y, x2: rubber.x, y2: rubber.y, type: it.from.type }
      : { x1: rubber.x, y1: rubber.y, x2: p.x, y2: p.y, type: it.from.type };
  }, [rubber, byId]);

  // The noodle SVG is sized to a real world-bounds box (with a matching viewBox) so its wire
  // hit-paths are actually hit-testable — a 1×1 overflow-visible svg won't receive pointer events
  // outside its box in most browsers.
  const svgBox = React.useMemo(() => {
    const b = graphBounds(enodes);
    const pad = 600;
    return {
      x: b.minX - pad,
      y: b.minY - pad,
      w: b.maxX - b.minX + pad * 2,
      h: b.maxY - b.minY + pad * 2,
    };
  }, [enodes]);

  const worldTf = `translate(${camera.x}px, ${camera.y}px) scale(${camera.scale})`;

  // The wire hit-band is authored in SCREEN px and divided by the zoom, so it stays the same size to
  // the hand at any camera. A world-space constant (what this used to be) collapsed to a few pixels
  // exactly when the graph was zoomed out and the wires were hardest to hit.
  const wireHitWidth = Math.max(
    14,
    (coarsePointer ? WIRE_HIT_PX_COARSE : WIRE_HIT_PX) / camera.scale,
  );

  /** The card model for the peeked wire — pure, so what it says is decided in `../wirePreview`. */
  const peekModel = React.useMemo(() => {
    if (!wirePeek) return null;
    const edge = graph.edges.find((e) => e.id === wirePeek.edgeId);
    const fromNode = edge ? byId.get(edge.from.node) : undefined;
    const toNode = edge ? byId.get(edge.to.node) : undefined;
    const fromSock = fromNode && edge ? socketById(fromNode, edge.from.socket) : undefined;
    const toSock = toNode && edge ? socketById(toNode, edge.to.socket) : undefined;
    return wirePreviewModel({
      from: fromNode && fromSock ? { node: fromNode, socket: fromSock } : null,
      to: toNode && toSock ? { node: toNode, socket: toSock } : null,
      preview: wirePeek.preview,
      fmt,
      copy: previewCopy,
    });
  }, [wirePeek, graph.edges, byId, fmt, previewCopy]);

  const tipModel = React.useMemo(() => {
    if (!hoverTip) return null;
    const node = byId.get(hoverTip.node);
    return socketPreviewModel({
      node,
      socket: node ? socketById(node, hoverTip.socket) : undefined,
      preview: hoverTip.preview,
      fmt,
      copy: previewCopy,
    });
  }, [hoverTip, byId, fmt, previewCopy]);

  /** Keep a card fully on-screen: it centers on its anchor, so clamp to half its own width. */
  const clampX = React.useCallback(
    (sx: number) => {
      const half = 118;
      const w = viewport.w || 400;
      return Math.min(Math.max(sx, half), Math.max(half, w - half));
    },
    [viewport.w],
  );
  /** The dock is short (140–900px). Pointing in its lower half flips the card above the pointer so it
   *  is not clipped by the canvas — a preview you can only see the top edge of is not a preview. */
  const placeAt = React.useCallback(
    (sy: number): "above" | "below" => (viewport.h && sy > viewport.h / 2 ? "above" : "below"),
    [viewport.h],
  );

  const prompt = pendingEdit?.copy ?? null;

  // ALL OF IT IS CANVAS, unless there is something to say.
  //
  // The editor used to draw a permanent toolbar row here — first floating over the top-left of the
  // canvas, then docked above it. Both spent the pane's scarcest axis on controls the shell's own tab
  // row could carry, and it now does (`components/regions/panelActions.ts`). What is left is a row that
  // appears only when one of two things is true: we are INSIDE a node and there is a way back out, or
  // nobody claimed the tools and this editor has to draw them itself (the full-page route). On a flat
  // document inside a panel — the common case, and every bottom pane — there is no row at all.
  const showRow = path.length > 0 || (!actionsClaimed && !floatTools);
  const floatBar = !actionsClaimed && !!floatTools;
  return (
    <div className={cn("bg-bg flex h-full w-full flex-col overflow-hidden", className)}>
      {showRow && (
        <div
          ref={floatBar ? undefined : ownRowRef}
          className={cn(
            "border-line flex shrink-0 items-center gap-1 border-b px-1.5",
            coarsePointer ? "h-11" : "h-9",
          )}
        >
          {path.length > 0 && (
            <GraphBreadcrumb
              path={path.map((p) => ({ nodeId: p.nodeId, title: p.title }))}
              rootTitle={rootBinding.title ?? t("graphFallbackTitle")}
              onAscendTo={ascendTo}
              coarse={coarsePointer}
            />
          )}
          {!actionsClaimed && !floatTools && (
            <PanelActionsBar
              actions={actions}
              available={ownRowSpace}
              region="editor"
              panelId={rootBinding.id}
              coarse={coarsePointer}
              className="ml-auto"
            />
          )}
        </div>
      )}

      <div
        ref={wrapRef}
        className="relative min-h-0 w-full flex-1 touch-none overflow-hidden"
        style={{
          cursor: "grab",
          backgroundImage: dotGridStyle(camera),
          backgroundSize: `${24 * camera.scale}px ${24 * camera.scale}px`,
          backgroundPosition: `${camera.x}px ${camera.y}px`,
        }}
        // CAPTURE, so a press that lands on a node or a socket is still counted: a pinch is "two
        // pointers down anywhere on the canvas", and those children stop propagation.
        onPointerDownCapture={(e) =>
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
        }
        onPointerDown={onWrapPointerDown}
        onContextMenu={onWrapContextMenu}
        onDoubleClick={onWrapDoubleClick}
      >
        {/* transformed world layer */}
        <div className="absolute left-0 top-0 origin-top-left" style={{ transform: worldTf }}>
          {/* SVG noodle layer (under nodes) */}
          <svg
            className="pointer-events-none absolute overflow-visible"
            style={{ left: svgBox.x, top: svgBox.y }}
            width={svgBox.w}
            height={svgBox.h}
            viewBox={`${svgBox.x} ${svgBox.y} ${svgBox.w} ${svgBox.h}`}
            aria-hidden
          >
            {noodles.map((nd) => {
              const edge = graph.edges.find((e) => e.id === nd.id)!;
              const incident = incidentNodes
                ? incidentNodes.has(edge.from.node) && incidentNodes.has(edge.to.node)
                : true;
              const selActive = selNodes.size > 0 || selEdges.size > 0;
              const selected = selEdges.has(nd.id);
              return (
                <Noodle
                  key={nd.id}
                  x1={nd.x1}
                  y1={nd.y1}
                  x2={nd.x2}
                  y2={nd.y2}
                  style={wireTypeStyle(nd.type, {
                    colored,
                    selected,
                    hovered: hoverEdge === nd.id,
                    muted: nd.muted,
                  })}
                  marker={showsTypeMarker({
                    scale: camera.scale,
                    x1: nd.x1,
                    y1: nd.y1,
                    x2: nd.x2,
                    y2: nd.y2,
                  })}
                  selected={selected}
                  dimmed={selActive && !selected && !(incidentNodes ? incident : false)}
                  hitWidth={wireHitWidth}
                  onPointerDown={(e) => onEdgeDown(e, nd.id)}
                  onPointerEnter={(e) => onEdgeEnter(e, nd.id)}
                  onPointerLeave={() => onEdgeLeave(nd.id)}
                />
              );
            })}
            {rubberEndpoints && (
              <Noodle
                x1={rubberEndpoints.x1}
                y1={rubberEndpoints.y1}
                x2={rubberEndpoints.x2}
                y2={rubberEndpoints.y2}
                style={wireTypeStyle(rubberEndpoints.type, { colored, pending: true })}
                pending
              />
            )}
          </svg>

          {/* Nodes */}
          {enodes.map((n) => {
            const isSel = selNodes.has(n.id);
            const dimmed = incidentNodes ? !incidentNodes.has(n.id) : false;
            const dt =
              dropTarget && dropTarget.node === n.id
                ? { socket: dropTarget.socket, dir: dropTarget.dir }
                : null;
            return (
              <NodeBox
                key={n.id}
                node={n}
                selected={isSel}
                dimmed={dimmed}
                readOnly={readOnly}
                coarse={coarsePointer}
                connectedInputs={connectedByNode.get(n.id) ?? EMPTY_SET}
                dropTarget={dt}
                channelDropTarget={channelTarget && channelTarget.node === n.id ? channelTarget.set : null}
                connectingActive={connectFrom?.dir === "out"}
                viewerPreview={n.isViewer ? (viewerPreviews.get(n.id) ?? null) : null}
                onNodePointerDown={(e) => onNodePointerDown(e, n.id)}
                onToggleMute={() => !readOnly && binding.setMuted(n.id, !n.muted)}
                onToggleCollapse={() =>
                  setCollapseOverride((prev) => {
                    const next = new Set(prev);
                    next.has(n.id) ? next.delete(n.id) : next.add(n.id);
                    return next;
                  })
                }
                onSocketPointerDown={onSocketPointerDown}
                onSocketEnter={onSocketEnter}
                onSocketLeave={onSocketLeave}
                onSocketContextMenu={onSocketContextMenu}
                onWidgetChange={(key, value) => binding.setParam(n.id, key, value)}
                onPortCount={
                  n.variadic?.length
                    ? (setId, count) => changePortCount(n.id, setId, count)
                    : undefined
                }
                onMovePort={
                  n.variadic?.length
                    ? (setId, from, to) => movePortBinding(n.id, setId, from, to)
                    : undefined
                }
                onRemovePort={
                  n.variadic?.length ? (setId, index) => removePort(n.id, setId, index) : undefined
                }
                onRun={n.runnable ? () => binding.runNode?.(n.id) : undefined}
                onEnter={n.inner && binding.enter ? () => descend(n.id) : undefined}
              />
            );
          })}
        </div>

        {/* Marquee rectangle (screen space) */}
        {marquee && <MarqueeBox marquee={marquee} camera={camera} />}

        {/* The overview map, when the reader wants it. It is a small panel parked over the corner of the
          canvas, which is a fair trade on a laptop and a bad one on a phone — so it is a toggle in the
          panel's control row rather than a fixture, and it starts hidden on a coarse pointer. */}
        {floatBar && (
          <div ref={ownRowRef} className="pointer-events-none absolute inset-x-0 top-1 z-20 flex justify-end px-1.5">
            <div
              className="bg-bg/70 border-line pointer-events-auto rounded-md border backdrop-blur-sm"
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.stopPropagation()}
            >
              <PanelActionsBar
                actions={actions}
                available={ownRowSpace}
                region="editor"
                panelId={rootBinding.id}
                coarse={coarsePointer}
              />
            </div>
          </div>
        )}
        {minimap && (
          <div className="pointer-events-auto absolute bottom-3 right-3">
            <Minimap
              nodes={enodes}
              selectedIds={selNodes}
              camera={camera}
              viewportW={viewport.w}
              viewportH={viewport.h}
              onJump={(wx, wy) => {
                // recenter camera on (wx,wy)
                const c = cameraRef.current;
                panBy(viewport.w / 2 - (wx * c.scale + c.x), viewport.h / 2 - (wy * c.scale + c.y));
              }}
            />
          </div>
        )}

        {/* ── The wire peek: hover (or tap) a connection to see what it carries. ── */}
        {wirePeek && peekModel && !drag.current && (
          <PreviewCard
            model={peekModel}
            x={clampX(wirePeek.sx)}
            y={wirePeek.sy}
            placement={placeAt(wirePeek.sy)}
            sticky={wirePeek.sticky}
            onDismiss={closePeek}
          />
        )}

        {/* Socket hover tooltip — the same card, read from a single port rather than a wire. */}
        {hoverTip && tipModel && !wirePeek && !drag.current && (
          <PreviewCard
            model={tipModel}
            x={clampX(hoverTip.sx)}
            y={hoverTip.sy}
            placement={placeAt(hoverTip.sy)}
          />
        )}

        {/* Pinned port previews (right-click, or press and hold, a socket) — they persist across other
          hovers, and each carries its own 44px dismiss button. */}
        {pinned.map((p) => {
          const node = byId.get(p.node);
          const model = socketPreviewModel({
            node,
            socket: node ? socketById(node, p.socket) : undefined,
            preview: p.preview,
            fmt,
            copy: previewCopy,
          });
          return (
            <PreviewCard
              key={p.id}
              model={model}
              x={clampX(p.sx)}
              y={p.sy}
              placement={placeAt(p.sy)}
              sticky
              onDismiss={() => setPinned((prev) => prev.filter((x) => x.id !== p.id))}
            />
          );
        })}

        {/* Add menu */}
        {addMenu && (
          <AddMenu
            types={binding.nodeTypes()}
            x={addMenu.sx}
            y={addMenu.sy}
            containerW={viewport.w}
            containerH={viewport.h}
            coarse={coarsePointer}
            onPick={(type, pick) => {
              // How the type was FOUND is the thing worth knowing about a hierarchy: if nobody ever
              // browses to a branch, the branch is decoration, and if nobody searches, the search box is.
              track("graph_node_added", {
                graph: binding.id,
                type,
                open: addMenu.via,
                found: pick.via,
                depth: pick.depth,
              });
              binding.addNode(type, addMenu.wx, addMenu.wy);
              setAddMenu(null);
            }}
            onClose={() => setAddMenu(null)}
          />
        )}
      </div>

      {/* ── The one thing said before an edit that costs something. ──
             Not "are you sure?" — a list of what will actually be different afterwards, and then the
             decision, which is genuinely the user's to make. Two producers feed it: a graph that is a
             PROJECTION of something else (the first substantive edit of the session), and a resize that
             would cut wires off an ordered input set (every time, naming each one). The canonical
             `Sheet` (a bottom sheet on a phone, a centred card on a desktop), never a hand-rolled modal. */}
      {pendingEdit && prompt && (
        <Sheet
          closeLabel={tPreview("close")}
          open
          onClose={() => {
            pendingEdit.onCancel?.();
            setPendingEdit(null);
          }}
          title={prompt.title}
          size="sm"
        >
          <div className="flex flex-col gap-4">
            <p className="text-text-soft text-sm leading-relaxed">{prompt.body}</p>
            {prompt.consequences.length > 0 && (
              <ul className="divide-line border-line divide-y border-y">
                {prompt.consequences.map((line) => (
                  <li key={line} className="text-text py-2.5 text-sm leading-snug">
                    {line}
                  </li>
                ))}
              </ul>
            )}
            <p className="text-muted text-[12.5px] leading-snug">{prompt.footer}</p>
            <div className="flex items-center justify-end gap-2">
              <Button
                variant="ghost"
                onClick={() => {
                  pendingEdit.onCancel?.();
                  setPendingEdit(null);
                }}
              >
                {prompt.cancelLabel}
              </Button>
              <Button
                onClick={() => {
                  const { run, onConfirm } = pendingEdit;
                  onConfirm?.();
                  setPendingEdit(null);
                  // The substrate may still refuse (it is the authority, not this sheet). A refusal
                  // arriving here is spoken, never swallowed — the user pressed a button and is owed
                  // the answer.
                  try {
                    run();
                  } catch (err) {
                    toastError(err instanceof Error ? err.message : String(err));
                  }
                }}
              >
                {prompt.confirmLabel}
              </Button>
            </div>
          </div>
        </Sheet>
      )}
    </div>
  );
}

function MarqueeBox({
  marquee,
  camera,
}: {
  marquee: { x0: number; y0: number; x1: number; y1: number };
  camera: { x: number; y: number; scale: number };
}) {
  const sx0 = Math.min(marquee.x0, marquee.x1) * camera.scale + camera.x;
  const sy0 = Math.min(marquee.y0, marquee.y1) * camera.scale + camera.y;
  const w = Math.abs(marquee.x1 - marquee.x0) * camera.scale;
  const h = Math.abs(marquee.y1 - marquee.y0) * camera.scale;
  return (
    <div
      className="border-accent bg-accent/10 pointer-events-none absolute z-10 rounded-sm border"
      style={{ left: sx0, top: sy0, width: w, height: h }}
    />
  );
}

/** A faint dot-grid background whose spacing tracks zoom (keeps the canvas from feeling void). */
function dotGridStyle(camera: { scale: number }): string {
  const gap = 24 * camera.scale;
  if (gap < 6) return "none";
  return `radial-gradient(circle, var(--line) 1px, transparent 1px)`;
}
