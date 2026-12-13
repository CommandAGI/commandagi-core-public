"use client";
import * as React from "react";
import { cn } from "../cn";
import { Squircle } from "./Squircle";

/**
 * THE one squircle "TV-station" tile. Every squircle-masked screen in the app — the homepage
 * StreamWall, the explore/dashboard grids, the agent-thread content tiles, feed thumbnails, globe
 * entries — is this component. It owns exactly two things:
 *
 *   1. **The brand-correct mask.** A real-superellipse {@link Squircle} at the one house thumbnail
 *      radius (80). Nothing else picks a radius; nothing else falls back to a rounded-2xl `.squircle`
 *      class. Consistency is structural, not a convention people have to remember.
 *   2. **A measured-size + nesting-depth context** for dynamic streaming quality (#12). The tile
 *      measures its own rendered px box (ResizeObserver) and publishes a {@link TileQuality} that
 *      content renderers read via {@link useTileQuality} to pick a stream tier. Tiles nested inside
 *      tiles increment a depth counter (capped) so a grid-in-a-tile-in-a-grid degrades sensibly.
 *
 * The squircle-masked CONTENT is supplied by the caller (a switch-routed content renderer in the web
 * app — a live stream, a static thumbnail, a globe entry, …). This component is deliberately
 * presentation-only and lives in `@commandagi/ui`; it knows nothing about stream transport.
 *
 * `interactionAllowed` is the single knob for whether the tile is a real target (links/buttons/control
 * chrome) or a decorative, inert surface (the homepage wall, the globe). When false the tile is
 * `aria-hidden` and pointer-inert so it never competes for clicks/focus.
 */

/** The one house thumbnail radius. The superellipse clamps to half the box, so corners sweep the edge. */
export const TILE_RADIUS = 10;

/**
 * THE one house thumbnail aspect ratio (width / height), owned here for exactly the same reason the
 * radius is: consistency has to be structural, not a convention every renderer remembers separately.
 *
 * Before this existed, each face picked its own box — `aspect-video` in the live/recorded/mosaic
 * renderers, `aspect-square` for a ref's span-1 icon and a Drive folder, `aspect-[4/3]` for a Drive
 * file — so a single grid could hold three different shapes and a tile's shape depended on which
 * branch had drawn it rather than on what it was showing. 16:9 wins because it is what the things
 * being pictured actually ARE: screens, cameras, video, rendered documents.
 *
 * It is also self-consistent under the grids that use it: when every 1×1 cell is 16:9, a 2×2 block is
 * 16:9 too (both dimensions double), so a span-2 face fills its block exactly instead of leaving the
 * transparent band a square block used to leave above and below a wide face.
 *
 * A face that must follow its SOURCE's shape instead (a thread viewer showing a 4:3 robot camera)
 * does not override this — it passes `aspect="cell"` and lets its `FitCell` resolve the box from a
 * measured stream, which is a fact rather than a caller's preference.
 */
export const TILE_ASPECT = 16 / 9;

/**
 * How a tile gets its box: the house ratio (the default), another explicit ratio, or `"cell"` — the
 * shell sets no box at all and the surrounding cell's own `style`/`className` is the whole truth.
 *
 * `"cell"` is NOT an escape hatch for preferring a different shape. It exists for the one case where
 * the shape is DISCOVERED rather than chosen: a thread viewer reports its stream's measured aspect
 * ratio upward (`onAspect`) and its `FitCell` sizes the box from that. Everything else is 16:9.
 */
export type TileAspect = number | "cell";

// ── Dynamic quality (#12): measured size + nesting depth → a stream tier ────────────────────────────

export type TileQualityTier = "thumb" | "low" | "medium" | "high";

export interface TileQuality {
  /** The chosen tier, already combining measured size and nesting depth. */
  tier: TileQualityTier;
  /** The tile's measured rendered width in CSS px (0 until first measure). */
  width: number;
  /** The tile's measured rendered height in CSS px. */
  height: number;
  /** Nesting depth of this tile (0 = top-level), capped at {@link MAX_TILE_DEPTH}. */
  depth: number;
}

/** Quality stops reducing past this nesting depth — 2 levels is enough in practice (#12.5). */
export const MAX_TILE_DEPTH = 2;

/**
 * Pick a tier from the tile's rendered size — keyed off the ACTUAL physical px on the display, so this
 * naturally handles desktop-vs-mobile (a desktop visitor's larger tiles get more quality for free; #12.4).
 * The larger edge drives the choice (a wide-but-short tile still deserves detail). Each nesting level
 * past the first knocks the tier down one step (deeper/smaller → lower; #12.3), floored at "thumb".
 */
