"""Shared PyTorch training engine for tabular and sequence models.

Provides modern quantitative deep-learning hygiene:
  * AdamW with configurable weight decay
  * Chronological internal train/val split for early stopping (restores best weights)
  * Gradient clipping (maxGradNorm)
  * LR schedulers: ``cosine`` | ``reduce_on_plateau`` | ``none``
  * Optional CUDA AMP mixed precision
  * Per-epoch loss/LR history for the ML Lab `training_curve` figure
  * Cooperative cancellation/deadline check every epoch
"""

from __future__ import annotations

import copy
import time
from typing import Any, Callable, Optional

import numpy as np

from .device import detect_device


def train_torch_module(
    net: Any,
    X: np.ndarray,
    y: Optional[np.ndarray],
    *,
    task: str,
    hp: dict[str, Any],
    seed: int = 42,
    should_cancel: Optional[Callable[[], bool]] = None,
    deadline: Optional[float] = None,
) -> tuple[Any, list[dict[str, Any]], str]:
    """Train a PyTorch ``nn.Module`` and return ``(best_net, history, device)``."""
    import torch  # noqa: PLC0415
    import torch.nn as nn  # noqa: PLC0415

    torch.manual_seed(int(seed))
    rng = np.random.default_rng(int(seed))

    dev_info = detect_device(str(hp.get("device") or "auto"))
    device_name = dev_info["device"]
    device = torch.device(device_name)
    use_amp = bool(hp.get("amp", False)) and device_name == "cuda"

    X_arr = np.asarray(X, dtype=np.float32)
    n = X_arr.shape[0]
    val_fraction = float(hp.get("valFraction", 0.15))
    use_val = val_fraction > 0 and n >= 20
    if use_val:
        cut = max(4, min(n - 4, int(round(n * (1.0 - val_fraction)))))
        X_tr, X_va = X_arr[:cut], X_arr[cut:]
        y_tr = None if y is None else y[:cut]
        y_va = None if y is None else y[cut:]
    else:
        X_tr, X_va = X_arr, None
        y_tr, y_va = y, None

    is_cls = task == "classification"
    is_auto = task == "anomaly"
    if is_cls:
        y_tr_np = np.asarray(y_tr, dtype=np.int64)
        weight_t = None
        if str(hp.get("classWeight") or "none").lower() == "balanced" and y_tr_np.size > 0:
            n_cls = int(y_tr_np.max()) + 1
            counts = np.bincount(y_tr_np, minlength=n_cls).astype(np.float32)
            weights = np.where(counts > 0, y_tr_np.size / (n_cls * np.maximum(counts, 1.0)), 1.0)
            weight_t = torch.as_tensor(weights, dtype=torch.float32, device=device)
        loss_fn: Any = nn.CrossEntropyLoss(weight=weight_t)
        y_tr_t = torch.as_tensor(y_tr_np, device=device)
        y_va_t = torch.as_tensor(np.asarray(y_va, dtype=np.int64), device=device) if use_val else None
    elif is_auto:
        loss_fn = nn.MSELoss()
        y_tr_t = None
        y_va_t = None
    else:
        loss_fn = nn.MSELoss()
        y_tr_t = torch.as_tensor(np.asarray(y_tr, dtype=np.float32), device=device)
        y_va_t = torch.as_tensor(np.asarray(y_va, dtype=np.float32), device=device) if use_val else None

    net = net.to(device)
    lr = float(hp.get("lr", 1e-3))
    weight_decay = float(hp.get("weightDecay", 1e-4))
    max_grad_norm = float(hp.get("maxGradNorm", 1.0))
    epochs = max(1, int(hp.get("epochs", 60)))
    batch_size = max(1, int(hp.get("batchSize", 128)))
    patience = max(0, int(hp.get("patience", 12)))
    min_delta = float(hp.get("minDelta", 1e-5))
    sched_kind = str(hp.get("scheduler") or "cosine").lower()

    optimizer = torch.optim.AdamW(net.parameters(), lr=lr, weight_decay=weight_decay)
    scheduler: Any = None
    if sched_kind == "cosine":
        scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=epochs)
    elif sched_kind == "reduce_on_plateau" and use_val:
        scheduler = torch.optim.lr_scheduler.ReduceLROnPlateau(
            optimizer, mode="min", factor=0.5, patience=max(2, patience // 3)
        )

    scaler = torch.amp.GradScaler("cuda") if use_amp else None  # type: ignore[attr-defined]
    n_tr = X_tr.shape[0]
    best_val = float("inf")
    best_state = None
    stale = 0
    history: list[dict[str, Any]] = []

    X_va_t = torch.as_tensor(X_va, device=device) if (use_val and X_va is not None) else None

    for epoch in range(1, epochs + 1):
        if should_cancel is not None and should_cancel():
            raise InterruptedError("training cancelled")
        if deadline is not None and time.monotonic() > deadline:
            raise TimeoutError("training exceeded wall-clock budget")

        net.train()
        order = rng.permutation(n_tr)
        total_loss = 0.0
        batches = 0
        for start in range(0, n_tr, batch_size):
            idx = order[start:start + batch_size]
            xb = torch.as_tensor(X_tr[idx], device=device)
            optimizer.zero_grad(set_to_none=True)
            if use_amp and scaler is not None:
                with torch.amp.autocast("cuda"):  # type: ignore[attr-defined]
                    out = net(xb)
                    loss = (
                        loss_fn(out, xb)
                        if is_auto
                        else (loss_fn(out, y_tr_t[idx]) if is_cls else loss_fn(out.view(-1), y_tr_t[idx]))
                    )
                scaler.scale(loss).backward()
                if max_grad_norm > 0:
                    scaler.unscale_(optimizer)
                    nn.utils.clip_grad_norm_(net.parameters(), max_grad_norm)
                scaler.step(optimizer)
                scaler.update()
            else:
                out = net(xb)
                loss = (
                    loss_fn(out, xb)
                    if is_auto
                    else (loss_fn(out, y_tr_t[idx]) if is_cls else loss_fn(out.view(-1), y_tr_t[idx]))
                )
                loss.backward()
                if max_grad_norm > 0:
                    nn.utils.clip_grad_norm_(net.parameters(), max_grad_norm)
                optimizer.step()
            total_loss += float(loss.detach().cpu().item())
            batches += 1

        train_loss = total_loss / max(1, batches)
        val_loss = None
        if use_val and X_va_t is not None:
            net.eval()
            with torch.no_grad():
                vout = net(X_va_t)
                vloss = (
                    loss_fn(vout, X_va_t)
                    if is_auto
                    else (loss_fn(vout, y_va_t) if is_cls else loss_fn(vout.view(-1), y_va_t))
                )
                val_loss = float(vloss.detach().cpu().item())

        current_lr = float(optimizer.param_groups[0]["lr"])
        history.append({
            "epoch": epoch,
            "trainLoss": round(train_loss, 6),
            "valLoss": None if val_loss is None else round(val_loss, 6),
            "lr": current_lr,
        })

        if scheduler is not None:
            if sched_kind == "reduce_on_plateau" and val_loss is not None:
                scheduler.step(val_loss)
            elif sched_kind == "cosine":
                scheduler.step()

        if val_loss is not None and patience > 0:
            if val_loss < best_val - min_delta:
                best_val = val_loss
                best_state = copy.deepcopy(net.state_dict())
                stale = 0
            else:
                stale += 1
                if stale >= patience:
                    break

    if best_state is not None:
        net.load_state_dict(best_state)
    net.eval()
    return net.cpu(), history, device_name


__all__ = ["train_torch_module"]
