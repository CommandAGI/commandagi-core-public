/**
 * PAGE TRANSITIONS (Acrobat's Page Transitions, ISO 32000-2 §12.4.4): how a viewer changes from one page to the next
 * in a presentation — a split, blinds, a box, a wipe, a dissolve, glitter, fly, push, cover, uncover or a fade, with
 * how long it takes and which way it moves. Each page's own /Trans says it, so any reader shows the same thing.
 *
 * A file written here plays the transitions in a presenting viewer; the app's own pages are a work surface, not a
 * slideshow (docs/creative-apps.md § pdf).
 */
import { PDFDict, PDFName, PDFNumber, type PDFDocument } from "@cantoo/pdf-lib";
import type { Pdf } from "./document.ts";
import { editPdf, type EditOptions } from "./edit.ts";
import { pageRefs, parseRanges } from "./organize.ts";

/** The effects a viewer knows (the /S names of ISO 32000-2 Table 164, lowercased for people). */
export type TransitionEffect = "split" | "blinds" | "box" | "wipe" | "dissolve" | "glitter" | "fly" | "push" | "cover" | "uncover" | "fade";

export interface PageTransition {
  effect: TransitionEffect;
  /** Seconds the change takes (default 1). */
  duration?: number;
  /** The way the effect moves (default horizontal). */
  direction?: "horizontal" | "vertical";
  /** Toward the page or away from it (default inward). */
  motion?: "inward" | "outward";
  /** An angle of the effect, in degrees (0, 90, 180 or 270; a wipe's and a split's direction finer than H or V). */
  angle?: 0 | 90 | 180 | 270;
}

/** The PDF's own /S name for each effect. */
const NAMES: Record<TransitionEffect, string> = { split: "Split", blinds: "Blinds", box: "Box", wipe: "Wipe", dissolve: "Dissolve", glitter: "Glitter", fly: "Fly", push: "Push", cover: "Cover", uncover: "Uncover", fade: "Fade" };
const EFFECTS = Object.keys(NAMES) as TransitionEffect[];
/** The effects that read /Dm (H or V), and the ones that also read /M (I or O) and /Di. */
const DIRECTED = new Set<TransitionEffect>(["split", "blinds", "wipe", "box", "fly", "push", "cover", "uncover"]);
const MOVING = new Set<TransitionEffect>(["box", "fly", "push", "cover", "uncover"]);
const ANGLED = new Set<TransitionEffect>(["split", "wipe", "blinds", "box"]);

/** The page's own /Trans as a person reads it, or null. */
function read(dict: PDFDict): PageTransition | null {
  const t = dict.lookup(PDFName.of("Trans"));
  if (!(t instanceof PDFDict)) return null;
  const s = (t.lookup(PDFName.of("S")) as PDFName | undefined)?.decodeText();
  const effect = EFFECTS.find((e) => NAMES[e] === s);
  if (!effect) return null;
  const num = (k: string) => {
    const v = t.lookup(PDFName.of(k));
    return v instanceof PDFNumber ? v.asNumber() : undefined;
  };
  const name = (k: string) => (t.lookup(PDFName.of(k)) as PDFName | undefined)?.decodeText();
  const out: PageTransition = { effect };
  const duration = num("D");
  if (duration !== undefined) out.duration = duration;
  const dm = name("Dm");
  if (dm === "V") out.direction = "vertical";
  else if (dm === "H") out.direction = "horizontal";
  const m = name("M");
  if (m === "O") out.motion = "outward";
  else if (m === "I") out.motion = "inward";
  const di = num("Di");
  if (di === 0 || di === 90 || di === 180 || di === 270) out.angle = di;
  return out;
}

