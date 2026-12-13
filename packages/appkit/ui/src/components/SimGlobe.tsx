import * as React from "react";
import { cn } from "../cn";
import { WireForm } from "./WireForm";

/**
 * The circular "porthole" viewport onto a 3D simulation. Two ways to fill it, in priority:
 *   1. `video` — a real pre-rendered loop (e.g. an Isaac Sim render), played inside the sphere.
 *   2. neither — the house slowly-rotating wireframe globe motif.
 * Whichever fills it, the same spherical shading + rim overlays wrap it, so every sim reads as the
 * same porthole. Token-driven, theme-aware; honors prefers-reduced-motion globally.
 */

export function SimGlobe({ video, className }: { video?: string; className?: string }) {
  return (
    <div
      className={cn(
        "bg-panel-2 ring-line relative aspect-square overflow-hidden rounded-full ring-1 ring-inset",
        className,
      )}
    >
      {video ? (
        // eslint-disable-next-line jsx-a11y/media-has-caption
        <video
          src={video}
          autoPlay
          muted
          loop
          playsInline
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : (
        // The generic porthole: the real rotating wireframe globe (shared WireForm motif).
        <div className="absolute inset-0">
          <WireForm form="globe" />
        </div>
      )}
      {/* spherical shading: specular highlight top-left, terminator shadow bottom-right */}
      <div
        className="pointer-events-none absolute inset-0 rounded-full"
        style={{
          background:
            "radial-gradient(circle at 34% 28%, color-mix(in srgb, var(--text) 16%, transparent), transparent 42%), radial-gradient(circle at 72% 80%, color-mix(in srgb, var(--bg) 70%, transparent), transparent 58%)",
        }}
      />
      {/* rim light to seat the sphere against the page */}
      <div className="pointer-events-none absolute inset-0 rounded-full shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--text)_10%,transparent)]" />
    </div>
  );
}
