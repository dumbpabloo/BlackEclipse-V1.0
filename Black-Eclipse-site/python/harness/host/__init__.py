"""Optional host profiles (W18 headless)."""

from .headless import HeadlessConfig, HeadlessHostError, config_from_env, enabled, validate

__all__ = ["HeadlessConfig", "HeadlessHostError", "config_from_env", "enabled", "validate"]
