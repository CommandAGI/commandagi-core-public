import { describe, expect, it } from "vitest";
import {
  defaultCaseName,
  readCaseRows,
  reconcileCaseRows,
  renameCaseRow,
  writeCaseRows,
} from "./caseTable";

// A case table and the wires it describes are two statements of one fact, and a domain that checks
// them against each other errors the instant they drift. So the property under test is not "the widget
// renders" — it is that no sequence of wire drags can leave the two disagreeing, in EITHER direction.

describe("reconcileCaseRows — the wires own the rows", () => {
  it("adds a row for a newly wired branch, named after it", () => {
    const { rows, changed } = reconcileCaseRows([], ["rigid_1"], (id) =>
      id === "rigid_1" ? "Rigid Body" : undefined,
    );
    expect(changed).toBe(true);
    expect(rows).toEqual([{ name: "rigid-body", node: "rigid_1" }]);
  });

  it("drops the row of a branch whose wire went away", () => {
    const { rows, changed } = reconcileCaseRows(
      [
        { name: "rigid", node: "a" },
        { name: "soft", node: "b" },
      ],
      ["a"],
    );
    expect(changed).toBe(true);
    expect(rows).toEqual([{ name: "rigid", node: "a" }]);
  });

  it("keeps the names a person authored while following the wire ORDER", () => {
    const { rows } = reconcileCaseRows(
      [
        { name: "rigid", node: "a" },
        { name: "soft", node: "b" },
      ],
      ["b", "a"],
    );
    expect(rows).toEqual([
      { name: "soft", node: "b" },
      { name: "rigid", node: "a" },
    ]);
  });

  it("reports no change when the table already agrees, so nothing writes to the store", () => {
    const rows = [{ name: "rigid", node: "a" }];
    expect(reconcileCaseRows(rows, ["a"]).changed).toBe(false);
  });

  it("treats a port wired twice to one node as ONE alternative", () => {
    const { rows } = reconcileCaseRows([], ["a", "a"]);
    expect(rows).toHaveLength(1);
  });

  it("never produces two branches under one name — the second could never be observed to be taken", () => {
    const { rows } = reconcileCaseRows([], ["a", "b"], () => "Same Name");
    expect(rows.map((r) => r.name)).toEqual(["same-name", "same-name-2"]);
  });

  it("falls back to the node id when a branch has no usable title", () => {
    expect(defaultCaseName("solver_7", "···", new Set())).toBe("solver_7");
  });
});

describe("reading and writing the domain's own row shape", () => {
  it("ignores rows that name no node — a case with no branch is not a case", () => {
    expect(readCaseRows([{ name: "a" }, { name: "b", node: "n2" }, 4, null])).toEqual([
      { name: "b", node: "n2" },
    ]);
  });

  it("round-trips extra per-row keys the domain owns and this editor does not", () => {
    const previous = [{ name: "rigid", node: "a", note: "kept" }];
    const rows = readCaseRows(previous);
    expect(writeCaseRows(rows, previous)).toEqual([{ name: "rigid", node: "a", note: "kept" }]);
  });

  it("writes a renamed row without touching its branch", () => {
    const rows = renameCaseRow([{ name: "rigid", node: "a" }], "a", " Soft Body ");
    expect(rows).toEqual([{ name: "Soft Body", node: "a" }]);
  });

  it("refuses to let a rename collide with another case's name", () => {
    const rows = renameCaseRow(
      [
        { name: "rigid", node: "a" },
        { name: "soft", node: "b" },
      ],
      "b",
      "rigid",
    );
    expect(rows[1]!.name).not.toBe("rigid");
  });
});
