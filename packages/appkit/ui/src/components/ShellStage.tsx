"use client";

import { createContext, useContext, type ReactNode } from "react";
import { cn } from "../cn";

/**
 * The app shell's full-bleed interactive STAGE — the dual of {@link ShellBackground}. Where the backdrop
 * (z-0) sits BEHIND the page's gutter-confined foreground for decorative fills, the stage sits ABOVE that
 * foreground (`<main>`, z-10) but BELOW the frosted side/bottom panes (z-30+). A surface promoted onto it
 * (via `.cagi-stage-layer`, `position: fixed`, z-20) therefore:
 *   - fills the whole content viewport, bleeding under the panes (which frost it), and
 *   - is the topmost hit target in the centre, so it stays fully interactive (orbit / pan / zoom) while
 *     the panes still own their own regions.
 *
 * This is what a spatial EDITOR (3D scene, 2D canvas, PCB) uses: EditorHost makes its WHOLE surface a
 * stage so the world bleeds under the panes AND every control keeps working. Crucially this is a CSS
 * PROMOTION, not a React portal — the element never re-parents, so a heavy WebGL editor is never
 * remounted (its context / state survive) when it's toggled active/inactive.
 *
 * Correct-by-construction gating, all through the one boolean context:
 *   - AppShell provides `true` (the shell IS a full-viewport surface).
 *   - A windowed surface (AppWindow) provides `false` → its editors stay in place inside the window.
 *   - Inactive keep-alive tabs need NO special handling: the tab body's own `display:none` wrapper hides
 *     a `fixed` descendant for free, so only the visible tab's stage is ever on screen (no stacking).
 *   - Outside the shell (default `false`) the surface renders in place.
 */
const ShellStageContext = createContext<boolean>(false);

/** Declares whether a full-viewport interactive stage is available to descendants (see the notes above). */
export const ShellStageProvider = ShellStageContext.Provider;

/** Whether a stage is in scope — i.e. a surface here may promote itself to the full-viewport layer. */
export function useShellStage(): boolean {
  return useContext(ShellStageContext);
}

/**
 * A surface that becomes the shell's full-bleed interactive stage when one is in scope, else fills its
 * own box in place. Pass layout/background classes via `className`; the positioning (fixed, below the
 * header, above main, below the panes) comes from `.cagi-stage-layer`. Because this only toggles a class
 * on a stable element, promoting/demoting never remounts the children.
 */
export function ShellStage({ className, children }: { className?: string; children: ReactNode }) {
  const enabled = useShellStage();
  return (
    <div
      className={cn(
        enabled ? "cagi-stage-layer pointer-events-auto" : "relative h-full w-full",
        className,
      )}
    >
      {children}
    </div>
  );
}
