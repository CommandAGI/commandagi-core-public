import { describe, expect, it } from "vitest";
import { STAGE_REGISTRY } from "@commandagi/document/stage";
import { create3DFeatureRegistry } from "@commandagi/app-3d-design/ui/model/opgraph-projection";
import { drawRegistry } from "@commandagi/app-draw/graph";
import { GEN_MODELS } from "@commandagi/primitives";
import { registryCatalog } from "./adapters/opgraph";
import {
  buildAddMenuTree,
  collectLeaves,
  groupAt,
  leafLabel,
  menuSegments,
  nodesAt,
  prettify,
  searchAddMenu,
  treeDepth,
  type AddMenuNode,
} from "./addMenuTree";
import type { NGNodeTypeDef } from "./types";

// ─────────────────────────────────────────────────────────────────────────────
// The grouping is a LOSSY-LOOKING transform over a catalog, and the failure mode of every lossy-looking
// transform is that something quietly stops being reachable. So the load-bearing test here is not "does
// it build a tree" — it is `nothingIsDropped`, run against REAL registries (the small one and the large
// one), which fails the moment grouping, collapsing or the root flatten swallows a type. Each block below
// carries a must-fail control: an assertion that would pass if the hierarchy had silently become the flat
// list it replaced, or a three-level tree over a registry that has not earned one.
// ─────────────────────────────────────────────────────────────────────────────

const stage = registryCatalog(STAGE_REGISTRY);
const draw = registryCatalog(drawRegistry);
/** The catalog the 3D editor actually publishes: features + the 28 generative models + the stage ops. */
const large = registryCatalog(create3DFeatureRegistry(GEN_MODELS));
const genCount = GEN_MODELS.length;

/** Every type in the catalog must be findable in the tree — the whole point of the control. */
function nothingIsDropped(catalog: readonly NGNodeTypeDef[], tree: AddMenuNode[]): void {
  const leaves = collectLeaves(tree);
  expect(new Set(leaves.map((l) => l.type))).toEqual(new Set(catalog.map((t) => t.type)));
  expect(leaves).toHaveLength(catalog.length);
  // …and reachable by NAVIGATION, not merely present in the structure: walk each leaf's own path and
  // require the leaf to be among the entries shown there.
  for (const leaf of leaves) {
    const shown = nodesAt(tree, leaf.path);
    expect(shown.some((n) => n.kind === "leaf" && n.type === leaf.type)).toBe(true);
  }
}

describe("the path a type lives at is derived from what the type already declares", () => {
  it("reads the category as a level and the type key's namespace as further levels", () => {
    expect(menuSegments({ type: "rect", title: "Rect", category: "source" })).toEqual(["Source"]);
    expect(menuSegments({ type: "fx.gain", title: "Fx Gain", category: "effect" })).toEqual([
      "Effect",
      "Fx",
    ]);
    expect(
      menuSegments({ type: "gen:text-to-image.flux", title: "x", category: "Generate" }),
    ).toEqual(["Generate", "Gen", "Text To Image"]);
    // A "/" in the declared category is a declared level — the upgrade path that needs no OpDef change.
    expect(menuSegments({ type: "combine", title: "Combine", category: "Solid/Boolean" })).toEqual([
      "Solid",
      "Boolean",
    ]);
  });

  it("labels a row with the type key's LAST segment only when the title was derived from the key", () => {
    // A derived title repeats the whole path; the path is already on screen above the row. `prettify`
    // is what `registryCatalog` titles an entry with, so this is the production shape of a derived one.
    const derived = (type: string, category: string) =>
      leafLabel({ type, title: prettify(type), category });
    expect(derived("gen:text-to-image.flux", "Generate")).toBe("Flux");
    expect(derived("fx.gain", "effect")).toBe("Gain");
    // A title the DOMAIN authored is information the key does not carry, so it survives untouched.
    expect(leafLabel({ type: "stt", title: "Speech → Text", category: "transducer" })).toBe(
      "Speech → Text",
    );
  });

  it("gives a type with NO category the empty path — which is the root, not an invented bucket", () => {
    const tree = buildAddMenuTree([
      { type: "alpha", title: "Alpha", category: "source" },
      { type: "beta", title: "Beta", category: "source" },
      { type: "loose", title: "Loose" },
    ]);
    expect(menuSegments({ type: "loose", title: "Loose" })).toEqual([]);
    const loose = collectLeaves(tree).find((l) => l.type === "loose")!;
    expect(loose.path).toEqual([]);
    expect(tree.some((n) => n.kind === "leaf" && n.type === "loose")).toBe(true);
    // Must-fail control: an "Other"/"Uncategorised" group would trip this.
    expect(tree.filter((n) => n.kind === "group").map((n) => n.title)).toEqual(["Source"]);
  });
});

