"use client";

import * as React from "react";
import { useTranslations } from "../intl";
import { cn, Icons } from "@commandagi/ui";
import type { NGNode, NGPreview, NGVariadicSet, SocketDirection } from "../types";
import { HEADER_H, NODE_WIDTH, ROW_H } from "./layout";
import { Socket, socketHitPx } from "./Socket";
import { WidgetControl } from "./Widgets";
import { PreviewRender } from "./PreviewRender";

/**
 * One draggable node — an absolutely-positioned HTML card inside the transformed world layer (so its
 * inline widgets are real DOM inputs). Socket glyphs are absolutely positioned ON the node edges at
 * the EXACT `socketCenter` geometry, so the SVG noodles underneath always meet them. Inputs down the
 * left, outputs down the right; body widgets below.
 */

export interface NodeBoxProps {
  node: NGNode;
  selected: boolean;
  dimmed: boolean;
  readOnly?: boolean;
  /**
   * The pointer is a finger. Everything a person AIMS at grows to 44px; nothing they LOOK at changes
   * size, so a node is the same node on a phone and a laptop — only its targets are honest about which
   * one you are holding. Gated on pointer type rather than viewport width, because a touch laptop and a
   * phone have different problems and only one of them is about width.
   */
  coarse?: boolean;
  connectedInputs: Set<string>;
  /** live connect in progress: the compatible drop target to spotlight, if this node owns it. */
  dropTarget?: { socket: string; dir: SocketDirection } | null;
  /** live connect in progress over this node's "+ Channel" row of this set: dropping adds the channel, wired. */
  channelDropTarget?: string | null;
  connectingActive?: boolean;
  viewerPreview?: NGPreview | null;
  onNodePointerDown: (e: React.PointerEvent) => void;
  onToggleMute: () => void;
  onToggleCollapse: () => void;
  onSocketPointerDown: (
    e: React.PointerEvent,
    nodeId: string,
    socketId: string,
    dir: SocketDirection,
  ) => void;
  onSocketEnter: (
    e: React.PointerEvent,
    nodeId: string,
    socketId: string,
    dir: SocketDirection,
  ) => void;
  onSocketLeave: () => void;
  onSocketContextMenu: (
    e: React.MouseEvent,
    nodeId: string,
    socketId: string,
    dir: SocketDirection,
  ) => void;
  onWidgetChange: (key: string, value: unknown) => void;
  /**
   * Resize one ORDERED INPUT SET — the number picker below. The editor asks
   * `../variadicPorts.resolveResize` first, so this never has to decide whether it may cut a wire.
   */
  onPortCount?: (setId: string, count: number) => void;
  /** Move the binding on port `from` to position `to` (1-based) — restacking, which cuts nothing. */
  onMovePort?: (setId: string, from: number, to: number) => void;
  /**
   * Delete ONE port and compact the set — every port below moves up a number.
   *
   * Deliberately NOT the same control as the count picker's minus, because it is not the same act: the
   * minus drops the LAST port and renumbers nothing, this drops the one you pointed at and renumbers
   * everything after it. The substrate gives them separate verbs for that reason; folding them into one
   * button would silently reorder a composition on a gesture that looked like "make it smaller".
   */
  onRemovePort?: (setId: string, index: number) => void;
  /** Fire the node's async generator run (only meaningful when `node.runnable`). */
  onRun?: () => void;
  /** Descend into the graph this node holds (only passed when `node.inner` and the domain allows it). */
  onEnter?: () => void;
}

