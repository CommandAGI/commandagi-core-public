"use client";

import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * The app shell's full-bleed BACKGROUND LAYER — shared here in the design system so every editor
 * package (app-3d / app-eda / app-draw / …) and the web app itself talk to the SAME React context
 * instance and can portal into one layer.
 *
 * `AppShell` (deployments/platform/cloudflare/web-app-worker) renders one fixed element spanning the whole content viewport, below the
 * frosted-glass side/bottom panes in the paint order, and publishes it through
 * {@link ShellBackgroundHostProvider}. Whatever fills the layer shows through the panes blurred:
 *
 *  - Ordinary surfaces portal nothing, so the layer is just the uniform app background — the panes read
 *    as a subtle frost over a flat wash.
 *  - A spatial editor (3D scene, 2D canvas, PCB board, map) portals its render into the layer via
 *    {@link ShellBackground}, so the world bleeds full-width beneath the panes.
 *
 * The layer is IMMUNE to pane sizing (it never insets for the nav / right-dock / bottom-pane gutters),
 * and a portal only re-parents the DOM — the heavy canvas stays mounted in the editor's own React tree,
 * so its state / WebGL context / event handlers survive untouched.
 *
 * A mount that is NOT the shell's full-center surface (a modal Sheet preview, a small thread tile, a
 * standalone page) shadows the context with `value={null}` (or is simply outside the provider); there
 * {@link ShellBackground} renders its children IN PLACE, so those surfaces behave exactly as before.
 */
const ShellBackgroundHostContext = createContext<HTMLElement | null>(null);

/** Publishes the shell's background-layer element (or `null` to opt a subtree out — e.g. a modal editor
 *  mount that must render its canvas in place rather than in the full-viewport layer behind it). */
export const ShellBackgroundHostProvider = ShellBackgroundHostContext.Provider;

/** The background-layer element, or `null` when none is in scope (server render, modal opt-out, a
 *  surface mounted outside the shell). Prefer {@link ShellBackground}, which handles the null host. */
export function useShellBackgroundHost(): HTMLElement | null {
  return useContext(ShellBackgroundHostContext);
}

/**
 * Render `children` into the shell's full-bleed background layer when one is in scope, else render them
 * in place. Children should fill their box (`absolute inset-0`) and paint their own scene. Make an
 * interactive full-bleed canvas handle its own pointer events: the gutter-respecting foreground sits
 * above this layer, so keep the foreground's empty areas `pointer-events-none` with only the real
 * controls set back to `pointer-events-auto` so orbit / pan reaches the canvas underneath.
 */
export function ShellBackground({ children }: { children: ReactNode }) {
  const host = useContext(ShellBackgroundHostContext);
  if (!host) return <>{children}</>;
  return createPortal(children, host);
}
