/**
 * THE DECK DOCUMENT — slides, masters, layouts and themes, expressed in the universal op-graph.
 *
 * A deck IS an `OpGraph` (`@commandagi/document/graph`), declared by its code (`.deck.tsx`), the same substrate
 * photos, drawings, paint documents, 3D documents and videos are built on. Nothing here invents a document
 * format; it names the node TYPES a deck uses and the shape of each one's `params`.
 *
 * ## Why a graph, and what the wires MEAN
 *
 * A flat list of slides of absolutely-positioned boxes cannot express a master, a layout, a
 * placeholder, a transition or a reference to another document, and when every fact is written into
 * every element a theme change is a rewrite of the whole file.
 *
 * Deck semantics are inheritance, and inheritance is edges:
 *
 *     deck.doc ──theme──▶ deck.theme
 *        │ slides (ordered, variadic)
 *        ▼
 *     deck.slide ──layout──▶ deck.layout ──master──▶ deck.master ──theme──▶ deck.theme
 *        │ elements (ordered, variadic)          │ elements (the master's own decoration)
 *        ▼                                        ▼
 *     deck.text / deck.image / deck.shape / deck.embed
 *
 * A slide does not COPY its layout's title box; it points at the layout, and an element that names a
 * `placeholder` inherits that placeholder's geometry and typography, overriding only what it states.
 * That relation — an ELEMENT INSTANCE of a placeholder — is what makes "restyle every title in the
 * deck" one edit instead of forty, and it is exactly what the flat model could not say.
 *
 * A deck is NOT a multipage Draw document. Draw's page is a free 2D op-graph; a slide is a positional
 * composition against an inherited layout, and the inheritance is the domain.
 */

import type { OpGraph } from "@commandagi/document/graph/types";
import type { RichText } from "./richtext";

/** The container `kind` and the graph `meta.domain` tag — what identifies a package as a Deck. */
export const DECK_GRAPH_KIND = "deck";

/** The node types a deck document uses. */
export const DECK_NODE = {
  /** The document root: slide size, name, the theme input, and the ordered slide list. */
  doc: "deck.doc",
  /** A theme: the palette and the type ramp every master, layout and element inherits from. */
  theme: "deck.theme",
  /** A slide master: the background and the decoration every slide on it shows underneath. */
  master: "deck.master",
  /** A layout on a master: the named placeholders a slide fills in. */
  layout: "deck.layout",
  /** One slide: a layout, an ordered element list, speaker notes and a transition. */
  slide: "deck.slide",
  /** A text element — rich text in a box. */
  text: "deck.text",
  /** An image element. */
  image: "deck.image",
  /** A shape element. */
  shape: "deck.shape",
  /** A LIVE reference to another document (a drawing's artboard, a chart, another deck's slide). */
  embed: "deck.embed",
} as const;

export type DeckNodeType = (typeof DECK_NODE)[keyof typeof DECK_NODE];

/** The variadic input port holding a deck's slides, in presentation order (`slides.1`, `slides.2`, …). */
export const SLIDES_PORT = "slides";
/** The variadic input port holding a slide's (or a master's) elements, back to front. */
export const ELEMENTS_PORT = "elements";
/** The variadic input port holding a theme's / master's / layout's… nothing: these use single ports. */
export const THEME_PORT = "theme";
export const MASTER_PORT = "master";
export const LAYOUT_PORT = "layout";

/** The port type carried by a wire into a scene-producing input. */
export const SCENE_PORT_TYPE = "scene2d";

// ── geometry ──────────────────────────────────────────────────────────────────────────────────────

/** A box on a slide, in SLIDE UNITS (the same space as {@link DeckDocParams} width/height). */
export interface DeckBox {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Clockwise rotation in degrees, about the box centre. */
  rotation?: number;
}

export const DEFAULT_SLIDE_SIZE = { width: 1280, height: 720 } as const;

/** A deck's style: one of a few curated themes, chosen once (`<deck style>`), not a theme editor. */
export type DeckStyle = "plain" | "ink" | "editorial" | "signal";
export const DECK_STYLE_NAMES: readonly DeckStyle[] = ["plain", "ink", "editorial", "signal"];

// ── document ──────────────────────────────────────────────────────────────────────────────────────

export interface DeckDocParams {
  name: string;
  /** Slide width in slide units. */
  width: number;
  /** Slide height in slide units. */
  height: number;
  /** Slide units per inch, for a print export. 96 is CSS px. */
  dpi?: number;
}

