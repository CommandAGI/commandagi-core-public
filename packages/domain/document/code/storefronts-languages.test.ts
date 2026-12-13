// A STOREFRONT IN TSX, PYTHON AND RUST: one relisted store written in the three languages (its listings and their
// script, a hold, an offer with a price and codes) declares one document, and its hold and an offer's price are each
// written back as one literal through the one write-back (`writeBackDocument`); the rewritten file runs to the edited
// document.
//
// Run:  cd packages/domain/document && node --import tsx --test code/storefronts-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeLanguages, runCode, skipPython, skipRust } from "./languages.test-util.js";
import { runCodeDocument, sameDocument, writeBackDocument } from "./documents.js";
import type { CodeRunInput } from "./bounds.js";

after(closeLanguages);

type Doc = Record<string, any>;
const run = (input: CodeRunInput) => runCode(input.path, input.source, input.inputs);

const TWINS = {
  tsx: `import { Storefront, Offers, Offer } from "commandagi/design";

export default () => (
  <Storefront name="DigiKey" venue="digikey" seller="DigiKey" url="https://www.digikey.com" checkout="agent" hold="10 minutes">
    <Offers listings="Inventory/listings.csv" read="Inventory/read.mjs" />
    <Offer name="Cut tape" kind="good" price="0.10 USD" unit="item" codes={["unspsc:32121500"]} />
  </Storefront>
);
`,
  py: `from commandagi.design.storefronts import Offer, Offers, Storefront

result = Storefront(
    Offers(listings="Inventory/listings.csv", read="Inventory/read.mjs"),
    Offer(name="Cut tape", kind="good", price="0.10 USD", unit="item", codes=["unspsc:32121500"]),
    name="DigiKey",
    venue="digikey",
    seller="DigiKey",
    url="https://www.digikey.com",
    checkout="agent",
    hold="10 minutes",
)
`,
  rs: `use commandagi::design::storefronts::*;

fn document() -> El {
    storefront([
        offers().listings("Inventory/listings.csv").read("Inventory/read.mjs"),
        offer().name("Cut tape").kind("good").price("0.10 USD").unit("item").codes(["unspsc:32121500"]),
    ])
    .name("DigiKey")
    .venue("digikey")
    .seller("DigiKey")
    .url("https://www.digikey.com")
    .checkout("agent")
    .hold("10 minutes")
}
`,
};
const DOC = {
  name: "DigiKey",
  venue: "digikey",
  seller: "DigiKey",
  url: "https://www.digikey.com",
  checkout: "agent",
  hold: "10 minutes",
  mirror: { listings: "Inventory/listings.csv", read: "Inventory/read.mjs" },
  offers: [{ name: "Cut tape", kind: "good", price: "0.10 USD", unit: "item", codes: ["unspsc:32121500"] }],
};

for (const [lang, skip] of [["tsx", false], ["py", skipPython], ["rs", skipRust]] as const) {
  const path = `relisting/digikey/digikey.storefront.${lang}`;
  const text = TWINS[lang];
  const lines = (t: string) => t.split("\n");
  const changed = (before: string, after: string) => ({ added: lines(after).filter((l) => !lines(before).includes(l)).length, removed: lines(before).filter((l) => !lines(after).includes(l)).length });

  test(`${path}: declares the storefront; its hold and an offer's price are each one literal`, { skip }, async () => {
    const opened = await runCodeDocument<Doc>(path, text, run);
    assert.equal(opened.format, "storefront");
    assert.deepEqual(opened.doc, DOC);
    for (const change of [(d: Doc) => (d.hold = "15 minutes"), (d: Doc) => (d.offers[0].price = "0.12 USD")]) {
      const doc = structuredClone(opened.doc) as Doc;
      change(doc);
      const r = writeBackDocument(opened.format, text, opened, doc, "DigiKey");
      if (r.kind !== "ok") assert.fail(r.reason);
      const again = await runCodeDocument<Doc>(path, r.text, run);
      assert.ok(sameDocument(opened.format, again.doc, doc), `the rewritten ${path} declares the edited document:\n${r.text}`);
      assert.deepEqual(changed(text, r.text), { added: 1, removed: 1 }, `one line changed:\n${r.text}`);
    }
  });
}
