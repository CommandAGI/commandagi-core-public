import { useEffect, useRef, type RefObject } from "react";

export interface TrackpadCursor {
  clientX: number;
  clientY: number;
}

export interface TrackpadGestureOptions {
  /**
   * Called on trackpad pinch (`ctrlKey`/`metaKey` + `wheel`, or Safari `gesturechange`),
   * and also on unmodified `wheel` when `zoomWithoutModifier` is true.
   * `factor > 1` zooms in; `factor < 1` zooms out.
   */
  onZoom?: (factor: number, cursor: TrackpadCursor, event: Event) => void;
  /**
   * Called on two-finger trackpad pan (unmodified `wheel`) when provided.
   * `dx` and `dy` follow canvas translation convention: positive `dx` moves content right,
   * positive `dy` moves content down (`dx = -deltaX`, `dy = -deltaY`).
   * Omit `onPan` on native scroll containers (timelines, PDF, spreadsheets, docs) so
   * two-finger scrolling uses the browser's native scroller while pinch still zooms.
   */
  onPan?: (dx: number, dy: number, event: WheelEvent) => void;
  /**
   * If true and `onPan` is omitted, unmodified `wheel` calls `onZoom` (useful for
   * 3D/globe cameras when the user wants plain wheel zoom alongside pinch-zoom).
   */
  zoomWithoutModifier?: boolean;
  /** Zoom sensitivity for pinch `wheel` events (default `0.01`). */
  pinchSensitivity?: number;
  /** Zoom sensitivity for unmodified `wheel` when `zoomWithoutModifier` is true (default `0.0025`). */
  wheelSensitivity?: number;
  /** Optional predicate to skip handling an event (e.g., disabled state or nested scrollable target). */
  shouldHandle?: (event: Event) => boolean;
}

interface SafariGestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

function normalizeWheelDelta(e: WheelEvent): { dx: number; dy: number } {
  const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
  return { dx: e.deltaX * scale, dy: e.deltaY * scale };
}

function clampFactor(factor: number): number {
  if (!Number.isFinite(factor) || factor <= 0) return 1;
  return Math.max(0.5, Math.min(2, factor));
}

/**
 * Attach native non-passive `{ passive: false }` trackpad pinch-zoom and two-finger pan
 * listeners (`wheel` + Safari `gesturestart`/`gesturechange`/`gestureend`) to an element.
 *
 * Always prevents default on pinch so the browser never zooms the entire page.
 */
export function attachTrackpadGestures(
  el: HTMLElement | SVGElement | Window,
  options: TrackpadGestureOptions,
): () => void {
  let gestureActive = false;
  let lastGestureScale = 1;

  const pinchSens = options.pinchSensitivity ?? 0.01;
  const wheelSens = options.wheelSensitivity ?? 0.0025;

  const onWheel = (e: WheelEvent) => {
    if (options.shouldHandle && !options.shouldHandle(e)) return;
    const isPinch = e.ctrlKey || e.metaKey;
    const { dx, dy } = normalizeWheelDelta(e);

    if (isPinch) {
      e.preventDefault();
      if (gestureActive) return;
      if (options.onZoom && dy !== 0) {
        const factor = clampFactor(Math.exp(-dy * pinchSens));
        options.onZoom(factor, { clientX: e.clientX, clientY: e.clientY }, e);
      }
      return;
    }

    if (options.onPan) {
      if (dx === 0 && dy === 0) return;
      e.preventDefault();
      options.onPan(-dx, -dy, e);
      return;
    }

    if (options.zoomWithoutModifier && options.onZoom) {
      if (dy === 0) return;
      e.preventDefault();
      const factor = clampFactor(Math.exp(-dy * wheelSens));
      options.onZoom(factor, { clientX: e.clientX, clientY: e.clientY }, e);
    }
  };

  const onGestureStart = (raw: Event) => {
    const e = raw as SafariGestureEvent;
    if (options.shouldHandle && !options.shouldHandle(e)) return;
    e.preventDefault();
    gestureActive = true;
    lastGestureScale = Number.isFinite(e.scale) && e.scale > 0 ? e.scale : 1;
  };

  const onGestureChange = (raw: Event) => {
    const e = raw as SafariGestureEvent;
    if (options.shouldHandle && !options.shouldHandle(e)) return;
    e.preventDefault();
    if (!options.onZoom) return;
    const scale = Number.isFinite(e.scale) && e.scale > 0 ? e.scale : 1;
    const factor = clampFactor(scale / (lastGestureScale || 1));
    lastGestureScale = scale;
    if (factor !== 1) {
      options.onZoom(factor, { clientX: e.clientX ?? 0, clientY: e.clientY ?? 0 }, e);
    }
  };

  const onGestureEnd = (raw: Event) => {
    const e = raw as SafariGestureEvent;
    if (options.shouldHandle && !options.shouldHandle(e)) return;
    e.preventDefault();
    gestureActive = false;
    lastGestureScale = 1;
  };

  const opts: AddEventListenerOptions = { passive: false };
  el.addEventListener("wheel", onWheel as EventListener, opts);
  el.addEventListener("gesturestart", onGestureStart, opts);
  el.addEventListener("gesturechange", onGestureChange, opts);
  el.addEventListener("gestureend", onGestureEnd, opts);

  return () => {
    el.removeEventListener("wheel", onWheel as EventListener, opts);
    el.removeEventListener("gesturestart", onGestureStart, opts);
    el.removeEventListener("gesturechange", onGestureChange, opts);
    el.removeEventListener("gestureend", onGestureEnd, opts);
  };
}

/**
 * React hook wrapper around {@link attachTrackpadGestures} using a ref-backed options object
 * so callbacks stay fresh without re-attaching native DOM listeners on every render.
 */
export function useTrackpadGestures(
  ref: RefObject<HTMLElement | SVGElement | null>,
  options: TrackpadGestureOptions,
  enabled = true,
): void {
  const optsRef = useRef(options);
  optsRef.current = options;

  useEffect(() => {
    if (!enabled) return;
    const el = ref.current;
    if (!el) return;
    return attachTrackpadGestures(el, {
      onZoom: (factor, cursor, event) => optsRef.current.onZoom?.(factor, cursor, event),
      onPan: options.onPan
        ? (dx, dy, event) => optsRef.current.onPan?.(dx, dy, event)
        : undefined,
      zoomWithoutModifier: options.zoomWithoutModifier,
      pinchSensitivity: options.pinchSensitivity,
      wheelSensitivity: options.wheelSensitivity,
      shouldHandle: (event) => (optsRef.current.shouldHandle ? optsRef.current.shouldHandle(event) : true),
    });
    // Re-attach only when presence of `onPan`, `zoomWithoutModifier`, or `enabled` toggles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, enabled, Boolean(options.onPan), Boolean(options.zoomWithoutModifier), options.pinchSensitivity, options.wheelSensitivity]);
}
