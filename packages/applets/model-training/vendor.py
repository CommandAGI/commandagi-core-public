#!/usr/bin/env python3
"""The `vendor` executor: fine-tune a closed-ref base via the vendor's own fine-tune API (OpenAI wire
format — the only vendor fine-tune API in the catalog today). Uploads corpus.jsonl converted to the
vendor's chat format, creates the fine-tune job, polls to completion, and reports the vendor's model id.

Inputs: corpus.jsonl in cwd; $CAGI_ARGS = the train payload ({baseModelId, hyperparams}); OPENAI_API_KEY
(+ optional OPENAI_BASE_URL) from the injected env. Fails loudly without the key — no silent skip.

Output: {"vendorModelId": "...", "reason": "trained"} or {"error": "..."}.
"""
import json
import os
import sys
import time
import urllib.request

def log(msg):
    print(msg, file=sys.stderr, flush=True)


def api(base, key, path, data=None, content_type="application/json", raw=None):
    req = urllib.request.Request(
        f"{base}{path}",
        data=raw if raw is not None else (json.dumps(data).encode() if data is not None else None),
        method="POST" if (data is not None or raw is not None) else "GET",
        headers={"authorization": f"Bearer {key}", **({"content-type": content_type} if (data is not None or raw is not None) else {})},
    )
    with urllib.request.urlopen(req, timeout=300) as res:
        return json.loads(res.read().decode())


def main():
    key = os.environ.get("OPENAI_API_KEY")
    if not key:
        print(json.dumps({"error": "OPENAI_API_KEY not set — the vendor executor needs the vendor credential in the app env"}))
        return 0
    base = (os.environ.get("OPENAI_BASE_URL") or "https://api.openai.com/v1").rstrip("/")
    args = json.loads(os.environ.get("CAGI_ARGS") or "{}")
    base_model = str(args.get("baseModelId") or "").split("/")[-1]
    hp = args.get("hyperparams") or {}

    # Corpus -> the vendor's chat fine-tune format.
    lines = []
    with open("corpus.jsonl", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            p = json.loads(line)
            lines.append(json.dumps({"messages": [{"role": "user", "content": p["prompt"]}, {"role": "assistant", "content": p["output"]}]}))
    if len(lines) < 10:
        print(json.dumps({"error": f"corpus_too_small — {len(lines)} pairs (vendor minimum is 10)"}))
        return 0

    # Multipart upload of the training file.
    boundary = "cagiboundary"
    body = (
        f"--{boundary}\r\ncontent-disposition: form-data; name=\"purpose\"\r\n\r\nfine-tune\r\n"
        f"--{boundary}\r\ncontent-disposition: form-data; name=\"file\"; filename=\"corpus.jsonl\"\r\n"
        f"content-type: application/jsonl\r\n\r\n" + "\n".join(lines) + f"\r\n--{boundary}--\r\n"
    ).encode()
    up = api(base, key, "/files", raw=body, content_type=f"multipart/form-data; boundary={boundary}")
    log(f"uploaded training file {up['id']}")

    job = api(base, key, "/fine_tuning/jobs", data={"training_file": up["id"], "model": base_model, **({"hyperparameters": hp.get("vendor", {})} if hp.get("vendor") else {})})
    log(f"fine-tune job {job['id']} on {base_model}")

    deadline = time.time() + 50 * 60  # under the poller's hard timeout, with margin to report
    while time.time() < deadline:
        j = api(base, key, f"/fine_tuning/jobs/{job['id']}")
        status = j.get("status")
        if status == "succeeded":
            print(json.dumps({"vendorModelId": j["fine_tuned_model"], "reason": "trained"}))
            return 0
        if status in ("failed", "cancelled"):
            err = (j.get("error") or {}).get("message", status)
            print(json.dumps({"error": f"vendor_job_{status}: {err}"}))
            return 0
        log(f"status {status}…")
        time.sleep(30)
    # Timed out waiting — report the job id so it can be recovered vendor-side; register nothing.
    print(json.dumps({"reason": "vendor_job_pending", "vendorJobId": job["id"]}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
