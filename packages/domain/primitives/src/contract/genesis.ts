/**
 * The genesis engine and law: what a new coordination contract starts with, until the people change it by RFC.
 *
 * Open-weight seats are pinned by `scripts/contract/pin-weights.mjs` (sha256 over the Hugging Face manifest at one
 * commit). Hosted seats are pinned by the exact model id the provider serves. A hosting provider may serve a
 * quantization of pinned open weights (Workers AI's fp8 Llama); the pin fixes the weights, not the provider's
 * serving stack — that residual is recorded in docs/coordination-contract.md.
 */
import { Engine } from "./engine";
import { genesisLaw, type Law } from "./law";

const CLOUDFLARE = "cloudflare";
/**
 * The economics' source until an evaluation report replaces them (`scripts/contract/evaluate.mjs`): cost from each
 * provider's list price for a ~1,500-token package, latency from the canary, error and climb rates as judgment.
 */
const PRIOR = "prior";
/**
 * The deciding seats' error, climb and latency figures were measured by `scripts/contract/evaluate.mjs` on
 * 2026-10-03 (dev credentials, 44 synthetic labeled questions, latency from a workstation): the report is
 * `scripts/contract/evaluation/reports/2026-10-03-dev.json`, sha256 below. Error is the Wilson 95% upper bound of each
 * seat's decisive answers, however few (Clef-flash's 8 give a wide bound). Cost stays the list price.
 */
const EVALUATED = "evaluation:4adbafc7b50a418724f70e3c8416bee74c03c92452b13c99ffbb0022a4b543a1";

