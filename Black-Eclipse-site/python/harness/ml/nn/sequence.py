"""Sequence & Autoencoder PyTorch models for financial time series.

Supports:
  * ``torch_gru``         — Multi-layer GRU encoder + linear head
  * ``torch_lstm``        — Multi-layer LSTM encoder + linear head
  * ``torch_tcn``         — Dilated causal 1-D convolutional network
  * ``torch_transformer`` — Lightweight encoder-only temporal Transformer
  * ``torch_autoencoder`` — Unsupervised reconstruction-error anomaly detector
"""

from __future__ import annotations

from typing import Any, Optional

import numpy as np

from .serialization import deserialize_state_dict, serialize_state_dict
from .trainer import train_torch_module


def _ensure_3d(X: np.ndarray, lookback: int) -> np.ndarray:
    """Accept either (N, T, F) sequences or (N, F) matrices (creates trailing view)."""
    arr = np.asarray(X, dtype=np.float32)
    if arr.ndim == 3:
        return arr
    if arr.ndim == 2:
        lb = max(1, int(lookback))
        if lb == 1 or arr.shape[0] < lb:
            return arr[:, None, :]
        # Build left-padded causal rolling windows so output length matches input rows.
        n, f = arr.shape
        out = np.empty((n, lb, f), dtype=np.float32)
        pad = np.repeat(arr[:1], lb - 1, axis=0)
        padded = np.vstack([pad, arr])
        for i in range(n):
            out[i] = padded[i:i + lb]
        return out
    raise ValueError(f"sequence model expects 2-D or 3-D array, got {arr.ndim}-D")


