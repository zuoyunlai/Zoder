use std::path::PathBuf;

#[allow(dead_code)]
fn parse_pid_file(contents: &str) -> Option<(u32, PathBuf)> {
    let mut lines = contents.lines();
    let pid = lines.next()?.trim().parse().ok()?;
    let path = lines.next()?.trim();
    if path.is_empty() {
        None
    } else {
        Some((pid, PathBuf::from(path)))
    }
}

#[cfg(windows)]
mod windows {
    use std::ffi::c_void;
    use std::fs;
    use std::io;
    use std::mem::zeroed;
    use std::os::windows::io::AsRawHandle;
    use std::path::{Path, PathBuf};
    use std::process::Child;

    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        CreateMutexW, OpenProcess, QueryFullProcessImageNameW, TerminateProcess,
        WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowW, MessageBoxW, SetForegroundWindow, ShowWindow, MB_ICONERROR, MB_OK, SW_RESTORE,
    };

    const SYNCHRONIZE: u32 = 0x0010_0000;

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn ensure_single_instance() -> bool {
        let name = wide("Local\\Zoder.SingleInstance");
        let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
        if handle.is_null() {
            return true;
        }
        if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
            unsafe { CloseHandle(handle) };
            focus_existing_window();
            return false;
        }
        true
    }

    fn focus_existing_window() {
        let title = wide("Zoder");
        let window = unsafe { FindWindowW(std::ptr::null(), title.as_ptr()) };
        if !window.is_null() {
            unsafe {
                ShowWindow(window, SW_RESTORE);
                SetForegroundWindow(window);
            }
        }
    }

    pub fn show_error_dialog(title: &str, message: &str) {
        let title = wide(title);
        let message = wide(message);
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                message.as_ptr(),
                title.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
    }

    fn process_image_path(handle: HANDLE) -> Option<String> {
        let mut buffer = [0u16; 32768];
        let mut length = buffer.len() as u32;
        let ok = unsafe { QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut length) };
        if ok == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buffer[..length as usize]))
    }

    pub(super) fn image_matches(image: &str, expected: &Path) -> bool {
        if expected
            .parent()
            .is_some_and(|parent| !parent.as_os_str().is_empty())
        {
            // A recorded absolute path must match exactly; falling back to
            // the file name could kill an unrelated recycled PID.
            return image.eq_ignore_ascii_case(expected.to_string_lossy().as_ref());
        }
        let expected_name = expected
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default();
        let image_name = Path::new(image)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default();
        image_name.eq_ignore_ascii_case(expected_name)
            || image_name.eq_ignore_ascii_case(&format!("{expected_name}.exe"))
    }

    fn kill_matching_process(pid: u32, expected: &Path) {
        if pid == std::process::id() {
            return;
        }
        let access = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | SYNCHRONIZE;
        let handle = unsafe { OpenProcess(access, 0, pid) };
        if handle.is_null() {
            return;
        }

        let matches =
            process_image_path(handle).is_some_and(|image| image_matches(&image, expected));

        if matches {
            unsafe {
                TerminateProcess(handle, 1);
                WaitForSingleObject(handle, 2000);
            }
        }
        unsafe { CloseHandle(handle) };
    }

    pub fn kill_stale_sidecar(pid_file: &Path) -> io::Result<()> {
        let temporary = PathBuf::from(format!("{}.tmp", pid_file.display()));
        let _ = fs::remove_file(temporary);
        let contents = match fs::read_to_string(pid_file) {
            Ok(contents) => contents,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error),
        };
        if let Some((pid, expected)) = super::parse_pid_file(&contents) {
            kill_matching_process(pid, &expected);
        }
        let _ = fs::remove_file(pid_file);
        Ok(())
    }

    pub fn record_sidecar_pid(pid_file: &Path, child: &Child, expected: &Path) -> io::Result<()> {
        if let Some(parent) = pid_file.parent() {
            fs::create_dir_all(parent)?;
        }
        let value = format!("{}\n{}\n", child.id(), expected.display());
        let temporary = PathBuf::from(format!("{}.tmp", pid_file.display()));
        fs::write(&temporary, &value)?;
        let _ = fs::remove_file(pid_file);
        if fs::rename(&temporary, pid_file).is_err() {
            fs::write(pid_file, value)?;
            let _ = fs::remove_file(&temporary);
        }
        Ok(())
    }

    pub fn clear_sidecar_pid(pid_file: &Path) {
        let _ = fs::remove_file(pid_file);
    }

    pub fn keep_sidecar_alive_with_app(child: &Child) -> Option<usize> {
        let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if job.is_null() {
            return None;
        }

        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let configured = unsafe {
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if configured == 0 {
            unsafe { CloseHandle(job) };
            return None;
        }

        let assigned = unsafe { AssignProcessToJobObject(job, child.as_raw_handle() as HANDLE) };
        if assigned == 0 {
            unsafe { CloseHandle(job) };
            return None;
        }

        Some(job as usize)
    }

    pub fn close_sidecar_job(job: Option<usize>) {
        if let Some(job) = job {
            unsafe { CloseHandle(job as HANDLE) };
        }
    }
}

