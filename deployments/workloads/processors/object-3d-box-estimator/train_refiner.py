#!/usr/bin/env python3
"""Train the v1 residual refiner (sam3d/refine.py) — standard supervised residual regression.

Honest status: no labeled dataset exists yet, so no trained model ships. The day one does, this
is one command:

    python train_refiner.py --data boxes.jsonl --out refiner.pt
    SAM3D_REFINER_CHECKPOINT=refiner.pt python -m sam3d.main   # picks it up, else identity

JSONL row schema (one object instance per line):

    {"row": {<feature row — see sam3d/refine.py FEATURE_VERSION=1 contract>},
     "gt":  {"center": [x, y, z], "dims": [w, h, l], "yaw": r}}

The targets are residuals against row.box (the raw v0 fit): Δcenter (m), Δlog-dims, Δyaw (rad,
wrapped to ±π/2), plus a binary "the corrected box is good" confidence target (center error
< 15 cm AND mean relative dim error < 20%). Loss = SmoothL1 on the residuals + BCE on conf.
"""

from __future__ import annotations

import argparse
import json
import math

import numpy as np


def load_dataset(path: str):
    from sam3d.refine import vectorize
    from sam3d.cuboid import wrap_half_pi

    cls, vecs, targets = [], [], []
    with open(path) as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            row, gt = rec["row"], rec["gt"]
            c_idx, v = vectorize(row)
            b = row["box"]
            d_center = np.asarray(gt["center"], dtype=np.float32) - np.asarray(b["center"], dtype=np.float32)
            d_logdims = np.log(
                np.maximum(np.asarray(gt["dims"], dtype=np.float32), 1e-3)
                / np.maximum(np.asarray(b["dims"], dtype=np.float32), 1e-3)
            )
            d_yaw = wrap_half_pi(float(gt["yaw"]) - float(b["yaw"]))
            center_err = float(np.linalg.norm(d_center))
            dim_rel = float(np.mean(np.abs(np.expm1(np.abs(d_logdims)))))
            good = 1.0 if (center_err < 0.15 and dim_rel < 0.20) else 0.0
            cls.append(c_idx)
            vecs.append(v)
            targets.append(np.concatenate([d_center, d_logdims, [d_yaw, good]]).astype(np.float32))
    if not vecs:
        raise SystemExit(f"no rows in {path}")
    return np.asarray(cls, dtype=np.int64), np.stack(vecs), np.stack(targets)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", required=True, help="JSONL of {row, gt} pairs")
    ap.add_argument("--out", required=True, help="output checkpoint path (.pt)")
    ap.add_argument("--epochs", type=int, default=60)
    ap.add_argument("--batch", type=int, default=256)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--val-split", type=float, default=0.1)
    ap.add_argument("--seed", type=int, default=0)
    args = ap.parse_args()

    import torch
    import torch.nn.functional as F

    from sam3d.refine import FEATURE_VERSION, build_model

    torch.manual_seed(args.seed)
    cls, vecs, targets = load_dataset(args.data)
    n = len(cls)
    print(f"dataset: {n} instances, vec dim {vecs.shape[1]}")

    # feature normalization computed on train, stored in the checkpoint (refine.py applies it)
    rng = np.random.default_rng(args.seed)
    perm = rng.permutation(n)
    n_val = max(1, int(n * args.val_split)) if n > 10 else 0
    val_idx, tr_idx = perm[:n_val], perm[n_val:]
    mean = vecs[tr_idx].mean(axis=0)
    std = vecs[tr_idx].std(axis=0) + 1e-6
    vecs_n = (vecs - mean) / std

    cls_t = torch.tensor(cls)
    vec_t = torch.tensor(vecs_n)
    tgt_t = torch.tensor(targets)

    model = build_model()
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)

    def run_split(idx: np.ndarray, train: bool) -> float:
        model.train(train)
        total, count = 0.0, 0
        order = rng.permutation(idx) if train else idx
        for i in range(0, len(order), args.batch):
            j = torch.tensor(order[i : i + args.batch])
            out = model(cls_t[j], vec_t[j])
            resid_loss = F.smooth_l1_loss(out[:, :7], tgt_t[j][:, :7])
            conf_loss = F.binary_cross_entropy_with_logits(out[:, 7], tgt_t[j][:, 7])
            loss = resid_loss + 0.2 * conf_loss
            if train:
                opt.zero_grad()
                loss.backward()
                opt.step()
            total += float(loss) * len(j)
            count += len(j)
        return total / max(count, 1)

    best_val = math.inf
    for epoch in range(1, args.epochs + 1):
        tr = run_split(tr_idx, train=True)
        with torch.no_grad():
            va = run_split(val_idx, train=False) if n_val else tr
        if va < best_val:
            best_val = va
            torch.save(
                {
                    "model": model.state_dict(),
                    "feature_version": FEATURE_VERSION,
                    "norm": {"mean": mean.tolist(), "std": std.tolist()},
                },
                args.out,
            )
        if epoch % 10 == 0 or epoch == 1:
            print(f"epoch {epoch:3d}  train {tr:.4f}  val {va:.4f}  best {best_val:.4f}")
    print(f"saved best (val {best_val:.4f}) → {args.out}")


if __name__ == "__main__":
    main()