// ── theme ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * A THEME — every colour and face a deck resolves against, in ONE node.
 *
 * Colours are CSS strings as authored (a gradient is legal for `background`), parsed once by the scene
 * compiler through `parseCssColor` / `parseCssGradient`. `palette` holds any further named roles a
 * template wants; an element referencing an unknown role is a reported degradation, not a black box.
 */
export interface DeckThemeParams {
  name: string;
  /** Default slide background — a CSS colour OR a CSS gradient. */
  background: string;
  /** Default text colour. */
  text: string;
  /** Accent, used as a shape's default fill. */
  accent: string;
  /** Further named colour roles, e.g. `{ muted: "#6b7280" }`. */
  palette?: Record<string, string>;
  /** The body font stack. */
  fontFamily: string;
  /** The heading font stack; absent means headings use `fontFamily`. */
  headingFamily?: string;
  /** The body em size in slide units. Placeholders scale from it. */
  bodySizePx: number;
  /** The title em size in slide units. */
  titleSizePx: number;
  /** Line height as a multiple of the em size. Absent means "derive from the font's own metrics". */
  lineHeight?: number;
}

// ── master and layout ─────────────────────────────────────────────────────────────────────────────

export interface DeckMasterParams {
  name: string;
  /** Overrides the theme background for every slide on this master. */
  background?: string;
  /** The master's text style of each role: a placeholder of the role takes what its layout does not say. */
  textStyles?: Partial<Record<PlaceholderRole, TextStyleDef>>;
}

/** What a master's text style says (`<textStyle role>`): the typography a role's placeholders inherit. */
export type TextStyleDef = Pick<PlaceholderDef, "fontSizePx" | "color" | "bold" | "italic" | "fontFamily" | "lineHeight" | "align">;
export const TEXT_STYLE_KEYS = ["fontSizePx", "color", "bold", "italic", "fontFamily", "lineHeight", "align"] as const;

export type PlaceholderRole =
  | "title"
  | "subtitle"
  | "body"
  | "image"
  | "caption"
  | "footer"
  | "slideNumber";

/**
 * A named slot a layout offers and a slide fills.
 *
 * The box and the typography live HERE, once, and an element that names this placeholder inherits
 * them. That is the whole mechanism behind "change the layout, every slide on it moves".
 */
export interface PlaceholderDef {
  name: string;
  role: PlaceholderRole;
  box: DeckBox;
  align?: TextAlign;
  valign?: VerticalAlign;
  fontSizePx?: number;
  /** A CSS colour, or `theme:<role>` to name a theme palette entry. */
  color?: string;
  bold?: boolean;
  italic?: boolean;
  fontFamily?: string;
  lineHeight?: number;
  /** The empty-state prompt an editor shows ("Click to add a title"). Never rendered in an export. */
  prompt?: string;
}

export interface DeckLayoutParams {
  name: string;
  placeholders: PlaceholderDef[];
}

// ── slide ─────────────────────────────────────────────────────────────────────────────────────────

export type SlideTransitionKind = "none" | "fade" | "push" | "wipe" | "zoom";

/**
 * How a slide arrives. First-class because a deck genuinely has them — and because a backend that cannot honour one (a PDF page cannot animate) must REPORT dropping it rather
 * than silently losing an authored intent.
 */
export interface SlideTransition {
  kind: SlideTransitionKind;
  durationMs: number;
  direction?: "left" | "right" | "up" | "down";
}

export const NO_TRANSITION: SlideTransition = { kind: "none", durationMs: 0 };

export interface DeckSlideParams {
  name?: string;
  /** Speaker notes — plain text, carried into PPTX notes and the presenter view. */
  notes?: string;
  /** Overrides the master's (and the theme's) background for this slide alone. */
  background?: string;
  /** Skipped in Present and in an export, kept in the document. */
  hidden?: boolean;
  transition?: SlideTransition;
}

// ── elements ──────────────────────────────────────────────────────────────────────────────────────

export type TextAlign = "left" | "center" | "right" | "justify";
export type VerticalAlign = "top" | "middle" | "bottom";
export type DeckShapeKind = "rect" | "ellipse" | "triangle" | "line";
export type ObjectFit = "fill" | "contain" | "cover" | "none";