describe("a small registry does not get a tree it has not earned", () => {
  const tree = buildAddMenuTree(stage);

  it("groups the 3D stage registry exactly one level deep", () => {
    expect(stage.length).toBeGreaterThan(10);
    expect(stage.length).toBeLessThan(25);
    expect(treeDepth(tree)).toBe(1);
    // Must-fail control: the derivation CAN produce depth 3 (category ++ namespace), so this is the
    // assertion that would break if the collapse rules were dropped or weakened.
    expect(treeDepth(tree)).toBeLessThan(2);
    // …and it is still a tree, not the flat list it replaced.
    expect(tree.filter((n) => n.kind === "group").length).toBeGreaterThan(1);
  });

  it("drops nothing while doing it", () => nothingIsDropped(stage, tree));

  it("turns a category holding ONE type into a plain row rather than a branch of one", () => {
    // `output` is the stage registry's single-member category.
    const single = stage.filter((t) => t.category === "output");
    expect(single).toHaveLength(1);
    expect(tree.some((n) => n.kind === "leaf" && n.type === single[0]!.type)).toBe(true);
    expect(groupAt(tree, ["Output"])).toBeNull();
  });

  it("does not group at all when the whole catalog is one category — one branch is not a tree", () => {
    const agent: NGNodeTypeDef[] = [
      { type: "stt", title: "Speech → Text", category: "transducer" },
      { type: "tts", title: "Text → Speech", category: "transducer" },
      { type: "vision", title: "Vision → Semantic", category: "transducer" },
    ];
    const flat = buildAddMenuTree(agent);
    expect(treeDepth(flat)).toBe(0);
    expect(flat.map((n) => n.kind)).toEqual(["leaf", "leaf", "leaf"]);
    nothingIsDropped(agent, flat);
  });
});

describe("a large registry stays navigable and complete", () => {
  const tree = buildAddMenuTree(large);

  it("keeps every one of ~90 types reachable", () => {
    expect(large.length).toBeGreaterThan(60);
    nothingIsDropped(large, tree);
  });

  it("splits the 28 flat generative models into their own sub-branches under one root row", () => {
    const generate = groupAt(tree, ["Generate"]);
    expect(generate).not.toBeNull();
    expect(generate!.count).toBe(genCount);
    // The `gen:` prefix every one of them shares is a level you always pass straight through, so it is
    // merged away and the DECLARED name survives.
    expect(groupAt(tree, ["Generate", "Gen"])).toBeNull();
    expect(generate!.children.some((n) => n.kind === "group" && n.title === "Text To Image")).toBe(
      true,
    );
    // Must-fail control: if the namespace level were ignored, Generate would be one 28-row list again.
    expect(generate!.children.length).toBeLessThan(genCount);
  });

  it("never shows two rows with the same words — collapsing must not eat what told them apart", () => {
    // The defect this pins down actually shipped in the first draft: `gen:texture-mesh.meshy` and
    // `gen:remesh.meshy` each sat alone in a branch, the branch was inlined, and the palette showed two
    // rows both reading "Meshy" (and two more both reading "Trellis"). A row you cannot tell from its
    // neighbour is worse than the flat list, because the flat list at least printed the whole key.
    const seen = (nodes: readonly AddMenuNode[], where: string) => {
      const labels = nodes.map((n) => (n.kind === "leaf" ? n.label : n.title));
      expect(new Set(labels).size, `duplicate rows under ${where}: ${labels.join(", ")}`).toBe(
        labels.length,
      );
      for (const n of nodes) if (n.kind === "group") seen(n.children, n.path.join(" › "));
    };
    seen(tree, "the root");
    // Must-fail control on the fix itself: the lifted rows keep the branch name they came out of.
    const labels = collectLeaves(tree).map((l) => l.label);
    expect(labels).toContain("Remesh Meshy");
    expect(labels).toContain("Texture Mesh Meshy");
    // …and a branch name the leaf ALREADY carries is not said twice.
    expect(labels).toContain("Datum Plane");
    expect(labels).not.toContain("Datum Datum Plane");
  });

  it("keeps the root short and the tree shallow", () => {
    expect(tree.length).toBeLessThan(25);
    expect(treeDepth(tree)).toBeLessThanOrEqual(2);
  });

  it("preserves the registry's own order rather than sorting it alphabetically", () => {
    const drawTree = buildAddMenuTree(draw);
    const groups = drawTree.filter((n) => n.kind === "group").map((n) => n.title);
    // "Graph" first: every registry starts with the built-in `input` and `code` ops.
    expect(groups).toEqual(["Graph", "Source", "Vector", "Composite", "Raster"]);
    // Must-fail control: alphabetical would be Composite, Graph, Raster, Source, Vector.
    expect(groups).not.toEqual([...groups].sort());
  });
});