export const NodeBox = React.memo(function NodeBox({
  node,
  selected,
  dimmed,
  readOnly,
  coarse,
  connectedInputs,
  dropTarget,
  channelDropTarget,
  connectingActive,
  viewerPreview,
  onNodePointerDown,
  onToggleMute,
  onToggleCollapse,
  onSocketPointerDown,
  onSocketEnter,
  onSocketLeave,
  onSocketContextMenu,
  onWidgetChange,
  onPortCount,
  onMovePort,
  onRemovePort,
  onRun,
  onEnter,
}: NodeBoxProps) {
  const t = useTranslations("app.nodegraph.nodeBox");
  const collapsed = !!node.collapsed;
  // A 20px glyph button in a node header cannot GROW to 44px without the header growing with it, so the
  // hit area is carried out past the glyph by a negative-inset pseudo-element instead — the same trick
  // BottomPaneToggle uses. The button looks identical; the finger just stops missing it.
  const headerHit = coarse
    ? "relative after:absolute after:-inset-3 after:content-['']"
    : undefined;
  const borderTone = selected
    ? "border-accent"
    : node.error
      ? "border-bad"
      : node.muted
        ? "border-line border-dashed"
        : "border-line";

  return (
    <div
      data-node-id={node.id}
      onPointerDown={onNodePointerDown}
      // A double-click on a node NEVER reaches the canvas (which would open the add menu on top of the
      // node you just aimed at). On a node that holds a graph it is the mouse accelerator for Enter;
      // the button below is what makes the same thing reachable by finger.
      onDoubleClick={(e) => {
        e.stopPropagation();
        onEnter?.();
      }}
      className={cn(
        "bg-bg absolute select-none rounded-2xl border shadow-sm transition-[opacity,box-shadow]",
        borderTone,
        selected && "ring-accent/40 shadow-md ring-1",
        node.muted && "opacity-55",
        dimmed && "opacity-30",
      )}
      style={{ left: node.x, top: node.y, width: NODE_WIDTH }}
    >
      {/* ── Header ── */}
      <div
        className={cn(
          "border-line bg-panel flex items-center gap-1.5 rounded-t-2xl border-b px-2",
          collapsed && "rounded-b-2xl border-b-0",
        )}
        style={{ height: HEADER_H, cursor: readOnly ? "default" : "grab" }}
      >
        <button
          type="button"
          tabIndex={-1}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onToggleCollapse}
          className={cn(
            "text-text-soft hover:text-text grid h-5 w-5 shrink-0 place-items-center rounded",
            headerHit,
          )}
          aria-label={collapsed ? "Expand" : "Collapse"}
        >
          {collapsed ? (
            <Icons.ChevronRight className="h-3.5 w-3.5" />
          ) : (
            <Icons.ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-text-strong truncate text-[12.5px] font-medium leading-tight">
            {node.title}
          </div>
          {node.category && !collapsed && (
            <div className="text-text-soft/70 truncate text-[9.5px] uppercase leading-tight tracking-wide">
              {node.category}
            </div>
          )}
        </div>
        {node.badge && (
          <span
            className={cn(
              "shrink-0 rounded-full px-1.5 py-0.5 text-xs font-semibold uppercase",
              node.badge.level === "good" && "bg-good/15 text-good",
              node.badge.level === "warn" && "bg-warn/15 text-warn",
              node.badge.level === "bad" && "bg-bad/15 text-bad",
            )}
            title={node.badge.text}
          >
            {node.badge.text}
          </span>
        )}
        {!readOnly && (
          <button
            type="button"
            tabIndex={-1}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onToggleMute}
            className={cn(
              "grid h-5 w-5 shrink-0 place-items-center rounded",
              node.muted ? "text-warn" : "text-text-soft hover:text-text",
              headerHit,
            )}
            aria-label={node.muted ? "Unmute node" : "Mute node"}
            title={node.muted ? "Muted" : "Mute"}
          >
            {node.muted ? (
              <Icons.Pause className="h-3.5 w-3.5" />
            ) : (
              <Icons.Play className="h-3.5 w-3.5" />
            )}
          </button>
        )}
      </div>

      {/* ── Socket rows (labels + inline widgets) ── */}
      {!collapsed && (
        <div
          className="relative"
          style={{ height: Math.max(node.inputs.length, node.outputs.length) * ROW_H }}
        >
          {node.inputs.map((s, i) => {
            const isConnected = connectedInputs.has(s.id);
            const widget = node.socketWidgets?.[s.id];
            const set = s.set ? node.variadic?.find((v) => v.id === s.set) : undefined;
            return (
              <div
                key={s.id}
                className="absolute left-0 flex items-center pl-3 pr-2"
                // A row that shares its line with an output leaves the right side to the output's name.
                style={{ top: i * ROW_H, height: ROW_H, width: i < node.outputs.length ? "64%" : "100%" }}
              >
                {/* THE PORT'S NUMBER. Not decoration and not a bullet — for an ordered set the number IS
                    what the port means (port 1 composites over port 2), so it is drawn as strongly as
                    the name and in tabular figures so a column of them lines up. */}
                {s.ordinal != null && (
                  <span
                    className="border-line text-text mr-1.5 min-w-[1.1rem] shrink-0 rounded border px-1 text-center text-xs font-medium tabular-nums leading-[14px]"
                    aria-hidden
                  >
                    {s.ordinal}
                  </span>
                )}
                <span className="text-text-soft truncate text-xs">{s.name}</span>
                {/* RESTACKING. Moving a binding between numbered ports renumbers nothing and destroys
                    nothing, which is why it is a different verb from resizing and gets a control that
                    never asks a question. These are mouse-sized, deliberately: a 26px row cannot hold two
                    44px targets, and touch already has a first-class way to restack — drag the wire to
                    the number you want, which is unambiguous precisely because the ports are numbered. */}
                {set && !readOnly && (onMovePort || onRemovePort) && (
                  <span
                    className="ml-auto flex shrink-0 items-center"
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    {onMovePort && set.count > 1 && (
                      <>
                        <button
                          type="button"
                          tabIndex={-1}
                          disabled={s.ordinal === 1}
                          onClick={() => onMovePort(set.id, s.ordinal!, s.ordinal! - 1)}
                          className="text-text-soft hover:text-text grid h-5 w-5 place-items-center rounded transition-colors disabled:opacity-25"
                          aria-label={t("moveUp", { name: s.name, ordinal: String(s.ordinal) })}
                          title={t("moveUpShort")}
                        >
                          <Icons.ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          tabIndex={-1}
                          disabled={s.ordinal === set.count}
                          onClick={() => onMovePort(set.id, s.ordinal!, s.ordinal! + 1)}
                          className="text-text-soft hover:text-text grid h-5 w-5 place-items-center rounded transition-colors disabled:opacity-25"
                          aria-label={t("moveDown", { name: s.name, ordinal: String(s.ordinal) })}
                          title={t("moveDownShort")}
                        >
                          <Icons.ArrowUp className="h-3 w-3 rotate-180" />
                        </button>
                      </>
                    )}
                    {onRemovePort && set.count > set.min && (
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => onRemovePort(set.id, s.ordinal!)}
                        className="text-text-soft hover:text-bad grid h-5 w-5 place-items-center rounded transition-colors"
                        aria-label={t("remove", { name: s.name, ordinal: String(s.ordinal) })}
                        title={t("removeWithNote", { name: s.name, ordinal: String(s.ordinal) })}
                      >
                        <Icons.X className="h-3 w-3" />
                      </button>
                    )}
                  </span>
                )}
                {!isConnected && widget && (
                  <div
                    className="ml-auto min-w-0 max-w-[58%] flex-1"
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    {/* The row already names the port, so the widget drops its own label and fits the row. */}
                    <WidgetControl
                      widget={{ ...widget, label: undefined }}
                      disabled={readOnly}
                      onChange={(v) => onWidgetChange(widget.key, v)}
                    />
                  </div>
                )}
              </div>
            );
          })}
          {node.outputs.map((s, j) => (
            <div
              key={s.id}
              className="absolute right-0 flex items-center justify-end pl-2 pr-3"
              style={{ top: j * ROW_H, height: ROW_H, width: "100%" }}
            >
              <span className="text-text-soft truncate text-xs">{s.name}</span>
            </div>
          ))}
        </div>
      )}

      {/* ── "+ CHANNEL" under each variable list of ports, ON the node: a channel is part of the node's
             shape, so adding one happens where the channels are. "×" beside a channel takes it away. */}
      {!collapsed &&
        node.variadic?.map((set) => (
          <AddChannel
            key={set.id}
            set={set}
            readOnly={readOnly}
            coarse={coarse}
            dropActive={channelDropTarget === set.id}
            onAdd={onPortCount ? () => onPortCount(set.id, set.count + 1) : undefined}
          />
        ))}

      {/* ── Body widgets ── */}
      {!collapsed && node.widgets && node.widgets.length > 0 && (
        <div
          className="border-line/60 flex flex-col gap-1.5 border-t px-3 py-2"
          onPointerDown={(e) => e.stopPropagation()}
        >
          {node.widgets.map((w) => (
            <WidgetControl
              key={w.key}
              widget={w}
              disabled={readOnly}
              onChange={(v) => onWidgetChange(w.key, v)}
            />
          ))}
        </div>
      )}

      {/* ── ENTER: this node holds a graph, so it is somewhere you can go. ──
             A real button, not a double-click, because double-click is not a touch gesture and a
             feature reachable only by mouse is a feature that does not exist on a phone. 44px tall so
             it is a finger target at 100% zoom; double-click on the node does the same thing for a
             mouse, and the node still says how much is in there either way. */}
      {!collapsed && node.inner && (
        <div
          className="border-line/60 border-t px-3 py-2"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={onEnter}
            disabled={!onEnter}
            className={cn(
              "border-line flex h-11 w-full items-center gap-2 rounded-md border px-2.5 text-[11.5px] transition-colors",
              onEnter
                ? "text-text hover:border-line-strong hover:bg-panel"
                : "text-text-soft opacity-60",
            )}
            title={onEnter ? "Open this node's graph" : "This node's graph cannot be opened here"}
          >
            <Icons.Box className="text-text-soft h-4 w-4 shrink-0" />
            <span className="truncate">
              {t("nodesInside", {
                nodes: String(node.inner.nodes),
                arg2: ` ${node.inner.nodes === 1 ? t("node") : t("nodes")}`,
              })}
            </span>
            <Icons.ChevronRight className="text-text-soft ml-auto h-4 w-4 shrink-0" />
          </button>
        </div>
      )}

      {/* ── Generator "Run" action: model calls are async + side-effecting, so they live outside the
             pure sync evaluate — Run bakes the output into the node + lands it in the domain. ── */}
      {!collapsed && node.runnable && (
        <div
          className="border-line/60 border-t px-3 py-2"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            disabled={readOnly || node.running}
            onClick={onRun}
            className={cn(
              "flex w-full items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[11.5px] font-medium transition",
              node.running
                ? "bg-panel text-text-soft"
                : "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] hover:opacity-90",
            )}
          >
            {node.running ? (
              <>
                <Icons.Spinner className="h-3.5 w-3.5 animate-spin" /> {t("generating")}
              </>
            ) : (
              <>
                <Icons.Sparkles className="h-3.5 w-3.5" /> {t("run")}
              </>
            )}
          </button>
        </div>
      )}

      {/* ── Viewer body: renders whatever feeds this node ── */}
      {!collapsed && node.isViewer && (
        <div className="border-line/60 border-t p-2" onPointerDown={(e) => e.stopPropagation()}>
          <div className="bg-panel/60 grid h-24 place-items-center overflow-hidden rounded-md">
            <PreviewRender preview={viewerPreview} compact className="max-h-24 w-full" />
          </div>
        </div>
      )}

      {node.error && !collapsed && (
        <div
          className="border-bad/40 bg-bad/5 text-bad truncate rounded-b-2xl border-t px-3 py-1 text-xs"
          title={node.error}
        >
          {node.error}
        </div>
      )}

      {/* ── Socket glyphs on the edges (exact geometry) ── */}
      {collapsed ? (
        <>
          {node.inputs.length > 0 && (
            <EdgeGlyph
              node={node}
              socketId={node.inputs[0]!.id}
              type={node.inputs[0]!.type}
              dir="in"
              top={HEADER_H / 2}
              coarse={coarse}
              connected={connectedInputs.has(node.inputs[0]!.id)}
              onSocketPointerDown={onSocketPointerDown}
              onSocketEnter={onSocketEnter}
              onSocketLeave={onSocketLeave}
              onSocketContextMenu={onSocketContextMenu}
            />
          )}
          {node.outputs.length > 0 && (
            <EdgeGlyph
              node={node}
              socketId={node.outputs[0]!.id}
              type={node.outputs[0]!.type}
              dir="out"
              top={HEADER_H / 2}
              coarse={coarse}
              connected
              onSocketPointerDown={onSocketPointerDown}
              onSocketEnter={onSocketEnter}
              onSocketLeave={onSocketLeave}
              onSocketContextMenu={onSocketContextMenu}
            />
          )}
        </>
      ) : (
        <>
          {node.inputs.map((s, i) => {
            const active =
              (dropTarget?.dir === "in" && dropTarget.socket === s.id) ||
              (connectingActive && !connectedInputs.has(s.id));
            return (
              <EdgeGlyph
                key={s.id}
                node={node}
                socketId={s.id}
                type={s.type}
                dir="in"
                top={HEADER_H + (i + 0.5) * ROW_H}
                coarse={coarse}
                connected={connectedInputs.has(s.id)}
                active={!!active}
                onSocketPointerDown={onSocketPointerDown}
                onSocketEnter={onSocketEnter}
                onSocketLeave={onSocketLeave}
                onSocketContextMenu={onSocketContextMenu}
              />
            );
          })}
          {node.outputs.map((s, j) => {
            const active = dropTarget?.dir === "out" && dropTarget.socket === s.id;
            return (
              <EdgeGlyph
                key={s.id}
                node={node}
                socketId={s.id}
                type={s.type}
                dir="out"
                top={HEADER_H + (j + 0.5) * ROW_H}
                coarse={coarse}
                connected
                active={!!active}
                onSocketPointerDown={onSocketPointerDown}
                onSocketEnter={onSocketEnter}
                onSocketLeave={onSocketLeave}
                onSocketContextMenu={onSocketContextMenu}
              />
            );
          })}
        </>
      )}
    </div>
  );
});

