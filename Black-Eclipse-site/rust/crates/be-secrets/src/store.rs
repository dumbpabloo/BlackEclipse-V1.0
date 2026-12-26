//! Native OS credential store backends.
//!
//! On Windows, credentials are persisted in **Windows Credential Manager**
//! (`CredWriteW` / `CredReadW` / `CredDeleteW`) under `CRED_PERSIST_LOCAL_MACHINE`
//! scoped to `BlackEclipse/<channel>/<env_var>`. Zero extra crates required —
//! uses the already-cached `windows-sys` crate.

use std::collections::HashMap;
use std::sync::Mutex;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum StoreError {
    #[error("credential store error: {0}")]
    Backend(String),
}

/// Abstract credential persistence backend.
pub trait SecretStore: Send + Sync {
    fn get(&self, key: &str) -> Result<Option<String>, StoreError>;
    fn set(&self, key: &str, value: &str) -> Result<(), StoreError>;
    fn delete(&self, key: &str) -> Result<(), StoreError>;
}

/// In-memory store for deterministic unit tests and non-Windows dev fallbacks.
#[derive(Default)]
pub struct MemorySecretStore {
    inner: Mutex<HashMap<String, String>>,
}

impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }
}

impl SecretStore for MemorySecretStore {
    fn get(&self, key: &str) -> Result<Option<String>, StoreError> {
        let map = self
            .inner
            .lock()
            .map_err(|_| StoreError::Backend("lock poisoned".into()))?;
        Ok(map.get(key).cloned())
    }

    fn set(&self, key: &str, value: &str) -> Result<(), StoreError> {
        let mut map = self
            .inner
            .lock()
            .map_err(|_| StoreError::Backend("lock poisoned".into()))?;
        map.insert(key.to_string(), value.to_string());
        Ok(())
    }

    fn delete(&self, key: &str) -> Result<(), StoreError> {
        let mut map = self
            .inner
            .lock()
            .map_err(|_| StoreError::Backend("lock poisoned".into()))?;
        map.remove(key);
        Ok(())
    }
}

#[cfg(windows)]
mod win {
    use super::{SecretStore, StoreError};
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;
    use windows_sys::Win32::Foundation::{ERROR_NOT_FOUND, GetLastError};
    use windows_sys::Win32::Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE,
        CRED_TYPE_GENERIC,
    };

    /// Windows Credential Manager backend scoped by a target prefix
    /// (e.g. `"BlackEclipse/stable"`).
    pub struct WindowsCredentialStore {
        namespace: String,
    }

    impl WindowsCredentialStore {
        pub fn new(namespace: impl Into<String>) -> Self {
            Self {
                namespace: namespace.into(),
            }
        }

        fn target_name(&self, key: &str) -> Vec<u16> {
            let full = format!("{}/{}", self.namespace, key);
            OsStr::new(&full)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect()
        }
    }

    impl SecretStore for WindowsCredentialStore {
        fn get(&self, key: &str) -> Result<Option<String>, StoreError> {
            let target = self.target_name(key);
            let mut cred_ptr: *mut CREDENTIALW = ptr::null_mut();
            let ok = unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut cred_ptr) };
            if ok == 0 {
                let err = unsafe { GetLastError() };
                if err == ERROR_NOT_FOUND {
                    return Ok(None);
                }
                return Err(StoreError::Backend(format!("CredReadW failed: code {err}")));
            }
            if cred_ptr.is_null() {
                return Ok(None);
            }
            let result = unsafe {
                let cred = &*cred_ptr;
                if cred.CredentialBlob.is_null() || cred.CredentialBlobSize == 0 {
                    Ok(None)
                } else {
                    let bytes = std::slice::from_raw_parts(
                        cred.CredentialBlob,
                        cred.CredentialBlobSize as usize,
                    );
                    String::from_utf8(bytes.to_vec())
                        .map(Some)
                        .map_err(|e| StoreError::Backend(format!("invalid UTF-8 secret: {e}")))
                }
            };
            unsafe { CredFree(cred_ptr as *const _) };
            result
        }

        fn set(&self, key: &str, value: &str) -> Result<(), StoreError> {
            let mut target = self.target_name(key);
            let bytes = value.as_bytes();
            let mut blob = bytes.to_vec();
            let cred = CREDENTIALW {
                Flags: 0,
                Type: CRED_TYPE_GENERIC,
                TargetName: target.as_mut_ptr(),
                Comment: ptr::null_mut(),
                LastWritten: unsafe { std::mem::zeroed() },
                CredentialBlobSize: blob.len() as u32,
                CredentialBlob: blob.as_mut_ptr(),
                Persist: CRED_PERSIST_LOCAL_MACHINE,
                AttributeCount: 0,
                Attributes: ptr::null_mut(),
                TargetAlias: ptr::null_mut(),
                UserName: ptr::null_mut(),
            };
            let ok = unsafe { CredWriteW(&cred, 0) };
            if ok == 0 {
                let err = unsafe { GetLastError() };
                return Err(StoreError::Backend(format!("CredWriteW failed: code {err}")));
            }
            Ok(())
        }

        fn delete(&self, key: &str) -> Result<(), StoreError> {
            let target = self.target_name(key);
            let ok = unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) };
            if ok == 0 {
                let err = unsafe { GetLastError() };
                if err != ERROR_NOT_FOUND {
                    return Err(StoreError::Backend(format!("CredDeleteW failed: code {err}")));
                }
            }
            Ok(())
        }
    }
}

