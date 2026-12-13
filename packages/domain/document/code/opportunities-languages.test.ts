// AN OPPORTUNITY AND AN EXPERIMENT IN TSX, PYTHON AND RUST, EDITED AS THEIR SURFACES EDIT THEM (editors/opportunity.js):
// one listing written in the three languages declares one document; its title, a stage change with its <move>, and an
// approval of its draft are each written back through the one write-back (`writeBackDocument`), and the rewritten file
// runs to the edited document. A listing moved to submitted with no approved draft is refused by the SDK.
//
// Run:  cd packages/domain/document && node --import tsx --test code/opportunities-languages.test.ts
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
  <opportunity title="CommandAGI on Agentverse" kind="listing" stage="draft" channel="agentverse" owner="agent:market-manager">
    <contact ref="../relationships/cards/fetch-ai.vcf" role="marketplace" />
    <draft id="listing" channel="agentverse" body="Plans, simulates and runs robots." />
  </opportunity>
);
`,
  py: `from commandagi.design.opportunities import opportunity, contact, draft

result = opportunity(
    contact(ref="../relationships/cards/fetch-ai.vcf", role="marketplace"),
    draft(id="listing", channel="agentverse", body="Plans, simulates and runs robots."),
    title="CommandAGI on Agentverse",
    kind="listing",
    stage="draft",
    channel="agentverse",
    owner="agent:market-manager",
)
`,
  rs: `use commandagi::design::opportunities::*;

fn document() -> El {
    opportunity([
        contact().ref_("../relationships/cards/fetch-ai.vcf").role("marketplace"),
        draft().id("listing").channel("agentverse").body("Plans, simulates and runs robots."),
    ])
    .title("CommandAGI on Agentverse")
    .kind("listing")
    .stage("draft")
    .channel("agentverse")
    .owner("agent:market-manager")
}
`,
};
const DOC = {
  title: "CommandAGI on Agentverse",
  kind: "listing",
  stage: "draft",
  channel: "agentverse",
  owner: "agent:market-manager",
  contacts: [{ ref: "../relationships/cards/fetch-ai.vcf", role: "marketplace" }],
  actions: [],
  evidence: [],
  moves: [],
  drafts: [{ id: "listing", channel: "agentverse", body: "Plans, simulates and runs robots." }],
};
const AT = "2026-11-08T11:00:00Z";

for (const [lang, skip] of [["tsx", false], ["py", skipPython], ["rs", skipRust]] as const) {
  const path = `market/Agentverse.opportunity.${lang}`;
  const text = TWINS[lang];

  test(`${path}: declares the listing; a title, a stage with its move and an approval are written back`, { skip }, async () => {
    const opened = await runCodeDocument<Doc>(path, text, run);
    assert.equal(opened.format, "opportunity");
    assert.deepEqual(opened.doc, DOC);
    const edits: ((d: Doc) => void)[] = [
      (d) => (d.title = "CommandAGI's agent on Agentverse"),
      (d) => { d.stage = "approved"; d.moves.push({ from: "draft", to: "approved", at: AT, by: "person:jacob-valdez" }); },
      (d) => Object.assign(d.drafts[0], { approvedBy: "person:jacob-valdez", approvedAt: AT }),
    ];
    for (const change of edits) {
      const doc = structuredClone(opened.doc) as Doc;
      change(doc);
      const r = writeBackDocument(opened.format, text, opened, doc, "Agentverse");
      if (r.kind !== "ok") assert.fail(r.reason);
      const again = await runCodeDocument<Doc>(path, r.text, run);
      assert.ok(sameDocument(opened.format, again.doc, doc), `the rewritten ${path} declares the edited document:\n${r.text}`);
    }
    const early = structuredClone(opened.doc) as Doc;
    early.stage = "submitted";
    early.moves.push({ from: "draft", to: "submitted", at: AT, by: "agent:market-manager" });
    const w = writeBackDocument(opened.format, text, opened, early, "Agentverse");
    if (w.kind !== "ok") assert.fail(w.reason);
    await assert.rejects(runCodeDocument<Doc>(path, w.text, run), /a listing is public only after a principal approved its/);
  });
}

test("an experiment in TSX: its decision is written back, and only distribution is refused", async () => {
  const path = "market/Hook.experiment.tsx";
  const text = `export default () => (
  <experiment title="Which first line keeps a reader" status="running">
    <arm id="number" file="hooks/number.txt" />
    <arm id="question" file="hooks/question.txt" />
    <objective id="read" kind="quality" metric="read-through" direction="up" />
  </experiment>
);
`;
  const opened = await runCodeDocument<Doc>(path, text, run);
  assert.equal(opened.format, "experiment");
  const doc = structuredClone(opened.doc) as Doc;
  doc.status = "decided";
  doc.decision = { arm: "number", at: AT, by: "agent:optimizer", reason: "read-through 41% against 22%" };
  const r = writeBackDocument(opened.format, text, opened, doc, "Hook");
  if (r.kind !== "ok") assert.fail(r.reason);
  const again = await runCodeDocument<Doc>(path, r.text, run);
  assert.ok(sameDocument(opened.format, again.doc, doc), r.text);
  await assert.rejects(runCodeDocument<Doc>(path, text.replace('kind="quality" metric="read-through"', 'kind="distribution" metric="impressions"'), run), /measures only distribution/);
});
