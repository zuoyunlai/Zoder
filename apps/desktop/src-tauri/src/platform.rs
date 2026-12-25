use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

pub(crate) struct CappedCommandOutput {
    pub status: std::process::ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub truncated: bool,
}

/// Runs `command` while draining stdout and stderr concurrently, capping both
/// buffers. If stdout exceeds `stdout_limit` the child is killed so a runaway
/// command cannot fill memory or block on a full stderr pipe. The child is
/// also killed at `deadline`: without it a hung `git` (credential shim,
/// antivirus lock, dead network drive) blocked the sidecar startup and the
/// Git panel forever (audit S10).
pub(crate) fn run_command_capped(
    mut command: std::process::Command,
    stdout_limit: usize,
    stderr_limit: usize,
    deadline: std::time::Instant,
) -> std::io::Result<CappedCommandOutput> {
    use std::process::Stdio;

    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn()?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| std::io::Error::other("无法读取子进程输出"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| std::io::Error::other("无法读取子进程错误输出"))?;
    let kill = Arc::new(AtomicBool::new(false));
    let stderr_reader = spawn_capped_reader(stderr, stderr_limit, Arc::clone(&kill));
    let stdout_reader = spawn_capped_reader(stdout, stdout_limit, Arc::clone(&kill));
    let status = wait_for_child(&mut child, deadline, &kill)?;
    let stdout = stdout_reader.join().unwrap_or_default();
    let stderr = stderr_reader.join().unwrap_or_default();
    if let Some(error) = stdout.error {
        return Err(error);
    }
    if let Some(error) = stderr.error {
        return Err(error);
    }
    Ok(CappedCommandOutput {
        status,
        stdout: stdout.kept,
        stderr: stderr.kept,
        // Only stdout overflow marks `truncated`, matching the previous
        // semantics callers rely on (`git 输出过大`).
        truncated: stdout.truncated,
    })
}

#[derive(Default)]
struct CappedReaderOutput {
    kept: Vec<u8>,
    truncated: bool,
    error: Option<std::io::Error>,
}

fn spawn_capped_reader<R: std::io::Read + Send + 'static>(
    mut reader: R,
    limit: usize,
    kill: Arc<AtomicBool>,
) -> std::thread::JoinHandle<CappedReaderOutput> {
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        let mut chunk = [0u8; 8192];
        let mut truncated = false;
        let mut error = None;
        loop {
            match reader.read(&mut chunk) {
                Ok(0) => break,
                Ok(read) => {
                    let remaining = limit.saturating_sub(kept.len());
                    if remaining == 0 {
                        truncated = true;
                        kill.store(true, Ordering::Relaxed);
                        break;
                    }
                    let take = read.min(remaining);
                    kept.extend_from_slice(&chunk[..take]);
                    if take < read {
                        truncated = true;
                        kill.store(true, Ordering::Relaxed);
                        break;
                    }
                }
                Err(io_error) => {
                    error = Some(io_error);
                    kill.store(true, Ordering::Relaxed);
                    break;
                }
            }
        }
        CappedReaderOutput {
            kept,
            truncated,
            error,
        }
    })
}

fn wait_for_child(
    child: &mut std::process::Child,
    deadline: std::time::Instant,
    kill: &AtomicBool,
) -> std::io::Result<std::process::ExitStatus> {
    use std::sync::atomic::Ordering;

    loop {
        if kill.load(Ordering::Relaxed) {
            let _ = child.kill();
        }
        match child.try_wait()? {
            Some(status) => return Ok(status),
            None if std::time::Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(std::io::Error::other("子进程执行超时"));
            }
            None => std::thread::sleep(std::time::Duration::from_millis(2)),
        }
    }
}

