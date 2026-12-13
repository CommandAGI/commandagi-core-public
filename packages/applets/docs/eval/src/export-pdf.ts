// PDF backend. The page is laid out by the EDITOR's own print layout (PrintSheets, packages/applets/docs/src/ui),
// loaded into headless Chromium with the workbench's stylesheet; the pages come back as JSON and Node writes the file
// with `pdfOfLayout`, the composer the editor's export uses. One layout and one composer: an agent's PDF equals a
// person's. (Chromium's own print pipeline is not used: its page breaks differ from the editor's.)
//
// Chromium is heavy: it's the single reason this editor needs a native eval service at all. We keep ONE browser per
// warm Lambda container and reuse it across invokes; a page is opened/closed per request.
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { type Browser } from "puppeteer-core";
import { pagesFromJson } from "@commandagi/app-pdf/compose";
import { sanitizeDoc } from "@commandagi/app-docs/document";
import type { DocDocument } from "@commandagi/app-docs/types";
import { pdfOfLayout } from "@commandagi/app-docs/ui/exportPdf";

// The image's Chromium is Debian's package (arm64 on Lambda's Graviton; a brotli bundle for x86-64 only would not run
// there). Lambda allows writes only under /tmp, has no user namespaces for the sandbox and a small /dev/shm.
const CHROMIUM = process.env.CHROMIUM_PATH || "/usr/bin/chromium";
const CHROMIUM_ARGS = [
  "--no-sandbox",
  "--no-zygote",
  "--single-process",
  "--disable-gpu",
  "--disable-dev-shm-usage",
  "--disable-crash-reporter",
  "--user-data-dir=/tmp/docs-eval-chromium",
  "--font-render-hinting=none",
];

const LAYOUT = join(dirname(fileURLToPath(import.meta.url)), "..", "layout");
let browserPromise: Promise<Browser> | null = null;

async function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    browserPromise = puppeteer
      .launch({
        args: CHROMIUM_ARGS,
        defaultViewport: { width: 1024, height: 1400, deviceScaleFactor: 1 },
        executablePath: CHROMIUM,
        headless: true,
      })
      .catch((e) => {
        browserPromise = null; // let the next request retry a fresh launch
        throw e;
      });
  }
  return browserPromise;
}

/** Warm the browser at boot so the first real request doesn't pay the launch cost. Best-effort. */
export async function warmPdf(): Promise<void> {
  const b = await getBrowser();
  const p = await b.newPage();
  await p.close();
}

/** The page's sheets (JSON), laid out by the editor's layout in headless Chromium. */
export async function layoutInBrowser(page: DocDocument): Promise<string> {
  const [script, css] = await Promise.all([readFile(join(LAYOUT, "layout.js"), "utf8"), readFile(join(LAYOUT, "appkit.css"), "utf8")]);
  const browser = await getBrowser();
  const tab = await browser.newPage();
  try {
    // A page is user content. Embedded data:image assets work without network access; every other subresource
    // request is blocked so a document cannot turn Chromium into an SSRF client for localhost or private services.
    await tab.setRequestInterception(true);
    tab.on("request", (request) => {
      const url = request.url();
      if (url.startsWith("data:") || url === "about:blank") void request.continue();
      else void request.abort("blockedbyclient");
    });
    await tab.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body></body></html>`, { waitUntil: "load", timeout: 30_000 });
    await tab.addScriptTag({ content: script });
    return await tab.evaluate((p) => (globalThis as unknown as { layoutDocument(p: unknown): Promise<string> }).layoutDocument(p), page as never);
  } finally {
    await tab.close().catch(() => {});
  }
}

/** Render a page to PDF bytes: the editor's layout, the editor's composer. */
export async function exportPdf(page: DocDocument, title?: string): Promise<Buffer> {
  const doc = sanitizeDoc(page);
  const pages = pagesFromJson(await layoutInBrowser(doc));
  return Buffer.from(await pdfOfLayout(pages, title ?? doc.meta?.title ?? "Page"));
}
