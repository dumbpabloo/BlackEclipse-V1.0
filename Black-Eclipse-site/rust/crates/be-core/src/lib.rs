//! Core configuration and channel definitions for BlackEclipse.
//!
//! Mirrors `scripts/lib/channels.js` and `src/lib/db.ts` so the Rust backend
//! and the existing Node.js front door agree on ports, data directories,
//! database paths, and the `HARNESS_PY_URL` remote split-brain guard.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const STABLE_APP_PORT: u16 = 3100;
pub const STABLE_HARNESS_PORT: u16 = 8767;
pub const DEV_APP_PORT: u16 = 3101;
pub const DEV_HARNESS_PORT: u16 = 8768;

/// The two desktop runtime channels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Channel {
    Stable,
    Dev,
}

impl Channel {
    /// Normalize any caller string to a channel. Unknown values default to `Stable`,
    /// matching `channelFor()` in `scripts/lib/channels.js`.
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            Some("dev") => Self::Dev,
            _ => Self::Stable,
        }
    }

    pub fn from_env() -> Self {
        let raw = std::env::var("BE_DESKTOP_CHANNEL").ok();
        Self::parse(raw.as_deref())
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Stable => "stable",
            Self::Dev => "dev",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Stable => "Stable",
            Self::Dev => "Dev",
        }
    }

    pub fn shell_name(self) -> &'static str {
        match self {
            Self::Stable => "Black Eclipse.exe",
            Self::Dev => "Black Eclipse Dev.exe",
        }
    }

    pub fn default_app_port(self) -> u16 {
        match self {
            Self::Stable => STABLE_APP_PORT,
            Self::Dev => DEV_APP_PORT,
        }
    }

    pub fn default_harness_port(self) -> u16 {
        match self {
            Self::Stable => STABLE_HARNESS_PORT,
            Self::Dev => DEV_HARNESS_PORT,
        }
    }
}

/// Shared runtime target describing where the Python harness lives.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HarnessTarget {
    pub base_url: String,
    pub host: String,
    pub port: u16,
    /// True when the operator explicitly set `HARNESS_PY_URL`.
    /// A remote/explicit target must never fall back to spawning a local sidecar
    /// (split-brain guard).
    pub remote: bool,
}

impl HarnessTarget {
    pub fn local(host: &str, port: u16) -> Self {
        let clean_host = if host.trim().is_empty() {
            "127.0.0.1"
        } else {
            host.trim()
        };
        Self {
            base_url: format!("http://{clean_host}:{port}"),
            host: clean_host.to_string(),
            port,
            remote: false,
        }
    }

    pub fn from_explicit_url(raw: &str) -> Result<Self, CoreError> {
        let trimmed = raw.trim().trim_end_matches('/');
        if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
            return Err(CoreError::InvalidConfig(format!(
                "HARNESS_PY_URL must start with http:// or https://, got '{trimmed}'"
            )));
        }
        let after_scheme = trimmed
            .strip_prefix("http://")
            .or_else(|| trimmed.strip_prefix("https://"))
            .unwrap_or(trimmed);
        let authority = after_scheme.split('/').next().unwrap_or("");
        let default_port: u16 = if trimmed.starts_with("https://") {
            443
        } else {
            80
        };
        let (host, port) = if let Some((h, p)) = authority.rsplit_once(':') {
            let parsed = p.parse::<u16>().map_err(|_| {
                CoreError::InvalidConfig(format!("invalid port in HARNESS_PY_URL: '{trimmed}'"))
            })?;
            (h.to_string(), parsed)
        } else {
            (authority.to_string(), default_port)
        };
        if host.is_empty() {
            return Err(CoreError::InvalidConfig(format!(
                "missing host in HARNESS_PY_URL: '{trimmed}'"
            )));
        }
        Ok(Self {
            base_url: trimmed.to_string(),
            host,
            port,
            remote: true,
        })
    }

    pub fn should_spawn_local(&self) -> bool {
        !self.remote
    }
}

/// Resolved configuration for a BlackEclipse desktop backend instance.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppConfig {
    pub channel: Channel,
    pub app_port: u16,
    pub harness: HarnessTarget,
    pub data_dir: PathBuf,
    pub jdds_db_path: PathBuf,
    pub operator_token: Option<String>,
}

impl AppConfig {
    /// Resolve configuration from environment variables and an explicit project root.
    pub fn from_env_with_root(root: impl AsRef<Path>) -> Result<Self, CoreError> {
        let get = |k: &str| std::env::var(k).ok();
        Self::from_lookup(root.as_ref(), get)
    }

