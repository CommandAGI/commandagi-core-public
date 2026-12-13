/**
 * The schematic part panel's offers, read from a part's KiCad fields and written back: a term the panel has no field
 * for (what one unit sold holds, `pack`) is kept as the code states it, never dropped by an edit of another term.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { logisticsFields } from "@commandagi/world/logistics.js";
import { offerDrafts, offerTerms } from "./PartSuppliers";

test("an offer's pack survives the panel: read from the part's fields and written back with the other terms", () => {
  const offer = { name: "Bossard", currency: "USD", priceBreaks: [{ quantity: 1, unitPrice: 4.5 }], orderMultiple: 2, pack: 100 };
  const fields = logisticsFields({ suppliers: [offer] }).map(([name, value]) => ({ name, value }));
  const { drafts } = offerDrafts(fields);
  drafts[0]!.moq = "4";
  const { offers, problem } = offerTerms(drafts);
  assert.equal(problem, null);
  assert.deepEqual(offers[0], { name: "Bossard", moq: 4, orderMultiple: 2, pack: 100, currency: "USD", priceBreaks: [{ quantity: 1, unitPrice: 4.5 }] });
});
