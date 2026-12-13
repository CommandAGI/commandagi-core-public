/**
 * AN RFC OR A CASE IS CODE — `<name>.rfc.tsx` and `<name>.case.tsx` (docs/formats.md § RFCs and cases). The file runs
 * in the sandbox and declares the draft (the SDK's `commandagi/design` `business.ts`); the contract editor shows it as
 * its form, and each edit is written back into the code as the smallest text edit
 * (`@commandagi/document/code/write-back` `writeBackTree`).
 *
 * Submitting writes the id the contract gives as the root's `id` attribute (`<Rfc id="rfc_…">`), and the draft stays,
 * as the record of what was sent. A file with an `id` opens as the RFC or case it names, read live from the contract.
 *
 * A change's `key` is the `parameter` attribute: JSX keeps `key` for itself. PURE: text and drafts in, text out.
 */
import { attrsOf, computedAttributes, restOf, treeMeaning, writeBackTree, type CodeFile, type CodeTree, type TagSpec, type WriteBack } from "@commandagi/document/code/write-back";
import { codeSource } from "@commandagi/document/code/source";
import type { ElementSource } from "@commandagi/document/code/source-map";
import { SIGNATURES } from "@commandagi/document/code/signatures";
import { draftFile, type CaseDraft, type ContractFile, type FileKind, type RfcDraft } from "./files";
import { createTranslator } from "./intl";

/** An RFC or a case in code, by its file name. */
export const CODE_CONTRACT = /\.(rfc|case)\.(tsx|jsx|py|rs)$/i;

/** The vocabulary, as the write-back reads it: each field's attribute and its blank (the blank draft's). */
export const CONTRACT_TAGS: Readonly<Record<string, TagSpec>> = {
  Rfc: { props: ["id", "procedure", "title", "body", "target", "engineJson"], blank: { procedure: "deliberative", target: "law" } },
  Option: { props: ["title", "summary"] },
  Change: {
    props: ["op", "parameter", "value", "dutyId", "title", "text", "protects", "harm", "elements", "criminal", "kind", "uniqueness", "issuers", "modalities"],
    blank: { op: "set_parameter", parameter: "rfcDepositCents", criminal: false, uniqueness: "lineage", modalities: ["text"] },
    always: ["op"],
  },
  Case: {
    props: ["id", "respondent", "filedFor", "criminal", "source", "dutyId", "article", "agreementId", "term", "act", "actDate", "evidence", "media", "reopens"],
    blank: { criminal: false, source: "law" },
  },
  Harm: { props: ["id", "interest", "description", "amount"], blank: { interest: "property" }, always: ["id", "interest"] },
  Relief: { props: ["kind", "description", "harmIds", "amount", "days"], blank: { kind: "restitution" }, always: ["kind"] },
};

/** What the file declared (the run's `document`): `{ id?, draft }` (the SDK's reading) and where each part was written. */
export interface DeclaredContract {
  format: FileKind;
  document: Record<string, unknown>;
  sources: Record<string, unknown>;
  /** Python, Rust: the run's map of where each element is (its graph's `meta.sourceMap`). */
  map?: unknown;
}

/** An RFC or a case in code as the editor holds it: the draft (blanks filled) and the id once submitted. */
export interface CodeContract {
  kind: FileKind;
  id: string | null;
  draft: RfcDraft | CaseDraft;
}

/** The draft and id a run declared, with each field the code does not write at the blank's value. */
export function contractOf(d: DeclaredContract): CodeContract {
  const file = draftFile(d.format, (d.document.draft ?? {}) as Record<string, unknown>) as Extract<ContractFile, { draft: unknown }>;
  return { kind: d.format, id: typeof d.document.id === "string" && d.document.id ? d.document.id : null, draft: file.draft };
}

/** What a run declared, as the file's record: the draft as the code writes it, no blank filled. */
export function declaredRecord(d: DeclaredContract): CodeContract {
  return { kind: d.format, id: typeof d.document.id === "string" && d.document.id ? d.document.id : null, draft: (d.document.draft ?? {}) as CodeContract["draft"] };
}

/** What the editor shows for it: the RFC or case it names once submitted, else its draft. */
export function fileOf(c: CodeContract): ContractFile {
  if (c.id) return { kind: c.kind, id: c.id } as ContractFile;
  return { kind: c.kind, draft: c.draft } as ContractFile;
}

/**
 * The RFC or case as a tree of elements. `raw` is a draft as written (the run's) or as the form holds it; `paths`, when
 * given, gets each part's place in the draft ("", "options/0", "options/0/changes/1", "harms/0").
 */
