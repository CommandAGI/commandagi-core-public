/**
 * THE FACES A DECK SETS THE SCRIPTS BASE-14 CANNOT HOLD.
 *
 * A deck is laid out with the Adobe base-14 metrics (`builtinMetricsProvider`), so the editor and the PDF break lines
 * the same way. Base-14 holds Latin only. Arabic letters must join (each letter takes its initial, medial, final or
 * isolated form, and lam-alef is one glyph) and a right-to-left run is drawn in reverse order. Neither is possible
 * from advance widths. So each Arabic codepoint is set in Noto Sans Arabic (SIL Open Font License,
 * `@expo-google-fonts/noto-sans-arabic`): the layout shapes it with the face's own GSUB and GPOS
 * (`@commandagi/2d-core/text`), and every backend draws the face's outlines at the plan's positions. The editor's SVG
 * and the PDF thus show the same glyphs at the same places.
 *
 * The faces load once: Node reads them from the package; the browser fetches them from the app's assets
 * (`<base>/decks/fonts/…`, copied by the workbench bundle). Workers import them as bundled Data modules.
 * Until they are registered, Arabic is laid out with the
 * base-14 estimates: the editor shows its letters unjoined and the PDF drops the run (`text-unencodable`).
 */
import {
  builtinMetricsProvider,
  fontFileMetricsProvider,
  NO_SHAPING,
  parseFont,
  type FontIdentity,
  type FontMetricsProvider,
} from "@commandagi/2d-core/text";

/** A face this module ships, by weight. */
export interface ScriptFace {
  family: string;
  weight: 400 | 700;
  /** The package's folder of this weight, and the file in it. */
  dir: string;
  file: string;
}

export const SCRIPT_FACES: readonly ScriptFace[] = [
  { family: "Noto Sans Arabic", weight: 400, dir: "400Regular", file: "NotoSansArabic_400Regular.ttf" },
  { family: "Noto Sans Arabic", weight: 700, dir: "700Bold", file: "NotoSansArabic_700Bold.ttf" },
];

/** The Arabic blocks: Arabic, Supplement, Extended-A/B, and the two presentation-forms blocks. */
export function isArabicCodepoint(cp: number): boolean {
  return (
    (cp >= 0x0600 && cp <= 0x06ff) ||
    (cp >= 0x0750 && cp <= 0x077f) ||
    (cp >= 0x0870 && cp <= 0x08ff) ||
    (cp >= 0xfb50 && cp <= 0xfdff) ||
    (cp >= 0xfe70 && cp <= 0xfeff && cp !== 0xfeff)
  );
}

interface Registered {
  provider: FontMetricsProvider;
  digest: string;
  has: (cp: number) => boolean;
}

const faces = new Map<number, Registered>();
const listeners = new Set<() => void>();
let version = 0;
let composite: FontMetricsProvider | null = null;
const builtin = builtinMetricsProvider();

/** Register one face's bytes: its metrics and shaping for layout, its outlines for every backend. */
export function registerScriptFace(face: ScriptFace, bytes: Uint8Array): void {
  const parsed = parseFont(bytes);
  faces.set(face.weight, {
    provider: fontFileMetricsProvider(parsed, { source: "embedded" }),
    digest: parsed.digest,
    has: (cp) => parsed.cmap.map.has(cp),
  });
  version++;
  composite = null;
  for (const l of listeners) l();
}

/** Whether every face is registered. */
export function scriptFacesReady(): boolean {
  return SCRIPT_FACES.every((f) => faces.has(f.weight));
}

/** Changes each time a face is registered; a surface draws again then. */
export function scriptFacesVersion(): number {
  return version;
}

