// Signed records as code, written back and read without running (docs/formats.md § a contract record and a product
// instance in code). Golden tests on the shipped examples (working/home+user-commandagi+examples/market): a countersignature and a new event are
// one new element each, the rewritten file runs to the edited record (the round trip); an edit a signature covers is
// refused by name; an empty file's first edit writes the whole record, terms verbatim; a run declares a computed part
// as its value, and a file that declares another record is named.
//
// Run:  cd packages/domain/document && node --import tsx --test code/records.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { runCodeDocument, sameDocument, writeBackDocument } from "./documents.js";
import { runCodeSource } from "./runner.js";
import type { CodeRunInput } from "./bounds.js";

const example = (rel: string) => readFileSync(new URL(`../../../../working/home+user-commandagi+examples/market/${rel}`, import.meta.url), "utf8");
const run = async (input: CodeRunInput) => runCodeSource(input);
type Doc = Record<string, any>;
const CONTRACT = "Contracts/Bench camera.contract.tsx";
const INSTANCE = "Instances/Rover.instance.tsx";
const SHOP = "Contracts/Shop hours.contract.tsx";

async function write(path: string, text: string, change: (d: Doc) => void) {
  const opened = await runCodeDocument<Doc>(path, text, run);
  const doc = structuredClone(opened.doc) as Doc;
  change(doc);
  const r = writeBackDocument(opened.format, text, opened, doc, "x");
  if (r.kind === "refused") return { refused: r.reason, text };
  const again = await runCodeDocument<Doc>(path, r.text, run);
  assert.ok(sameDocument(opened.format, again.doc, doc), `the rewritten ${path} declares the edited record:\n${r.text}`);
  return { refused: null, text: r.text };
}

test("a contract in code: a countersignature is one new <party>; the signed terms and a signed party are refused", async () => {
  const text = example(CONTRACT);
  const opened = await runCodeDocument<Doc>(CONTRACT, text, run);
  assert.equal(opened.doc!.terms.schedule, null, "null kept in the signed terms");
  assert.equal(opened.doc!.terms.description, "", "an empty string kept in the signed terms");

  const signed = await write(CONTRACT, text, (d) => d.parties.push({ principal: "acct:org:example-buyer", role: "acceptor", sig: "ed25519:example:x", signedAt: 1780769264000 }));
  assert.equal(signed.refused, null);
  const added = signed.text.split("\n").filter((l) => !text.split("\n").includes(l));
  // One new element after the last party (long, so one attribute a line); nothing else changed.
  assert.deepEqual(added, ["    <party", '      principal="acct:org:example-buyer"', '      role="acceptor"', '      sig="ed25519:example:x"', "      signedAt={1780769264000}", "    />"]);
  assert.equal(signed.text.split("\n").length, text.split("\n").length + added.length);

  const price = await write(CONTRACT, text, (d) => (d.terms.price.rate = 2));
  assert.equal(price.refused, "the terms are signed by example-offeror; changed terms would no longer verify (a new bargain is a new contract)");
  const party = await write(CONTRACT, text, (d) => (d.parties[0].sig = "ed25519:example:other"));
  assert.equal(party.refused, "example-offeror's signature is part of the record; it is not changed or removed");
  const dropped = await write(CONTRACT, text, (d) => d.parties.pop());
  assert.match(dropped.refused!, /signature is part of the record/);

  // An unsigned offer (a draft) takes any edit, as the smallest text edit.
  const draft = text.replace(' sig="ed25519:example:not-a-real-signature" signedAt={1780765664000}', "");
  const retitled = await write(CONTRACT, draft, (d) => (d.terms.title = "Bench camera, mornings"));
  assert.equal(retitled.refused, null);
  const kept = (t: string) => t.replace(/terms=\{\{[\s\S]*\}\}\n/, "terms");
  assert.equal(kept(retitled.text), kept(draft), "only the terms attribute changed");
});

test("an instance in code: a new event is appended; a signed event is not changed", async () => {
  const text = example(INSTANCE);
  const opened = await runCodeDocument<Doc>(INSTANCE, text, run);
  assert.equal(opened.doc!.events[0].prev, null);
  const served = await write(INSTANCE, text, (d) => d.events.push({ seq: 2, kind: "service", at: 1772582400000, prev: "example-hash-1", by: "org-example-shop", data: { note: "wheels" } }));
  assert.equal(served.refused, null);
  assert.ok(served.text.startsWith(text.slice(0, text.indexOf("  </instance>"))), "appended after the last event, nothing else changed");
  assert.match(served.text, /<event\n {6}seq=\{2\}\n {6}kind="service"/);
  const changed = await write(INSTANCE, text, (d) => (d.events[1].data.certificate = "CERT-78"));
  assert.equal(changed.refused, "event 1 (certify) is signed by org-example-lab; the chain is append-only");
});

test("the first edit of an empty file writes the whole record, and it runs back to the same bytes", async () => {
  const signed = await runCodeDocument<Doc>(SHOP, example(SHOP), run);
  const record = signed.doc!;
  const r = writeBackDocument("contract", "", null, record, "Shop hours");
  assert.equal(r.kind, "ok");
  const text = (r as { text: string }).text;
  assert.match(text, /^\/\/ Shop hours: a contract record in code\. It is signed/);
  const open = writeBackDocument("contract", "", null, { ...record, parties: (record.parties as Record<string, unknown>[]).map(({ sig: _s, ...p }) => p) }, "Shop hours");
  assert.match((open as { text: string }).text, /^\/\/ Shop hours: a contract record in code; edit it here\./, "an unsigned record does not say it is signed");
  const again = await runCodeDocument<Doc>("Shop hours.contract.tsx", text, run);
  assert.equal(JSON.stringify(again.doc), JSON.stringify(record), "byte for byte, key order too");
});

test("a record in code declares a computed part as its value; a file that declares another record is named", async () => {
  const source = 'const t = { title: "x" };\nexport default () => <contract id="c" createdAt={1} terms={t} />;\n';
  const computed = await runCodeDocument<Doc>("X.contract.tsx", source, run);
  assert.deepEqual(computed.doc!.terms, { title: "x" });
  await assert.rejects(runCodeDocument("X.instance.tsx", source, run), /declares contract, not a product instance/);
});
