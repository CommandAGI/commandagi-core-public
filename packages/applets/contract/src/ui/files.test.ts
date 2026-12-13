import { describe, expect, it } from "vitest";
import { proveSamples } from "@commandagi/world/samples.js";
import {
  blankCaseDraft,
  blankRfcDraft,
  caseRequest,
  draftFile,
  isBlankDraft,
  isoOfInput,
  kindOfName,
  localInput,
  readBundles,
  rfcRequest,
  streamProblem,
  windowAround,
  type StreamPart,
} from "./files";

const bytes = (s: string) => new TextEncoder().encode(s);

describe("the .rfc.tsx and .case.tsx drafts", () => {
  it("a draft that says nothing is a blank draft of its kind", () => {
    expect(draftFile("rfc", {})).toEqual({ kind: "rfc", draft: blankRfcDraft() });
    const c = draftFile("case", {});
    expect(c.kind).toBe("case");
    expect(isBlankDraft(c)).toBe(true);
    expect(isBlankDraft({ kind: "rfc", id: "abc" })).toBe(false);
  });

  it("a field the draft does not say falls back to the blank's", () => {
    const partial = draftFile("rfc", { title: "t", options: [{ title: "o" }] });
    expect(partial.kind === "rfc" && "draft" in partial && partial.draft.options[0]!.changes.length).toBe(1);
  });

  it("names its kind only by the code file's name", () => {
    expect(kindOfName("A.RFC.tsx")).toBe("rfc");
    expect(kindOfName("x/b.case.jsx")).toBe("case");
    expect(kindOfName("Rest rules.rfc.py")).toBe("rfc");
    expect(kindOfName("x/b.case.rs")).toBe("case");
    expect(kindOfName("a.rfc")).toBeNull();
    expect(kindOfName("x.txt")).toBeNull();
  });

  it("builds the requests the contract takes", () => {
    const r = rfcRequest({ ...blankRfcDraft(), title: "t", body: "b", options: [{ title: "Five dollars", summary: "", changes: [{ ...blankRfcDraft().options[0]!.changes[0]!, value: "500" }] }] }, 1);
    expect("request" in r && (r.request as { options: Array<{ id: string; changes: unknown[] }> }).options[0]).toMatchObject({ id: "five-dollars", changes: [{ op: "set_parameter", key: "rfcDepositCents", value: 500 }] });
    expect(rfcRequest({ ...blankRfcDraft(), target: "engine", engineJson: "nope" }, 1)).toEqual({ refusal: "engine_json" });
    const duty = rfcRequest({ ...blankRfcDraft(), options: [{ title: "spam", summary: "", changes: [{ ...blankRfcDraft().options[0]!.changes[0]!, op: "add_duty", dutyId: "no-spam", elements: "sent: they sent it\nharm: it cost me" }] }] }, 5);
    expect("request" in duty && (duty.request as { options: Array<{ changes: Array<{ duty: { elements: unknown } }> }> }).options[0]!.changes[0]!.duty.elements).toEqual([
      { id: "sent", text: "they sent it" },
      { id: "harm", text: "it cost me" },
    ]);
    const media = { type: "ref" as const, ref: `r2:contract/evidence/${"a".repeat(64)}`, mime: "image/png", modality: "image" as const, sha256: "a".repeat(64) };
    const c = caseRequest({
      ...blankCaseDraft("2026-10-01"),
      respondent: "bob",
      act: "x",
      harms: [{ id: "paid", interest: "agreement", description: "y", amount: "10" }],
      relief: [{ kind: "restitution", description: "back", harmIds: ["paid"], amount: "10", days: "" }],
      evidence: "receipt",
      media: [media],
      reopens: " case-1 ",
    }) as Record<string, unknown>;
    expect(c).toMatchObject({
      respondent: "bob",
      harms: [{ id: "paid", interest: "agreement", amountCents: 1000 }],
      relief: [{ kind: "restitution", harmIds: ["paid"], amountCents: 1000 }],
      evidence: [{ type: "text", text: "receipt" }, media],
      reopens: "case-1",
    });
    const now = Date.parse("2026-10-01T03:00:00Z");
    expect((caseRequest({ ...blankCaseDraft("2026-10-01"), respondent: "b", act: "x" }, now) as { act: { at: number } }).act.at).toBe(now);
  });
});