/**
 * "+ CHANNEL" — one more port at the bottom of a variable list of ports.
 *
 * A node that takes many inputs takes them as channels, one wire each; this adds an empty one, which is
 * never destructive. The row is also a drop target for a wire being dragged from an output
 * (`data-add-channel`, `../variadicPorts.channelDrop`): dropping there adds the channel and wires it in one
 * edit, so an empty set is wired in one gesture. Taking one away is the "×" beside that channel, which asks first when it is wired.
 * Disabled at the set's declared maximum, so the control never proposes a shape the model would refuse.
 */
function AddChannel({
  set,
  readOnly,
  coarse,
  dropActive,
  onAdd,
}: {
  set: NGVariadicSet;
  readOnly?: boolean;
  coarse?: boolean;
  dropActive?: boolean;
  onAdd?: () => void;
}) {
  const t = useTranslations("app.nodegraph.nodeBox");
  return (
    <div
      data-add-channel={set.id}
      className={cn(
        "border-line/60 flex items-center border-t px-3 py-1 transition-colors",
        dropActive && "bg-accent/15 ring-accent ring-1 ring-inset",
      )}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        tabIndex={-1}
        className={cn(
          "text-text-soft hover:text-text flex h-6 items-center gap-1 rounded px-1 text-xs transition-colors disabled:opacity-30",
          coarse && "relative after:absolute after:-inset-2 after:content-['']",
        )}
        disabled={readOnly || !onAdd || set.count >= set.max}
        onClick={() => onAdd?.()}
        aria-label={t("addChannelLabel", { lowerCase: set.name.toLowerCase() })}
        title={t("addChannelLabel", { lowerCase: set.name.toLowerCase() })}
      >
        <Icons.Plus className="h-3.5 w-3.5" />
        {t("addChannel")}
      </button>
    </div>
  );
}

