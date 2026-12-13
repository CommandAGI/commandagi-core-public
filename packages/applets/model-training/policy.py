#!/usr/bin/env python3
"""The `policy` executor: fine-tune a small numeric control policy on a feedback-weighted corpus.

A policy here is linear-Gaussian: each action is a weighted sum of the observation's features plus noise of a
per-action spread. Fine-tuning is reward-weighted regression toward the corpus's actions, pulled toward the base
policy (ridge on the change, not on the weights), so a corpus that says little moves the policy little.

Inputs:
  corpus.jsonl   lines {prompt, output, weight?, action_weights?, verified?}: `prompt` is JSON text {"obs": [numbers]}
                 and `output` JSON text {"action": [numbers]}. `action_weights` (one per action) credits each action
                 with its own weight, so actions that serve different facets learn from different rows; without it
                 every action takes `weight`. The same lines are an LLM's (prompt, output) pairs, so the corpus that
                 trains this policy can also go to `distill`. `images` ([{ref, offset, length, sha256}]: a camera
                 frame's bytes in a video.mjpeg, the ref relative to this folder) is what a pixel policy reads.
  $CAGI_ARGS     the train-job payload: {newModelId?, hyperparams: {base: <policy>, ridge?, sigma_floor?,
                 sigma_shrink?, pixels?: {level?, min_mass?, dc_level?}}}. `ridge` is one number, or one per action
                 (how hard each action is pulled to its base). `base` is the policy being fine-tuned: {kind?, features,
                 actions, W, sigma, bounds?, encoder?}. A `kind: "pixels"` base also reads each line's first frame
                 (pixels.py): its encoder is fit from this corpus when the base has none, and kept when it has one.
  $CAGI_API_URL/$CAGI_TOKEN   when both are set, the policy also goes to the Drive (models/finetunes/<id>/).

Output (stdout, one JSON object): {"reason": "trained", "policy": {...}, "metrics": {...}, "artifactRef"?}
or {"error": "..."}. Pure Python: the poller's host has no numpy.
"""
import hashlib
import json
import math
import os
import sys
import urllib.request

import pixels


def log(msg):
    print(msg, file=sys.stderr, flush=True)