/** What every element node carries, whatever kind it is. */
export interface ElementCommon {
  /**
   * The element's own box. PARTIAL on purpose: an element bound to a placeholder states only what it
   * moves, and inherits the rest. An element with no placeholder must state all four.
   */
  box?: Partial<DeckBox>;
  /** The layout placeholder this element instances, by name. */
  placeholder?: string;
  /** Paint order within the slide; ties break on the element's position in the ordered port set. */
  z?: number;
  visible?: boolean;
  /** 0..1. */
  opacity?: number;
  /** Accessible name, carried to SVG `<title>`, PDF structure and PPTX alt text. */
  label?: string;
  /** The editor does not move or pick it on the slide (the Layers panel still does). */
  locked?: boolean;
  /**
   * The groups the element is in, outermost first (a `<group name>` in code holds elements and groups): the elements
   * of one group select and move as one. A group's name is unique on its slide (or the master).
   */
  groups?: string[];
}

export interface DeckTextParams extends ElementCommon {
  text: RichText;
  align?: TextAlign;
  valign?: VerticalAlign;
  /** Element-level em size in slide units; absent inherits the placeholder's, then the theme's. */
  fontSizePx?: number;
  /** A CSS colour, or `theme:<role>`. */
  color?: string;
  bold?: boolean;
  italic?: boolean;
  /** Whole-element underline — a WHOLE-BOX default, unlike `RichText`'s per-run `underline` (which
   *  still wins when a run sets it explicitly; see `styleOf` in `scene.ts`). Has no placeholder
   *  fallback: unlike bold/italic, a layout role rarely wants underline as its default. */
  underline?: boolean;
  fontFamily?: string;
  lineHeight?: number;
  /** What happens when the text does not fit. `clip` and `ellipsis` are honoured by the layout plan. */
  overflow?: "visible" | "clip" | "ellipsis";
  /** The text frame's columns (1 when absent): the text flows down one, then the next. */
  columns?: number;
  /** The space between two columns, in slide units (24 when absent). */
  gutter?: number;
  /** The space between the box's edges and its text, in slide units (0 when absent). */
  inset?: number;
}

/** A text frame's gutter when it does not say one, in slide units. */
export const DEFAULT_GUTTER = 24;

export interface DeckImageParams extends ElementCommon {
  /** A `data:` URL, an http(s) URL, or a drive locator. */
  src: string;
  fit?: ObjectFit;
  alt?: string;
}

export interface DeckShapeParams extends ElementCommon {
  shape: DeckShapeKind;
  /** A CSS colour or gradient, or `theme:<role>`. Absent uses the theme accent. */
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  /** Corner radius in slide units, for `rect`. */
  cornerRadius?: number;
}

/**
 * A LIVE reference to another document — the thing the flat model could not express at all.
 *
 * A slide instances a drawing's artboard by LOCATOR, not by copy: the source stays editable, and the
 * digest is what makes "the source changed" propagate to this deck's cache. Compiles to a
 * `SceneRenderable`, which is the substrate's cross-document primitive.
 */
export interface DeckEmbedParams extends ElementCommon {
  locator: string;
  digest?: string;
  fileKind?: string;
  /** Which artboard / page / slide inside the source. */
  view?: string;
  fit?: ObjectFit;
  representation?: "vector" | "raster" | "auto";
}

export type DeckElementParams =
  | DeckTextParams
  | DeckImageParams
  | DeckShapeParams
  | DeckEmbedParams;

export const ELEMENT_TYPES: readonly string[] = [
  DECK_NODE.text,
  DECK_NODE.image,
  DECK_NODE.shape,
  DECK_NODE.embed,
];

export function isElementType(type: string): boolean {
  return ELEMENT_TYPES.includes(type);
}

/** A deck document is an op-graph; this alias is what every signature in this package says. */
export type DeckGraph = OpGraph;

// ── resolved forms (what the scene compiler and every backend read) ───────────────────────────────

/** A theme value with every field present — what inheritance resolves to. */
export interface ResolvedTheme extends DeckThemeParams {
  palette: Record<string, string>;
}

/** An element with its box and typography fully resolved through placeholder + theme inheritance. */
export interface ResolvedElement {
  /** The element node's id — provenance, hit testing, and what an editor selects. */
  id: string;
  type: DeckNodeType;
  box: DeckBox;
  z: number;
  opacity: number;
  label?: string;
  /** The placeholder this element instances, when it does. */
  placeholder?: PlaceholderDef;
  params: DeckElementParams;
}

/** One slide, with its master, layout and theme folded in. The compiler's input. */
export interface ResolvedSlide {
  id: string;
  index: number;
  name?: string;
  notes?: string;
  hidden: boolean;
  transition: SlideTransition;
  /** The CSS background as authored, after slide → master → theme fallback. */
  background: string;
  theme: ResolvedTheme;
  /** The master's own decoration, painted UNDER the slide's elements. */
  masterElements: ResolvedElement[];
  elements: ResolvedElement[];
  size: { width: number; height: number };
}
