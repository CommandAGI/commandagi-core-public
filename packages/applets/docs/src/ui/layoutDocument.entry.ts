// The entry of the headless layout bundle (docs-eval builds it: eval/scripts/bundle-layout.mjs): the page it loads
// calls `window.layoutDocument(page)`.
import { layoutDocument } from "./layoutDocument";

(globalThis as unknown as { layoutDocument: typeof layoutDocument }).layoutDocument = layoutDocument;
