import type { Config } from "tailwindcss";
import plugin from "tailwindcss/plugin";

/**
 * Wrap a CSS-variable design token so Tailwind's opacity modifier actually works.
 *
 * Our tokens are HEX values (`--line: #26262c`), not the space-separated channels
 * Tailwind's `rgb(var(--x) / <alpha-value>)` trick needs — and we can't switch to
 * channels because a lot of hand-written editor CSS reads `var(--line)` directly as
 * a color. So the opacity modifier (`border-line/60`) would otherwise compile to
 * NOTHING (a no-op), and the edge falls through to `currentColor` — the near-white
 * "thick line" bug in dark mode.
 *
 * This routes an explicit numeric modifier through `color-mix` instead, which keeps
 * the token a hex. The base utility (no `/NN`) is returned byte-for-byte as before
 * (`var(--x)`), so nothing that already works can shift — only `/NN` gains meaning.
 */
// Returns a Tailwind color FUNCTION at runtime (Tailwind calls it with `{ opacityValue }`), but is
// typed as `string` because Tailwind's `Config` types only admit string leaves — the function-color
// form is runtime-supported but absent from the types. The cast is erased at compile time; Tailwind
// still receives (and invokes) a real function.
const alpha = (v: string): string =>
  (({ opacityValue }: { opacityValue?: string } = {}): string =>
    typeof opacityValue === "string" && /^[\d.]+$/.test(opacityValue)
      ? `color-mix(in srgb, var(${v}) calc(${opacityValue} * 100%), transparent)`
      : `var(${v})`) as unknown as string;

/**
 * Shared Tailwind preset wiring the CSS-variable design tokens into utility classes.
 * Apps extend this so `bg-panel`, `text-muted`, `rounded-squircle`, etc. just work.
 */
