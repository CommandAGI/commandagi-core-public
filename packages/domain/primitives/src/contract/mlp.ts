/**
 * Pinned MLP heads over embeddings: tier 1 of the engine.
 *
 * A head is part of the contract (its bytes are hashed into the engine), so its inference must be reproducible by
 * anyone, bit for bit, on any machine. It is therefore integer-only: the embedding is quantized to int8 with a fixed
 * scale, each layer accumulates int8 × int8 into exact integers, shifts right by a pinned amount, and the output's
 * confidence comes from a pinned calibration table over the logit margin (no exp, no softmax, no floating point after
 * quantization). Quantization itself uses only IEEE-exact operations (multiply, round, clamp).
 *
 * What is reproducible is the head given the embedding. The embedding comes from the engine's open-weight embedding
 * seat; a determination records the quantized vector's hash so a replay can check it used the same input.
 */
import { z } from "zod";
import { lazySchema } from "../lazy-schema.js";
import { contractHash, sha256Hex } from "./hash";

export const MlpLayer = lazySchema(() => z.object({
  in: z.number().int().positive(),
  out: z.number().int().positive(),
  /** int8 weights, row-major `out × in`, base64. */
  weights: z.string(),
  /** Accumulator-unit biases, one per output. */
  bias: z.array(z.number().int()),
  /** Right shift (floor division by 2^shift) applied to the accumulator. */
  shift: z.number().int().min(0).max(30),
  /** ReLU after the shift (hidden layers). The last layer must not have it. */
  relu: z.boolean(),
}));
export type MlpLayer = z.infer<typeof MlpLayer>;

export const MlpHead = lazySchema(() => z.object({
  id: z.string().min(1).regex(/^[a-z0-9][a-z0-9_.-]*$/),
  /** The question kind the head answers (matches {@link Question.kind}). */
  task: z.string().min(1),
  labels: z.array(z.string().min(1)).min(2),
  /** The embedding seat id the head was trained on; a different embedding makes the head meaningless. */
  embeddingSeat: z.string().min(1),
  embeddingDim: z.number().int().positive(),
  /** Quantization: q = clamp(round(x · inputScale), -127, 127). */
  inputScale: z.number().positive(),
  layers: z.array(MlpLayer).min(1),
  /** Ascending margin thresholds → confidence per mille; the highest threshold ≤ the margin applies (else 0). */
  calibration: z.array(z.tuple([z.number().int().nonnegative(), z.number().int().min(0).max(1000)])).min(1),
  /** Evaluation that justified adopting the head (held-out accuracy etc.), as published with the engine RFC. */
  evaluation: z.string().min(1),
  /** The head's measured error and climb rates (per mille), for routing (`routing.ts`); its latency and cost are the embedding seat's. */
  economics: z.object({ errorPermille: z.number().int().min(0).max(1000), climbPermille: z.number().int().min(0).max(1000) }).optional(),
  /** contractHash("mlp", head without this field). */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}));
export type MlpHead = z.infer<typeof MlpHead>;

export async function mlpHeadHash(head: Omit<MlpHead, "sha256">): Promise<string> {
  const { sha256: _ignored, ...rest } = head as MlpHead;
  return contractHash("mlp", rest);
}

/** Compute and attach the pin. */
export async function sealMlpHead(head: Omit<MlpHead, "sha256">): Promise<MlpHead> {
  return MlpHead.parse({ ...head, sha256: await mlpHeadHash(head) });
}

/** Head structure problems (shapes, pin). Empty = usable. */
export async function mlpHeadViolations(head: MlpHead): Promise<string[]> {
  const v: string[] = [];
  let width = head.embeddingDim;
  head.layers.forEach((l, i) => {
    if (l.in !== width) v.push(`layer ${i}: in ${l.in} ≠ ${width}`);
    if (l.bias.length !== l.out) v.push(`layer ${i}: ${l.bias.length} biases for ${l.out} outputs`);
    if (decodeInt8(l.weights).length !== l.in * l.out) v.push(`layer ${i}: weight count ≠ ${l.in}×${l.out}`);
    if (i === head.layers.length - 1 && l.relu) v.push(`layer ${i}: the output layer must not apply ReLU`);
    width = l.out;
  });
  if (width !== head.labels.length) v.push(`output width ${width} ≠ ${head.labels.length} labels`);
  for (let i = 1; i < head.calibration.length; i++)
    if (head.calibration[i]![0] <= head.calibration[i - 1]![0]) v.push("calibration thresholds must ascend");
  if ((await mlpHeadHash(head)) !== head.sha256) v.push("sha256 does not match the head");
  return v;
}

export function decodeInt8(b64: string): Int8Array {
  const bin = atob(b64);
  const out = new Int8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = (bin.charCodeAt(i) << 24) >> 24;
  return out;
}

export function encodeInt8(values: ArrayLike<number>): string {
  let s = "";
  for (let i = 0; i < values.length; i++) s += String.fromCharCode(values[i]! & 0xff);
  return btoa(s);
}

export function quantizeEmbedding(embedding: readonly number[], inputScale: number): Int8Array {
  const q = new Int8Array(embedding.length);
  for (let i = 0; i < embedding.length; i++) {
    const x = Math.round(embedding[i]! * inputScale);
    q[i] = x > 127 ? 127 : x < -127 ? -127 : x;
  }
  return q;
}

export interface MlpOutput {
  label: string;
  /** Per mille, from the calibration table. */
  confidence: number;
  logits: number[];
  margin: number;
  /** sha256 of the quantized input, so a replay can prove it used the same embedding. */
  inputHash: string;
}

/** Integer-only forward pass. Deterministic on every platform. */
export async function runMlpHead(head: MlpHead, embedding: readonly number[]): Promise<MlpOutput> {
  if (embedding.length !== head.embeddingDim) throw new Error(`embedding has ${embedding.length} dims, head needs ${head.embeddingDim}`);
  const q = quantizeEmbedding(embedding, head.inputScale);
  let x: number[] = Array.from(q);
  for (const layer of head.layers) {
    const w = decodeInt8(layer.weights);
    const div = 2 ** layer.shift;
    const y = new Array<number>(layer.out);
    for (let o = 0; o < layer.out; o++) {
      let acc = layer.bias[o]!;
      const row = o * layer.in;
      for (let i = 0; i < layer.in; i++) acc += w[row + i]! * x[i]!;
      let v = Math.floor(acc / div);
      if (layer.relu) v = v < 0 ? 0 : v > 127 ? 127 : v;
      y[o] = v;
    }
    x = y;
  }
  let top = 0;
  for (let i = 1; i < x.length; i++) if (x[i]! > x[top]!) top = i;
  let second = -Infinity;
  for (let i = 0; i < x.length; i++) if (i !== top && x[i]! > second) second = x[i]!;
  const margin = x[top]! - second;
  let confidence = 0;
  for (const [threshold, permille] of head.calibration) if (margin >= threshold) confidence = permille;
  return { label: head.labels[top]!, confidence, logits: x, margin, inputHash: await sha256Hex(new Uint8Array(q.buffer)) };
}
