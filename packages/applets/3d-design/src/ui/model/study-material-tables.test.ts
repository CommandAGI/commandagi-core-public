// The study mode's materials tables: the ones along the study's search path (its folder, each folder above it, the
// user level's) and then the ones that ship, as the editor's other panels and the command line read them
// (docs/next.md § CAD kernel research: the study mode read only its own folder).
import assert from "node:assert/strict";
import test from "node:test";
import { studyMaterial, studyProblems } from "@commandagi/world/studies.js";
import { gradeRow, materialRows, studyMaterialTables } from "./search-path";

const csv = (id: string, nu: number) => `id,density_g_cm3,youngs_modulus_gpa,poissons_ratio,source\n${id},2.7,70,${nu},a coupon\n`;

/** The host's two calls the page has, over a tree; a path above the drive's root is `null`, as the host answers. */
function host(files: Record<string, string>, folders: Record<string, string[] | null>) {
  return {
    listFolder: async (path: string) => folders[path] ?? null,
    readSibling: async (path: string) => (files[path] === undefined ? null : new TextEncoder().encode(files[path]).buffer),
  };
}

/** The host's served listings and files: `/fs/list/<level>.json`, then each entry's URL. */
function served(listings: Record<string, { path: string; url?: string }[]>, files: Record<string, string>) {
  return (async (url: string) => ({
    ok: listings[url] !== undefined || files[url] !== undefined,
    json: async () => listings[url] ?? [],
    text: async () => files[url] ?? "",
    arrayBuffer: async () => new TextEncoder().encode(files[url] ?? "").buffer,
  })) as unknown as typeof fetch;
}

test("a study reads the tables along its search path, then the shipped ones, nearest first", async () => {
  const h = host(
    { "materials/lot.csv": csv("6061-T6", 0.34), "../materials/parent.csv": csv("304", 0.28) },
    { materials: ["lot.csv"], "../materials": ["parent.csv"], "../../materials": [] },
  );
  const fetchImpl = served(
    {
      "/fs/list/user.json": [{ path: "materials/shop.csv", url: "/user/materials/shop.csv" }],
      "/fs/list/global.json": [{ path: "materials/engineering.csv", url: "/global/materials/engineering.csv" }],
    },
    { "/user/materials/shop.csv": csv("PETG", 0.39), "/global/materials/engineering.csv": csv("6061-T6", 0.33) },
  );
  const tables = await studyMaterialTables(h, fetchImpl);
  assert.deepEqual(tables.map((t) => t.address), [
    "materials/lot.csv",
    "../materials/parent.csv",
    "~/.commandagi/materials/shop.csv",
    "cloud://home/user-commandagi/global/materials/engineering.csv",
  ]);
  // The nearest table answers for a grade both it and a further one name.
  const rows = materialRows(tables).rows;
  assert.deepEqual(materialRows(tables).problems, []);
  assert.equal(rows.find((r) => r.id === "6061-T6")?.table, "materials/lot.csv");
  assert.equal(rows.find((r) => r.id === "304")?.table, "../materials/parent.csv");
});

test("a page with no folder listing still judges by the user level and what ships", async () => {
  const fetchImpl = served(
    { "/fs/list/user.json": [{ path: "materials/shop.csv", url: "/user/materials/shop.csv" }] },
    { "/user/materials/shop.csv": csv("304", 0.28) },
  );
  const tables = await studyMaterialTables({ listFolder: undefined, readSibling: async () => null }, fetchImpl);
  assert.deepEqual(tables.map((t) => t.address), ["~/.commandagi/materials/shop.csv"]);
});

// The ν the study panel shows is the one a run uses: the row the grade names, from the nearest table that has it, read
// by the same rule as the runner (`@commandagi/world/studies.js` `studyMaterial`) — never the study's own folder only.
test("the row a grade names is the nearest table's, and it is the row a run reads", async () => {
  const tables = [
    { address: "materials/lot.csv", text: "id,density_g_cm3,youngs_modulus_gpa,poissons_ratio,source\nPETG,1.27,1.5,,coupon test 7\n" },
    { address: "cloud://home/user-commandagi/global/materials/engineering.csv", text: `id,density_g_cm3,youngs_modulus_gpa,poissons_ratio,source\nPETG,1.27,1.5,0.39,Prusament sheet\n${"6061-T6,2.7,70,0.33,Aalco\n"}` },
  ];
  const rows = materialRows(tables).rows;
  assert.equal(gradeRow(rows, "PETG")?.table, "materials/lot.csv", "the nearest table answers, even with no ν in its row");
  assert.equal(gradeRow(rows, "PETG")?.poissonsRatio, undefined);
  assert.equal(gradeRow(rows, "6061-T6")?.poissonsRatio, 0.33);
  assert.equal(gradeRow(rows, "Unobtainium"), null);
  assert.equal(gradeRow(rows, undefined), null);
  // The runner agrees: a study of PETG that states no ν must state one, and one of 6061-T6 takes the table's 0.33.
  assert.match(
    studyProblems({ kind: "structural", part: "P.3d.tsx", units: "mm-N-MPa-t", material: { grade: "PETG" } }, tables).find((c) => c.id === "material")?.detail ?? "",
    /PETG has no Poisson's ratio/,
  );
  assert.equal(studyMaterial({ grade: "6061-T6" }, tables).nu, gradeRow(rows, "6061-T6")?.poissonsRatio);
});
