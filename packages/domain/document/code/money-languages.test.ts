// A MONEY ACCOUNT IN TSX, PYTHON AND RUST: one account written in the three languages (a connection, a counterparty
// reached through an <At>, a recurring payment) declares one document, and each edit the Money app makes is written
// back through the one write-back (`writeBackDocument`): the books' account (one literal), a second connection, a
// counterparty with its payee, and a recurring payment. The rewritten file runs to the edited document.
//
// Run:  cd packages/domain/document && node --import tsx --test code/money-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeLanguages, runCode, skipPython, skipRust } from "./languages.test-util.js";
import { runCodeDocument, sameDocument, writeBackDocument } from "./documents.js";
import type { CodeRunInput } from "./bounds.js";

after(closeLanguages);

type Doc = Record<string, any>;
const run = (input: CodeRunInput) => runCode(input.path, input.source, input.inputs);

const TWINS = {
  tsx: `import { MoneyAccount, Connection, Counterparty, At, Recurring } from "commandagi/design";

export default () => (
  <MoneyAccount name="Operating" kind="checking" institution="Mercury" last4="0000" currency="USD" ledger="Assets:Cash:Operating" books="../books/main.journal">
    <Connection id="direct" provider="mercury" account="acc_test_operating" />
    <Counterparty id="landlord" name="Harbor Properties LLC">
      <At connection="direct" recipient="rcp_test_landlord" />
    </Counterparty>
    <Recurring id="rent" to="landlord" amount="4200.00" rail="ach" every="month" day={1} by="person:mock-founder" starts="2027-01-01" memo="Rent" />
  </MoneyAccount>
);
`,
  py: `from commandagi.design.money import At, Connection, Counterparty, MoneyAccount, Recurring

result = MoneyAccount(
    Connection(id="direct", provider="mercury", account="acc_test_operating"),
    Counterparty(At(connection="direct", recipient="rcp_test_landlord"), id="landlord", name="Harbor Properties LLC"),
    Recurring(id="rent", to="landlord", amount="4200.00", rail="ach", every="month", day=1, by="person:mock-founder", starts="2027-01-01", memo="Rent"),
    name="Operating",
    kind="checking",
    institution="Mercury",
    last4="0000",
    currency="USD",
    ledger="Assets:Cash:Operating",
    books="../books/main.journal",
)
`,
  rs: `use commandagi::design::money::*;

fn document() -> El {
    money_account([
        connection().id("direct").provider("mercury").account("acc_test_operating"),
        counterparty([at().connection("direct").recipient("rcp_test_landlord")]).id("landlord").name("Harbor Properties LLC"),
        recurring().id("rent").to("landlord").amount("4200.00").rail("ach").every("month").day(1).by("person:mock-founder").starts("2027-01-01").memo("Rent"),
    ])
    .name("Operating")
    .kind("checking")
    .institution("Mercury")
    .last4("0000")
    .currency("USD")
    .ledger("Assets:Cash:Operating")
    .books("../books/main.journal")
}
`,
};
const DOC = {
  name: "Operating",
  kind: "checking",
  institution: "Mercury",
  last4: "0000",
  currency: "USD",
  ledger: "Assets:Cash:Operating",
  books: "../books/main.journal",
  connections: [{ id: "direct", provider: "mercury", account: "acc_test_operating" }],
  counterparties: [{ id: "landlord", name: "Harbor Properties LLC", at: [{ connection: "direct", recipient: "rcp_test_landlord" }] }],
  recurring: [{ id: "rent", to: "landlord", amount: "4200.00", rail: "ach", every: "month", day: 1, by: "person:mock-founder", starts: "2027-01-01", memo: "Rent" }],
};

const EDITS: [string, (d: Doc) => void][] = [
  ["set the books' account", (d) => (d.ledger = "Assets:Cash:Mercury")],
  ["add a connection", (d) => d.connections.push({ id: "view", provider: "plaid", account: "acc_test_plaid", mode: "sandbox" })],
  ["add a counterparty and its payee", (d) => d.counterparties.push({ id: "payroll", name: "Gusto", at: [{ connection: "direct", recipient: "rcp_test_payroll" }] })],
  ["add a payee at a second connection", (d) => {
    d.connections.push({ id: "rail", provider: "increase", account: "acc_test_increase" });
    d.counterparties[0].at.push({ connection: "rail", recipient: "rcp_test_landlord_2" });
  }],
  ["add a recurring payment", (d) => d.recurring.push({ id: "insurance", to: "landlord", amount: "310.00", rail: "ach", every: "quarter", day: 15, by: "agent:treasurer", starts: "2027-02-15" })],
];

for (const [lang, skip] of [["tsx", false], ["py", skipPython], ["rs", skipRust]] as const) {
  const path = `money/Operating.money.${lang}`;
  const text = TWINS[lang];

  test(`${path}: declares the money account; each edit is written into the code`, { skip }, async () => {
    const opened = await runCodeDocument<Doc>(path, text, run);
    assert.equal(opened.format, "money");
    assert.deepEqual(opened.doc, DOC);
    for (const [what, change] of EDITS) {
      const doc = structuredClone(opened.doc) as Doc;
      change(doc);
      const r = writeBackDocument(opened.format, text, opened, doc, "Operating");
      if (r.kind !== "ok") assert.fail(`${what}: ${r.reason}`);
      const again = await runCodeDocument<Doc>(path, r.text, run);
      assert.ok(sameDocument(opened.format, again.doc, doc), `${what}: the rewritten ${path} declares the edited document:\n${r.text}`);
    }
  });
}