export function contractTree(kind: FileKind, id: string | null, raw: Record<string, unknown>, sources: Record<string, unknown> = {}, paths?: Map<CodeTree, string>): CodeTree {
  const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
  // Each part's label names it inside a refusal, in the viewer's language.
  const t = createTranslator({ namespace: "app.contract.editor.part" });
  const part = (tag: string, label: string, o: Record<string, unknown>, path: string, children: CodeTree[] = []): CodeTree => {
    const r = restOf(o, CONTRACT_TAGS[tag]!.props);
    const tree: CodeTree = { tag, label, attrs: attrsOf(CONTRACT_TAGS[tag]!, o), children, source: sources[path] as CodeTree["source"], ...(r ? { rest: r } : {}) };
    paths?.set(tree, path);
    return tree;
  };
  if (kind === "rfc") {
    const { options, ...draft } = raw;
    return part(
      "Rfc",
      t("rfc"),
      { ...draft, ...(id ? { id } : {}) },
      "",
      list(options).map((o, i) => {
        const { changes: all, ...opt } = o;
        // A blank change is the form's (`draftFile` gives an option with none one to fill): it says nothing, so the code
        // writes none, and reads back the same.
        const blank = (c: Record<string, unknown>) => {
          const { key, ...rest } = c;
          return !restOf(rest, CONTRACT_TAGS.Change!.props) && Object.entries(attrsOf(CONTRACT_TAGS.Change!, { ...rest, ...(key !== undefined ? { parameter: key } : {}) })).every(([k, v]) => k === "op" || v === undefined);
        };
        const changes = list(all).filter((c) => !blank(c));
        return part(
          "Option",
          t("option", { n: i + 1 }),
          opt,
          `options/${i}`,
          list(changes).map((c, j) => {
            const { key, ...change } = c;
            return part("Change", t("change", { n: i + 1, m: j + 1 }), { ...change, ...(key !== undefined ? { parameter: key } : {}) }, `options/${i}/changes/${j}`);
          }),
        );
      }),
    );
  }
  const { harms, relief, ...draft } = raw;
  // The harms are written before the remedies.
  return part("Case", t("case"), { ...draft, ...(id ? { id } : {}) }, "", [
    ...list(harms).map((h, i) => part("Harm", t("harm", { id: String(h.id ?? i + 1) }), h, `harms/${i}`)),
    ...list(relief).map((r, i) => part("Relief", t("remedy", { n: i + 1 }), r, `relief/${i}`)),
  ]);
}

/** What an RFC or case in code means (the round trip's invariant: a written file declares the edited one). */
export const contractMeaning = (c: CodeContract) => treeMeaning(contractTree(c.kind, c.id, c.draft as unknown as Record<string, unknown>));

/** A field the form shows read-only, and why: the code computes it, or its part runs more than once (a loop). */
export type LockedField =
  | { kind: "computed"; expr: string; line: number }
  | { kind: "loop"; what: string; tag: string; line: number; times: number };

/** The form's path of one field of a part ("options/0/changes/1/key"; the root's fields have no folder). */
const fieldPath = (part: CodeTree, at: string, prop: string) => `${at ? `${at}/` : ""}${part.tag === "Change" && prop === "parameter" ? "key" : prop}`;

/**
 * The draft's fields the form shows read-only, by the form's path ("title", "options/0/changes/1/key", "harms/0/amount"),
 * with why: the code computes it (an expression, a spread), or its part runs more than once (a loop), where an edit of
 * one would change every one of them. Each names the code, since an edit there writes nothing.
 */
export function lockedFields(text: string, declared: DeclaredContract | null, file: CodeFile = {}): Map<string, LockedField> {
  const out = new Map<string, LockedField>();
  if (!declared) return out;
  const paths = new Map<CodeTree, string>();
  const tree = contractTree(declared.format, typeof declared.document.id === "string" ? declared.document.id : null, (declared.document.draft ?? {}) as Record<string, unknown>, declared.sources, paths);
  const source = text.trim() ? codeSource(file.language ?? "tsx", text, { map: file.map, signatures: SIGNATURES.business, module: "business" }) : null;
  const tagLabel = (tag: string) => (source && !("error" in source) ? source.label(tag) : `<${tag}>`);
  for (const [part, attrs] of computedAttributes(text, tree, { language: file.language, map: file.map ?? declared.map, signatures: SIGNATURES.business, module: "business" })) {
    const at = paths.get(part) ?? "";
    for (const [prop, c] of attrs) out.set(fieldPath(part, at, prop), { kind: "computed", expr: c.expr, line: c.line });
  }
  // A part the code runs more than once (a `.map`, a function called twice): every field of it, blank or not, is its
  // element's, and an edit of one would change all of them.
  const walk = (part: CodeTree) => {
    const at = paths.get(part) ?? "";
    const src = declared.sources[at] as ElementSource | undefined;
    if (src && src.evaluations > 1)
      for (const prop of Object.keys(part.attrs)) out.set(fieldPath(part, at, prop), { kind: "loop", what: part.label ?? part.tag, tag: tagLabel(src.tag), line: src.line, times: src.evaluations });
    for (const child of part.children) walk(child);
  };
  walk(tree);
  return out;
}

/**
 * The file's text with `next` written into it, or why it cannot be. `declared` is what the text declared (its run's
 * `document`), or null when the file is empty; `name` titles a file that was empty.
 */
export function writeBackContract(text: string, declared: DeclaredContract | null, next: CodeContract, name = "Draft", file: CodeFile = {}): WriteBack {
  const before = declared
    ? contractTree(declared.format, typeof declared.document.id === "string" ? declared.document.id : null, (declared.document.draft ?? {}) as Record<string, unknown>, declared.sources)
    : null;
  return writeBackTree(text, before, contractTree(next.kind, next.id, next.draft as unknown as Record<string, unknown>), {
    language: file.language,
    map: file.map ?? declared?.map,
    signatures: SIGNATURES.business,
    module: "business",
    comment: [
      `${name}: ${next.kind === "rfc" ? "an RFC" : "a case"} in code. The contract editor writes each edit to this file; edit it here as well.`,
      "Submitting writes the id the contract gives as the id attribute; the draft stays.",
    ],
  });
}
