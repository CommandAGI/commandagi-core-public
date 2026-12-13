// A CODE FILE'S TEXT REVISION — the tag that joins what each realm records of one text (docs/code-sandbox.md § the
// lanes' spans): the page's write and its said graph (`code:said`), the lane's run, open and step of it, and the editor's
// edit that wrote it. A short digest of the text (FNV-1a, two lanes, 16 hex), the same in the page and in each worker.
//
// PURE.

/** The text's revision: 16 hex digits. */
export function textRevision(text: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}
