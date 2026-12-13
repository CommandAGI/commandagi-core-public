// THE TABLES A PAGE READS ALONG A DOCUMENT'S SEARCH PATH (docs/namespace.md § search path): the document's folder, each
// folder above it up to the drive's root, then the user level — nearest first, as the command line's `materialTablesFrom`
// reads them on this computer. The study mode's grade list is this list (plus the shipped table), so a shop's grade in a
// folder above the study is found by the page as it is by `commandagi study`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { materialRows, materialTablesAlong, type ListFolder } from "./search-path";

/** A folder's files, by a path from the document's folder; null past the drive's root (as the host answers). */
const folder =
  (files: Record<string, string[]>): ListFolder =>
  async (rel) =>
    files[rel] ?? null;

/** The host's listings of the levels, and the files they serve. */
const served = (urls: Record<string, string>, listing: Record<string, { path: string; url?: string }[] | "fail">) =>
  (async (url: string) => {
    if (url.startsWith("/fs/list/")) {
      const level = listing[url.slice("/fs/list/".length).replace(/\.json$/, "")];
      return level && level !== "fail" ? ({ ok: true, json: async () => level } as unknown as Response) : ({ ok: false, json: async () => [] } as unknown as Response);
    }
    return url in urls ? ({ ok: true, text: async () => urls[url]!, arrayBuffer: async () => new TextEncoder().encode(urls[url]!).buffer } as unknown as Response) : ({ ok: false } as unknown as Response);
  }) as unknown as typeof fetch;

const TABLE = (id: string) => `id,name,density_g_cm3,source\n${id},${id} plate,2.71,mill certificate 4711\n`;

test("the document's folder, every folder above it, then the user level: nearest first, only CSVs, by name", async () => {
  const tables = await materialTablesAlong(
    {
      listFolder: folder({
        materials: ["shop.csv", "notes.txt", "engineering.csv"],
        "../materials": ["workshop.csv"],
        "../../materials": [],
        "../../../materials": ["house.csv"],
        "../../../../materials": [], // the drive's root still lists: the climb stops at a path that leaves it
      }),
      readSibling: async (rel) => new TextEncoder().encode(TABLE(rel.replace(/.*\//, "").replace(/\.csv$/, ""))).buffer,
    },
    served(
      { "https://files/user.csv": TABLE("user-grade") },
      { user: [{ path: "materials/user.csv", url: "https://files/user.csv" }, { path: "materials/notes.md", url: "https://files/notes.md" }] },
    ),
  );
  assert.deepEqual(
    tables.map((t) => t.address),
    ["materials/engineering.csv", "materials/shop.csv", "../materials/workshop.csv", "../../../materials/house.csv", "~/.commandagi/materials/user.csv"],
  );
});

test("a folder above that is not there ends the climb, and a file that cannot be read is skipped rather than stopping the rest", async () => {
  const tables = await materialTablesAlong(
    {
      listFolder: folder({ materials: ["gone.csv", "here.csv"], "../materials": [] }),
      readSibling: async (rel) => (rel.endsWith("gone.csv") ? null : new TextEncoder().encode(TABLE("here")).buffer),
    },
    served({}, {}),
  );
  assert.deepEqual(tables.map((t) => t.address), ["materials/here.csv"], "a parent that leaves the drive is null: nothing above it is asked");
});

test("the user level's listing that fails is not an error: the folders' tables are still the answer", async () => {
  const tables = await materialTablesAlong(
    { listFolder: folder({ materials: ["shop.csv"] }), readSibling: async () => new TextEncoder().encode(TABLE("shop")).buffer },
    served({}, { user: "fail" }),
  );
  assert.deepEqual(tables.map((t) => t.address), ["materials/shop.csv"]);
});

test("a table that is not a table is left out by name, and a good row says which table it was read from", () => {
  const rows = materialRows([
    { address: "materials/shop.csv", text: TABLE("shop-grade") },
    { address: "../materials/broken.csv", text: "id,colour\nX,red\n" },
  ]);
  assert.deepEqual(rows.rows.map((r) => [r.id, r.table]), [["shop-grade", "materials/shop.csv"]]);
  assert.deepEqual(rows.problems, ["../materials/broken.csv: no density_g_cm3 column"]);
});
