"""
Eval SDK (Python) — the data-plane authoring layer for metric/reward FUNCTIONS (docs/EVALS.md §3).

Mirrors packages/domain/core/src/eval-sdk.ts so an author writes the SAME reward in Python+numpy-free pure code
and runs it co-located with the streams (on the robot/sim runtime, control-rate), then POSTs samples via
the platform API — the language is irrelevant because a metric function is just an API client.

    from eval_sdk import define_metric, jerk, sum_abs
    evaluate = define_metric(lambda ctx: -sum_abs(jerk(ctx.series("arm|joints"))))

The reasoning core never sees a scalar reward — these grade at the eval layer (the leverage boundary, §2).
"""

from __future__ import annotations

from typing import Any, Callable, Dict, List, Optional


class MetricContext:
    """A rolling window of each named input stream, keyed by 'deviceId|channelId'."""

    def __init__(self, args: Dict[str, Any]):
        self.now: float = args.get("now", 0)
        self.inputs: Dict[str, List[Dict[str, Any]]] = args.get("inputs", {}) or {}

    def window(self, key: str) -> List[Dict[str, Any]]:
        return self.inputs.get(key, [])

    def series(self, key: str) -> List[float]:
        return [float(s.get("numeric") or 0) for s in self.inputs.get(key, [])]

    def latest(self, key: str) -> Optional[float]:
        w = self.inputs.get(key)
        if not w:
            return None
        return w[-1].get("numeric")


MetricFn = Callable[[MetricContext], float]


def define_metric(fn: MetricFn) -> Callable[[Dict[str, Any]], Dict[str, float]]:
    """Wrap a ``(ctx) -> number`` into the runtime handler contract ``(args) -> {"value": number}``."""

    def handler(args: Dict[str, Any]) -> Dict[str, float]:
        return {"value": float(fn(MetricContext(args or {})))}

    return handler


# ── Reward-shaping math (the vocabulary an agent reaches for) ──────────────────

def derivative(xs: List[float], order: int = 1) -> List[float]:
    """Finite-difference derivative of a series, order-times."""
    cur = list(xs)
    for _ in range(order):
        cur = [cur[i] - cur[i - 1] for i in range(1, len(cur))]
    return cur


def jerk(positions: List[float]) -> List[float]:
    """Jerk = the 3rd derivative of position (the 'jitter' signal)."""
    return derivative(positions, 3)


def sum_abs(xs: List[float]) -> float:
    return sum(abs(x) for x in xs)


def mae(xs: List[float], ref: float = 0.0) -> float:
    return (sum(abs(x - ref) for x in xs) / len(xs)) if xs else 0.0


def rms(xs: List[float]) -> float:
    return (sum(x * x for x in xs) / len(xs)) ** 0.5 if xs else 0.0


def mean(xs: List[float]) -> float:
    return (sum(xs) / len(xs)) if xs else 0.0