def load_rows(n_obs, n_act, frames=None):
    """The usable lines as (obs, action, weight, action_weights). `frames`: a list that gets each kept line's first
    frame (its bytes, checked against the line's digest), for a pixel policy."""
    rows = []
    with open("corpus.jsonl", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            p = json.loads(line)
            try:
                obs = json.loads(p["prompt"])["obs"]
                act = json.loads(p["output"])["action"]
            except (KeyError, TypeError, ValueError):
                continue
            w = float(p.get("weight", 1.0))
            aw = p.get("action_weights")
            aw = [float(x) for x in aw] if isinstance(aw, list) and len(aw) == n_act else [w] * n_act
            if len(obs) != n_obs or len(act) != n_act or not (w > 0 or any(x > 0 for x in aw)) or not all(map(math.isfinite, obs + act + aw)):
                continue
            if frames is not None:
                frames.append(read_frame(p))
            rows.append((obs, act, w, [max(0.0, x) for x in aw]))
    return rows


def read_frame(line):
    images = line.get("images") or []
    if not images:
        raise ValueError(f"a pixel policy reads a frame, and the line of run {line.get('run')} names none")
    im = images[0]
    ref = str(im["ref"])
    if os.path.isabs(ref):
        raise ValueError(f"a frame ref is relative to the corpus's folder: {ref}")
    with open(ref, "rb") as f:
        f.seek(int(im["offset"]))
        data = f.read(int(im["length"]))
    if hashlib.sha256(data).hexdigest() != im.get("sha256"):
        raise ValueError(f"the frame at {ref}+{im['offset']} is not the one the corpus names (sha256 differs)")
    return data


def solve(A, b):
    """Gaussian elimination with partial pivoting: A x = b (A square, small)."""
    n = len(A)
    M = [A[i][:] + [b[i]] for i in range(n)]
    for c in range(n):
        p = max(range(c, n), key=lambda r: abs(M[r][c]))
        if abs(M[p][c]) < 1e-12:
            raise ValueError("singular system")
        M[c], M[p] = M[p], M[c]
        for r in range(n):
            if r != c and M[r][c]:
                f = M[r][c] / M[c][c]
                M[r] = [x - f * y for x, y in zip(M[r], M[c])]
    return [M[i][n] / M[i][i] for i in range(n)]


def fit(base, rows, ridge, sigma_floor, sigma_shrink):
    W0, sig0 = base["W"], base["sigma"]
    n_act, n_obs = len(W0), len(W0[0])
    W, sigma, mse = [], [], []
    for k in range(n_act):
        sw = sum(aw[k] for _, _, _, aw in rows)
        if not sw > 0:
            # No row credits this action: it stays where the base had it.
            W.append(list(W0[k]))
            sigma.append(sig0[k])
            mse.append(None)
            continue
        G = [[sum(aw[k] * o[i] * o[j] for o, _, _, aw in rows) / sw + (ridge[k] if i == j else 0.0) for j in range(n_obs)] for i in range(n_obs)]
        rhs = [sum(aw[k] * o[i] * a[k] for o, a, _, aw in rows) / sw + ridge[k] * W0[k][i] for i in range(n_obs)]
        W.append(solve(G, rhs))
        v = sum(aw[k] * (a[k] - sum(W[k][i] * o[i] for i in range(n_obs))) ** 2 for o, a, _, aw in rows) / sw
        mse.append(v)
        # The spread a policy explores with: what the weighted good actions still disagree by, never above the base's.
        sigma.append(max(sigma_floor[k], min(sig0[k], sigma_shrink * math.sqrt(v))))
    sw = sum(w for _, _, w, _ in rows)
    n_eff = sw * sw / (sum(w * w for _, _, w, _ in rows) or 1)
    return W, sigma, {"rows": len(rows), "effective_rows": round(n_eff, 2), "weighted_mse": mse,
                      "change": [[W[k][i] - W0[k][i] for i in range(n_obs)] for k in range(n_act)]}


def upload(api_url, token, path, name, data):
    from urllib.parse import urlencode

    q = urlencode({"name": name, "path": path, "contentType": "application/json"})
    req = urllib.request.Request(f"{api_url}/drive/upload?{q}", data=data, method="POST",
                                 headers={"authorization": f"Bearer {token}", "content-type": "application/octet-stream"})
    with urllib.request.urlopen(req, timeout=120) as res:
        if res.status >= 300:
            raise RuntimeError(f"drive upload {res.status}")


def main():
    args = json.loads(os.environ.get("CAGI_ARGS") or "{}")
    hp = args.get("hyperparams") or {}
    base = hp.get("base")
    if not isinstance(base, dict) or not base.get("W") or not base.get("sigma"):
        print(json.dumps({"error": "base_policy_required — hyperparams.base {features, actions, W, sigma}"}))
        return 0
    n_act, n_obs = len(base["W"]), len(base["W"][0])
    # A pixel policy's last two features are the frame's (pixels.features); the prompt holds the state's.
    is_pixels = base.get("kind") == "pixels"
    frames = [] if is_pixels else None
    try:
        rows = load_rows(n_obs - 2 if is_pixels else n_obs, n_act, frames)
    except (OSError, ValueError, KeyError) as e:
        print(json.dumps({"error": f"frames_unreadable — {e}"}))
        return 0
    if len(rows) < 8:
        print(json.dumps({"error": f"corpus_too_small — {len(rows)} usable rows (need >= 8)"}))
        return 0
    pixel_metrics = None
    if is_pixels:
        encoder, fitted = base.get("encoder"), False
        try:
            if encoder:
                planes = [pixels.jpeg_planes(f, encoder["crop"]) for f in frames]
            else:
                encoder, planes = pixels.fit_encoder(frames, **{k: float(v) for k, v in (hp.get("pixels") or {}).items()})
                fitted = True
        except ValueError as e:
            print(json.dumps({"error": f"pixel_encoder — {e}"}))
            return 0
        feats = [pixels.features(encoder, p) for p in planes]
        rows = [(obs + f, act, w, aw) for (obs, act, w, aw), f in zip(rows, feats)]
        base = {**base, "encoder": encoder}
        pixel_metrics = {"frames": len(frames), "encoder_fit": fitted, "crop": encoder["crop"],
                         "located": sum(1 for f in feats if f != [0.0, 0.0])}
    ridge = hp.get("ridge", 0.05)
    ridge = [float(x) for x in ridge] if isinstance(ridge, list) and len(ridge) == n_act else [float(ridge)] * n_act
    floor = hp.get("sigma_floor") or [0.0] * n_act
    W, sigma, metrics = fit(base, rows, ridge, [float(x) for x in floor], float(hp.get("sigma_shrink", 1.0)))
    policy = {**base, "W": W, "sigma": sigma}
    log(f"policy: {metrics['rows']} rows ({metrics['effective_rows']} effective) -> {n_act} actions x {n_obs} features")
    if pixel_metrics:
        metrics["pixels"] = pixel_metrics
    out = {"reason": "trained", "policy": policy, "metrics": metrics}
    api_url, token = (os.environ.get("CAGI_API_URL") or "").rstrip("/"), os.environ.get("CAGI_TOKEN") or ""
    if api_url and token:
        drive_dir = f"models/finetunes/{str(args.get('newModelId') or 'policy').replace('/', '_')}"
        upload(api_url, token, drive_dir, "policy.json", json.dumps(policy).encode())
        out["artifactRef"] = f"{drive_dir}/policy.json"
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
