/**
 * THE FONT FILES THE PDF ENGINE EMBEDS, and where each one is read from. Every face is a Noto face (SIL Open Font
 * License 1.1, which allows embedding in a document, as a subset or whole; the licence texts are in each npm package's
 * `LICENSE_FONT`, and `docs/creative-apps.md` § fonts lists them). Node reads the files from their packages, the
 * browser from `<assets>/pdf/fonts/` (the bundle copies them: `packages/appkit/workbench/apps.json`).
 *
 * No pdf.js here: the compose entry (`@commandagi/app-pdf/compose`) loads this and not the reader.
 */

export type Face =
  | "sans" | "sans-bold" | "sans-italic" | "sans-bold-italic"
  | "serif" | "serif-bold" | "serif-italic" | "serif-bold-italic"
  | "mono" | "mono-bold"
  | "arabic" | "arabic-bold" | "hebrew" | "hebrew-bold" | "devanagari" | "devanagari-bold"
  | "cjk" | "cjk-bold" | "korean" | "korean-bold";

/** Each face's package and file (the package's folder of one weight). */
export const FACE_FILES: Record<Face, [string, string]> = {
  sans: ["noto-sans", "400Regular/NotoSans_400Regular.ttf"],
  "sans-bold": ["noto-sans", "700Bold/NotoSans_700Bold.ttf"],
  "sans-italic": ["noto-sans", "400Regular_Italic/NotoSans_400Regular_Italic.ttf"],
  "sans-bold-italic": ["noto-sans", "700Bold_Italic/NotoSans_700Bold_Italic.ttf"],
  serif: ["noto-serif", "400Regular/NotoSerif_400Regular.ttf"],
  "serif-bold": ["noto-serif", "700Bold/NotoSerif_700Bold.ttf"],
  "serif-italic": ["noto-serif", "400Regular_Italic/NotoSerif_400Regular_Italic.ttf"],
  "serif-bold-italic": ["noto-serif", "700Bold_Italic/NotoSerif_700Bold_Italic.ttf"],
  mono: ["noto-sans-mono", "400Regular/NotoSansMono_400Regular.ttf"],
  "mono-bold": ["noto-sans-mono", "700Bold/NotoSansMono_700Bold.ttf"],
  arabic: ["noto-sans-arabic", "400Regular/NotoSansArabic_400Regular.ttf"],
  "arabic-bold": ["noto-sans-arabic", "700Bold/NotoSansArabic_700Bold.ttf"],
  hebrew: ["noto-sans-hebrew", "400Regular/NotoSansHebrew_400Regular.ttf"],
  "hebrew-bold": ["noto-sans-hebrew", "700Bold/NotoSansHebrew_700Bold.ttf"],
  devanagari: ["noto-sans-devanagari", "400Regular/NotoSansDevanagari_400Regular.ttf"],
  "devanagari-bold": ["noto-sans-devanagari", "700Bold/NotoSansDevanagari_700Bold.ttf"],
  cjk: ["noto-sans-sc", "400Regular/NotoSansSC_400Regular.ttf"],
  "cjk-bold": ["noto-sans-sc", "700Bold/NotoSansSC_700Bold.ttf"],
  korean: ["noto-sans-kr", "400Regular/NotoSansKR_400Regular.ttf"],
  "korean-bold": ["noto-sans-kr", "700Bold/NotoSansKR_700Bold.ttf"],
};

/** The faces' names as the PDF shows them. */
export const FACE_NAMES: Record<Face, string> = {
  sans: "Noto Sans", "sans-bold": "Noto Sans Bold", "sans-italic": "Noto Sans Italic", "sans-bold-italic": "Noto Sans Bold Italic",
  serif: "Noto Serif", "serif-bold": "Noto Serif Bold", "serif-italic": "Noto Serif Italic", "serif-bold-italic": "Noto Serif Bold Italic",
  mono: "Noto Sans Mono", "mono-bold": "Noto Sans Mono Bold",
  arabic: "Noto Sans Arabic", "arabic-bold": "Noto Sans Arabic Bold", hebrew: "Noto Sans Hebrew", "hebrew-bold": "Noto Sans Hebrew Bold",
  devanagari: "Noto Sans Devanagari", "devanagari-bold": "Noto Sans Devanagari Bold", cjk: "Noto Sans SC", "cjk-bold": "Noto Sans SC Bold",
  korean: "Noto Sans KR", "korean-bold": "Noto Sans KR Bold",
};

const isNode = typeof process !== "undefined" && !!process.versions?.node && typeof window === "undefined";
let configured: string | null = null;

/** The folder that holds the app's `pdf/` assets (a URL), for the browser. `configurePdfAssets` sets it too. */
export function setFontBase(base: string): void {
  configured = base.replace(/\/$/, "");
}

/** The folder of the app's assets: the one named, or the bundle's (it replaces this exact expression). */
export function fontBase(): string {
  if (configured) return configured;
  const env = (typeof process !== "undefined" ? process.env.NEXT_PUBLIC_EDITOR_WASM_BASE : undefined) as string | undefined;
  if (env) return env.replace(/\/$/, "");
  throw new Error("the fonts have no asset folder: call configurePdfAssets(<the folder that holds pdf/>) first");
}

const bytesCache = new Map<Face, Promise<Uint8Array>>();

/** A face's font program. */
export function readFace(face: Face): Promise<Uint8Array> {
  let p = bytesCache.get(face);
  if (!p) {
    const [pkg, file] = FACE_FILES[face];
    p = (async () => {
      if (isNode) {
        const { createRequire } = await import("node:module");
        const path = await import("node:path");
        const fs = await import("node:fs/promises");
        const dir = path.dirname(createRequire(import.meta.url).resolve(`@expo-google-fonts/${pkg}/package.json`));
        return new Uint8Array(await fs.readFile(path.join(dir, file)));
      }
      const res = await fetch(`${fontBase()}/pdf/fonts/${file.split("/").pop()}`);
      if (!res.ok) throw new Error(`the font ${file.split("/").pop()} is not with the app's assets (${res.status})`);
      return new Uint8Array(await res.arrayBuffer());
    })();
    bytesCache.set(face, p);
    p.catch(() => bytesCache.delete(face));
  }
  return p;
}
