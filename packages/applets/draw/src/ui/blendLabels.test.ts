// Every blend mode the layer dropdown offers has its label in every catalog.
//
// Found in a headless browser, not by a check: `exclusion` was in `BLEND_MODES` and in the key map, but
// no catalog had `layersPanel.blends.exclusion`, so the dropdown rendered the raw key path and appkit-ui
// warned on every Draw load. `check-catalog-freshness` sees the render site's `blends.${key}` as a
// wildcard, which is green over a referenced leaf that does not exist. The catalog is read HERE, from the
// committed JSON, because the claim is about the file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { BLEND_MODES } from "@commandagi/2d-core/color";
import { BLENDS } from "./blendLabels.js";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("the dropdown offers every W3C blend mode", () => {
  assert.equal(BLENDS.length, BLEND_MODES.length);
  assert.ok(BLENDS.length >= 16);
});

test("every blend label exists in every locale's catalog", () => {
  for (const locale of ["en", "es", "zh-Hans", "en-XA"]) {
    const catalog = JSON.parse(
      readFileSync(join(PKG, "messages", locale, "editors.draw.json"), "utf8"),
    ) as { layersPanel?: { blends?: Record<string, string> } };
    const blends = catalog.layersPanel?.blends ?? {};
    const missing = BLENDS.filter((b) => typeof blends[b.key] !== "string" || !blends[b.key]).map(
      (b) => b.key,
    );
    assert.deepEqual(missing, [], `${locale} lacks layersPanel.blends.{${missing.join(",")}}`);
  }
});
