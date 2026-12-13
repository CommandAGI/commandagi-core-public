"""Modality-neutral source trigger admission shared by every Python realtime producer."""

from .gate import (
    MAX_RUNTIME_SOURCE_TRIGGERS,
    SourceTriggerGate,
    apply_source_trigger_config,
    frame_change_score,
    gate_data_message,
)
from .observation_match import (
    decode_observation,
    match_observation,
    valid_match_condition,
    valid_predicate,
)

__all__ = [
    "MAX_RUNTIME_SOURCE_TRIGGERS",
    "SourceTriggerGate",
    "apply_source_trigger_config",
    "decode_observation",
    "frame_change_score",
    "gate_data_message",
    "match_observation",
    "valid_match_condition",
    "valid_predicate",
]