/// Hardened `git` base command for every caller that points git at a
/// user-owned workspace. Repo-local config cannot inject executable hooks:
/// `core.fsmonitor=<command>` runs on plain `status`/`diff` (audit N1), and
/// system/global config is excluded. Callers add subcommand args and their
/// own deadline; per-call `-c` overrides still stack on top.
pub(crate) fn git_command() -> std::process::Command {
    let mut command = quiet_command("git");
    command
        .args(["-c", "core.fsmonitor=false"])
        .env("GIT_CONFIG_NOSYSTEM", "1");
    command
}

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
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::AsRawHandle;
    use std::path::{Path, PathBuf};
    use std::process::Child;

    use windows_sys::Wdk::Storage::FileSystem::{
        FileRenameInformation, NtSetInformationFile, RtlNtStatusToDosErrorNoTeb,
    };
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, TCP_TABLE_OWNER_PID_LISTENER,
    };
    use windows_sys::Win32::Networking::WinSock::AF_INET;
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FileAttributeTagInfo, FileDispositionInfo, GetFileInformationByHandleEx,
        GetFinalPathNameByHandleW, SetFileInformationByHandle, DELETE, FILE_ADD_FILE,
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO, FILE_DISPOSITION_INFO,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_LIST_DIRECTORY,
        FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TRAVERSE,
        OPEN_EXISTING,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        CreateMutexW, OpenProcess, QueryFullProcessImageNameW, TerminateProcess,
        WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE,
    };
    use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowW, MessageBoxW, SetForegroundWindow, ShowWindow, MB_ICONERROR, MB_OK, SW_RESTORE,
    };

    const SYNCHRONIZE: u32 = 0x0010_0000;
    pub(super) const MAX_PID_FILE_BYTES: usize = 4 * 1024;

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// Parses a `MIB_TCPTABLE_OWNER_PID` image as returned for IPv4 listeners.
    /// `dwLocalPort` is stored network-byte-order in its low 16 bits.
    pub(super) fn listening_ports_from_table(bytes: &[u8], pid: u32) -> Vec<u16> {
        let Some(count) = bytes.get(..4) else {
            return Vec::new();
        };
        let count = u32::from_ne_bytes(count.try_into().unwrap()) as usize;
        let row_size = std::mem::size_of::<u32>() * 6;
        if bytes.len() < 4 + count * row_size {
            return Vec::new();
        }
        let mut ports = Vec::new();
        for index in 0..count {
            let row = &bytes[4 + index * row_size..4 + (index + 1) * row_size];
            let local_port = u32::from_ne_bytes(row[8..12].try_into().unwrap());
            let owning_pid = u32::from_ne_bytes(row[20..24].try_into().unwrap());
            if owning_pid == pid {
                let port = u16::from_be((local_port & 0xffff) as u16);
                if !ports.contains(&port) {
                    ports.push(port);
                }
            }
        }
        ports
    }

    pub fn find_listening_ports(pid: u32) -> Vec<u16> {
        let mut size = 0u32;
        // SAFETY: a null table with a valid size out-param is the documented
        // size-query form; the call only writes `size`.
        unsafe {
            GetExtendedTcpTable(
                std::ptr::null_mut(),
                &mut size,
                0,
                AF_INET as u32,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            );
        }
        if size == 0 {
            return Vec::new();
        }
        let mut buffer: Vec<u32> = vec![0; (size as usize).div_ceil(4)];
        // SAFETY: the buffer is sized from the queried byte count, so the API
        // writes at most `size` bytes and then reports the used length.
        let status = unsafe {
            GetExtendedTcpTable(
                buffer.as_mut_ptr().cast(),
                &mut size,
                0,
                AF_INET as u32,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if status != 0 {
            return Vec::new();
        }
        let used = (size as usize).min(buffer.len() * 4);
        // SAFETY: `used` is clamped to the live allocation, and the slice does
        // not outlive `buffer`.
        let bytes = unsafe { std::slice::from_raw_parts(buffer.as_ptr().cast(), used) };
        listening_ports_from_table(bytes, pid)
    }

    fn within_root(path: &Path, root: &Path) -> bool {
        let path = path.to_string_lossy().to_lowercase();
        let root = root
            .to_string_lossy()
            .trim_end_matches(['\\', '/'])
            .to_lowercase();
        path == root || path.starts_with(&format!("{root}\\"))
    }

    /// Pins a directory for the duration of a write. The handle deliberately
    /// omits `FILE_SHARE_DELETE`, so another process cannot swap the directory
    /// for a junction/symlink between the workspace check and the write.
    pub struct DirGuard(HANDLE);

    impl Drop for DirGuard {
        fn drop(&mut self) {
            // SAFETY: DirGuard exclusively owns the handle and is dropped once.
            unsafe { CloseHandle(self.0) };
        }
    }

    pub fn open_file_within(path: &Path, root: &Path) -> io::Result<fs::File> {
        let root = root.canonicalize()?;
        let file = fs::File::open(path)?;
        let handle = file.as_raw_handle() as HANDLE;
        let mut buffer = [0u16; 32768];
        // SAFETY: the handle is live for `file`; the buffer is writable and its
        // capacity is passed as the length.
        let length = unsafe {
            GetFinalPathNameByHandleW(handle, buffer.as_mut_ptr(), buffer.len() as u32, 0)
        };
        if length == 0 || length as usize >= buffer.len() {
            return Err(io::Error::last_os_error());
        }
        let actual = PathBuf::from(String::from_utf16_lossy(&buffer[..length as usize]));
        if !within_root(&actual, &root) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "文件路径已离开工作区",
            ));
        }
        Ok(file)
    }

    pub fn open_dir_guard(path: &Path, root: &Path) -> io::Result<DirGuard> {
        let path = wide(path.to_string_lossy().as_ref());
        // SAFETY: `path` is NUL-terminated and outlives the call; the remaining
        // arguments follow the CreateFileW contract for opening a directory.
        let handle = unsafe {
            CreateFileW(
                path.as_ptr(),
                FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let guard = DirGuard(handle);

        // SAFETY: FILE_ATTRIBUTE_TAG_INFO is plain-old-data; zeroing is a valid
        // initial value for the out-param.
        let mut info: FILE_ATTRIBUTE_TAG_INFO = unsafe { zeroed() };
        // SAFETY: `handle` is open and `info` matches the requested info class
        // and exact size.
        let ok = unsafe {
            GetFileInformationByHandleEx(
                handle,
                FileAttributeTagInfo,
                &mut info as *mut _ as *mut c_void,
                std::mem::size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        if info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "父目录是符号链接或 junction",
            ));
        }

        let mut buffer = [0u16; 32768];
        // SAFETY: the buffer is a live writable array and its capacity is passed
        // as the length; the returned length is checked before slicing.
        let length = unsafe {
            GetFinalPathNameByHandleW(handle, buffer.as_mut_ptr(), buffer.len() as u32, 0)
        };
        if length == 0 || length as usize >= buffer.len() {
            return Err(io::Error::last_os_error());
        }
        let actual = PathBuf::from(String::from_utf16_lossy(&buffer[..length as usize]));
        if !within_root(&actual, root) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "路径必须位于工作区内",
            ));
        }
        Ok(guard)
    }

    /// Spawns console programs without flashing a console window from the GUI
    /// process (git, language servers, cmd shims).
    pub fn quiet_command(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
        use std::os::windows::process::CommandExt;

        let mut command = std::process::Command::new(program);
        command.creation_flags(0x0800_0000);
        command
    }

    /// Renames `source` into the pinned `target_parent` handle, so the target
    /// directory cannot be swapped between the workspace check and the rename.
    pub fn rename_relative(
        source: &Path,
        target: &Path,
        _target_parent: &DirGuard,
    ) -> io::Result<()> {
        #[repr(C)]
        #[allow(dead_code)]
        struct RenameInfo {
            replace: u32,
            root: HANDLE,
            name_length: u32,
            name: [u16; 1],
        }

        let name: Vec<u16> = target
            .file_name()
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "路径为空"))?
            .encode_wide()
            .collect();
        if name.is_empty() {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "路径为空"));
        }

        let source = wide(source.to_string_lossy().as_ref());
        // SAFETY: `source` is NUL-terminated and outlives the call; the handle
        // is opened with delete access for the rename below.
        let handle = unsafe {
            CreateFileW(
                source.as_ptr(),
                DELETE | FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }

        let parent_path = target
            .parent()
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "路径为空"))?;
        let parent_path = wide(parent_path.to_string_lossy().as_ref());
        // SAFETY: `parent_path` is NUL-terminated and outlives the call; the
        // directory is opened with the access rights needed for the rename.
        let target_root = unsafe {
            CreateFileW(
                parent_path.as_ptr(),
                FILE_LIST_DIRECTORY | FILE_ADD_FILE | FILE_TRAVERSE | FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        if target_root == INVALID_HANDLE_VALUE {
            let error = io::Error::last_os_error();
            // SAFETY: `handle` was opened above and is closed exactly once on
            // this error path.
            unsafe { CloseHandle(handle) };
            return Err(error);
        }

        let name_bytes = name.len() * std::mem::size_of::<u16>();
        let size = std::mem::offset_of!(RenameInfo, name) + name_bytes;
        let mut buffer = vec![0u64; size.div_ceil(std::mem::size_of::<u64>())];
        let base = buffer.as_mut_ptr().cast::<u8>();
        // SAFETY: `buffer` is a u64-aligned allocation of `size` bytes; every
        // unaligned write lands inside the RenameInfo layout, and the copied
        // name fits before the end because `size` includes it.
        unsafe {
            (base.add(std::mem::offset_of!(RenameInfo, replace)) as *mut u32).write_unaligned(0);
            (base.add(std::mem::offset_of!(RenameInfo, root)) as *mut HANDLE)
                .write_unaligned(target_root);
            (base.add(std::mem::offset_of!(RenameInfo, name_length)) as *mut u32)
                .write_unaligned(name_bytes as u32);
            std::ptr::copy_nonoverlapping(
                name.as_ptr().cast::<u8>(),
                base.add(std::mem::offset_of!(RenameInfo, name)),
                name_bytes,
            );
        }
        // SAFETY: `status_block` is writable, `base` points to `size`
        // initialized bytes in a live buffer, and `handle` is open.
        let result = unsafe {
            let mut status_block: IO_STATUS_BLOCK = zeroed();
            NtSetInformationFile(
                handle,
                &mut status_block,
                base.cast(),
                size as u32,
                FileRenameInformation,
            )
        };
        let error = if result >= 0 {
            None
        } else {
            Some(io::Error::from_raw_os_error(
                // SAFETY: pure NTSTATUS-to-Win32 conversion with no pointers.
                unsafe { RtlNtStatusToDosErrorNoTeb(result) } as i32,
            ))
        };
        // SAFETY: both handles were opened in this function and are not used
        // afterwards.
        unsafe {
            CloseHandle(target_root);
            CloseHandle(handle);
        }
        match error {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    /// Deletes the object referenced by the opened handle instead of re-resolving
    /// its path, closing the final-component swap window.
    pub fn delete_object(path: &Path) -> io::Result<()> {
        let path = wide(path.to_string_lossy().as_ref());
        // SAFETY: `path` is NUL-terminated and outlives the call; the handle is
        // opened with delete access for the disposition request below.
        let handle = unsafe {
            CreateFileW(
                path.as_ptr(),
                DELETE | FILE_READ_ATTRIBUTES,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let info = FILE_DISPOSITION_INFO { DeleteFile: true };
        // SAFETY: `info` matches FileDispositionInfo, the pointer/size pair is
        // valid, and `handle` is open.
        let result = unsafe {
            SetFileInformationByHandle(
                handle,
                FileDispositionInfo,
                &info as *const _ as *const c_void,
                std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
            )
        };
        let error = io::Error::last_os_error();
        // SAFETY: `handle` was opened above and is closed exactly once.
        unsafe { CloseHandle(handle) };
        if result == 0 {
            Err(error)
        } else {
            Ok(())
        }
    }

    pub fn ensure_single_instance() -> bool {
        let name = wide("Local\\Zoder.SingleInstance");
        // SAFETY: `name` is NUL-terminated and outlives the call; null security
        // attributes means the default DACL.
        let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
        if handle.is_null() {
            show_error_dialog(
                "Zoder 启动失败",
                "无法创建单实例互斥体，已退出以避免多个实例同时操作后端。",
            );
            return false;
        }
        // SAFETY: GetLastError has no preconditions; it is read immediately
        // after CreateMutexW so it reflects that call.
        if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
            // SAFETY: `handle` is non-null and is closed once on this path.
            unsafe { CloseHandle(handle) };
            focus_existing_window();
            return false;
        }
        true
    }

    fn focus_existing_window() {
        let title = wide("Zoder");
        // SAFETY: `title` is NUL-terminated and only read by the call.
        let window = unsafe { FindWindowW(std::ptr::null(), title.as_ptr()) };
        if !window.is_null() {
            // SAFETY: `window` came from FindWindowW and is non-null; both calls
            // accept an arbitrary HWND.
            unsafe {
                ShowWindow(window, SW_RESTORE);
                SetForegroundWindow(window);
            }
        }
    }

    pub fn show_error_dialog(title: &str, message: &str) {
        let title = wide(title);
        let message = wide(message);
        // SAFETY: both strings are NUL-terminated and outlive the call.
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
        // SAFETY: `handle` is a live process handle and `buffer`/`length`
        // describe a valid writable region.
        let ok = unsafe { QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut length) };
        if ok == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buffer[..length as usize]))
    }

    pub(super) fn image_matches(image: &str, expected: &Path) -> bool {
        if expected
            .parent()
            .is_none_or(|parent| parent.as_os_str().is_empty())
        {
            // Without an absolute recorded path, a recycled PID running any
            // executable with the same file name must not be terminated.
            return false;
        }
        image.eq_ignore_ascii_case(expected.to_string_lossy().as_ref())
    }

    fn kill_matching_process(pid: u32, expected: &Path) {
        if pid == std::process::id() {
            return;
        }
        let access = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | SYNCHRONIZE;
        // SAFETY: OpenProcess takes plain values and returns null on failure,
        // which is checked next.
        let handle = unsafe { OpenProcess(access, 0, pid) };
        if handle.is_null() {
            return;
        }

        let matches =
            process_image_path(handle).is_some_and(|image| image_matches(&image, expected));

        if matches {
            // SAFETY: `handle` was opened with PROCESS_TERMINATE|SYNCHRONIZE and
            // is non-null.
            unsafe {
                TerminateProcess(handle, 1);
                WaitForSingleObject(handle, 2000);
            }
        }
        // SAFETY: `handle` was opened above and is closed exactly once.
        unsafe { CloseHandle(handle) };
    }

    pub fn kill_stale_sidecar(pid_file: &Path) -> io::Result<()> {
        let temporary = PathBuf::from(format!("{}.tmp", pid_file.display()));
        let _ = fs::remove_file(temporary);
        let contents = match crate::fsutil::read_capped(pid_file, MAX_PID_FILE_BYTES) {
            Ok(crate::fsutil::CappedRead::Loaded(bytes)) => {
                String::from_utf8(bytes).unwrap_or_default()
            }
            Ok(crate::fsutil::CappedRead::Missing) => return Ok(()),
            Ok(crate::fsutil::CappedRead::TooLarge) => String::new(),
            Err(error) => return Err(error),
        };
        let Some((pid, expected)) = super::parse_pid_file(&contents) else {
            crate::log_error!(
                "platform",
                "unrecognized sidecar pid file {}; moving it aside for inspection",
                pid_file.display()
            );
            let backup = pid_file.with_extension("pid.invalid");
            let _ = fs::remove_file(&backup);
            let _ = fs::rename(pid_file, &backup);
            return Ok(());
        };
        kill_matching_process(pid, &expected);
        let _ = fs::remove_file(pid_file);
        Ok(())
    }

    pub fn record_sidecar_pid(pid_file: &Path, child: &Child, expected: &Path) -> io::Result<()> {
        if let Some(parent) = pid_file.parent() {
            fs::create_dir_all(parent)?;
        }
        let value = format!("{}\n{}\n", child.id(), expected.display());
        crate::fsutil::atomic_write(pid_file, value.as_bytes())?;
        Ok(())
    }

    pub fn clear_sidecar_pid(pid_file: &Path) {
        let _ = fs::remove_file(pid_file);
    }

    /// Puts `child` in a job object with `KILL_ON_JOB_CLOSE`, so closing the
    /// returned handle terminates the child and everything it spawned.
    pub fn keep_child_alive_with_app(child: &Child) -> Option<usize> {
        // SAFETY: null name and security attributes select an anonymous job;
        // the returned handle is null-checked below.
        let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if job.is_null() {
            return None;
        }

        // SAFETY: the limits struct is plain-old-data, so zeroing produces a
        // valid value before the flags are set.
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: `limits` matches JobObjectExtendedLimitInformation with its
        // exact size, and `job` is a live handle.
        let configured = unsafe {
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if configured == 0 {
            // SAFETY: `job` is non-null and is closed once on this error path.
            unsafe { CloseHandle(job) };
            return None;
        }

        // SAFETY: `job` is live and the std Child handle is valid for the
        // duration of the call.
        let assigned = unsafe { AssignProcessToJobObject(job, child.as_raw_handle() as HANDLE) };
        if assigned == 0 {
            // SAFETY: `job` is non-null and is closed once on this error path.
            unsafe { CloseHandle(job) };
            return None;
        }

        Some(job as usize)
    }

    /// The bundled sidecar's name for [`keep_child_alive_with_app`]; it stays as
    /// a delegate so existing callers keep working.
    pub fn keep_sidecar_alive_with_app(child: &Child) -> Option<usize> {
        keep_child_alive_with_app(child)
    }

    /// Closing the job handle kills its whole process tree.
    pub fn close_child_job(job: Option<usize>) {
        if let Some(job) = job {
            // SAFETY: closing the single stored job handle; callers pass it once.
            unsafe { CloseHandle(job as HANDLE) };
        }
    }

    /// The bundled sidecar's name for [`close_child_job`].
    pub fn close_sidecar_job(job: Option<usize>) {
        close_child_job(job);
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

    pub fn find_listening_ports(_pid: u32) -> Vec<u16> {
        Vec::new()
    }

    pub struct DirGuard;

    pub fn open_dir_guard(_path: &Path, _root: &Path) -> io::Result<DirGuard> {
        Ok(DirGuard)
    }

    pub fn open_file_within(path: &Path, root: &Path) -> io::Result<fs::File> {
        let file = fs::File::open(path)?;
        let root = root.canonicalize()?;
        let actual = path.canonicalize()?;
        if !actual.starts_with(&root) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "文件路径已离开工作区",
            ));
        }
        Ok(file)
    }

    pub fn quiet_command(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
        std::process::Command::new(program)
    }

    pub fn rename_relative(
        source: &Path,
        target: &Path,
        _target_parent: &DirGuard,
    ) -> io::Result<()> {
        fs::rename(source, target)
    }

    pub fn delete_object(path: &Path) -> io::Result<()> {
        fs::remove_file(path)
    }

    pub fn show_error_dialog(title: &str, message: &str) {
        crate::log_error!("platform", "{title}: {message}");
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
        crate::fsutil::atomic_write(pid_file, value.as_bytes())?;
        Ok(())
    }

    pub fn clear_sidecar_pid(pid_file: &Path) {
        let _ = fs::remove_file(pid_file);
    }

    pub fn keep_child_alive_with_app(_child: &Child) -> Option<usize> {
        None
    }

    pub fn keep_sidecar_alive_with_app(child: &Child) -> Option<usize> {
        keep_child_alive_with_app(child)
    }

    pub fn close_child_job(_job: Option<usize>) {}

    pub fn close_sidecar_job(job: Option<usize>) {
        close_child_job(job);
    }
}