/** The /Trans dictionary for one transition. */
function dictOf(spec: PageTransition): Record<string, string | number> {
  if (!EFFECTS.includes(spec.effect)) throw new Error(`"${spec.effect}" is not a transition this app knows`);
  const duration = spec.duration ?? 1;
  if (!(duration >= 0 && duration <= 60)) throw new Error("a transition takes 0 to 60 seconds");
  const out: Record<string, string | number> = { S: NAMES[spec.effect], D: duration };
  if (DIRECTED.has(spec.effect) && spec.direction === "vertical") out.Dm = "V";
  if (MOVING.has(spec.effect) && spec.motion === "outward") out.M = "O";
  if (ANGLED.has(spec.effect) && spec.angle !== undefined) {
    if (![0, 90, 180, 270].includes(spec.angle)) throw new Error("a transition's angle is 0, 90, 180 or 270");
    out.Di = spec.angle;
  }
  return out;
}

/** Each page's transition, by its 0-based page (`null` where it has none). */
export async function pageTransitions(pdf: Pdf): Promise<(PageTransition | null)[]> {
  const { PDFDocument } = await import("@cantoo/pdf-lib");
  const doc = await PDFDocument.load(pdf.bytes, { updateMetadata: false, ...(pdf.password !== undefined ? { password: pdf.password } : {}), ignoreEncryption: pdf.password === undefined });
  return pageRefs(doc).map((ref) => read(doc.context.lookup(ref) as PDFDict));
}

/** Set one transition on the pages asked for (`pages` null: every page). `spec` null: take theirs off. */
export async function setPageTransitions(pdf: Pdf, pages: number[] | null, spec: PageTransition | null, opts: EditOptions = {}): Promise<Pdf> {
  const made = spec ? dictOf(spec) : null;
  return (
    await editPdf(
      pdf,
      (doc: PDFDocument) => {
        const refs = pageRefs(doc);
        const which = pages ?? refs.map((_, i) => i);
        for (const i of which) {
          if (!refs[i]) throw new RangeError(`page ${i + 1} is not in this document (it has ${refs.length})`);
          const page = doc.context.lookup(refs[i]!) as PDFDict;
          if (made) page.set(PDFName.of("Trans"), doc.context.obj(made));
          else page.delete(PDFName.of("Trans"));
        }
      },
      { needs: "modifying", ...opts },
    )
  ).pdf;
}

// ── the operation's parameters (declarations.ts; `declarations.schemas.json` is generated from these types) ──────────

/** Page transitions as its op panel asks for them: one effect for the pages named. */
export interface TransitionParams {
  /**
   * The effect; "none" takes the transitions off the pages named.
   * @default "fade"
   */
  effect: TransitionEffect | "none";
  /**
   * Seconds the change takes.
   * @unit s
   * @minimum 0.1
   * @maximum 60
   * @step 0.1
   * @default 1
   * @showIf {"effect": ["split", "blinds", "box", "wipe", "dissolve", "glitter", "fly", "push", "cover", "uncover", "fade"]}
   */
  duration: number;
  /**
   * The way the effect moves.
   * @default "horizontal"
   * @showIf {"effect": ["split", "blinds", "wipe", "box", "fly", "push", "cover", "uncover"]}
   */
  direction: "horizontal" | "vertical";
  /**
   * Toward the page or away from it.
   * @default "inward"
   * @showIf {"effect": ["box", "fly", "push", "cover", "uncover"]}
   */
  motion: "inward" | "outward";
  /**
   * The pages, 1-based ("1-3, 8-"). Empty: every page.
   * @default ""
   */
  pages: string;
}

/** The engine's transition for the panel's values; null: take the transitions off those pages. */
export function transitionSpec(p: TransitionParams): PageTransition | null {
  if (p.effect === "none") return null;
  return { effect: p.effect, duration: p.duration, direction: p.direction, motion: p.motion };
}

/** The pages a panel's range names; null: every page. */
export function transitionPages(text: string, count: number): number[] | null {
  return text.trim() ? [...new Set(parseRanges(text, count).flat())].sort((a, b) => a - b) : null;
}
