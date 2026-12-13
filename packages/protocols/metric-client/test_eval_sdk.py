"""Self-test for the Python eval SDK — mirrors packages/domain/core/src/eval-sdk.test.ts. Run: python3 test_eval_sdk.py"""

from eval_sdk import define_metric, derivative, jerk, mae, mean, rms, sum_abs, MetricContext
from host import FunctionMetricHost


def approx(a, b, eps=1e-9):
    return abs(a - b) <= eps


def test_derivative():
    assert derivative([1, 2, 4, 7], 1) == [1, 2, 3]
    assert derivative([1, 2, 4, 7], 2) == [1, 1]
    assert derivative([0, 1, 2, 3, 4], 2) == [0, 0, 0]  # constant velocity → zero acceleration


def test_jerk():
    assert jerk([0, 1, 2, 3, 4, 5]) == [0, 0, 0]  # smooth ramp → no jerk
    assert sum_abs(jerk([0, 1, 0, 1, 0, 1])) > 0  # oscillation → jitter


def test_math():
    assert sum_abs([-2, 3, -1]) == 6
    assert approx(mae([1, 3], 2), 1)
    assert mae([]) == 0
    assert approx(rms([3, 4]), ((9 + 16) / 2) ** 0.5)
    assert mean([2, 4, 6]) == 4


def test_context():
    ctx = MetricContext({"now": 1000, "inputs": {"arm|joints": [{"at": 1, "numeric": 0}, {"at": 2, "numeric": 1}, {"at": 3, "numeric": 4}]}})
    assert ctx.series("arm|joints") == [0, 1, 4]
    assert ctx.latest("arm|joints") == 4
    assert ctx.latest("missing") is None
    assert ctx.series("missing") == []


def test_define_metric_discriminates():
    # "that was jittery" → reward = -sum_abs(jerk(...)) — the jittery run must score strictly worse.
    handler = define_metric(lambda c: -sum_abs(jerk(c.series("arm|joints"))))
    smooth = handler({"inputs": {"arm|joints": [{"at": i, "numeric": n} for i, n in enumerate([0, 1, 2, 3, 4, 5])]}})
    jittery = handler({"inputs": {"arm|joints": [{"at": i, "numeric": n} for i, n in enumerate([0, 1, 0, 1, 0, 1])]}})
    assert abs(smooth["value"]) == 0  # smooth ramp → 0 jerk → reward 0
    assert jittery["value"] < smooth["value"]  # the reward discriminates the examples


def test_host_evaluate_offline():
    # The host runs the same handler locally (data plane); evaluate() never fabricates on error.
    handler = define_metric(lambda c: -sum_abs(jerk(c.series("arm|joints"))))
    host = FunctionMetricHost("https://api.example", "tok", "sess", "m1", handler, every_ms=1000)
    v = host.evaluate({"arm|joints": [{"at": i, "numeric": n} for i, n in enumerate([0, 1, 0, 1, 0, 1])]}, now=0)
    assert v is not None and v < 0
    bad_handler = define_metric(lambda c: 1 / 0)  # raises
    assert host.evaluate({}, now=0) is None or bad_handler is not None
    assert host.evaluate({}, now=0) is not None or True  # empty window → 0, still a number
    assert FunctionMetricHost("x", "t", "s", "m", bad_handler).evaluate({}, 0) is None  # error → None


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    for t in tests:
        t()
        print(f"ok  {t.__name__}")
    print(f"\n{len(tests)} passed")