export function tierForSize(width: number, height: number, depth: number): TileQualityTier {
  const px = Math.max(width, height);
  // Before the first measure (px === 0) assume a conservative "low" so we never open a hot, full-rate
  // socket for a tile we haven't sized yet.
  let base: TileQualityTier =
    px === 0 ? "low" : px >= 640 ? "high" : px >= 360 ? "medium" : px >= 180 ? "low" : "thumb";
  const order: TileQualityTier[] = ["thumb", "low", "medium", "high"];
  const drop = Math.min(depth, MAX_TILE_DEPTH);
  const idx = Math.max(0, order.indexOf(base) - drop);
  return order[idx]!;
}

const TileDepthContext = React.createContext<number>(0);
const TileQualityContext = React.createContext<TileQuality | null>(null);

/**
 * Read the surrounding tile's chosen quality (size + depth). Content renderers use this to request a
 * cheaper stream when small/deep (#12): e.g. stay on the poster at "thumb", subscribe at a low cadence
 * at "low", full frames at "high". Outside any tile it returns a sensible "medium" default.
 */
export function useTileQuality(): TileQuality {
  return React.useContext(TileQualityContext) ?? { tier: "medium", width: 0, height: 0, depth: 0 };
}

/** Current tile nesting depth (capped). Exposed mainly for tests/diagnostics; `useTileQuality` is the API. */
export function useTileDepth(): number {
  return React.useContext(TileDepthContext);
}

export interface TileProps extends Omit<React.HTMLAttributes<HTMLElement>, "content"> {
  /**
   * Whether this tile is an interactive target (links, buttons, control chrome) vs a decorative inert
   * surface (the homepage wall, the globe). Inert tiles are `aria-hidden` + pointer-events-none so they
   * never compete for clicks/focus. Defaults to true.
   */
  interactionAllowed?: boolean;
  /** Shared-element morph name (e.g. `vt-${id}`) for View Transitions. Set on the squircle itself. */
  vtName?: string;
  /** Render the masked surface as a different element while keeping the superellipse (e.g. "figure"). */
  as?: "div" | "button" | "figure";
  /** Override the house radius. Reserved for genuinely different surfaces; defaults to {@link TILE_RADIUS}. */
  radius?: number;
  /**
   * The tile's box. Defaults to the house {@link TILE_ASPECT} — a tile is a fixed-aspect box and has
   * no intrinsic size of its own, so SOMETHING has to say what shape it is, and this is the one place
   * that does. `"fill"` hands that decision to the parent cell (see `components/tile/fit.tsx`).
   */
  aspect?: TileAspect;
  /** Draw the gentle superellipse hairline (same weight/colour as the header divider). See {@link Squircle}. */
  outline?: boolean;
  children?: React.ReactNode;
}

/**
 * The unified tile. Wraps {@link Squircle} at the house radius, publishes its measured size + nesting
 * depth as a {@link TileQuality}, and bumps the depth context for any tiles rendered inside it.
 */
export function Tile({
  interactionAllowed = true,
  vtName,
  as,
  radius = TILE_RADIUS,
  aspect = TILE_ASPECT,
  outline,
  className,
  style,
  children,
  ...rest
}: TileProps) {
  const parentDepth = React.useContext(TileDepthContext);
  const depth = Math.min(parentDepth, MAX_TILE_DEPTH);
  const ref = React.useRef<HTMLElement>(null);
  const [size, setSize] = React.useState({ w: 0, h: 0 });

  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const quality = React.useMemo<TileQuality>(
    () => ({ tier: tierForSize(size.w, size.h, depth), width: size.w, height: size.h, depth }),
    [size.w, size.h, depth],
  );

  return (
    <Squircle
      as={as}
      radius={radius}
      outline={outline}
      innerRef={ref}
      aria-hidden={interactionAllowed ? rest["aria-hidden"] : true}
      className={cn(
        "relative overflow-hidden",
        // The box: take the cell's width and derive the height from the ratio. Under `aspect="cell"`
        // the shell claims neither, leaving the caller's own style in charge. Either way, no FACE
        // rendered inside ever picks a shape.
        aspect !== "cell" && "w-full",
        !interactionAllowed && "pointer-events-none",
        className,
      )}
      style={{
        ...(aspect === "cell" ? null : { aspectRatio: String(aspect) }),
        ...style,
        ...(vtName ? { viewTransitionName: vtName } : null),
      }}
      {...rest}
    >
      {/* One deeper for anything rendered inside (grids-in-tiles-in-grids → lower quality, capped). */}
      <TileDepthContext.Provider value={Math.min(depth + 1, MAX_TILE_DEPTH)}>
        <TileQualityContext.Provider value={quality}>{children}</TileQualityContext.Provider>
      </TileDepthContext.Provider>
    </Squircle>
  );
}
