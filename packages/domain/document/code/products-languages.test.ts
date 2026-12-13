// A PRODUCT IN TSX, PYTHON AND RUST, EDITED AS ITS SURFACE EDITS IT: one product written in the three languages (a
// variant with options and stock, a pre-order deposit variant, a discount) declares one document, and its name, its
// status, a variant's price, a variant's stock and a discount's percent are each written back as one literal, through
// the one write-back (`writeBackDocument`), and the rewritten file runs to the edited document.
//
// Run:  cd packages/domain/document && node --import tsx --test code/products-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeLanguages, runCode, skipPython, skipRust } from "./languages.test-util.js";
import { runCodeDocument, sameDocument, writeBackDocument } from "./documents.js";
import type { CodeRunInput } from "./bounds.js";

after(closeLanguages);

type Doc = Record<string, any>;
const run = (input: CodeRunInput) => runCode(input.path, input.source, input.inputs);

const TWINS = {
  tsx: `export default () => (
  <product name="Desk assistant" kind="physical" status="draft" taxCode="txcd_99999999" shipping={{ zones: [{ rule: "included", countries: ["US"], allowanceCents: 2000 }] }}>
    <variant sku="da-1-black" name="Assembled, black" priceCents={349600} stock={12} options={{ colour: "black" }} weightGrams={4200} />
    <variant sku="da-1-preorder" name="Pre-order, 20% now" priceCents={349600} deposit={{ percent: 20 }} />
    <discount code="LAUNCH10" percent={10} startsAt="2026-11-08" endsAt="2026-12-01" usageLimit={100} />
  </product>
);
`,
  py: `from commandagi.design.products import discount, product, variant

result = product(
    variant(sku="da-1-black", name="Assembled, black", price_cents=349600, stock=12, options={"colour": "black"}, weight_grams=4200),
    variant(sku="da-1-preorder", name="Pre-order, 20% now", price_cents=349600, deposit={"percent": 20}),
    discount(code="LAUNCH10", percent=10, starts_at="2026-11-08", ends_at="2026-12-01", usage_limit=100),
    name="Desk assistant",
    kind="physical",
    status="draft",
    tax_code="txcd_99999999",
    shipping={"zones": [{"rule": "included", "countries": ["US"], "allowanceCents": 2000}]},
)
`,
  rs: `use commandagi::design::products::*;

fn document() -> El {
    product([
        variant().sku("da-1-black").name("Assembled, black").price_cents(349600).stock(12).options(json(r#"{"colour": "black"}"#)).weight_grams(4200),
        variant().sku("da-1-preorder").name("Pre-order, 20% now").price_cents(349600).deposit(json(r#"{"percent": 20}"#)),
        discount().code("LAUNCH10").percent(10).starts_at("2026-11-08").ends_at("2026-12-01").usage_limit(100),
    ])
    .name("Desk assistant")
    .kind("physical")
    .status("draft")
    .tax_code("txcd_99999999")
    .shipping(json(r#"{"zones": [{"rule": "included", "countries": ["US"], "allowanceCents": 2000}]}"#))
}
`,
};
const DOC = {
  name: "Desk assistant",
  kind: "physical",
  status: "draft",
  taxCode: "txcd_99999999",
  shipping: { zones: [{ rule: "included", countries: ["US"], allowanceCents: 2000 }] },
  variants: [
    { sku: "da-1-black", name: "Assembled, black", priceCents: 349600, stock: 12, options: { colour: "black" }, weightGrams: 4200 },
    { sku: "da-1-preorder", name: "Pre-order, 20% now", priceCents: 349600, deposit: { percent: 20 } },
  ],
  discounts: [{ code: "LAUNCH10", percent: 10, startsAt: "2026-11-08", endsAt: "2026-12-01", usageLimit: 100 }],
};

for (const [lang, skip] of [["tsx", false], ["py", skipPython], ["rs", skipRust]] as const) {
  const path = `Shop/Desk assistant.product.${lang}`;
  const text = TWINS[lang];
  const lines = (t: string) => t.split("\n");
  const changed = (before: string, after: string) => ({ added: lines(after).filter((l) => !lines(before).includes(l)).length, removed: lines(before).filter((l) => !lines(after).includes(l)).length });

  test(`${path}: declares the product; its name, status, a price, a stock and a discount are each one literal`, { skip }, async () => {
    const opened = await runCodeDocument<Doc>(path, text, run);
    assert.equal(opened.format, "product");
    assert.deepEqual(opened.doc, DOC);
    const edits = [
      (d: Doc) => (d.name = "Desk assistant 2"),
      (d: Doc) => (d.status = "active"),
      (d: Doc) => (d.taxCode = "txcd_34020027"),
      (d: Doc) => (d.variants[1].priceCents = 359600),
      (d: Doc) => (d.variants[0].stock = 11),
      (d: Doc) => (d.discounts[0].percent = 15),
    ];
    for (const change of edits) {
      const doc = structuredClone(opened.doc) as Doc;
      change(doc);
      const r = writeBackDocument(opened.format, text, opened, doc, "Desk assistant");
      if (r.kind !== "ok") assert.fail(r.reason);
      const again = await runCodeDocument<Doc>(path, r.text, run);
      assert.ok(sameDocument(opened.format, again.doc, doc), `the rewritten ${path} declares the edited document:\n${r.text}`);
      assert.deepEqual(changed(text, r.text), { added: 1, removed: 1 }, `one line changed:\n${r.text}`);
    }
  });
}
