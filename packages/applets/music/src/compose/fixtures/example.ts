// The compose tests' three pieces are shipped example songs (`working/home+user-commandagi+examples/media/code/<Name>.mus.tsx`): a test reads one
// as its score through the same way a song's code is read anywhere (`runCodeSource`, then `scoreOf`), so the tests
// hold the examples, and one piece is written once. For tests only: it reads a file.
import { readFileSync } from "node:fs";
import { runCodeSource } from "@commandagi/document/code/runner";
import type { OpGraph } from "@commandagi/document/graph";
import { scoreOf } from "../../song-score";
import type { Score } from "../score";

export function exampleScore(name: string): Score {
  const path = `${name}.mus.tsx`;
  const source = readFileSync(new URL(`../../../../../../working/home+user-commandagi+examples/media/code/${path}`, import.meta.url), "utf8");
  const score = scoreOf(runCodeSource({ path, source, inputs: {} }).graph as OpGraph);
  if (!score) throw new Error(`${path} declares no structure`);
  return score;
}
