/**
 * HOW A PART'S PINOUT AND PADS ARE KNOWN, set from the sheet's inspector (docs/eda-authoring.md § datasheet-checked
 * parts). The value is the part's `pinoutVerified` or `footprintVerified` field; the sheet in code writes it back as
 * that attribute of the part. A value off the grammar is refused here, as the SDK refuses it, so no edit writes a
 * file the checks cannot read. An empty value removes the field.
 *
 * Pure.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { NAMED_FIELDS, fieldsOf } from "../../lib/model/kicad-forms";
import { readParts, setPartField } from "../circuit";
import { parseVerified } from "../part-checks";

export type VerifiedField = "pinoutVerified" | "footprintVerified";

/** What the part states for `field`, or "" when it states none. */
export function verifiedText(graph: OpGraph, ref: string, field: VerifiedField): string {
  const part = readParts(graph).find((p) => p.params.ref === ref);
  return part ? (fieldsOf(part.params.foreign).get(NAMED_FIELDS[field]) ?? "") : "";
}

/** The graph with part `ref`'s `field` set to `text` (trimmed). Throws a sentence when `text` is off the grammar. */
export function setPartVerified(graph: OpGraph, ref: string, field: VerifiedField, text: string): OpGraph {
  const value = text.trim();
  if (value && !parseVerified(value))
    throw new Error(`"${value}" is not a way a ${field === "pinoutVerified" ? "pinout" : "footprint"} is known: say memory, datasheet <url> p. <page>, <YYYY-MM-DD>, or measured <YYYY-MM-DD>.`);
  return setPartField(graph, ref, NAMED_FIELDS[field], value);
}
