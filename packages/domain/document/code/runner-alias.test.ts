import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeSource } from "./runner.js";

const BODY = `(
  <board width="20mm" height="12mm">
    <resistor name="R1" resistance="1k" footprint="0402" pcbX={-3} pcbY={0} />
    <led name="D1" footprint="0603" pcbX={3} pcbY={0} />
    <trace from=".R1 > .pin2" to=".D1 > .anode" />
  </board>
);`;

test("a file that says its default as `export { Doc as default }` runs as the same document", () => {
  const direct = runCodeSource({ path: "led.tsx", source: `export default () => ${BODY}\n`, inputs: {} });
  const alias = runCodeSource({ path: "led.tsx", source: `const Doc = () => ${BODY}\nexport { Doc as default };\n`, inputs: {} });
  assert.ok(Object.keys(direct.graph.nodes).length > 0);
  assert.deepEqual(Object.keys(alias.graph.nodes).sort(), Object.keys(direct.graph.nodes).sort());
});
