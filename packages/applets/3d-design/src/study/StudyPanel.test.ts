// The study mode's material group says the ν a run uses (docs/formats.md § studies: the study mode). A study that
// states its own runs on it; one that states none runs on the grade's row, and the sentence under the field names that
// number and the table it was read from — or what is missing. A wrong branch here shows a person the wrong number.
import assert from "node:assert/strict";
import { test } from "node:test";
import { materialPoissonNote } from "./StudyPanel";

/** The translator's shape, saying the message's key and arguments instead of its words. */
const t = ((key: string, values?: Record<string, unknown>) => `${key} ${JSON.stringify(values ?? {})}`) as unknown as Parameters<typeof materialPoissonNote>[3];
const row = { poissonsRatio: 0.33, table: "cloud://home/user-commandagi/global/materials/engineering.csv" };

test("the ν under the material field is the one a run uses, or what is missing", () => {
  assert.equal(materialPoissonNote(undefined, undefined, null, t), null, "no grade, nothing to say");
  assert.equal(materialPoissonNote("6510-99", undefined, null, t), 'noGradeRow {"grade":"6510-99"}');
  assert.equal(materialPoissonNote("6061-T6", undefined, row, t), 'poissonFromTable {"nu":0.33,"table":"cloud://home/user-commandagi/global/materials/engineering.csv"}');
  assert.equal(materialPoissonNote("PLA", undefined, { table: "cloud://home/user-commandagi/global/materials/engineering.csv" }, t), 'noRowPoisson {"grade":"PLA"}');
  // A stated ν is the study's: the row is named only when it disagrees, and nothing is said when it agrees.
  assert.equal(materialPoissonNote("6061-T6", 0.33, row, t), null);
  assert.equal(materialPoissonNote("6061-T6", 0.35, row, t), 'poissonTableDiffers {"nu":0.33,"table":"cloud://home/user-commandagi/global/materials/engineering.csv"}');
  assert.equal(materialPoissonNote("PLA", 0.35, { table: "cloud://home/user-commandagi/global/materials/engineering.csv" }, t), null, "a row with no ν cannot disagree");
});