#[cfg(not(windows))]
mod fallback {
    use std::fs;
    use std::io;
    use std::path::{Path, PathBuf};
    use std::process::Child;

    pub fn ensure_single_instance() -> bool {
        true
    }

    pub fn show_error_dialog(title: &str, message: &str) {
        eprintln!("{title}: {message}");
    }

    pub fn kill_stale_sidecar(pid_file: &Path) -> io::Result<()> {
        let temporary = PathBuf::from(format!("{}.tmp", pid_file.display()));
        let _ = fs::remove_file(temporary);
        match fs::remove_file(pid_file) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        }
    }

    pub fn record_sidecar_pid(pid_file: &Path, child: &Child, expected: &Path) -> io::Result<()> {
        if let Some(parent) = pid_file.parent() {
            fs::create_dir_all(parent)?;
        }
        let value = format!("{}\n{}\n", child.id(), expected.display());
        let temporary = PathBuf::from(format!("{}.tmp", pid_file.display()));
        fs::write(&temporary, &value)?;
        let _ = fs::remove_file(pid_file);
        if fs::rename(&temporary, pid_file).is_err() {
            fs::write(pid_file, value)?;
            let _ = fs::remove_file(&temporary);
        }
        Ok(())
    }

    pub fn clear_sidecar_pid(pid_file: &Path) {
        let _ = fs::remove_file(pid_file);
    }

    pub fn keep_sidecar_alive_with_app(_child: &Child) -> Option<usize> {
        None
    }

    pub fn close_sidecar_job(_job: Option<usize>) {}
}

#[cfg(windows)]
pub use windows::*;

#[cfg(not(windows))]
pub use fallback::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_pid_file() {
        assert_eq!(
            parse_pid_file("123\nC:\\Tools\\goose.exe\n"),
            Some((123, PathBuf::from("C:\\Tools\\goose.exe")))
        );
        assert_eq!(parse_pid_file("nope\n"), None);
        assert_eq!(parse_pid_file(""), None);
    }

    #[cfg(windows)]
    #[test]
    fn matches_only_the_recorded_executable_path() {
        use std::path::Path;

        let expected = PathBuf::from(r"C:\Tools\zoder-engine.exe");
        assert!(windows::image_matches(r"C:\TOOLS\ZODER-ENGINE.EXE", &expected));
        assert!(!windows::image_matches(
            r"D:\Other\zoder-engine.exe",
            &expected
        ));
        assert!(windows::image_matches(
            r"C:\Tools\goose.exe",
            Path::new("goose")
        ));
        assert!(!windows::image_matches(
            r"C:\Tools\other.exe",
            Path::new("goose")
        ));
    }

    #[cfg(windows)]
    use std::fs;
    #[cfg(windows)]
    use std::process::{Child, Command, Stdio};

    #[cfg(windows)]
    fn temp_dir(name: &str) -> PathBuf {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("zoder-platform-{name}-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(windows)]
    fn system32(name: &str) -> PathBuf {
        PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string()))
            .join("System32")
            .join(name)
    }

    #[cfg(windows)]
    struct KillOnDrop(Child);

    #[cfg(windows)]
    impl Drop for KillOnDrop {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    #[cfg(windows)]
    fn spawn_ping() -> KillOnDrop {
        let child = Command::new(system32("ping.exe"))
            .args(["-n", "60", "127.0.0.1"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        KillOnDrop(child)
    }

    #[cfg(windows)]
    #[test]
    fn records_and_clears_sidecar_pid() {
        let dir = temp_dir("record");
        let pid_file = dir.join("goose-sidecar.pid");
        let child = spawn_ping();
        let expected = system32("ping.exe");

        record_sidecar_pid(&pid_file, &child.0, &expected).unwrap();
        let contents = fs::read_to_string(&pid_file).unwrap();
        assert!(contents.starts_with(&child.0.id().to_string()));

        clear_sidecar_pid(&pid_file);
        assert!(!pid_file.exists());
        fs::remove_dir_all(dir).ok();
    }

    #[cfg(windows)]
    #[test]
    fn kills_a_matching_stale_sidecar() {
        let dir = temp_dir("kill");
        let pid_file = dir.join("goose-sidecar.pid");
        let mut child = spawn_ping();
        let expected = system32("ping.exe");

        record_sidecar_pid(&pid_file, &child.0, &expected).unwrap();
        kill_stale_sidecar(&pid_file).unwrap();

        assert!(child.0.try_wait().unwrap().is_some());
        assert!(!pid_file.exists());
        fs::remove_dir_all(dir).ok();
    }

    #[cfg(windows)]
    #[test]
    fn leaves_non_matching_processes_alone() {
        let dir = temp_dir("skip");
        let pid_file = dir.join("goose-sidecar.pid");
        let mut child = spawn_ping();
        let expected = system32("notepad.exe");

        record_sidecar_pid(&pid_file, &child.0, &expected).unwrap();
        kill_stale_sidecar(&pid_file).unwrap();

        assert!(child.0.try_wait().unwrap().is_none());
        assert!(!pid_file.exists());
        fs::remove_dir_all(dir).ok();
    }
}
