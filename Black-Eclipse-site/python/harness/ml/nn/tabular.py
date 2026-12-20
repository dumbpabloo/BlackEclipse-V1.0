"""Tabular PyTorch architectures: upgraded MLP and Tabular ResNet."""

from __future__ import annotations

from typing import Any, Optional

import numpy as np

from .serialization import deserialize_state_dict, serialize_state_dict
from .trainer import train_torch_module


def _activation(name: str) -> Any:
    import torch.nn as nn  # noqa: PLC0415

    key = str(name or "gelu").lower()
    if key == "relu":
        return nn.ReLU()
    if key == "silu":
        return nn.SiLU()
    return nn.GELU()


def build_tabular_net(family: str, n_in: int, n_out: int, hp: dict[str, Any]) -> Any:
    import torch.nn as nn  # noqa: PLC0415

    hidden = [max(1, int(h)) for h in (hp.get("hiddenSizes") or [128, 64])]
    dropout = min(0.9, max(0.0, float(hp.get("dropout", 0.1))))
    norm_kind = str(hp.get("norm") or "layernorm").lower()
    act_name = str(hp.get("activation") or "gelu")

    if family == "torch_resnet":
        width = hidden[0]
        n_blocks = max(1, int(hp.get("nBlocks", len(hidden))))

        class _ResBlock(nn.Module):
            def __init__(self) -> None:
                super().__init__()
                self.norm1 = nn.LayerNorm(width)
                self.fc1 = nn.Linear(width, width)
                self.act = _activation(act_name)
                self.drop = nn.Dropout(dropout)
                self.fc2 = nn.Linear(width, width)

            def forward(self, x: Any) -> Any:
                h = self.norm1(x)
                h = self.drop(self.act(self.fc1(h)))
                h = self.fc2(h)
                return x + h

        return nn.Sequential(
            nn.Linear(n_in, width),
            *[_ResBlock() for _ in range(n_blocks)],
            nn.LayerNorm(width),
            _activation(act_name),
            nn.Linear(width, n_out),
        )

    # Upgraded torch_mlp
    layers: list[Any] = []
    prev = n_in
    for size in hidden:
        layers.append(nn.Linear(prev, size))
        if norm_kind == "layernorm":
            layers.append(nn.LayerNorm(size))
        elif norm_kind == "batchnorm":
            layers.append(nn.BatchNorm1d(size))
        layers.append(_activation(act_name))
        if dropout > 0:
            layers.append(nn.Dropout(dropout))
        prev = size
    layers.append(nn.Linear(prev, n_out))
    return nn.Sequential(*layers)


class TorchTabularAdapter:
    """Unified adapter for ``torch_mlp`` and ``torch_resnet``."""

    supports_proba = True

    def __init__(self, family: str, task: str, hp: dict[str, Any], seed: int) -> None:
        self.family = family
        self._task = task
        self._hp = dict(hp)
        self.seed = int(seed)
        self._net: Any = None
        self._n_features = 0
        self._n_classes = 0
        self.history_: list[dict[str, Any]] = []
        self.device_: str = "cpu"

    def fit(self, X: np.ndarray, y: np.ndarray) -> "TorchTabularAdapter":
        X = np.asarray(X, dtype=np.float32)
        self._n_features = int(X.shape[1])
        if self._task == "classification":
            yi = np.asarray(y).astype(int)
            self._n_classes = int(yi.max()) + 1
            out_dim = self._n_classes
        else:
            self._n_classes = 0
            out_dim = 1
        net = build_tabular_net(self.family, self._n_features, out_dim, self._hp)
        self._net, self.history_, self.device_ = train_torch_module(
            net, X, y, task=self._task, hp=self._hp, seed=self.seed
        )
        return self

    def _forward(self, X: np.ndarray) -> np.ndarray:
        import torch  # noqa: PLC0415

        self._net.eval()
        with torch.no_grad():
            return self._net(torch.as_tensor(np.asarray(X, dtype=np.float32))).cpu().numpy()

    def predict(self, X: np.ndarray) -> np.ndarray:
        out = self._forward(X)
        if self._task == "classification":
            return np.argmax(out, axis=1).astype(float)
        return np.asarray(out, dtype=float).reshape(-1)

    def predict_proba(self, X: np.ndarray) -> Optional[np.ndarray]:
        if self._task != "classification":
            return None
        out = self._forward(X)
        shifted = out - out.max(axis=1, keepdims=True)
        exp = np.exp(shifted)
        return exp / exp.sum(axis=1, keepdims=True)

    def feature_importances(self) -> Optional[np.ndarray]:
        return None

    def to_dict(self) -> dict[str, Any]:
        return {
            "family": self.family,
            "task": self._task,
            "hyperparameters": dict(self._hp),
            "seed": self.seed,
            "nFeatures": self._n_features,
            "nClasses": self._n_classes,
            "device": self.device_,
            "weights": serialize_state_dict(self._net.state_dict()),
        }

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> "TorchTabularAdapter":
        m = cls(str(d.get("family") or "torch_mlp"), str(d.get("task") or "regression"),
                d.get("hyperparameters") or {}, int(d.get("seed", 42)))
        m._n_features = int(d.get("nFeatures", 0))
        m._n_classes = int(d.get("nClasses", 0))
        out_dim = m._n_classes if m._task == "classification" else 1
        net = build_tabular_net(m.family, m._n_features, out_dim, m._hp)
        weights = d.get("weights") if isinstance(d.get("weights"), dict) else d
        net.load_state_dict(deserialize_state_dict(weights))
        net.eval()
        m._net = net
        return m


__all__ = ["TorchTabularAdapter", "build_tabular_net"]