def build_sequence_net(family: str, n_in: int, n_out: int, hp: dict[str, Any]) -> Any:
    import torch.nn as nn  # noqa: PLC0415

    hidden = max(8, int(hp.get("hiddenSize", 64)))
    n_layers = max(1, int(hp.get("nLayers", 2)))
    dropout = min(0.8, max(0.0, float(hp.get("dropout", 0.1))))

    if family in ("torch_gru", "torch_lstm"):
        rnn_cls = nn.GRU if family == "torch_gru" else nn.LSTM

        class _RNNHead(nn.Module):
            def __init__(self) -> None:
                super().__init__()
                self.rnn = rnn_cls(
                    input_size=n_in,
                    hidden_size=hidden,
                    num_layers=n_layers,
                    batch_first=True,
                    dropout=(dropout if n_layers > 1 else 0.0),
                )
                self.norm = nn.LayerNorm(hidden)
                self.head = nn.Linear(hidden, n_out)

            def forward(self, x: Any) -> Any:
                out, _ = self.rnn(x)
                return self.head(self.norm(out[:, -1, :]))

        return _RNNHead()

    if family == "torch_tcn":
        kernel_size = max(2, int(hp.get("kernelSize", 3)))

        class _CausalConvBlock(nn.Module):
            def __init__(self, in_ch: int, out_ch: int, dilation: int) -> None:
                super().__init__()
                self.pad = (kernel_size - 1) * dilation
                self.conv = nn.Conv1d(in_ch, out_ch, kernel_size, dilation=dilation)
                self.act = nn.GELU()
                self.drop = nn.Dropout(dropout)
                self.res = nn.Conv1d(in_ch, out_ch, 1) if in_ch != out_ch else nn.Identity()

            def forward(self, x: Any) -> Any:
                h = nn.functional.pad(x, (self.pad, 0))
                h = self.drop(self.act(self.conv(h)))
                return h + self.res(x)

        class _TCN(nn.Module):
            def __init__(self) -> None:
                super().__init__()
                blocks = []
                in_ch = n_in
                for i in range(n_layers):
                    blocks.append(_CausalConvBlock(in_ch, hidden, dilation=2 ** i))
                    in_ch = hidden
                self.net = nn.Sequential(*blocks)
                self.norm = nn.LayerNorm(hidden)
                self.head = nn.Linear(hidden, n_out)

            def forward(self, x: Any) -> Any:
                h = self.net(x.transpose(1, 2))[:, :, -1]
                return self.head(self.norm(h))

        return _TCN()

    if family == "torch_transformer":
        n_heads = max(1, int(hp.get("nHeads", 4)))
        if hidden % n_heads != 0:
            hidden = ((hidden // n_heads) + 1) * n_heads

        class _TemporalTransformer(nn.Module):
            def __init__(self) -> None:
                super().__init__()
                self.proj = nn.Linear(n_in, hidden)
                layer = nn.TransformerEncoderLayer(
                    d_model=hidden,
                    nhead=n_heads,
                    dim_feedforward=hidden * 2,
                    dropout=dropout,
                    activation="gelu",
                    batch_first=True,
                )
                self.encoder = nn.TransformerEncoder(layer, num_layers=n_layers)
                self.norm = nn.LayerNorm(hidden)
                self.head = nn.Linear(hidden, n_out)

            def forward(self, x: Any) -> Any:
                h = self.encoder(self.proj(x))
                return self.head(self.norm(h[:, -1, :]))

        return _TemporalTransformer()

    if family == "torch_autoencoder":
        latent = max(2, int(hp.get("latentDim", max(2, n_in // 2))))
        return nn.Sequential(
            nn.Linear(n_in, hidden),
            nn.GELU(),
            nn.Linear(hidden, latent),
            nn.GELU(),
            nn.Linear(latent, hidden),
            nn.GELU(),
            nn.Linear(hidden, n_in),
        )

    raise ValueError(f"unknown torch sequence family {family!r}")


class TorchSequenceAdapter:
    """Adapter for ``torch_gru``, ``torch_lstm``, ``torch_tcn``, ``torch_transformer``."""

    supports_proba = True

    def __init__(self, family: str, task: str, hp: dict[str, Any], seed: int) -> None:
        self.family = family
        self._task = task
        self._hp = dict(hp)
        self.seed = int(seed)
        self._lookback = max(1, int(hp.get("lookback", 16)))
        self._net: Any = None
        self._n_features = 0
        self._n_classes = 0
        self.history_: list[dict[str, Any]] = []
        self.device_: str = "cpu"

    def fit(self, X: np.ndarray, y: np.ndarray) -> "TorchSequenceAdapter":
        X3 = _ensure_3d(X, self._lookback)
        self._n_features = int(X3.shape[2])
        if self._task == "classification":
            yi = np.asarray(y).astype(int)
            self._n_classes = int(yi.max()) + 1
            out_dim = self._n_classes
        else:
            self._n_classes = 0
            out_dim = 1
        net = build_sequence_net(self.family, self._n_features, out_dim, self._hp)
        self._net, self.history_, self.device_ = train_torch_module(
            net, X3, y, task=self._task, hp=self._hp, seed=self.seed
        )
        return self

    def _forward(self, X: np.ndarray) -> np.ndarray:
        import torch  # noqa: PLC0415

        X3 = _ensure_3d(X, self._lookback)
        self._net.eval()
        with torch.no_grad():
            return self._net(torch.as_tensor(X3)).cpu().numpy()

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
            "lookback": self._lookback,
            "nFeatures": self._n_features,
            "nClasses": self._n_classes,
            "device": self.device_,
            "weights": serialize_state_dict(self._net.state_dict()),
        }

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> "TorchSequenceAdapter":
        m = cls(str(d.get("family")), str(d.get("task") or "regression"),
                d.get("hyperparameters") or {}, int(d.get("seed", 42)))
        m._lookback = int(d.get("lookback", m._lookback))
        m._n_features = int(d.get("nFeatures", 0))
        m._n_classes = int(d.get("nClasses", 0))
        out_dim = m._n_classes if m._task == "classification" else 1
        net = build_sequence_net(m.family, m._n_features, out_dim, m._hp)
        weights = d.get("weights") if isinstance(d.get("weights"), dict) else d
        net.load_state_dict(deserialize_state_dict(weights))
        net.eval()
        m._net = net
        return m


class TorchAutoencoderAdapter:
    """Unsupervised autoencoder anomaly detector (reconstruction MSE quantile)."""

    family = "torch_autoencoder"
    supports_proba = False
    _task = "anomaly"

    def __init__(self, hp: dict[str, Any], seed: int) -> None:
        self._hp = dict(hp)
        self.seed = int(seed)
        self.contamination = min(0.49, max(0.001, float(hp.get("contamination", 0.05))))
        self._net: Any = None
        self._n_features = 0
        self.threshold_: float = 0.0
        self.history_: list[dict[str, Any]] = []
        self.device_: str = "cpu"

    def fit(self, X: np.ndarray, y: Optional[np.ndarray] = None) -> "TorchAutoencoderAdapter":
        arr = np.asarray(X, dtype=np.float32)
        self._n_features = int(arr.shape[1])
        net = build_sequence_net(self.family, self._n_features, self._n_features, self._hp)
        self._net, self.history_, self.device_ = train_torch_module(
            net, arr, None, task="anomaly", hp=self._hp, seed=self.seed
        )
        scores = self.score(arr)
        self.threshold_ = float(np.quantile(scores, 1.0 - self.contamination))
        return self

    def score(self, X: np.ndarray) -> np.ndarray:
        import torch  # noqa: PLC0415

        arr = np.asarray(X, dtype=np.float32)
        self._net.eval()
        with torch.no_grad():
            recon = self._net(torch.as_tensor(arr)).cpu().numpy()
        return np.mean((arr - recon) ** 2, axis=1)

    def predict(self, X: np.ndarray) -> np.ndarray:
        return (self.score(X) > self.threshold_).astype(float)

    def predict_proba(self, X: np.ndarray) -> Optional[np.ndarray]:
        return None

    def feature_importances(self) -> Optional[np.ndarray]:
        return None

    def to_dict(self) -> dict[str, Any]:
        return {
            "family": self.family,
            "task": "anomaly",
            "hyperparameters": dict(self._hp),
            "seed": self.seed,
            "contamination": self.contamination,
            "threshold": self.threshold_,
            "nFeatures": self._n_features,
            "device": self.device_,
            "weights": serialize_state_dict(self._net.state_dict()),
        }

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> "TorchAutoencoderAdapter":
        m = cls(d.get("hyperparameters") or {}, int(d.get("seed", 42)))
        m.contamination = float(d.get("contamination", m.contamination))
        m.threshold_ = float(d.get("threshold", 0.0))
        m._n_features = int(d.get("nFeatures", 0))
        net = build_sequence_net(m.family, m._n_features, m._n_features, m._hp)
        weights = d.get("weights") if isinstance(d.get("weights"), dict) else d
        net.load_state_dict(deserialize_state_dict(weights))
        net.eval()
        m._net = net
        return m


__all__ = ["TorchAutoencoderAdapter", "TorchSequenceAdapter", "build_sequence_net"]
