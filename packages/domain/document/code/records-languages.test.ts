// A CONTRACT RECORD IN PYTHON AND IN RUST, WRITTEN BACK AS THE RAILS WRITE IT — golden rewrites of the shipped twins
// (working/home+user-commandagi+examples/market/code/Loan.contract) through the one write-back the TSX uses (`writeBackDocument`, the declared
// document carrying its language and its run's map). Each case runs the file as the sandbox does (Pyodide; the local
// host's Rust compile), edits the record, writes it back in the file's language, and checks the new text is the old one
// with the smallest change and that it runs to the edited record (the round trip). The refusals are named: a computed
// attribute, and what a signature covers.
//
// Run:  cd packages/domain/document && node --import tsx --test code/records-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "./languages.test-util.js";
import { runCodeDocument, sameDocument, writeBackDocument } from "./documents.js";
import type { CodeRunInput } from "./bounds.js";

after(closeLanguages);

type Doc = Record<string, any>;
const run = (input: CodeRunInput) => runCode(input.path, input.source, input.inputs);

const LANGUAGES = [
  { lang: "py" as const, skip: skipPython },
  { lang: "rs" as const, skip: skipRust },
];

for (const { lang, skip: noToolchain } of LANGUAGES) {
  const file = `Loan.contract.${lang}`;
  const at = repo(`working/home+user-commandagi+examples/market/code/${file}`);
  const skip = noToolchain || (!existsSync(at) && `${file} is not written yet`);
  const LOAN = skip ? "" : readFileSync(at, "utf8");
  const PATH = `Contracts/${file}`;

  const write = async (text: string, change: (d: Doc) => void) => {
    const opened = await runCodeDocument<Doc>(PATH, text, run);
    assert.equal(opened.language, lang);
    const doc = structuredClone(opened.doc) as Doc;
    change(doc);
    const r = writeBackDocument(opened.format, text, opened, doc, "Loan");
    if (r.kind === "refused") return { refused: r.reason, text };
    const again = await runCodeDocument<Doc>(PATH, r.text, run);
    assert.ok(sameDocument(opened.format, again.doc, doc), `the rewritten ${PATH} declares the edited record:\n${r.text}`);
    return { refused: null, text: r.text };
  };
  const replaced = (text: string, from: string, to: string) => {
    assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
    return text.replace(from, to);
  };
  const lines = (text: string) => text.split("\n");
  const diff = (before: string, after: string) => ({
    added: lines(after).filter((l) => !lines(before).includes(l)),
    removed: lines(before).filter((l) => !lines(after).includes(l)),
  });
  const py = lang === "py";
  const LENDER = py ? 'party(principal="example-lender", role="offeror")' : 'party().principal("example-lender").role("offeror")';
  const SIGNED = py
    ? 'party(principal="example-lender", role="offeror", sig="ed25519:example:x", signed_at=1782000000001)'
    : // A Rust attribute the engine adds is `El::attr`, which compiles for any name.
      'party().principal("example-lender").role("offeror").attr("sig", "ed25519:example:x").attr("signedAt", 1782000000001_i64)';

  test(`${file}: a signature is written on its party; a countersignature is one new party after the last`, { skip }, async () => {
    const signed = await write(LOAN, (d) => Object.assign(d.parties[0], { sig: "ed25519:example:x", signedAt: 1782000000001 }));
    assert.equal(signed.refused, null);
    assert.equal(signed.text, replaced(LOAN, LENDER, SIGNED), "the signature is two attributes at the end of the party");
    const counter = await write(LOAN, (d) => d.parties.push({ principal: "acct:org:example-witness", role: "witness" }));
    assert.deepEqual(diff(LOAN, counter.text), {
      added: [py ? '    party(principal="acct:org:example-witness", role="witness"),' : '        party().principal("acct:org:example-witness").role("witness"),'],
      removed: [],
    });
  });

  test(`${file}: an unsigned party is removed with its line; the parties reordered are a move; a title edit changes only the terms`, { skip }, async () => {
    const dropped = await write(LOAN, (d) => d.parties.splice(1, 1));
    assert.deepEqual(diff(LOAN, dropped.text), { added: [], removed: [lines(LOAN).find((l) => l.includes("example-borrower"))!] });
    const swapped = await write(LOAN, (d) => d.parties.reverse());
    assert.deepEqual(diff(LOAN, swapped.text), { added: [], removed: [] });
    assert.ok(swapped.text.indexOf("example-borrower") < swapped.text.indexOf('"example-lender"'));
    const retitled = await write(LOAN, (d) => (d.terms.title = "Laser, two weeks"));
    assert.equal(retitled.refused, null);
    // The terms are one literal: it is written again whole; everything around it stays.
    const outside = (t: string) => t.replace(py ? /terms=\{[\s\S]*?\},\n {4}created_at/ : /\.terms\(json\([\s\S]*?"#,?\s*\)\)/, "TERMS");
    assert.equal(outside(retitled.text), outside(LOAN));
    assert.ok(retitled.text.includes("Laser, two weeks"));
  });

  test(`${file}: what a signature covers is refused by name; a computed attribute is refused by name`, { skip }, async () => {
    const signedText = replaced(LOAN, LENDER, SIGNED);
    const price = await write(signedText, (d) => (d.terms.price.amount = 250));
    assert.equal(price.refused, "the terms are signed by example-lender; changed terms would no longer verify (a new bargain is a new contract)");
    const unsigned = await write(signedText, (d) => d.parties.shift());
    assert.equal(unsigned.refused, "example-lender's signature is part of the record; it is not changed or removed");
    const computed = replaced(LOAN, py ? 'role="acceptor"' : '.role("acceptor")', py ? 'role="accep" + "tor"' : '.role(&format!("accep{}", "tor"))');
    const role = await write(computed, (d) => (d.parties[1].role = "guarantor"));
    assert.match(role.refused ?? "", /role is computed by `.+` in line \d+; change it in the code/);
  });
}
