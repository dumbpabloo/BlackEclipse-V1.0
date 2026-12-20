"""Modular PyTorch deep-learning package for the ML Research Lab."""

from .device import detect_device
from .serialization import deserialize_state_dict, serialize_state_dict
from .sequence import TorchAutoencoderAdapter, TorchSequenceAdapter
from .tabular import TorchTabularAdapter
from .trainer import train_torch_module

__all__ = [
    "TorchAutoencoderAdapter",
    "TorchSequenceAdapter",
    "TorchTabularAdapter",
    "detect_device",
    "deserialize_state_dict",
    "serialize_state_dict",
    "train_torch_module",
]