    /// Pure resolution helper for deterministic unit testing without mutating env vars.
    pub fn from_lookup<F>(root: &Path, lookup: F) -> Result<Self, CoreError>
    where
        F: Fn(&str) -> Option<String>,
    {
        let channel = Channel::parse(lookup("BE_DESKTOP_CHANNEL").as_deref());

        let app_port = match channel {
            Channel::Stable => parse_port(lookup("BE_STABLE_PORT"))
                .or_else(|| parse_port(lookup("BE_DESKTOP_PORT")))
                .unwrap_or(channel.default_app_port()),
            Channel::Dev => {
                parse_port(lookup("BE_DEV_DESKTOP_PORT")).unwrap_or(channel.default_app_port())
            }
        };

        let harness = if let Some(explicit) = non_empty(lookup("HARNESS_PY_URL")) {
            HarnessTarget::from_explicit_url(&explicit)?
        } else {
            let host = non_empty(lookup("HARNESS_PY_HOST")).unwrap_or_else(|| "127.0.0.1".into());
            let port = match channel {
                Channel::Stable => parse_port(lookup("BE_STABLE_HARNESS_PORT"))
                    .or_else(|| parse_port(lookup("HARNESS_PY_PORT")))
                    .unwrap_or(channel.default_harness_port()),
                Channel::Dev => parse_port(lookup("BE_DEV_DESKTOP_HARNESS_PORT"))
                    .or_else(|| parse_port(lookup("HARNESS_PY_PORT")))
                    .unwrap_or(channel.default_harness_port()),
            };
            HarnessTarget::local(&host, port)
        };

        let data_dir = if let Some(custom) = non_empty(lookup("BE_DATA_DIR")) {
            PathBuf::from(custom)
        } else {
            match channel {
                Channel::Stable => root.to_path_buf(),
                Channel::Dev => root.join(".black-eclipse").join("desktop-dev"),
            }
        };

        let jdds_db_path = if let Some(custom_db) = non_empty(lookup("BE_DB_PATH")) {
            PathBuf::from(custom_db)
        } else {
            data_dir.join("jdds.db")
        };

        let operator_token = non_empty(lookup("HARNESS_RUNTIME_OPERATOR_TOKEN"));

        Ok(Self {
            channel,
            app_port,
            harness,
            data_dir,
            jdds_db_path,
            operator_token,
        })
    }

    pub fn app_bind_addr(&self) -> String {
        format!("127.0.0.1:{}", self.app_port)
    }

    pub fn callback_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.app_port)
    }
}

fn non_empty(val: Option<String>) -> Option<String> {
    val.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn parse_port(val: Option<String>) -> Option<u16> {
    non_empty(val)?.parse::<u16>().ok().filter(|&p| p > 0)
}

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("invalid configuration: {0}")]
    InvalidConfig(String),
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn env_of(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect();
        move |k| map.get(k).cloned()
    }

    #[test]
    fn stable_defaults_match_channels_js() {
        let root = Path::new("C:/repo");
        let cfg = AppConfig::from_lookup(root, env_of(&[])).unwrap();
        assert_eq!(cfg.channel, Channel::Stable);
        assert_eq!(cfg.app_port, 3100);
        assert_eq!(cfg.harness.port, 8767);
        assert_eq!(cfg.harness.base_url, "http://127.0.0.1:8767");
        assert!(cfg.harness.should_spawn_local());
        assert_eq!(cfg.data_dir, root);
        assert_eq!(cfg.jdds_db_path, root.join("jdds.db"));
        assert_eq!(cfg.callback_url(), "http://127.0.0.1:3100");
    }

    #[test]
    fn dev_channel_uses_isolated_ports_and_data_dir() {
        let root = Path::new("C:/repo");
        let cfg = AppConfig::from_lookup(root, env_of(&[("BE_DESKTOP_CHANNEL", "dev")])).unwrap();
        assert_eq!(cfg.channel, Channel::Dev);
        assert_eq!(cfg.app_port, 3101);
        assert_eq!(cfg.harness.port, 8768);
        assert_eq!(cfg.data_dir, root.join(".black-eclipse").join("desktop-dev"));
        assert_eq!(
            cfg.jdds_db_path,
            root.join(".black-eclipse").join("desktop-dev").join("jdds.db")
        );
    }

    #[test]
    fn explicit_harness_url_enables_remote_split_brain_guard() {
        let root = Path::new("C:/repo");
        let cfg = AppConfig::from_lookup(
            root,
            env_of(&[("HARNESS_PY_URL", "https://host.example:9443/")]),
        )
        .unwrap();
        assert!(cfg.harness.remote);
        assert!(!cfg.harness.should_spawn_local());
        assert_eq!(cfg.harness.base_url, "https://host.example:9443");
        assert_eq!(cfg.harness.host, "host.example");
        assert_eq!(cfg.harness.port, 9443);
    }

    #[test]
    fn be_db_path_overrides_only_jdds_db() {
        let root = Path::new("C:/repo");
        let cfg = AppConfig::from_lookup(
            root,
            env_of(&[
                ("BE_DESKTOP_CHANNEL", "dev"),
                ("BE_DB_PATH", "D:/vault/shared-jdds.db"),
            ]),
        )
        .unwrap();
        assert_eq!(cfg.data_dir, root.join(".black-eclipse").join("desktop-dev"));
        assert_eq!(cfg.jdds_db_path, PathBuf::from("D:/vault/shared-jdds.db"));
    }

    #[test]
    fn invalid_harness_url_is_rejected() {
        let err = HarnessTarget::from_explicit_url("ftp://localhost:8767").unwrap_err();
        assert!(err.to_string().contains("http://"));
    }
}