#[cfg(windows)]
pub use win::WindowsCredentialStore;

#[cfg(target_os = "macos")]
mod macos {
    use super::{SecretStore, StoreError};
    use std::io::Write;
    use std::process::{Command, Stdio};

    /// macOS Keychain backend using the built-in `/usr/bin/security` tool.
    /// Scoped by service `"BlackEclipse/<channel>"` and account `"<env_var>"`.
    /// Writes go through `security -i` on stdin so secret values never appear
    /// in the process argument list (`ps`).
    pub struct MacKeychainStore {
        service: String,
    }

    impl MacKeychainStore {
        pub fn new(service: impl Into<String>) -> Self {
            Self {
                service: service.into(),
            }
        }

        fn escape_arg(s: &str) -> String {
            let mut out = String::with_capacity(s.len() + 2);
            out.push('"');
            for ch in s.chars() {
                match ch {
                    '\\' => out.push_str("\\\\"),
                    '"' => out.push_str("\\\""),
                    _ => out.push(ch),
                }
            }
            out.push('"');
            out
        }
    }

    impl SecretStore for MacKeychainStore {
        fn get(&self, key: &str) -> Result<Option<String>, StoreError> {
            let output = Command::new("/usr/bin/security")
                .args([
                    "find-generic-password",
                    "-s",
                    &self.service,
                    "-a",
                    key,
                    "-w",
                ])
                .output()
                .map_err(|e| StoreError::Backend(format!("security failed to start: {e}")))?;
            if output.status.success() {
                let value = String::from_utf8_lossy(&output.stdout)
                    .trim_end_matches(&['\r', '\n'][..])
                    .to_string();
                return Ok(if value.is_empty() { None } else { Some(value) });
            }
            // Exit status 44 is errSecItemNotFound on macOS.
            if output.status.code() == Some(44) {
                return Ok(None);
            }
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            if stderr.to_lowercase().contains("could not be found") {
                return Ok(None);
            }
            Err(StoreError::Backend(format!(
                "Keychain read failed ({:?}): {stderr}",
                output.status.code()
            )))
        }

        fn set(&self, key: &str, value: &str) -> Result<(), StoreError> {
            let cmd_line = format!(
                "add-generic-password -U -s {} -a {} -w {}\n",
                Self::escape_arg(&self.service),
                Self::escape_arg(key),
                Self::escape_arg(value)
            );
            let mut child = Command::new("/usr/bin/security")
                .arg("-i")
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|e| StoreError::Backend(format!("security failed to start: {e}")))?;
            if let Some(mut stdin) = child.stdin.take() {
                stdin
                    .write_all(cmd_line.as_bytes())
                    .map_err(|e| StoreError::Backend(format!("Keychain write stdin failed: {e}")))?;
            }
            let output = child
                .wait_with_output()
                .map_err(|e| StoreError::Backend(format!("security wait failed: {e}")))?;
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                return Err(StoreError::Backend(format!(
                    "Keychain write failed ({:?}): {stderr}",
                    output.status.code()
                )));
            }
            Ok(())
        }

        fn delete(&self, key: &str) -> Result<(), StoreError> {
            let output = Command::new("/usr/bin/security")
                .args([
                    "delete-generic-password",
                    "-s",
                    &self.service,
                    "-a",
                    key,
                ])
                .output()
                .map_err(|e| StoreError::Backend(format!("security failed to start: {e}")))?;
            if output.status.success() || output.status.code() == Some(44) {
                return Ok(());
            }
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            if stderr.to_lowercase().contains("could not be found") {
                return Ok(());
            }
            Err(StoreError::Backend(format!(
                "Keychain delete failed ({:?}): {stderr}",
                output.status.code()
            )))
        }
    }
}

#[cfg(target_os = "macos")]
pub use macos::MacKeychainStore;