function EdgeGlyph({
  node,
  socketId,
  type,
  dir,
  top,
  coarse,
  connected,
  active,
  onSocketPointerDown,
  onSocketEnter,
  onSocketLeave,
  onSocketContextMenu,
}: {
  node: NGNode;
  socketId: string;
  type: string;
  dir: SocketDirection;
  top: number;
  coarse?: boolean;
  connected?: boolean;
  active?: boolean;
  onSocketPointerDown: (
    e: React.PointerEvent,
    nodeId: string,
    socketId: string,
    dir: SocketDirection,
  ) => void;
  onSocketEnter: (
    e: React.PointerEvent,
    nodeId: string,
    socketId: string,
    dir: SocketDirection,
  ) => void;
  onSocketLeave: () => void;
  onSocketContextMenu: (
    e: React.MouseEvent,
    nodeId: string,
    socketId: string,
    dir: SocketDirection,
  ) => void;
}) {
  return (
    <div
      className="absolute z-10"
      data-node-id={node.id}
      data-socket-id={socketId}
      data-socket-dir={dir}
      // The wrapper is exactly the hit box, so the GLYPH's centre lands on `socketCenter` geometry at
      // either size — half the box, not a hardcoded 11.
      style={{
        top: top - socketHitPx(!!coarse) / 2,
        left: (dir === "in" ? 0 : NODE_WIDTH) - socketHitPx(!!coarse) / 2,
      }}
    >
      <Socket
        type={type}
        direction={dir}
        coarse={coarse}
        connected={connected}
        active={active}
        onPointerDown={(e) => onSocketPointerDown(e, node.id, socketId, dir)}
        onPointerEnter={(e) => onSocketEnter(e, node.id, socketId, dir)}
        onPointerLeave={onSocketLeave}
        onContextMenu={(e) => onSocketContextMenu(e, node.id, socketId, dir)}
      />
    </div>
  );
}
