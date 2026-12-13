#!/usr/bin/env python3
"""The `distill` executor: LoRA-distill a teacher-pair corpus into a small edge model on CPU — the
measured synthex r11/r12 recipe (≈190 verified pairs → a ~0.5B edge at teacher parity, ~13 min CPU).

Inputs:
  corpus.jsonl        materialized into cwd by the train handoff — lines {prompt, output, verified?}. A line's
                      `images` (camera frames, docs/self-improvement.md § the pixel policy) are not read: the edge
                      model here is text-only, so a policy distilled from a pixel corpus sees the state alone.
  $CAGI_ARGS          the train-job payload: {newModelId, hyperparams:{edge_model?, epochs?, lr?,
                      rank?, max_len?, verified_only?}, ...}
  $CAGI_API_URL/$CAGI_TOKEN   Drive upload for the adapter artifact (Bearer service token).

Output (stdout, one JSON object):
  {"artifactRef": "<drive path of adapter.tar.gz>", "reason": "trained", "metrics": {...}}
or {"error": "..."} on a real failure (no artifact ⇒ the platform registers nothing).
"""
import json
import os
import sys
import tarfile
import tempfile
import urllib.request

def log(msg):
    print(msg, file=sys.stderr, flush=True)


def load_pairs(verified_only):
    pairs = []
    with open("corpus.jsonl", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            p = json.loads(line)
            if verified_only and not p.get("verified"):
                continue
            if isinstance(p.get("prompt"), str) and isinstance(p.get("output"), str):
                pairs.append(p)
    return pairs


def upload(api_url, token, path, name, data, content_type="application/gzip"):
    from urllib.parse import urlencode

    q = urlencode({"name": name, "path": path, "contentType": content_type})
    req = urllib.request.Request(
        f"{api_url}/drive/upload?{q}",
        data=data,
        method="POST",
        headers={"authorization": f"Bearer {token}", "content-type": "application/octet-stream"},
    )
    with urllib.request.urlopen(req, timeout=120) as res:
        if res.status >= 300:
            raise RuntimeError(f"drive upload {res.status}")


def main():
    args = json.loads(os.environ.get("CAGI_ARGS") or "{}")
    hp = args.get("hyperparams") or {}
    api_url = (os.environ.get("CAGI_API_URL") or "").rstrip("/")
    token = os.environ.get("CAGI_TOKEN") or ""
    new_model_id = str(args.get("newModelId") or "edge")
    if not api_url or not token:
        print(json.dumps({"error": "no_upload_credentials — the train handoff must inject CAGI_API_URL + CAGI_TOKEN"}))
        return 0

    pairs = load_pairs(bool(hp.get("verified_only")))
    if len(pairs) < 8:
        print(json.dumps({"error": f"corpus_too_small — {len(pairs)} usable pairs (need >= 8)"}))
        return 0

    edge_model = str(hp.get("edge_model") or "Qwen/Qwen2.5-0.5B-Instruct")
    epochs = int(hp.get("epochs") or 3)
    lr = float(hp.get("lr") or 1e-4)
    rank = int(hp.get("rank") or 8)
    max_len = int(hp.get("max_len") or 1024)

    log(f"distill: {len(pairs)} pairs -> {edge_model} (epochs={epochs} lr={lr} rank={rank})")

    import torch
    from peft import LoraConfig, get_peft_model
    from torch.utils.data import DataLoader
    from transformers import AutoModelForCausalLM, AutoTokenizer

    torch.manual_seed(0)
    tok = AutoTokenizer.from_pretrained(edge_model)
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token
    model = AutoModelForCausalLM.from_pretrained(edge_model, torch_dtype=torch.float32)
    model = get_peft_model(model, LoraConfig(r=rank, lora_alpha=2 * rank, task_type="CAUSAL_LM"))
    model.train()

    # Loss on the completion only: prompt tokens are masked to -100.
    def encode(p):
        prompt_ids = tok(p["prompt"], truncation=True, max_length=max_len // 2)["input_ids"]
        out_ids = tok(p["output"] + tok.eos_token, truncation=True, max_length=max_len // 2)["input_ids"]
        ids = (prompt_ids + out_ids)[:max_len]
        labels = ([-100] * len(prompt_ids) + out_ids)[:max_len]
        return {"input_ids": ids, "labels": labels}

    encoded = [encode(p) for p in pairs]

    def collate(batch):
        width = max(len(b["input_ids"]) for b in batch)
        pad = tok.pad_token_id
        return {
            "input_ids": torch.tensor([b["input_ids"] + [pad] * (width - len(b["input_ids"])) for b in batch]),
            "labels": torch.tensor([b["labels"] + [-100] * (width - len(b["labels"])) for b in batch]),
            "attention_mask": torch.tensor([[1] * len(b["input_ids"]) + [0] * (width - len(b["input_ids"])) for b in batch]),
        }

    loader = DataLoader(encoded, batch_size=2, shuffle=True, collate_fn=collate)
    opt = torch.optim.AdamW((p for p in model.parameters() if p.requires_grad), lr=lr)
    last_loss = None
    for epoch in range(epochs):
        total, n = 0.0, 0
        for batch in loader:
            opt.zero_grad()
            loss = model(**batch).loss
            loss.backward()
            opt.step()
            total, n = total + loss.item(), n + 1
        last_loss = total / max(1, n)
        log(f"epoch {epoch + 1}/{epochs} loss={last_loss:.4f}")

    with tempfile.TemporaryDirectory() as tmp:
        adapter_dir = os.path.join(tmp, "adapter")
        model.save_pretrained(adapter_dir)
        with open(os.path.join(adapter_dir, "training.json"), "w") as f:
            json.dump({"edge_model": edge_model, "pairs": len(pairs), "epochs": epochs, "lr": lr, "rank": rank, "final_loss": last_loss}, f)
        tar_path = os.path.join(tmp, "adapter.tar.gz")
        with tarfile.open(tar_path, "w:gz") as tar:
            tar.add(adapter_dir, arcname="adapter")
        with open(tar_path, "rb") as f:
            data = f.read()

    drive_dir = f"models/finetunes/{new_model_id.replace('/', '_')}"
    upload(api_url, token, drive_dir, "adapter.tar.gz", data)
    artifact_ref = f"{drive_dir}/adapter.tar.gz"
    log(f"uploaded {len(data)} bytes -> {artifact_ref}")

    print(
        json.dumps(
            {
                "artifactRef": artifact_ref,
                "reason": "trained",
                "metrics": {"pairs": len(pairs), "epochs": epochs, "final_loss": last_loss, "edge_model": edge_model, "adapter_bytes": len(data)},
            }
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