/** Be told when a face is registered (React's `useSyncExternalStore`). */
export function subscribeScriptFaces(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The registered face nearest the requested weight. */
function faceFor(weight: number): Registered | undefined {
  if (!faces.size) return undefined;
  return faces.get(weight >= 600 ? 700 : 400) ?? [...faces.values()][0];
}

const ownerOf = (font: FontIdentity): FontMetricsProvider => {
  if (font.digest) for (const f of faces.values()) if (f.digest === font.digest) return f.provider;
  return builtin;
};

/**
 * The deck's metrics: base-14 for every codepoint, except Arabic ones a registered face has a glyph for.
 *
 * A space between two Arabic words stays in base-14. Shaping runs over each span of one face, so it never crosses a
 * word; Arabic letters only join inside a word, so nothing is lost.
 */
export function deckMetricsProvider(): FontMetricsProvider {
  if (composite) return composite;
  if (!faces.size) return (composite = builtin);
  const digests = [...faces.values()].map((f) => f.digest).sort().join("+");
  const anyShaper = [...faces.values()].find((f) => f.provider.shapingCapabilities)?.provider;
  composite = {
    // The id and version name the faces, so a layout cache keyed by provider never serves a plan made without them.
    id: `commandagi/deck-metrics`,
    version: `1:${digests}`,
    shapingCapabilities: anyShaper?.shapingCapabilities ?? NO_SHAPING,
    resolve(font, cp) {
      const face = isArabicCodepoint(cp) ? faceFor(font.weight) : undefined;
      if (face && face.has(cp)) return face.provider.resolve(font, cp);
      return builtin.resolve(font, cp);
    },
    metrics: (font) => ownerOf(font).metrics(font),
    advance: (font, cp) => ownerOf(font).advance(font, cp),
    shape(request) {
      const owner = ownerOf(request.font);
      return owner === builtin || !owner.shape ? null : owner.shape(request);
    },
    kern(font, left, right) {
      const owner = ownerOf(font);
      return owner === builtin || !owner.kern ? 0 : owner.kern(font, left, right);
    },
  };
  return composite;
}

/** Whether a resolved face is one of the script faces (its runs are drawn from outlines). */
export function isScriptFace(font: FontIdentity): boolean {
  return !!font.digest && [...faces.values()].some((f) => f.digest === font.digest);
}

// nodejs_compat exposes process.versions.node in a Worker too; it does not supply the font package on disk.
const isNode = typeof process !== "undefined" && !!process.versions?.node && typeof window === "undefined" && !("WorkerGlobalScope" in globalThis);
let loading: Promise<void> | null = null;

/** The folder that holds the app's `decks/` assets in the browser: the bundle replaces this exact expression. */
function browserBase(): string | undefined {
  const env = (typeof process !== "undefined" ? process.env.NEXT_PUBLIC_EDITOR_WASM_BASE : undefined) as string | undefined;
  return env?.replace(/\/$/, "");
}

async function readFace(face: ScriptFace, base: string | undefined): Promise<Uint8Array> {
  if (isNode) {
    const { createRequire } = await import("node:module");
    const path = await import("node:path");
    const fs = await import("node:fs/promises");
    const dir = path.dirname(createRequire(import.meta.url).resolve("@expo-google-fonts/noto-sans-arabic/package.json"));
    return new Uint8Array(await fs.readFile(path.join(dir, face.dir, face.file)));
  }
  if (!base && typeof window === "undefined") {
    const { readScriptFaceData } = await import("#script-face-data");
    return new Uint8Array(readScriptFaceData(face.weight));
  }
  if (!base) throw new Error(`the font ${face.file} has no asset folder to come from`);
  const res = await fetch(`${base}/decks/fonts/${face.file}`);
  if (!res.ok) throw new Error(`the font ${face.file} is not with the app's assets (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Load and register the faces once. It resolves `false` if the package, browser assets or Worker data cannot be
 * read: Arabic is then laid out without them, as the file header says.
 */
export function loadScriptFaces(base = browserBase()): Promise<boolean> {
  if (scriptFacesReady()) return Promise.resolve(true);
  loading ??= Promise.all(
    SCRIPT_FACES.map(async (face) => registerScriptFace(face, await readFace(face, base))),
  ).then(() => undefined);
  return loading.then(
    () => true,
    () => {
      loading = null;
      return false;
    },
  );
}