describe("search crosses every branch, and says where each hit lives", () => {
  const tree = buildAddMenuTree(large);

  it("finds a node buried two levels down without navigating to it", () => {
    const hits = searchAddMenu(tree, "flux");
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) expect(hit.type).toContain("flux");
    // Every hit knows its path, which is what the result row prints so the reader learns the branch.
    const deep = hits.find((h) => h.path.length === 2);
    expect(deep).toBeDefined();
    expect(deep!.path[0]).toBe("Generate");
  });

  it("searches the WHOLE tree, not the branch a reader happens to be standing in", () => {
    // Two hits from two different top-level branches, in one query.
    const hits = searchAddMenu(tree, "e");
    const branches = new Set(hits.map((h) => h.path[0] ?? ""));
    expect(branches.size).toBeGreaterThan(2);
    // Must-fail control: a search scoped to the open branch could only ever return one branch's paths.
    expect(branches.size).toBeGreaterThan(nodesAt(tree, ["Generate"]).length === 0 ? 99 : 1);
  });

  it("narrows with every token and ranks an exact label first", () => {
    const wide = searchAddMenu(tree, "image");
    const narrow = searchAddMenu(tree, "image splat");
    expect(narrow.length).toBeGreaterThan(0);
    expect(narrow.length).toBeLessThan(wide.length);
    // "shell" is both a node type of its own and a substring of others; the exact label leads.
    const exact = searchAddMenu(tree, "shell");
    expect(exact.length).toBeGreaterThan(0);
    expect(exact[0]!.label.toLowerCase()).toBe("shell");
  });

  it("returns nothing for a blank query, so browsing is what an empty box means", () => {
    expect(searchAddMenu(tree, "")).toEqual([]);
    expect(searchAddMenu(tree, "   ")).toEqual([]);
  });

  it("can reach every type by name — search is the keyboard-first path and must be total", () => {
    for (const leaf of collectLeaves(tree)) {
      const hits = searchAddMenu(tree, leaf.label);
      expect(hits.some((h) => h.type === leaf.type)).toBe(true);
    }
  });
});

describe("navigation", () => {
  const tree = buildAddMenuTree(draw);

  it("shows a group's own children at its path, and the root at the empty path", () => {
    expect(nodesAt(tree, [])).toEqual(tree);
    const source = groupAt(tree, ["Source"])!;
    expect(nodesAt(tree, ["Source"])).toEqual(source.children);
    expect(source.count).toBe(source.children.length);
  });

  it("yields nothing for a path that no longer exists (the menu returns to the root)", () => {
    expect(nodesAt(tree, ["Nowhere"])).toEqual([]);
    expect(groupAt(tree, ["Source", "Nowhere"])).toBeNull();
  });
});
