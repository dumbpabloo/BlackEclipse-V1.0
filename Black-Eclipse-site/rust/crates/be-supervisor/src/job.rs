//! Windows Job Object wrapper ensuring child processes (and their descendants)
//! are terminated automatically when the Rust supervisor exits or crashes.

#[cfg(windows)]
mod imp {
    use std::io;
    use std::ptr;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

    pub struct JobObject {
        handle: HANDLE,
    }

    // Win32 job object handles are safe to transfer across threads.
    unsafe impl Send for JobObject {}
    unsafe impl Sync for JobObject {}

    impl JobObject {
        pub fn new_kill_on_close() -> io::Result<Self> {
            let handle = unsafe { CreateJobObjectW(ptr::null(), ptr::null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }

            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;

            let ok = unsafe {
                SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const _,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if ok == 0 {
                let err = io::Error::last_os_error();
                unsafe { CloseHandle(handle) };
                return Err(err);
            }

            Ok(Self { handle })
        }

        pub fn assign_pid(&self, pid: u32) -> io::Result<()> {
            let proc_handle =
                unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid) };
            if proc_handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let ok = unsafe { AssignProcessToJobObject(self.handle, proc_handle) };
            let err = if ok == 0 {
                Some(io::Error::last_os_error())
            } else {
                None
            };
            unsafe { CloseHandle(proc_handle) };
            match err {
                Some(e) => Err(e),
                None => Ok(()),
            }
        }
    }

    impl Drop for JobObject {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.handle);
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use std::io;
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicU32, Ordering};

    /// Unix process-group handle. Pairs with `cmd.process_group(0)` in
    /// `spawn_with_job` so dropping the supervisor cleanly terminates the
    /// sidecar AND any child processes it spawned (e.g. uvicorn workers).
    pub struct JobObject {
        pgid: AtomicU32,
    }

    impl JobObject {
        pub fn new_kill_on_close() -> io::Result<Self> {
            Ok(Self {
                pgid: AtomicU32::new(0),
            })
        }

        pub fn assign_pid(&self, pid: u32) -> io::Result<()> {
            self.pgid.store(pid, Ordering::Release);
            Ok(())
        }
    }

    impl Drop for JobObject {
        fn drop(&mut self) {
            let pgid = self.pgid.load(Ordering::Acquire);
            if pgid == 0 {
                return;
            }
            let target = format!("-{pgid}");
            let _ = Command::new("kill")
                .args(["-TERM", "--", &target])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            std::thread::sleep(std::time::Duration::from_millis(200));
            let _ = Command::new("kill")
                .args(["-KILL", "--", &target])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }
}

pub use imp::JobObject;
