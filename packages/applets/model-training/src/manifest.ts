// THE APP'S OWN MANIFEST — this app's declaration against the app contract
// (docs/architecture/platform/APP_CONTRACT.md), owned by the app rather than by a shared file in core.
//
// `packages/domain/core/src/first-party-apps.ts` composes these; `appDefFromManifest` projects each one into
// the same catalog the static registry feeds, so a code app and a route tile are one kind of thing.
import type { AppManifest } from "@commandagi/primitives/app-manifest";

export const MANIFEST: AppManifest = {
  // Model Training — data collection + fine-tuning as an APP (docs/architecture/agents/MODELS_TRAINING.md).
  // Distillation is deliberately a TOOL here, not a platform primitive: the platform's primitives are
  // "run a job" + "register a model" (startTraining/registerTrainedModel); this app is the user-facing
  // capability that composes them. `collect` runs as a normal vm app run (pure corpus normalization);
  // `distill`/`finetune` are `runtime: "native"` — they run NO app code at all, routing through the
  // platform's startTraining (job enqueue + opt-out gate + register-on-complete) so a completed run
  // registers a real model row. That is DECLARED here now; it used to be a condition in runApp keyed on
  // this app's id, which meant the manifest described the app and the harness decided what it did.
  // The bundle (packages/applets/model-training/) is ALSO the compute the poller's `train` job executor
  // runs — one bundle, both entry paths.
  //
  // NOTE the shape this reveals: this app has no background process. Its UI is ordinary React
  // (`ui: "native"`), two of its three verbs are platform primitives, and only `collect` needs the VM.
  id: "model-training",
  label: "Model Training",
  icon: "layers",
  version: "0.1.0",
  // No `runtime` field: the tier is READ OFF the entrypoint (`bash run.sh` ⇒ `vm`), and the window's
  // mount is `ui` below. Those were one fused field, which is why this app needed `ui: "native"` to
  // contradict it — the manifest had to say "vm" and then take it back.
  entrypoint: "bash run.sh",
  // The bundle's Drive dir is a DEPLOYED CONSTANT and does not follow the package name.
  driveDirs: ["training"],
  ui: "native",
  nativeUi: "model-training",
  capabilities: [],
  tools: [
    {
      name: "collect",
      description:
        "Normalize raw (prompt, output) pairs into a validated training corpus (JSONL). Dedupes, validates the pair schema, and returns the corpus + stats; store the result as a Drive artifact and pass its path as corpusRef to distill/finetune.",
      inputSchema: {
        type: "object",
        properties: {
          pairs: {
            type: "array",
            description:
              "Raw pairs: [{prompt, output, verified?, teacherModel?}, …]. Alternative to jsonl_base64.",
            items: { type: "object" },
          },
          jsonl_base64: {
            type: "string",
            description: "Base64 JSONL of raw pairs — alternative to `pairs`.",
          },
        },
      },
    },
    {
      name: "distill",
      runtime: "native",
      handler: "training.start",
      description:
        "Distill a teacher-pair corpus into a small edge model (LoRA, CPU — the measured synthex r11/r12 recipe). Enqueues a train job; the trained model registers on completion and competes in route:<family>.",
      inputSchema: {
        type: "object",
        properties: {
          baseModelId: {
            type: "string",
            description: "Base model id (default commandagi/CommandAGI-000).",
          },
          corpusRef: {
            type: "string",
            description: "Drive path of the corpus JSONL artifact (from `collect`). Required.",
          },
          hyperparams: {
            type: "object",
            description: "epochs, lr, rank, edge_model, … — interpreted by the trainer.",
          },
          label: {
            type: "string",
            description: "Human label for the resulting model.",
          },
        },
        required: ["corpusRef"],
      },
    },
    {
      name: "finetune",
      runtime: "native",
      handler: "training.start",
      description:
        "Fine-tune any base model on a corpus artifact: OSS weights → GPU training, closed vendor refs → the vendor fine-tune API, commandagi/* → distill. Enqueues a train job; the model registers on completion.",
      inputSchema: {
        type: "object",
        properties: {
          baseModelId: {
            type: "string",
            description: "Base model id to fine-tune. Required.",
          },
          corpusRef: {
            type: "string",
            description: "Drive path of the corpus artifact. Required.",
          },
          hyperparams: {
            type: "object",
            description: "Executor knobs (epochs, lr, rank, …).",
          },
          label: {
            type: "string",
            description: "Human label for the resulting model.",
          },
        },
        required: ["baseModelId", "corpusRef"],
      },
    },
  ],
  gate: "always",
  category: "build",
  author: "commandagi",
  opens: [],
  description:
    "Collect training data and fine-tune models — including distilling a frontier teacher into a cheap per-workload edge model. Training compute + model registration ride the platform's job/model primitives.",
};