export const commandagiPreset: Partial<Config> = {
  theme: {
    extend: {
      spacing: {
        13: "3.25rem",
        // The gap between a frame and the house-radius boxes inside it (tokens.css § corners nest): `p-nest` with
        // `rounded-sheet` makes the frame's corners circumscribe theirs, `--r-sheet` = `--r-xl` + this gap.
        nest: "var(--gap-nest)",
      },
      // THE house thumbnail box. Every thumbnail face — a live screen, a Drive file preview, a folder,
      // a kind glyph, a launcher cell — is `aspect-tile`, and nothing that shows a picture of something
      // may name a ratio of its own. Kept in lockstep with `TILE_ASPECT` in components/Tile.tsx (the JS
      // twin, for `fitStyle` and inline styles); `make check-tile-aspect` fails if a face names its own.
      aspectRatio: {
        tile: "16 / 9",
      },
      // Prose measure — body copy is constrained to 48–62 characters per line so it reads as an
      // edited column, never a full-bleed wall. `measure` is the default; narrow/wide are the ends.
      maxWidth: {
        "measure-narrow": "48ch",
        measure: "60ch",
        "measure-wide": "68ch",
      },
      transitionTimingFunction: {
        out: "var(--ease-out)",
        spring: "var(--ease-spring)",
      },
      // The two interaction tiers (see docs/product/DESIGN.md motion): micro 140–220ms, structural 350–600ms.
      transitionDuration: {
        micro: "var(--dur-micro)",
        struct: "var(--dur-struct)",
      },
      colors: {
        bg: alpha("--bg"),
        "bg-elev": alpha("--bg-elev"),
        panel: alpha("--panel"),
        "panel-2": alpha("--panel-2"),
        "panel-3": alpha("--panel-3"),
        // Semantic layer fields — the OS's four planes (see docs/product/DESIGN.md "the three layers").
        surface: alpha("--surface"),
        "surface-2": alpha("--surface-2"),
        evidence: alpha("--evidence"),
        selected: alpha("--selected"),
        "selected-line": alpha("--selected-line"),
        text: alpha("--text"),
        "text-strong": alpha("--text-strong"),
        "text-soft": alpha("--text-soft"),
        muted: alpha("--muted"),
        line: alpha("--line"),
        "line-strong": alpha("--line-strong"),
        // The quietest rule: separators inside a dense table or a dock pane. `border-line-soft` was
        // being written against no definition at all, so it fell back to Tailwind's own #e5e7eb.
        "line-soft": alpha("--line-soft"),
        accent: alpha("--accent"),
        "accent-soft": alpha("--accent-soft"),
        "accent-on": alpha("--accent-on"),
        "accent-2": alpha("--accent-2"),
        "accent-3": alpha("--accent-3"),
        "accent-4": alpha("--accent-4"),
        good: alpha("--good"),
        warn: alpha("--warn"),
        bad: alpha("--bad"),
        "good-soft": alpha("--good-soft"),
        "warn-soft": alpha("--warn-soft"),
        "bad-soft": alpha("--bad-soft"),
        // The fifth semantic exception (tokens.css --unread) — an item carrying something the viewer
        // has not acknowledged. Never a general-purpose blue; see the token comment.
        unread: alpha("--unread"),
        "unread-soft": alpha("--unread-soft"),
        // Commerce — the two offer controls ONLY (tokens.css --buy / --get). `buy` marks a tap that
        // moves credits now; `get` marks one that costs nothing to press (free, or an agreement that
        // settles on signature). Neither is a general-purpose blue or green.
        buy: alpha("--buy"),
        "buy-on": alpha("--buy-on"),
        get: alpha("--get"),
        "get-on": alpha("--get-on"),
        // Raised planes INSIDE a frosted dock pane (see tokens.css --glass-raise). A panel hosted in
        // the LHS/RHS/bottom dock must never use `bg-panel` for its own strata — that repaints the
        // stained glass opaque. These are the translucent stand-ins.
        "glass-raise": alpha("--glass-raise"),
        "glass-raise-2": alpha("--glass-raise-2"),
        // Terminal console surface — theme-aware (light in light mode), so a terminal is not a black box.
        "term-bg": alpha("--term-bg"),
        "term-fg": alpha("--term-fg"),
      },
      // THREE RADII, each with a job (docs/product/DESIGN.md "One scale"): the HOUSE radius
      // (`rounded-2xl`, --r-xl) on every card, tile face, popover, toast and dock box; the SHEET radius
      // (`rounded-sheet`, --r-sheet) on the two objects big enough to carry a soft corner, the Sheet
      // and the composer; and the PILL on anything content-width. `lg`/`xl`/`3xl` are ALIASES of the
      // house radius rather than deleted, because a submodule applet that still spells one would
      // otherwise compile to no radius at all — `make check-ui-scale` fails on them in this tree.
      // xs/sm/md survive for sub-24px elements (a checkbox, a key cap), where 10px would be a pill.
      borderRadius: {
        xs: "var(--r-xs)",
        sm: "var(--r-sm)",
        md: "var(--r-md)",
        lg: "var(--r-xl)",
        xl: "var(--r-xl)",
        "2xl": "var(--r-xl)",
        "3xl": "var(--r-xl)",
        sheet: "var(--r-sheet)",
        squircle: "var(--r-xl)",
        pill: "var(--r-pill)",
      },
      // FIVE TEXT SIZES: 12 caption, 13 meta, 15 body, 17 title, 24 display. The utilities keep their
      // Tailwind names so nothing has to learn a new vocabulary; the VALUES collapse the app's twelve
      // sizes (text-xs … text-base, spelled every way) onto one ladder. Demotion is carried by
      // colour and weight, never by an eleventh pixel size. `make check-ui-scale` bans text-[Npx].
      fontSize: {
        xs: ["12px", { lineHeight: "16px" }],
        sm: ["13px", { lineHeight: "18px" }],
        base: ["15px", { lineHeight: "22px" }],
        lg: ["17px", { lineHeight: "24px" }],
        xl: ["20px", { lineHeight: "28px" }],
        "2xl": ["24px", { lineHeight: "30px" }],
      },
      boxShadow: {
        xs: "var(--shadow-xs)",
        sm: "var(--shadow-sm)",
        md: "var(--shadow-md)",
        lg: "var(--shadow-lg)",
        prompt: "var(--shadow-prompt)",
        pop: "var(--shadow-pop)",
        sheet: "var(--shadow-sheet)",
      },
      fontFamily: {
        sans: [
          "var(--font-sans)",
          "ui-sans-serif",
          "system-ui",
          "-apple-system",
          "Segoe UI",
          "Roboto",
          "sans-serif",
        ],
        mono: ["var(--font-mono)", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      keyframes: {
        rise: {
          from: { opacity: "0", transform: "translateY(8px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        // Menus/popovers: a crisp near-instant reveal in place — opacity only, ZERO movement.
        // No shift up, no scale. It just appears where it will live.
        pop: {
          from: { opacity: "0" },
          to: { opacity: "1" },
        },
        fade: {
          from: { opacity: "0" },
          to: { opacity: "1" },
        },
        "slide-in-left": {
          from: { transform: "translateX(-100%)" },
          to: { transform: "translateX(0)" },
        },
        wave: {
          "0%,100%": { transform: "scaleY(0.35)" },
          "50%": { transform: "scaleY(1)" },
        },
        globe: {
          to: { backgroundPosition: "52px 0" },
        },
        // sim scenes (see SimScene.tsx)
        flicker: {
          "0%,100%": { opacity: "0.82", transform: "translateX(-50%) scaleY(0.96)" },
          "25%": { transform: "translateX(-52%) scaleY(1.02)" },
          "50%": { opacity: "1", transform: "translateX(-50%) scaleY(1.08)" },
          "75%": { transform: "translateX(-48%) scaleY(1.03)" },
        },
        "flicker-fast": {
          "0%,100%": { opacity: "0.7", transform: "translateX(-50%) scaleY(0.9)" },
          "50%": { opacity: "1", transform: "translateX(-50%) scaleY(1.12)" },
        },
        ember: {
          "0%": { transform: "translateY(0) scale(1)", opacity: "0" },
          "15%": { opacity: "1" },
          "100%": { transform: "translateY(-220%) scale(0.2)", opacity: "0" },
        },
        smoke: {
          "0%": { transform: "translateY(10%) scale(0.7)", opacity: "0" },
          "35%": { opacity: "0.45" },
          "100%": { transform: "translateY(-70%) scale(1.5)", opacity: "0" },
        },
        approach: {
          "0%": { transform: "translate(-50%,-50%) scale(0.06)", opacity: "0" },
          "12%": { opacity: "1" },
          "80%": { opacity: "1" },
          "100%": { transform: "translate(-50%,-50%) scale(2.6)", opacity: "0" },
        },
        trundle: {
          from: { transform: "translateX(-40%)" },
          to: { transform: "translateX(460%)" },
        },
      },
      animation: {
        rise: "rise 0.4s ease-out both",
        pop: "pop 0.09s ease-out both",
        fade: "fade 0.25s ease-out both",
        "slide-in-left": "slide-in-left 0.28s cubic-bezier(0.32,0.72,0,1) both",
        wave: "wave 1s ease-in-out infinite",
        globe: "globe 16s linear infinite",
        flicker: "flicker 1.1s ease-in-out infinite",
        "flicker-fast": "flicker-fast 0.7s ease-in-out infinite",
        ember: "ember 2.4s ease-in infinite",
        smoke: "smoke 4s ease-out infinite",
        approach: "approach 5s linear infinite",
        trundle: "trundle 6s linear infinite",
      },
    },
  },
  plugins: [
    // Pointer-capability variants (Tailwind 3.4 has no built-ins for these). Touch UIs must not hide
    // primary/destructive actions behind hover: use `pointer-coarse:opacity-…` to keep a hover-revealed
    // control always visible (dimmed) on touch, and `pointer-fine:` for mouse-only affordances.
    plugin(({ addVariant }) => {
      addVariant("pointer-coarse", "@media (pointer: coarse)");
      addVariant("pointer-fine", "@media (pointer: fine)");
    }),
  ],
};

export default commandagiPreset;
