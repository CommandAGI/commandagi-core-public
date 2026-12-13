/**
 * An SVG drawn by resvg (WebAssembly) in this process: Node, the browser and the share card's worker
 * (deployments/platform/cloudflare/share-card-worker). The api worker does not load it: it reaches `#svg-drawer`
 * (package.json § imports) as svg-drawer-workerd.ts and has the share card's worker draw (docs/shares.md § the card of a
 * plain kind), because resvg grows an isolate by tens of MB.
 */

const isNode = typeof process !== "undefined" && !!process.versions?.node && typeof window === "undefined" && !("WorkerGlobalScope" in globalThis);
let ready: Promise<typeof import("@resvg/resvg-wasm")> | null = null;

const SVG_MAX_SIDE = 4096;

function browserBase(): string | undefined {
  const env = (typeof process !== "undefined" ? process.env.NEXT_PUBLIC_EDITOR_WASM_BASE : undefined) as string | undefined;
  return env?.replace(/\/$/, "");
}

/** The module's WebAssembly: Node reads it from the package, the browser from the app's assets, the Worker imports it. */
async function wasmSource(): Promise<WebAssembly.Module | Uint8Array> {
  if (isNode) {
    const { createRequire } = await import("node:module");
    const fs = await import("node:fs/promises");
    return new Uint8Array(await fs.readFile(createRequire(import.meta.url).resolve("@resvg/resvg-wasm/index_bg.wasm")));
  }
  const base = browserBase();
  if (!base && typeof window === "undefined") return (await import("#resvg-wasm")).resvgWasm;
  if (!base) throw new Error("the SVG renderer has no asset folder to come from");
  const res = await fetch(`${base}/decks/resvg/index_bg.wasm`);
  if (!res.ok) throw new Error(`the SVG renderer is not with the app's assets (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

function resvg(): Promise<typeof import("@resvg/resvg-wasm")> {
  const loading = (ready ??= (async () => {
    const mod = await import("@resvg/resvg-wasm");
    await mod.initWasm(await wasmSource());
    return mod;
  })());
  loading.catch(() => {
    if (ready === loading) ready = null;
  });
  return loading;
}

/**
 * An SVG document as a PNG whose width is `width` pixels (its height keeps the SVG's own proportions). `fonts`: font
 * files the SVG's `<text>` may use (a share link's card, api-worker/src/share-card-plain.ts); without them no text is drawn.
 */
export async function svgToPng(svg: Uint8Array, width: number, fonts: { files: Uint8Array[]; family: string } | null = null): Promise<Uint8Array> {
  const { Resvg } = await resvg();
  const r = new Resvg(new TextDecoder().decode(svg), {
    fitTo: { mode: "width", value: Math.max(1, Math.min(SVG_MAX_SIDE, Math.round(width))) },
    font: fonts
      ? { loadSystemFonts: false, fontBuffers: fonts.files, defaultFontFamily: fonts.family, sansSerifFamily: fonts.family }
      : { loadSystemFonts: false },
  });
  try {
    const out = r.render();
    try {
      return out.asPng();
    } finally {
      out.free();
    }
  } finally {
    r.free();
  }
}
