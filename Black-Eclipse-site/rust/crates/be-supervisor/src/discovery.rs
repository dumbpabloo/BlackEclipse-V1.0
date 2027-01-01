//! Python interpreter discovery and uvicorn `LaunchSpec` builder.
//!
//! Resolution order matches `scripts/setup-python.js` / `findPython()`:
//!   1. Explicit `BE_PYTHON` / `PYTHON` override
//!   2. Bundled embedded Python (`<root>/python/vendor/python.exe`)
//!   3. Workspace venv (`<root>/.venv/...` or `<root>/python/.venv/...`)
//!   4. System `python` / `python3` on `PATH`

use std::path::{Path, PathBuf};

use be_core::AppConfig;

use crate::LaunchSpec;

/// Discover a usable Python interpreter starting from `project_root`.
pub fn find_python(project_root: &Path) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("BE_PYTHON").or_else(|_| std::env::var("PYTHON")) {
        let p = PathBuf::from(explicit.trim());
        if p.is_file() {
            return Some(p);
        }
    }

    let candidates: &[PathBuf] = &[
        project_root.join("python").join("vendor").join("python.exe"),
        project_root.join("python").join("vendor").join("python"),
        // Vendored embedded/portable Python shipped by scripts/setup-python.js
        // and desktop-package.js (packaged app + repo checkout).
        project_root.join("scripts").join("vendor").join("python").join("python.exe"),
        project_root.join("scripts").join("vendor").join("python").join("bin").join("python3"),
        project_root.join("scripts").join("vendor").join("python").join("bin").join("python"),
        project_root.join(".venv").join("Scripts").join("python.exe"),
        project_root.join("python").join(".venv").join("Scripts").join("python.exe"),
        project_root.join(".venv").join("bin").join("python"),
        project_root.join("python").join(".venv").join("bin").join("python"),
    ];

    for c in candidates {
        if c.is_file() {
            return Some(c.clone());
        }
    }

    // Fallback: rely on PATH resolution when running uvicorn.
    if cfg!(windows) {
        Some(PathBuf::from("python"))
    } else {
        Some(PathBuf::from("python3"))
    }
}

/// Build the uvicorn `LaunchSpec` for `python/harness/main.py` using
/// channel config and non-overriding secrets exported from `be-secrets`.
pub fn build_uvicorn_launch_spec(
    project_root: &Path,
    cfg: &AppConfig,
    vault_env: Vec<(String, String)>,
) -> Option<LaunchSpec> {
    let py_dir = project_root.join("python");
    if !py_dir.is_dir() {
        return None;
    }
    let program = find_python(project_root)?;
    let args = vec![
        "-m".to_string(),
        "uvicorn".to_string(),
        "harness.main:app".to_string(),
        "--host".to_string(),
        cfg.harness.host.clone(),
        "--port".to_string(),
        cfg.harness.port.to_string(),
    ];

    let mut env = vault_env;
    env.push(("BE_DESKTOP_CHANNEL".to_string(), cfg.channel.id().to_string()));
    env.push(("BE_DATA_DIR".to_string(), cfg.data_dir.to_string_lossy().to_string()));
    env.push(("BE_DB_PATH".to_string(), cfg.jdds_db_path.to_string_lossy().to_string()));
    env.push(("HARNESS_CALLBACK_URL".to_string(), cfg.callback_url()));
    env.push(("HARNESS_PY_HOST".to_string(), cfg.harness.host.clone()));
    env.push(("HARNESS_PY_PORT".to_string(), cfg.harness.port.to_string()));
    // Memory defaults for the embedded Python harness:
    // OpenBLAS reserves ~32 MB private commit per CPU thread on Windows
    // (>350 MB on a 12-thread machine) just from `import numpy`. Capping
    // BLAS/OpenMP threads to 1 saves ~350 MB private memory while keeping
    // operator overrides respected.
    for (key, default_val) in [
        ("OPENBLAS_NUM_THREADS", "1"),
        ("OMP_NUM_THREADS", "1"),
        ("MKL_NUM_THREADS", "1"),
        ("NUMEXPR_NUM_THREADS", "1"),
    ] {
        if std::env::var_os(key).is_none() && !env.iter().any(|(k, _)| k == key) {
            env.push((key.to_string(), default_val.to_string()));
        }
    }
    if let Some(tok) = cfg.operator_token.as_ref() {
        env.push(("HARNESS_RUNTIME_OPERATOR_TOKEN".to_string(), tok.clone()));
    }

    Some(LaunchSpec {
        program,
        args,
        working_dir: py_dir,
        env,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use be_core::Channel;

    #[test]
    fn builds_uvicorn_launch_spec_with_channel_env() {
        let root = std::env::temp_dir().join(format!("be-sup-disc-{}", std::process::id()));
        let py_dir = root.join("python");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&py_dir).unwrap();

        let cfg = AppConfig::from_lookup(&root, |k| {
            if k == "BE_DESKTOP_CHANNEL" {
                Some("dev".to_string())
            } else {
                None
            }
        })
        .unwrap();
        assert_eq!(cfg.channel, Channel::Dev);

        let spec = build_uvicorn_launch_spec(
            &root,
            &cfg,
            vec![("OPENAI_API_KEY".to_string(), "sk-test-env".to_string())],
        )
        .unwrap();

        assert_eq!(spec.working_dir, py_dir);
        assert!(spec.args.contains(&"harness.main:app".to_string()));
        assert!(spec.args.contains(&"8768".to_string()));
        assert!(spec
            .env
            .iter()
            .any(|(k, v)| k == "HARNESS_CALLBACK_URL" && v == "http://127.0.0.1:3101"));
        assert!(spec
            .env
            .iter()
            .any(|(k, v)| k == "OPENAI_API_KEY" && v == "sk-test-env"));
        assert!(spec
            .env
            .iter()
            .any(|(k, v)| k == "OPENBLAS_NUM_THREADS" && v == "1"));
        assert!(spec
            .env
            .iter()
            .any(|(k, v)| k == "OMP_NUM_THREADS" && v == "1"));

        let _ = std::fs::remove_dir_all(&root);
    }
}