describe("a stream window as case evidence", () => {
  const STREAM = "local://h1/home/shop/worlds/cell/runs/r1/streams/fridge-1.temp@host-a";
  const records = [0, 1, 2, 3].map((i) => JSON.stringify({ seq: i, t: new Date(Date.parse("2026-10-01T00:00:00Z") + i * 1000).toISOString(), kind: "state", values: { temp: 3 + i } })).join("\n") + "\n";
  const selector = { from: "2026-10-01T00:00:00.500Z", to: "2026-10-01T00:00:02.500Z", pick: "last" as const, kinds: ["state"] };

  it("the draft keeps the part with a ref to its bundle", () => {
    const part: StreamPart = { type: "stream", stream: STREAM, selector, bundle: "proofs/fridge.json", trust: ["commandagi-device-dev"] };
    const draft = { ...blankCaseDraft("2026-10-01"), media: [part] };
    expect(draftFile("case", draft as unknown as Record<string, unknown>)).toEqual({ kind: "case", draft });
    // A part written by hand without a whole selector takes the blank's missing fields.
    const partial = draftFile("case", { media: [{ type: "stream", stream: STREAM, selector: { from: selector.from } }] });
    const back = "draft" in partial && partial.kind === "case" ? (partial.draft.media[0] as StreamPart) : null;
    expect(back?.selector.from).toBe(selector.from);
    expect(back?.selector.pick).toBe("last");
  });

  it("says what the contract would refuse before anything is sent", () => {
    const ok: StreamPart = { type: "stream", stream: "cloud://home/u1/worlds/cell/runs/r1/streams/fridge-1.temp@host-a", selector };
    expect(streamProblem(ok)).toBeNull();
    expect(streamProblem({ ...ok, stream: "fridge-1.temp" })).toBe("stream_address");
    expect(streamProblem({ ...ok, selector: { ...selector, to: selector.from } })).toBe("stream_window");
    // The contract reads only cloud streams itself: a host's needs its owner's proof bundle.
    expect(streamProblem({ ...ok, stream: STREAM })).toBe("stream_needs_bundle");
    expect(streamProblem({ ...ok, stream: STREAM, bundle: "p.json" })).toBeNull();
  });

  it("a window around a moment is the ontology's, and the time inputs keep the millisecond", () => {
    expect(windowAround("2026-10-01T00:00:10.000Z", 5000, 1000)).toEqual({ from: "2026-10-01T00:00:05.000Z", to: "2026-10-01T00:00:11.000Z" });
    expect(windowAround("2026-10-01T00:00:10.000Z", 0, 0)).toBeNull();
    expect(isoOfInput(localInput("2026-10-01T00:00:01.234Z"))).toBe("2026-10-01T00:00:01.234Z");
    expect(isoOfInput("")).toBe("");
  });

  it("sends the bundle file's contents with the part, and refuses a bundle of another window", async () => {
    const bundle = await proveSamples(records, selector, { stream: STREAM });
    const files: Record<string, Uint8Array> = { "proofs/fridge.json": bytes(JSON.stringify(bundle)), "notes.json": bytes("{}") };
    const read = async (ref: string) => files[ref] ?? null;
    const part: StreamPart = { type: "stream", stream: STREAM, selector, bundle: "proofs/fridge.json", trust: ["commandagi-device-dev"] };
    const d = { ...blankCaseDraft("2026-10-01"), respondent: "bob", act: "x", evidence: "it was warm", media: [part] };
    const got = await readBundles(d.media, read);
    expect("bundles" in got).toBe(true);
    const req = caseRequest(d, Date.parse("2026-10-02T00:00:00Z"), "bundles" in got ? got.bundles : {}) as { evidence: unknown[] };
    expect(req.evidence).toEqual([{ type: "text", text: "it was warm" }, { type: "stream", stream: STREAM, selector, bundle, trust: ["commandagi-device-dev"] }]);
    // The ref never travels: only what the file holds.
    expect(JSON.stringify(req)).not.toContain("proofs/fridge.json");
    expect(await readBundles([{ ...part, selector: { ...selector, pick: "first" } }], read)).toEqual({ refusal: { code: "bundle_mismatch", detail: "proofs/fridge.json" } });
    expect(await readBundles([{ ...part, bundle: "notes.json" }], read)).toEqual({ refusal: { code: "bundle_unreadable", detail: "notes.json" } });
    expect(await readBundles([{ ...part, bundle: "gone.json" }], read)).toEqual({ refusal: { code: "bundle_unreadable", detail: "gone.json" } });
  });
});