export const GENESIS_ENGINE: Engine = Engine.parse({
  name: "genesis",
  embedding: {
    seat: {
      id: "bge-base-en-v1.5",
      protocol: "workers-ai",
      model: "@cf/baai/bge-base-en-v1.5",
      pin: { kind: "weights", sha256: "0dbc3b2eeffc8e35cd6b8728160ea3cfd487b89e7cd7bb68f2b56733ceab30df", source: "hf:BAAI/bge-base-en-v1.5@a5beb1e3e68b9ab74eb54cfd186867f64f240e1a" },
      operator: CLOUDFLARE,
      lineage: "bge",
      modalities: ["text"],
      costCents: 0,
      economics: { errorPermille: 0, climbPermille: 0, meanLatencyMs: 300, p99LatencyMs: 1000, costMicroUsd: 100, source: PRIOR },
    },
    // No heads yet: a head is adopted by engine RFC together with its held-out evaluation.
    heads: [],
  },
  classifiers: {
    quorum: 2,
    // ρ: the share of errors the groups are assumed to share (a prior; no credit would be 1000).
    correlationPermille: 600,
    seats: [
      {
        id: "jev-1.13.0",
        protocol: "typesafe",
        model: "jev-1.13.0",
        baseUrl: "https://api.typesafe.ai/v1",
        pin: { kind: "version", id: "jev-1.13.0" },
        operator: "typesafe",
        lineage: "jev",
        modalities: ["text"],
        costCents: 1,
        economics: { errorPermille: 95, climbPermille: 159, meanLatencyMs: 113, p99LatencyMs: 191, costMicroUsd: 70, source: EVALUATED },
      },
      // Cloudflare's Clef and Clef-flash (2026-10-01): Jev-compatible decision models with open weights (Qwen3.8-27B and
      // Qwen3.5-9B bases). With Llama 3.1 8B they are one group (one operator); routing draws which of them sits from
      // the question's stakes, wait and deadline (`routing.ts`).
      {
        id: "clef",
        protocol: "workers-ai-systemone",
        model: "@cf/cloudflare/clef",
        pin: { kind: "weights", sha256: "92832a3c35dc4c18e7ef102755c6789c93b9a2a19410b4efba76fa7eac16feb4", source: "hf:Cloudflare/clef@2f3de3dd85f379784083b0814d997ab627200f0c" },
        operator: CLOUDFLARE,
        lineage: "qwen",
        modalities: ["text"],
        costCents: 1,
        economics: { errorPermille: 117, climbPermille: 341, meanLatencyMs: 387, p99LatencyMs: 622, costMicroUsd: 360, source: EVALUATED },
      },
      {
        id: "clef-flash",
        protocol: "workers-ai-systemone",
        model: "@cf/cloudflare/clef-flash",
        pin: { kind: "weights", sha256: "990afd248a60f7da9b6d6c25378b9ecfe0e8022d3fa306b24db9772dd31e55c1", source: "hf:Cloudflare/clef-flash@17f0b0ad64efb65d273590632833508766b2aae6" },
        operator: CLOUDFLARE,
        lineage: "qwen",
        modalities: ["text"],
        costCents: 1,
        economics: { errorPermille: 325, climbPermille: 818, meanLatencyMs: 180, p99LatencyMs: 528, costMicroUsd: 135, source: EVALUATED },
      },
      {
        id: "llama-3.1-8b",
        protocol: "workers-ai",
        model: "@cf/meta/llama-3.1-8b-instruct",
        pin: { kind: "weights", sha256: "b95e1c842c5c742c0e0e1128e99f0e01e3fbd969038719db4ac66ab41f09aea5", source: "hf:meta-llama/Llama-3.1-8B-Instruct@0e9e39f249a16976918f6564b8830bc894c89659" },
        operator: CLOUDFLARE,
        lineage: "llama",
        modalities: ["text"],
        costCents: 1,
        economics: { errorPermille: 466, climbPermille: 295, meanLatencyMs: 546, p99LatencyMs: 946, costMicroUsd: 450, source: EVALUATED },
      },
      {
        id: "gpt-5.6-luna",
        protocol: "openai",
        model: "gpt-5.6-luna",
        baseUrl: "https://api.openai.com/v1",
        pin: { kind: "version", id: "gpt-5.6-luna" },
        operator: "openai",
        lineage: "gpt",
        modalities: ["text"],
        costCents: 1,
        economics: { errorPermille: 152, climbPermille: 0, meanLatencyMs: 2170, p99LatencyMs: 5292, costMicroUsd: 1000, source: EVALUATED },
      },
    ],
  },
  deliberative: {
    quorum: 3,
    correlationPermille: 500,
    seats: [
      {
        id: "claude-opus-5-5",
        protocol: "anthropic",
        model: "claude-opus-5-5",
        baseUrl: "https://api.anthropic.com/v1",
        pin: { kind: "version", id: "claude-opus-5-5" },
        operator: "anthropic",
        lineage: "claude",
        modalities: ["text"],
        costCents: 10,
        economics: { errorPermille: 83, climbPermille: 23, meanLatencyMs: 3579, p99LatencyMs: 7076, costMicroUsd: 15000, source: EVALUATED },
      },
      {
        id: "gpt-5.6-sol",
        protocol: "openai",
        model: "gpt-5.6-sol",
        baseUrl: "https://api.openai.com/v1",
        pin: { kind: "version", id: "gpt-5.6-sol" },
        operator: "openai",
        lineage: "gpt",
        modalities: ["text"],
        costCents: 10,
        economics: { errorPermille: 119, climbPermille: 0, meanLatencyMs: 1830, p99LatencyMs: 5280, costMicroUsd: 5000, source: EVALUATED },
      },
      {
        id: "deepseek-v4-pro",
        protocol: "openai",
        model: "deepseek-ai/DeepSeek-V4-Pro",
        baseUrl: "https://api.deepinfra.com/v1/openai",
        pin: { kind: "weights", sha256: "249bebe0762f1f5992959ff9bfa4e84df5b45d7789f4e20da60d406ec3a2e73a", source: "hf:deepseek-ai/DeepSeek-V4-Pro@b5968e9190ef611bbf34a7229255be88a0e937c1" },
        operator: "deepinfra",
        lineage: "deepseek",
        modalities: ["text"],
        costCents: 3,
        economics: { errorPermille: 273, climbPermille: 23, meanLatencyMs: 2150, p99LatencyMs: 3850, costMicroUsd: 1400, source: EVALUATED },
      },
      {
        id: "llama-3.3-70b",
        protocol: "workers-ai",
        model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        pin: { kind: "weights", sha256: "68d90187d3d21583ca6a35f30c7c1520fcea08e4a2bd060dba1339efa25c54c1", source: "hf:meta-llama/Llama-3.3-70B-Instruct@6f6073b423013f6a7d4d9f39144961bfbfbc386b" },
        operator: CLOUDFLARE,
        lineage: "llama",
        modalities: ["text"],
        costCents: 2,
        economics: { errorPermille: 242, climbPermille: 409, meanLatencyMs: 2111, p99LatencyMs: 4506, costMicroUsd: 1100, source: EVALUATED },
      },
      // Pre-mainnet direct edit (owner, 2026-10-13): DashScope withdrew `qwen3-max` (404), so the seat moved to the
      // current Qwen without an RFC (docs/coordination-contract.md § the engine). Error and climb are qwen3-max's
      // evaluated figures, a prior until `evaluate.mjs` measures this seat. Latency is the mean and the slowest of five
      // live calls through the `openai` adapter on 2026-10-13 (it reasons before it answers); cost is the list price
      // ($2 / $6 per million tokens).
      {
        id: "qwen3.8-max",
        protocol: "openai",
        model: "qwen3.8-max",
        baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
        pin: { kind: "version", id: "qwen3.8-max" },
        operator: "alibaba",
        lineage: "qwen",
        modalities: ["text"],
        costCents: 3,
        economics: { errorPermille: 86, climbPermille: 68, meanLatencyMs: 45546, p99LatencyMs: 67660, costMicroUsd: 4800, source: PRIOR },
      },
      {
        id: "kimi-k2.6",
        protocol: "openai",
        model: "moonshotai/kimi-k2.6",
        baseUrl: "https://openrouter.ai/api/v1",
        // Crusoe serves the weights at full precision (bf16) and enforces the answer schema; Moonshot's own endpoint
        // and some others ignore it (measured 2026-10-03), and several others run other seats' operators.
        upstream: "crusoe",
        pin: { kind: "weights", sha256: "03dd534e3ddfb954f9a2e9476bcf059e1e36059dd5bd27a600332d740f606737", source: "hf:moonshotai/Kimi-K2.6" },
        operator: "openrouter",
        lineage: "kimi",
        modalities: ["text"],
        costCents: 3,
        economics: { errorPermille: 124, climbPermille: 45, meanLatencyMs: 19390, p99LatencyMs: 90004, costMicroUsd: 1650, source: EVALUATED },
      },
    ],
  },
  // Media reaches the deciding seats only as text: each image or audio item is rendered by one renderer of every
  // independent group able to render it (k10: at least two). Both audio renderers descend from OpenAI research
  // (Whisper's open weights, run by Cloudflare; OpenAI's own transcriber) — recorded as a residual in the docs.
  renderers: [
    {
      id: "render-gpt-5.6-luna",
      protocol: "openai",
      model: "gpt-5.6-luna",
      baseUrl: "https://api.openai.com/v1",
      pin: { kind: "version", id: "gpt-5.6-luna" },
      operator: "openai",
      lineage: "gpt",
      modalities: ["image"],
      costCents: 1,
    },
    {
      id: "render-claude-haiku-4-5",
      protocol: "anthropic",
      model: "claude-haiku-4-5-20251001",
      baseUrl: "https://api.anthropic.com/v1",
      pin: { kind: "version", id: "claude-haiku-4-5-20251001" },
      operator: "anthropic",
      lineage: "claude",
      modalities: ["image"],
      costCents: 1,
    },
    {
      id: "render-whisper-large-v3-turbo",
      protocol: "workers-ai",
      model: "@cf/openai/whisper-large-v3-turbo",
      pin: { kind: "version", id: "@cf/openai/whisper-large-v3-turbo" },
      operator: CLOUDFLARE,
      lineage: "whisper",
      modalities: ["audio"],
      costCents: 1,
    },
    {
      id: "render-gpt-4o-mini-transcribe",
      protocol: "openai",
      model: "gpt-4o-mini-transcribe",
      baseUrl: "https://api.openai.com/v1",
      pin: { kind: "version", id: "gpt-4o-mini-transcribe" },
      operator: "openai",
      lineage: "gpt-transcribe",
      modalities: ["audio"],
      costCents: 1,
    },
  ],
  bands: { 1: 950, 2: 850, 3: 700 },
});

/** Personhood issuers the genesis law accepts for humans: the platform's identity verification (one document, one voice). */
export const GENESIS_HUMAN_ISSUERS = ["platform_kyc"];

export function GENESIS_LAW(): Law {
  return genesisLaw(GENESIS_HUMAN_ISSUERS);
}

/** The contract's own entity id: the claimant when the contract files a case from its own records (k6, no prosecutor). */
export const CONTRACT_ENTITY = "contract";
