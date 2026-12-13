// A link in the page becomes a PDF link only when it names something a PDF can open: an absolute URI. A relative
// path or an anchor is drawn as text, because the PDF has no page or folder to resolve it against.
import assert from "node:assert/strict";
import test from "node:test";
import { linkTarget } from "./exportPdf";

test("only an absolute https, http or mailto link becomes a PDF link", () => {
  assert.equal(linkTarget("https://commandagi.example/read"), "https://commandagi.example/read");
  assert.equal(linkTarget("http://commandagi.example"), "http://commandagi.example");
  assert.equal(linkTarget("mailto:someone@commandagi.example"), "mailto:someone@commandagi.example");
  assert.equal(linkTarget("commandagi.example"), "", "no scheme: nothing a reader can open");
  assert.equal(linkTarget("looks/teal.cube"), "", "a relative path is the folder's, not the PDF's");
  assert.equal(linkTarget("#methods"), "", "an anchor is the page's own place");
  assert.equal(linkTarget("javascript:alert(1)"), "", "only the three schemes a document links with");
  assert.equal(linkTarget(null), "");
  assert.equal(linkTarget(""), "");
});
