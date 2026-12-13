#!/usr/bin/env python3
"""The `collect` tool: normalize raw (prompt, output) pairs into a validated training corpus.

Input ($CAGI_ARGS JSON): {"pairs": [{...}, ...]} or {"jsonl_base64": "..."} — each raw pair needs a
prompt and an output (aliases accepted: teacher_output/completion/response). Optional per-pair fields
kept: verified (bool), teacherModel (str).

Output (stdout, one JSON object): {"corpus_base64": <b64 JSONL>, "count", "verified_count",
"rejected": [{"index", "reason"}, ...bounded]} — the caller stores the corpus as a Drive artifact and
passes its path as corpusRef to distill/finetune. Dedupe is exact on (prompt, output).
"""
import base64
import json
import os
import sys

PROMPT_CAP = 32_000
OUTPUT_CAP = 32_000
MAX_REJECT_DETAIL = 50


def norm_pair(raw):
    if not isinstance(raw, dict):
        return None, "not_an_object"
    prompt = raw.get("prompt")
    output = raw.get("output") or raw.get("teacher_output") or raw.get("completion") or raw.get("response")
    if not isinstance(prompt, str) or not prompt.strip():
        return None, "missing_prompt"
    if not isinstance(output, str) or not output.strip():
        return None, "missing_output"
    pair = {"prompt": prompt[:PROMPT_CAP], "output": output[:OUTPUT_CAP]}
    if isinstance(raw.get("verified"), bool):
        pair["verified"] = raw["verified"]
    if isinstance(raw.get("teacherModel"), str):
        pair["teacherModel"] = raw["teacherModel"]
    return pair, None


def main():
    args = json.loads(os.environ.get("CAGI_ARGS") or "{}")
    raws = []
    if isinstance(args.get("pairs"), list):
        raws = args["pairs"]
    elif isinstance(args.get("jsonl_base64"), str):
        text = base64.b64decode(args["jsonl_base64"]).decode("utf-8", errors="replace")
        for line in text.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                raws.append(json.loads(line))
            except json.JSONDecodeError:
                raws.append({"_parse_error": True})
    if not raws:
        print(json.dumps({"error": "no_pairs — pass pairs[] or jsonl_base64"}))
        return 0

    seen = set()
    kept, rejected = [], []
    for i, raw in enumerate(raws):
        if isinstance(raw, dict) and raw.get("_parse_error"):
            rejected.append({"index": i, "reason": "jsonl_parse_error"})
            continue
        pair, reason = norm_pair(raw)
        if pair is None:
            rejected.append({"index": i, "reason": reason})
            continue
        key = (pair["prompt"], pair["output"])
        if key in seen:
            rejected.append({"index": i, "reason": "duplicate"})
            continue
        seen.add(key)
        kept.append(pair)

    corpus = "".join(json.dumps(p, ensure_ascii=False) + "\n" for p in kept)
    print(
        json.dumps(
            {
                "corpus_base64": base64.b64encode(corpus.encode("utf-8")).decode("ascii"),
                "count": len(kept),
                "verified_count": sum(1 for p in kept if p.get("verified")),
                "rejected_count": len(rejected),
                "rejected": rejected[:MAX_REJECT_DETAIL],
            }
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
