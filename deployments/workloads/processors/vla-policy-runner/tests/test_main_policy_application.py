from __future__ import annotations

import os
import sys
import types
import unittest
from unittest.mock import patch

os.environ.setdefault("COMMANDAGI_CONTROL_URL", "https://api.example/v1/rt/run/thread-1")
os.environ.setdefault("COMMANDAGI_TOKEN", "test-token")
os.environ.setdefault("COMMANDAGI_EMBODIMENT_ID", "vla-1")

# The contract test does not open a socket; keep it runnable in the build image before optional runtime
# requirements are installed.
if "websockets" not in sys.modules:
    websockets_stub = types.ModuleType("websockets")
    websockets_stub.ConnectionClosed = RuntimeError
    sys.modules["websockets"] = websockets_stub

from vla import main as runtime  # noqa: E402 - runtime configuration is environment-backed


class MainPolicyApplicationTests(unittest.IsolatedAsyncioTestCase):
    async def test_checkpoint_reload_finishes_before_configuration_becomes_current(self) -> None:
        previous_checkpoint = dict(runtime.state["checkpoint"])
        previous_instruction = runtime.state["instruction"]
        previous_paused = runtime.state["paused"]
        previous_generation = runtime.state["policy_generation"]
        previous_chunk = runtime.state["chunk"]
        previous_chunk_based_on = runtime.state["chunk_based_on"]
        previous_recorder_checkpoint = runtime.recorder.checkpoint
        calls: list[tuple[str, str | None]] = []

        def reload(backend: str, source: str | None) -> None:
            # _apply_policy_update executes this in a worker and must await it before committing state.
            self.assertNotEqual(runtime.state["checkpoint"].get("id"), "ckpt-new")
            calls.append((backend, source))

        try:
            with patch.object(runtime.policy_mod, "reload", side_effect=reload), patch.object(
                runtime.policy_mod, "name", return_value="smolvla"
            ):
                detail = await runtime._apply_policy_update(
                    {
                        "instruction": "place the block",
                        "paused": False,
                        "checkpoint": {
                            "id": "ckpt-new",
                            "name": "new policy",
                            "backend": "smolvla",
                            "source": "hf:example/new-policy",
                        },
                    }
                )
            self.assertEqual(calls, [("smolvla", "hf:example/new-policy")])
            self.assertEqual(runtime.state["checkpoint"]["id"], "ckpt-new")
            self.assertEqual(runtime.state["instruction"], "place the block")
            self.assertFalse(runtime.state["paused"])
            self.assertFalse(runtime.policy_applying)
            self.assertEqual(detail["embodimentId"], "vla-1")
            self.assertEqual(detail["channelId"], "policy")
        finally:
            runtime.state["checkpoint"] = previous_checkpoint
            runtime.state["instruction"] = previous_instruction
            runtime.state["paused"] = previous_paused
            runtime.state["policy_generation"] = previous_generation
            runtime.state["chunk"] = previous_chunk
            runtime.state["chunk_based_on"] = previous_chunk_based_on
            runtime.recorder.checkpoint = previous_recorder_checkpoint


if __name__ == "__main__":
    unittest.main()