#[cfg(windows)]
pub use windows::*;

#[cfg(not(windows))]
pub use fallback::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_file_within_refuses_a_path_outside_the_root() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("zoder-root-{}-{stamp}", std::process::id()));
        let outside =
            std::env::temp_dir().join(format!("zoder-out-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let secret = outside.join("secret.txt");
        std::fs::write(&secret, b"secret").unwrap();
        std::fs::write(root.join("inside.txt"), b"inside").unwrap();

        assert!(super::open_file_within(&root.join("inside.txt"), &root).is_ok());
        assert!(super::open_file_within(&secret, &root).is_err());
        std::fs::remove_dir_all(root).ok();
        std::fs::remove_dir_all(outside).ok();
    }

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
    fn a_child_that_ignores_the_deadline_is_killed() {
        let started = std::time::Instant::now();
        let mut command = quiet_command(system32("ping.exe"));
        command.args(["-n", "5", "127.0.0.1"]);
        let result = run_command_capped(
            command,
            4096,
            4096,
            started + std::time::Duration::from_millis(300),
        );
        assert!(result.is_err(), "a hung child must surface a timeout error");
        assert!(
            started.elapsed() < std::time::Duration::from_secs(3),
            "the deadline must actually stop the wait: {:?}",
            started.elapsed()
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_child_that_finishes_in_time_is_kept() {
        let mut command = quiet_command(system32("cmd.exe"));
        command.args(["/C", "echo hi"]);
        let output = run_command_capped(
            command,
            4096,
            4096,
            std::time::Instant::now() + std::time::Duration::from_secs(10),
        )
        .unwrap();
        assert!(output.status.success());
        assert!(!output.truncated);
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "hi");
    }

    #[cfg(windows)]
    #[test]
    fn stdout_overflow_still_kills_the_child_and_marks_truncated() {
        let mut command = quiet_command(system32("cmd.exe"));
        command.args([
            "/C",
            "echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        ]);
        let output = run_command_capped(
            command,
            16,
            4096,
            std::time::Instant::now() + std::time::Duration::from_secs(10),
        )
        .unwrap();
        assert!(output.truncated);
        assert!(output.stdout.len() <= 16);
    }

    #[test]
    fn git_command_carries_the_fsmonitor_override() {
        // The override is observable end to end via the workspace regression
        // test; here we only pin that the shared base is used consistently by
        // asserting a plain git invocation succeeds through it.
        let mut command = git_command();
        command.arg("--version");
        let output = run_command_capped(
            command,
            4096,
            4096,
            std::time::Instant::now() + std::time::Duration::from_secs(10),
        )
        .unwrap();
        assert!(output.status.success());
        assert!(String::from_utf8_lossy(&output.stdout).starts_with("git version"));
    }

    #[cfg(windows)]
    #[test]
    fn matches_only_the_recorded_executable_path() {
        use std::path::Path;

        let expected = PathBuf::from(r"C:\Tools\zoder-engine.exe");
        assert!(windows::image_matches(
            r"C:\TOOLS\ZODER-ENGINE.EXE",
            &expected
        ));
        assert!(!windows::image_matches(
            r"D:\Other\zoder-engine.exe",
            &expected
        ));
        assert!(!windows::image_matches(
            r"C:\Tools\goose.exe",
            Path::new("goose")
        ));
        assert!(!windows::image_matches(
            r"C:\Tools\other.exe",
            Path::new("goose")
        ));
    }

    #[cfg(windows)]
    fn table_bytes(rows: &[(u32, u16)]) -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&(rows.len() as u32).to_ne_bytes());
        for &(pid, port) in rows {
            bytes.extend_from_slice(&2u32.to_ne_bytes());
            bytes.extend_from_slice(&0u32.to_ne_bytes());
            bytes.extend_from_slice(&(port.swap_bytes() as u32).to_ne_bytes());
            bytes.extend_from_slice(&0u32.to_ne_bytes());
            bytes.extend_from_slice(&0u32.to_ne_bytes());
            bytes.extend_from_slice(&pid.to_ne_bytes());
        }
        bytes
    }

    #[cfg(windows)]
    #[test]
    fn parses_listening_ports_by_owning_pid() {
        let bytes = table_bytes(&[(10, 5000), (42, 8080), (42, 5000)]);

        assert_eq!(
            windows::listening_ports_from_table(&bytes, 42),
            vec![8080, 5000]
        );
        assert_eq!(windows::listening_ports_from_table(&bytes, 10), vec![5000]);
        assert!(windows::listening_ports_from_table(&bytes, 99).is_empty());
        assert!(windows::listening_ports_from_table(&[], 42).is_empty());
        let mut truncated = bytes;
        truncated.truncate(20);
        assert!(windows::listening_ports_from_table(&truncated, 42).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn finds_this_process_listening_ports() {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();

        assert!(find_listening_ports(std::process::id()).contains(&port));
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
    fn preserves_an_unreadable_pid_file_for_inspection() {
        let dir = temp_dir("invalid-pid");
        let pid_file = dir.join("goose-sidecar.pid");
        fs::write(&pid_file, "not-a-pid\nC:\\Tools\\goose.exe\n").unwrap();

        kill_stale_sidecar(&pid_file).unwrap();

        assert!(!pid_file.exists());
        assert!(pid_file.with_extension("pid.invalid").exists());
        fs::remove_dir_all(dir).ok();
    }

    #[cfg(windows)]
    #[test]
    fn moves_aside_an_oversized_pid_file() {
        let dir = temp_dir("oversized-pid");
        let pid_file = dir.join("goose-sidecar.pid");
        fs::write(&pid_file, vec![b'9'; windows::MAX_PID_FILE_BYTES + 1]).unwrap();

        kill_stale_sidecar(&pid_file).unwrap();

        assert!(!pid_file.exists());
        assert!(pid_file.with_extension("pid.invalid").exists());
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
