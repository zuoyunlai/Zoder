use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::os::windows::ffi::OsStrExt;
#[cfg(test)]
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};
use windows_sys::Win32::Foundation::{
    CloseHandle, DuplicateHandle, GetLastError, DUPLICATE_SAME_ACCESS, HANDLE, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
use windows_sys::Win32::Storage::FileSystem::{ReadFile, WriteFile};
use windows_sys::Win32::System::Console::{
    ClosePseudoConsole, CreatePseudoConsole, ResizePseudoConsole, COORD, HPCON,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Pipes::{CreatePipe, PeekNamedPipe};
use windows_sys::Win32::System::Threading::{
    CreateProcessW, DeleteProcThreadAttributeList, GetCurrentProcess, GetExitCodeProcess,
    InitializeProcThreadAttributeList, TerminateProcess, UpdateProcThreadAttribute,
    WaitForSingleObject, CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT,
    PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
    STARTF_USESTDHANDLES, STARTUPINFOEXW,
};

const RING_CAPACITY: usize = 256 * 1024;
const READ_CHUNK: usize = 64 * 1024;
const FLUSH_BYTES: usize = 16 * 1024;
const FLUSH_INTERVAL: Duration = Duration::from_millis(16);
const DEFAULT_COLS: u16 = 100;
const DEFAULT_ROWS: u16 = 30;
const MAX_COLS: u16 = 500;
const MAX_ROWS: u16 = 300;
const MIN_COLS: u16 = 2;
const MIN_ROWS: u16 = 1;
const MAX_INPUT_BYTES: usize = 64 * 1024;
const INTERNAL_ENV_NAMES: [&str; 1] = ["GOOSE_SERVER__SECRET_KEY"];
/// How often the legacy SSH pipe output thread peeks the child's pipes.
#[cfg(test)]
const SSH_POLL_INTERVAL: Duration = Duration::from_millis(10);
/// How long the legacy SSH output thread keeps draining after the child exited.
#[cfg(test)]
const SSH_DRAIN_GRACE: Duration = Duration::from_millis(300);
/// Upper bound on waiting for an exited child's status before reporting `-1`.
#[cfg(test)]
const SSH_EXIT_WAIT: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalInfo {
    pub id: String,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub cwd: String,
    pub shell: String,
    pub cols: u16,
    pub rows: u16,
    pub kind: String,
    pub profile_id: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalOutput {
    id: String,
    data: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalExit {
    id: String,
    code: i32,
}

struct SendHandle(usize);

impl SendHandle {
    fn new(handle: HANDLE) -> Self {
        Self(handle as usize)
    }

    fn raw(&self) -> HANDLE {
        self.0 as HANDLE
    }
}

// SAFETY: SendHandle only stores a plain integer handle that is owned uniquely;
// Win32 handles are process-wide, so moving/sharing the wrapper cannot alias
// memory. Thread-safety is enforced by the Mutex around TerminalState.
unsafe impl Send for SendHandle {}
// SAFETY: same reasoning as Send above; shared access is only through the
// integer handle, and all mutation happens behind the TerminalState mutex.
unsafe impl Sync for SendHandle {}

impl Drop for SendHandle {
    fn drop(&mut self) {
        // SAFETY: the wrapper owns the handle exclusively and drops it once.
        unsafe {
            CloseHandle(self.raw());
        }
    }
}

enum TerminalBackend {
    Local {
        hpc: HPCON,
        input: SendHandle,
        job: Option<SendHandle>,
        process: SendHandle,
        stop: Arc<AtomicBool>,
        reader_done: Receiver<()>,
    },
    #[cfg(test)]
    Ssh {
        child: Option<Arc<Mutex<std::process::Child>>>,
        stop: Arc<AtomicBool>,
    },
}

struct Terminal {
    id: String,
    kind: String,
    profile_id: Option<String>,
    cwd: String,
    shell: String,
    cols: u16,
    rows: u16,
    ring: Arc<Mutex<VecDeque<u8>>>,
    running: Arc<AtomicBool>,
    exit_code: Arc<Mutex<Option<i32>>>,
    backend: TerminalBackend,
}

// SAFETY: Terminal owns its process/job handles through SendHandle and shares
// only Arc/Mutex/Receiver state that is already Send; it contains no raw pointers.
unsafe impl Send for Terminal {}

impl Terminal {
    fn info(&self) -> TerminalInfo {
        TerminalInfo {
            id: self.id.clone(),
            running: self.running.load(Ordering::SeqCst),
            exit_code: *self
                .exit_code
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()),
            cwd: self.cwd.clone(),
            shell: self.shell.clone(),
            cols: self.cols,
            rows: self.rows,
            kind: self.kind.clone(),
            profile_id: self.profile_id.clone(),
        }
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        match &mut self.backend {
            TerminalBackend::Local {
                hpc,
                job,
                process,
                stop,
                reader_done,
                ..
            } => {
                stop.store(true, Ordering::SeqCst);
                // SAFETY: the job and process handles are live for the lifetime of
                // Terminal; terminating them only affects the child we spawned.
                unsafe {
                    match job {
                        Some(job) => {
                            TerminateJobObject(job.raw(), 0);
                        }
                        None => {
                            TerminateProcess(process.raw(), 0);
                        }
                    }
                }
                // The reader owns a duplicated process handle, so it stays valid even if
                // we give up waiting. Give it a moment to flush before closing the pty.
                let _ = reader_done.recv_timeout(Duration::from_secs(2));
                // SAFETY: the pseudoconsole handle is owned by Terminal and is closed
                // exactly once, after the reader had a chance to drain.
                unsafe {
                    ClosePseudoConsole(*hpc);
                }
            }
            #[cfg(test)]
            TerminalBackend::Ssh { child, stop } => {
                // Tell the output thread to let go of the child before we touch
                // it, so kill/wait never races a blocking pipe read.
                stop.store(true, Ordering::SeqCst);
                // Kill the SSH child if it is still running. The output thread
                // holds this same mutex only for a non-blocking `try_wait`, so
                // acquiring it here cannot stall on a remote session.
                if let Some(child) = child.as_ref() {
                    let mut child = child
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }
    }
}

pub struct TerminalState(
    Mutex<HashMap<String, Terminal>>,
    std::sync::atomic::AtomicU64,
);

impl Default for TerminalState {
    fn default() -> Self {
        Self(
            Mutex::new(HashMap::new()),
            std::sync::atomic::AtomicU64::new(0),
        )
    }
}

fn clamp_size(cols: u16, rows: u16) -> (u16, u16) {
    (
        cols.clamp(MIN_COLS, MAX_COLS),
        rows.clamp(MIN_ROWS, MAX_ROWS),
    )
}

fn validate_workspace(workspace: &str) -> Result<PathBuf, String> {
    if workspace.trim().is_empty() {
        return Err("未选择工作区".to_string());
    }
    let root = Path::new(workspace)
        .canonicalize()
        .map_err(|error| format!("无法定位工作区：{error}"))?;
    if !root.is_dir() {
        return Err("工作区不是目录".to_string());
    }
    Ok(root)
}

fn powershell_command() -> (String, String) {
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
    let candidate = format!("{system_root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    let shell = if Path::new(&candidate).is_file() {
        candidate
    } else {
        "powershell.exe".to_string()
    };
    let command = format!(
        "\"{shell}\" -NoLogo -NoExit -Command \"[Console]::InputEncoding=[System.Text.Encoding]::UTF8;[Console]::OutputEncoding=[System.Text.Encoding]::UTF8\""
    );
    (shell, command)
}

fn validate_ssh_workspace(workspace: &str) -> Result<(), String> {
    if !workspace.starts_with('/') {
        return Err("SSH 远程工作目录必须是 POSIX 绝对路径".to_string());
    }
    if workspace.contains(['\n', '\r', '\0']) {
        return Err("SSH 远程工作目录包含控制字符".to_string());
    }
    Ok(())
}

fn posix_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn remote_shell_command(workspace: &str) -> Result<String, String> {
    validate_ssh_workspace(workspace)?;
    Ok(format!(
        "cd -- {} && exec \"${{SHELL:-/bin/sh}}\" -l",
        posix_single_quote(workspace)
    ))
}

fn quote_windows_arg(arg: &str) -> String {
    if !arg.is_empty()
        && !arg
            .chars()
            .any(|ch| matches!(ch, ' ' | '\t' | '"' | '\n' | '\r'))
    {
        return arg.to_string();
    }
    let mut quoted = String::from("\"");
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        if ch == '\\' {
            backslashes += 1;
            continue;
        }
        if ch == '"' {
            quoted.push_str(&"\\".repeat(backslashes * 2 + 1));
            quoted.push('"');
        } else {
            quoted.push_str(&"\\".repeat(backslashes));
            quoted.push(ch);
        }
        backslashes = 0;
    }
    quoted.push_str(&"\\".repeat(backslashes * 2));
    quoted.push('"');
    quoted
}

fn ssh_terminal_command_line(
    transport: &crate::backend::BackendTransport,
    workspace: &str,
) -> Result<String, String> {
    let shell_command = remote_shell_command(workspace)?;
    let argv = crate::remote_ssh::build_ssh_terminal_argv(transport, &shell_command);
    if argv.is_empty() {
        return Err("SSH 后端配置缺少传输信息".to_string());
    }
    Ok(argv
        .iter()
        .map(|arg| quote_windows_arg(arg))
        .collect::<Vec<_>>()
        .join(" "))
}

fn resolve_ssh_terminal(profile_id: &str, workspace: &str) -> Result<String, String> {
    validate_ssh_workspace(workspace)?;
    let root = crate::data_root()?;
    let file = crate::backend::load(&root)?;
    let profile = file
        .profiles
        .iter()
        .find(|profile| profile.id == profile_id)
        .ok_or_else(|| format!("不存在的后端配置 id：{profile_id}"))?;
    if !matches!(
        profile.transport,
        crate::backend::BackendTransport::Ssh { .. }
    ) {
        return Err("terminal_start_ssh 仅支持 SSH 后端配置".to_string());
    }
    let problems = crate::backend::validate_profile(profile);
    if !problems.is_empty() {
        return Err(problems.join("；"));
    }
    let hash = crate::backend::profile_fingerprint(profile);
    if profile.trusted_hash.as_deref() != Some(hash.as_str()) {
        return Err("后端配置已变更，请重新确认信任".to_string());
    }
    let command_line = ssh_terminal_command_line(&profile.transport, workspace)?;
    crate::remote_ssh::ssh_precheck(crate::remote_ssh::find_ssh_executable().is_some())?;
    Ok(command_line)
}

fn sanitized_env_block<I>(vars: I) -> Vec<u16>
where
    I: Iterator<Item = (OsString, OsString)>,
{
    let mut entries: Vec<(String, OsString)> = vars
        .filter(|(name, _)| {
            let name = name.to_string_lossy();
            !name.starts_with("ZODER_") && !INTERNAL_ENV_NAMES.contains(&name.as_ref())
        })
        .map(|(name, value)| (name.to_string_lossy().into_owned(), value))
        .collect();
    entries.sort_by_key(|left| left.0.to_lowercase());
    let mut block = Vec::new();
    for (name, value) in entries {
        block.extend(OsString::from(name).encode_wide());
        block.push(b'=' as u16);
        block.extend(value.encode_wide());
        block.push(0);
    }
    block.push(0);
    block
}

fn wide(value: &Path) -> Vec<u16> {
    let mut units: Vec<u16> = value.as_os_str().encode_wide().collect();
    units.push(0);
    units
}

enum ReaderMessage {
    Data(Vec<u8>),
    Exit(i32),
}

fn flush_text(pending: &mut Vec<u8>, tail: &mut Vec<u8>, on_output: &impl Fn(&[u8])) {
    if pending.is_empty() {
        return;
    }
    let mut bytes = std::mem::take(tail);
    bytes.extend_from_slice(pending);
    pending.clear();
    match std::str::from_utf8(&bytes) {
        Ok(_) => {
            on_output(&bytes);
        }
        Err(error) if error.error_len().is_none() => {
            let valid = error.valid_up_to();
            if valid > 0 {
                on_output(&bytes[..valid]);
            }
            *tail = bytes[valid..].to_vec();
        }
        Err(_) => on_output(&bytes),
    }
}

/// Appends one output chunk to the shared ring buffer, keeping the newest tail.
fn append_to_ring(ring: &Mutex<VecDeque<u8>>, chunk: &[u8]) {
    if let Ok(mut ring) = ring.lock() {
        ring.extend(chunk.iter().copied());
        while ring.len() > RING_CAPACITY {
            ring.pop_front();
        }
    }
}

/// Drains whatever a pipe currently holds and hands the bytes to `on_chunk`.
/// Returns `false` once the pipe is finished with — broken/closed handle, EOF,
/// or `on_chunk` rejecting the bytes — so the caller stops polling it.
///
/// # Safety
/// `handle` must be a live read end of a pipe that no other thread reads, and
/// `buffer` must be the scratch slice this call is allowed to fill.
unsafe fn drain_pipe<F>(handle: HANDLE, buffer: &mut [u8], on_chunk: F) -> bool
where
    F: FnOnce(&[u8]) -> bool,
{
    let mut available: u32 = 0;
    // A peek keeps the read non-blocking: an idle pipe must never park the
    // thread that also has to notice the child exiting.
    let peeked = PeekNamedPipe(
        handle,
        std::ptr::null_mut(),
        0,
        std::ptr::null_mut(),
        &mut available,
        std::ptr::null_mut(),
    );
    if peeked == 0 {
        return false;
    }
    if available == 0 {
        return true;
    }
    let mut read: u32 = 0;
    let request = (available as usize).min(buffer.len()) as u32;
    let ok = ReadFile(
        handle,
        buffer.as_mut_ptr(),
        request,
        &mut read,
        std::ptr::null_mut(),
    );
    if ok == 0 || read == 0 {
        return false;
    }
    on_chunk(&buffer[..read as usize])
}

/// Appends one chunk to the terminal's shared state. Empty chunks are not sent:
/// a sanitized stderr line can disappear entirely.
fn emit_terminal_chunk(
    chunk: &[u8],
    ring: &Mutex<VecDeque<u8>>,
    sender: &SyncSender<ReaderMessage>,
) -> bool {
    if chunk.is_empty() {
        return true;
    }
    append_to_ring(ring, chunk);
    sender.send(ReaderMessage::Data(chunk.to_vec())).is_ok()
}

/// Buffers stderr until a newline and sanitizes each complete line before it
/// reaches the ring or `terminal://output` (NFR-005). Splitting on bytes keeps a
/// multi-byte UTF-8 sequence split across reads intact until its line is complete.
/// A line longer than [`STDERR_TAIL_MAX_BYTES`] is flushed with a truncation
/// marker instead of growing the buffer without bound (audit C7).
const STDERR_TAIL_MAX_BYTES: usize = 64 * 1024;
fn feed_sanitized_stderr(
    raw: &[u8],
    tail: &mut Vec<u8>,
    ring: &Mutex<VecDeque<u8>>,
    sender: &SyncSender<ReaderMessage>,
) -> bool {
    tail.extend_from_slice(raw);
    // Audit C7: a remote program can emit a giant line without any newline;
    // without a bound the pending buffer grew with the output.
    if tail.len() >= STDERR_TAIL_MAX_BYTES {
        let line = std::mem::take(tail);
        let sanitized = crate::remote_ssh::sanitize_stderr(&String::from_utf8_lossy(&line));
        if !emit_terminal_chunk(
            format!("{sanitized}\n[stderr 行过长，已截断]\n").as_bytes(),
            ring,
            sender,
        ) {
            return false;
        }
        return true;
    }
    while let Some(end) = tail.iter().position(|byte| *byte == b'\n') {
        let line: Vec<u8> = tail.drain(..=end).collect();
        let sanitized = crate::remote_ssh::sanitize_stderr(&String::from_utf8_lossy(&line));
        if !emit_terminal_chunk(sanitized.as_bytes(), ring, sender) {
            return false;
        }
    }
    true
}

/// Flushes a final stderr line that never got a newline, sanitized the same way.
fn flush_sanitized_stderr(
    tail: &mut Vec<u8>,
    ring: &Mutex<VecDeque<u8>>,
    sender: &SyncSender<ReaderMessage>,
) -> bool {
    if tail.is_empty() {
        return true;
    }
    let raw = std::mem::take(tail);
    let sanitized = crate::remote_ssh::sanitize_stderr(&String::from_utf8_lossy(&raw));
    emit_terminal_chunk(sanitized.as_bytes(), ring, sender)
}

/// Reads the child's exit status without blocking; the child lives behind its
/// own mutex so the terminal-state lock is never held while waiting.
#[cfg(test)]
fn ssh_exit_status(child: &Mutex<std::process::Child>) -> Option<std::process::ExitStatus> {
    let mut guard = child
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.try_wait().ok().flatten()
}

/// Collects the exit code once the output thread is winding down, giving the
/// kernel a bounded moment to publish the status.
#[cfg(test)]
fn wait_for_ssh_exit(child: &Mutex<std::process::Child>) -> i32 {
    let deadline = Instant::now() + SSH_EXIT_WAIT;
    loop {
        if let Some(status) = ssh_exit_status(child) {
            return status.code().unwrap_or(-1);
        }
        if Instant::now() >= deadline {
            return -1;
        }
        std::thread::sleep(SSH_POLL_INTERVAL);
    }
}

struct SpawnConfig<'a> {
    id: String,
    /// Local working directory handed to CreateProcessW.
    cwd: &'a Path,
    /// Reported `TerminalInfo.cwd`; SSH keeps its POSIX workspace path here.
    display_cwd: Option<&'a str>,
    cols: u16,
    rows: u16,
    command_line: &'a str,
    shell: String,
    kind: &'a str,
    profile_id: Option<String>,
    /// Restrict the child environment to the SSH allowlist.
    ssh_env: bool,
    /// Capture stderr through its own pipe and sanitize it line by line.
    sanitize_stderr: bool,
    /// Extra environment values resolved by the caller (e.g. backend env names).
    /// Values are merged into the child block and never logged.
    extra_env: &'a [(String, String)],
}

fn merged_env_vars(
    base: impl Iterator<Item = (OsString, OsString)>,
    extra: &[(String, String)],
) -> Vec<(OsString, OsString)> {
    let mut vars: Vec<(OsString, OsString)> = base
        .filter(|(name, _)| {
            !extra
                .iter()
                .any(|(extra_name, _)| name.to_string_lossy().eq_ignore_ascii_case(extra_name))
        })
        .collect();
    for (name, value) in extra {
        vars.push((OsString::from(name), OsString::from(value)));
    }
    vars
}

fn spawn_terminal_with<O, E>(
    config: SpawnConfig<'_>,
    on_output: O,
    on_exit: E,
) -> Result<Terminal, String>
where
    O: Fn(&[u8]) + Send + 'static,
    E: Fn(i32) + Send + 'static,
{
    let SpawnConfig {
        id,
        cwd,
        display_cwd,
        cols,
        rows,
        command_line,
        shell,
        kind,
        profile_id,
        ssh_env,
        sanitize_stderr,
        extra_env,
    } = config;
    let (cols, rows) = clamp_size(cols, rows);
    // SAFETY: the whole block follows the documented ConPTY + CreateProcessW
    // sequence: every pipe/attribute/handle is initialized before use, every
    // failure path closes the handles it opened, and the attribute list and
    // startup info outlive CreateProcessW. See the individual calls for the
    // ownership of each handle.
    unsafe {
        let mut input_read: HANDLE = std::ptr::null_mut();
        let mut input_write: HANDLE = std::ptr::null_mut();
        if CreatePipe(&mut input_read, &mut input_write, std::ptr::null(), 0) == 0 {
            return Err("无法创建终端输入管道".to_string());
        }
        let mut output_read: HANDLE = std::ptr::null_mut();
        let mut output_write: HANDLE = std::ptr::null_mut();
        if CreatePipe(&mut output_read, &mut output_write, std::ptr::null(), 0) == 0 {
            CloseHandle(input_read);
            CloseHandle(input_write);
            return Err("无法创建终端输出管道".to_string());
        }
        let mut stderr_read: HANDLE = std::ptr::null_mut();
        let mut stderr_write: HANDLE = std::ptr::null_mut();
        if sanitize_stderr {
            let attributes = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: std::ptr::null_mut(),
                bInheritHandle: 1,
            };
            if CreatePipe(&mut stderr_read, &mut stderr_write, &attributes, 0) == 0 {
                CloseHandle(input_read);
                CloseHandle(input_write);
                CloseHandle(output_read);
                CloseHandle(output_write);
                return Err("无法创建终端错误输出管道".to_string());
            }
        }

        let mut hpc: HPCON = 0;
        let result = CreatePseudoConsole(
            COORD {
                X: cols as i16,
                Y: rows as i16,
            },
            input_read,
            output_write,
            0,
            &mut hpc,
        );
        CloseHandle(input_read);
        CloseHandle(output_write);
        if result < 0 {
            CloseHandle(input_write);
            CloseHandle(output_read);
            if !stderr_read.is_null() {
                CloseHandle(stderr_read);
                CloseHandle(stderr_write);
            }
            return Err(format!("无法创建终端会话（HRESULT {result}）"));
        }

        let mut startup: STARTUPINFOEXW = std::mem::zeroed();
        startup.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
        // A zeroed STARTUPINFOEXW would let the child inherit the parent's
        // redirected std handles instead of attaching to the pseudoconsole.
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        if sanitize_stderr {
            // NULL keeps stdin/stdout on the pseudoconsole while stderr is
            // redirected; INVALID_HANDLE_VALUE would break the console handles
            // as soon as any one standard handle is a real pipe.
            startup.StartupInfo.hStdInput = std::ptr::null_mut();
            startup.StartupInfo.hStdOutput = std::ptr::null_mut();
            startup.StartupInfo.hStdError = stderr_write;
        } else {
            startup.StartupInfo.hStdInput = INVALID_HANDLE_VALUE;
            startup.StartupInfo.hStdOutput = INVALID_HANDLE_VALUE;
            startup.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
        }
        let attribute_count = if sanitize_stderr { 2 } else { 1 };
        let mut attribute_size = 0usize;
        InitializeProcThreadAttributeList(
            std::ptr::null_mut(),
            attribute_count,
            0,
            &mut attribute_size,
        );
        let words = attribute_size.div_ceil(std::mem::size_of::<usize>()).max(1);
        let mut attribute_buffer = vec![0usize; words];
        let attributes = attribute_buffer.as_mut_ptr() as *mut core::ffi::c_void;
        if InitializeProcThreadAttributeList(attributes, attribute_count, 0, &mut attribute_size)
            == 0
        {
            CloseHandle(input_write);
            CloseHandle(output_read);
            if !stderr_read.is_null() {
                CloseHandle(stderr_read);
                CloseHandle(stderr_write);
            }
            ClosePseudoConsole(hpc);
            return Err("无法初始化终端属性".to_string());
        }
        let updated = UpdateProcThreadAttribute(
            attributes,
            0,
            PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
            hpc as *const core::ffi::c_void,
            std::mem::size_of::<HPCON>(),
            std::ptr::null_mut(),
            std::ptr::null(),
        );
        let mut handles_updated = updated != 0;
        if handles_updated && sanitize_stderr {
            let inherited: [HANDLE; 1] = [stderr_write];
            handles_updated = UpdateProcThreadAttribute(
                attributes,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                inherited.as_ptr() as *const core::ffi::c_void,
                std::mem::size_of::<HANDLE>(),
                std::ptr::null_mut(),
                std::ptr::null(),
            ) != 0;
        }
        if !handles_updated {
            DeleteProcThreadAttributeList(attributes);
            CloseHandle(input_write);
            CloseHandle(output_read);
            if !stderr_read.is_null() {
                CloseHandle(stderr_read);
                CloseHandle(stderr_write);
            }
            ClosePseudoConsole(hpc);
            return Err("无法绑定终端属性".to_string());
        }
        startup.lpAttributeList = attributes;

        let mut command: Vec<u16> = command_line
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let env_block = if ssh_env {
            let vars = std::env::vars_os()
                .filter(|(name, _)| crate::remote_ssh::is_ssh_env_allowed(&name.to_string_lossy()));
            sanitized_env_block(vars)
        } else {
            let merged = merged_env_vars(std::env::vars_os(), extra_env);
            sanitized_env_block(merged.into_iter())
        };
        let cwd_wide = wide(cwd);
        let mut process_info: PROCESS_INFORMATION = std::mem::zeroed();
        let inherit_handles = if sanitize_stderr { 1 } else { 0 };
        let created = CreateProcessW(
            std::ptr::null(),
            command.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            inherit_handles,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
            env_block.as_ptr() as *const core::ffi::c_void,
            cwd_wide.as_ptr(),
            &startup.StartupInfo,
            &mut process_info,
        );
        DeleteProcThreadAttributeList(attributes);
        if created == 0 {
            let error = GetLastError();
            CloseHandle(input_write);
            CloseHandle(output_read);
            if !stderr_read.is_null() {
                CloseHandle(stderr_read);
                CloseHandle(stderr_write);
            }
            ClosePseudoConsole(hpc);
            return Err(format!("无法启动终端进程（错误 {error}）"));
        }
        CloseHandle(process_info.hThread);
        if sanitize_stderr {
            CloseHandle(stderr_write);
        }

        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        let job = if job.is_null() {
            None
        } else {
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let configured = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if configured == 0 || AssignProcessToJobObject(job, process_info.hProcess) == 0 {
                CloseHandle(job);
                None
            } else {
                Some(SendHandle::new(job))
            }
        };

        let ring = Arc::new(Mutex::new(VecDeque::new()));
        let running = Arc::new(AtomicBool::new(true));
        let exit_code = Arc::new(Mutex::new(None));
        let (sender, receiver) = sync_channel::<ReaderMessage>(32);
        let process_raw = SendHandle::new(process_info.hProcess);
        let mut reader_handle: HANDLE = std::ptr::null_mut();
        let duplicated = DuplicateHandle(
            GetCurrentProcess(),
            process_raw.raw(),
            GetCurrentProcess(),
            &mut reader_handle,
            0,
            0,
            DUPLICATE_SAME_ACCESS,
        );
        if duplicated == 0 {
            TerminateProcess(process_raw.raw(), 0);
            CloseHandle(output_read);
            CloseHandle(input_write);
            if !stderr_read.is_null() {
                CloseHandle(stderr_read);
            }
            ClosePseudoConsole(hpc);
            return Err(format!(
                "无法复制终端进程句柄：{}",
                std::io::Error::last_os_error()
            ));
        }
        let reader_process = SendHandle::new(reader_handle);
        let reader_output = output_read as usize;
        let reader_stderr = if sanitize_stderr {
            Some(SendHandle::new(stderr_read))
        } else {
            None
        };
        let reader_ring = Arc::clone(&ring);
        let reader_sender = sender.clone();
        let reader_stop = Arc::new(AtomicBool::new(false));
        let reader_stop_flag = Arc::clone(&reader_stop);
        let (reader_done_tx, reader_done) = std::sync::mpsc::channel::<()>();
        let reader = std::thread::Builder::new()
            .name("zoder-terminal-reader".to_string())
            .spawn(move || {
                let output = SendHandle(reader_output);
                let mut stderr = reader_stderr;
                let mut stderr_tail: Vec<u8> = Vec::new();
                let mut buffer = vec![0u8; READ_CHUNK];
                let mut exited_at: Option<Instant> = None;
                loop {
                    if reader_stop_flag.load(Ordering::SeqCst) {
                        break;
                    }
                    if let Some(pipe) = stderr.as_ref() {
                        // SAFETY: this thread owns the read half of the stderr
                        // pipe exclusively and the scratch buffer is in bounds.
                        let alive = drain_pipe(pipe.raw(), &mut buffer, |chunk| {
                            feed_sanitized_stderr(
                                chunk,
                                &mut stderr_tail,
                                &reader_ring,
                                &reader_sender,
                            )
                        });
                        if !alive {
                            stderr = None;
                            let _ = flush_sanitized_stderr(
                                &mut stderr_tail,
                                &reader_ring,
                                &reader_sender,
                            );
                        }
                    }
                    let mut available: u32 = 0;
                    let peeked = PeekNamedPipe(
                        output.raw(),
                        std::ptr::null_mut(),
                        0,
                        std::ptr::null_mut(),
                        &mut available,
                        std::ptr::null_mut(),
                    );
                    if peeked == 0 {
                        break;
                    }
                    if available > 0 {
                        let mut read: u32 = 0;
                        let request = (available as usize).min(buffer.len()) as u32;
                        let ok = ReadFile(
                            output.raw(),
                            buffer.as_mut_ptr(),
                            request,
                            &mut read,
                            std::ptr::null_mut(),
                        );
                        if ok == 0 || read == 0 {
                            break;
                        }
                        let chunk = &buffer[..read as usize];
                        append_to_ring(&reader_ring, chunk);
                        if reader_sender
                            .send(ReaderMessage::Data(chunk.to_vec()))
                            .is_err()
                        {
                            break;
                        }
                        exited_at = None;
                        continue;
                    }
                    if WaitForSingleObject(reader_process.raw(), 0) == 0 {
                        // ConPTY can flush the last output just after the child
                        // exits, so keep draining briefly before ending.
                        let seen = *exited_at.get_or_insert_with(Instant::now);
                        if seen.elapsed() >= Duration::from_millis(300) {
                            break;
                        }
                    } else {
                        exited_at = None;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                if let Some(pipe) = stderr.as_ref() {
                    let mut buffer = vec![0u8; READ_CHUNK];
                    // SAFETY: same exclusive ownership as the loop above.
                    let _ = drain_pipe(pipe.raw(), &mut buffer, |chunk| {
                        feed_sanitized_stderr(chunk, &mut stderr_tail, &reader_ring, &reader_sender)
                    });
                }
                let _ = flush_sanitized_stderr(&mut stderr_tail, &reader_ring, &reader_sender);
                let mut code: u32 = 0;
                let exited = WaitForSingleObject(reader_process.raw(), 5000) == 0
                    && GetExitCodeProcess(reader_process.raw(), &mut code) != 0;
                let code = if exited { code as i32 } else { -1 };
                let _ = reader_sender.send(ReaderMessage::Exit(code));
                let _ = reader_done_tx.send(());
            })
            .map_err(|error| {
                TerminateProcess(process_raw.raw(), 0);
                CloseHandle(output_read);
                CloseHandle(input_write);
                if !stderr_read.is_null() {
                    CloseHandle(stderr_read);
                }
                ClosePseudoConsole(hpc);
                format!("无法启动终端读取线程：{error}")
            })?;
        drop(reader);

        let flusher_running = Arc::clone(&running);
        let flusher_exit = Arc::clone(&exit_code);
        std::thread::Builder::new()
            .name("zoder-terminal-flusher".to_string())
            .spawn(move || flush_loop(receiver, on_output, on_exit, flusher_running, flusher_exit))
            .map_err(|error| {
                reader_stop.store(true, Ordering::SeqCst);
                TerminateProcess(process_raw.raw(), 0);
                CloseHandle(input_write);
                ClosePseudoConsole(hpc);
                format!("无法启动终端输出线程：{error}")
            })?;

        Ok(Terminal {
            id,
            kind: kind.to_string(),
            profile_id,
            cwd: display_cwd
                .map(str::to_string)
                .unwrap_or_else(|| cwd.to_string_lossy().into_owned()),
            shell,
            cols,
            rows,
            ring,
            running,
            exit_code,
            backend: TerminalBackend::Local {
                hpc,
                input: SendHandle::new(input_write),
                job,
                process: process_raw,
                stop: reader_stop,
                reader_done,
            },
        })
    }
}

fn flush_loop<O, E>(
    receiver: Receiver<ReaderMessage>,
    on_output: O,
    on_exit: E,
    running: Arc<AtomicBool>,
    exit_code: Arc<Mutex<Option<i32>>>,
) where
    O: Fn(&[u8]),
    E: Fn(i32),
{
    let mut pending = Vec::new();
    let mut tail = Vec::new();
    let mut last_flush = Instant::now();
    loop {
        match receiver.recv_timeout(FLUSH_INTERVAL) {
            Ok(ReaderMessage::Data(chunk)) => {
                pending.extend_from_slice(&chunk);
                if pending.len() >= FLUSH_BYTES || last_flush.elapsed() >= FLUSH_INTERVAL {
                    flush_text(&mut pending, &mut tail, &on_output);
                    last_flush = Instant::now();
                }
            }
            Ok(ReaderMessage::Exit(code)) => {
                flush_text(&mut pending, &mut tail, &on_output);
                if !tail.is_empty() {
                    on_output(&tail);
                }
                running.store(false, Ordering::SeqCst);
                if let Ok(mut slot) = exit_code.lock() {
                    *slot = Some(code);
                }
                on_exit(code);
                break;
            }
            Err(RecvTimeoutError::Timeout) => {
                if !pending.is_empty() {
                    flush_text(&mut pending, &mut tail, &on_output);
                    last_flush = Instant::now();
                }
            }
            Err(RecvTimeoutError::Disconnected) => {
                flush_text(&mut pending, &mut tail, &on_output);
                running.store(false, Ordering::SeqCst);
                on_exit(-1);
                break;
            }
        }
    }
}

const MAX_TERMINALS: usize = 8;

fn lock_terminal_map<'a>(
    state: &'a Mutex<HashMap<String, Terminal>>,
) -> Result<std::sync::MutexGuard<'a, HashMap<String, Terminal>>, String> {
    state.lock().map_err(|_| "终端状态不可用".to_string())
}

fn lock_state<'a>(
    state: &'a State<'_, TerminalState>,
) -> Result<std::sync::MutexGuard<'a, HashMap<String, Terminal>>, String> {
    lock_terminal_map(&state.0)
}

fn terminal_by_id<'a>(
    guard: &'a mut HashMap<String, Terminal>,
    id: &str,
) -> Result<&'a mut Terminal, String> {
    guard.get_mut(id).ok_or_else(|| "终端未启动".to_string())
}

fn insert_terminal(
    guard: &mut HashMap<String, Terminal>,
    terminal: Terminal,
) -> Result<(), String> {
    if guard.len() >= MAX_TERMINALS {
        return Err("终端数量已达上限".to_string());
    }
    guard.insert(terminal.id.clone(), terminal);
    Ok(())
}

fn insert_started_terminal(
    state: &TerminalState,
    guard: std::sync::MutexGuard<'_, HashMap<String, Terminal>>,
    terminal: Terminal,
    generation: u64,
) -> Result<(), String> {
    let mut guard = guard;
    if state.1.load(Ordering::SeqCst) != generation {
        drop(guard);
        drop(terminal);
        return Err("终端已停止".to_string());
    }
    insert_terminal(&mut guard, terminal)
}

fn take_terminal(guard: &mut HashMap<String, Terminal>, id: &str) -> Option<Terminal> {
    guard.remove(id)
}

fn spawn_for(
    app: &AppHandle,
    id: &str,
    root: &Path,
    command_line: &str,
    shell: &str,
) -> Result<Terminal, String> {
    let output_id = id.to_string();
    let exit_id = id.to_string();
    let output_app = app.clone();
    let exit_app = app.clone();
    spawn_terminal_with(
        SpawnConfig {
            id: id.to_string(),
            cwd: root,
            display_cwd: None,
            cols: DEFAULT_COLS,
            rows: DEFAULT_ROWS,
            command_line,
            shell: shell.to_string(),
            kind: "local",
            profile_id: None,
            ssh_env: false,
            sanitize_stderr: false,
            extra_env: &[],
        },
        move |chunk| {
            let _ = output_app.emit(
                "terminal://output",
                TerminalOutput {
                    id: output_id.clone(),
                    data: String::from_utf8_lossy(chunk).into_owned(),
                },
            );
        },
        move |code| {
            let _ = exit_app.emit(
                "terminal://exit",
                TerminalExit {
                    id: exit_id.clone(),
                    code,
                },
            );
        },
    )
}

/// Spawns a user-confirmed CLI agent in the same ConPTY + Job Object path a
/// local terminal uses (Phase 5 T053). Arguments are an argv array, never a
/// shell string; control characters were rejected by `terminal_backend`.
pub(crate) fn terminal_info_by_id(state: &TerminalState, id: &str) -> Option<TerminalInfo> {
    let guard = lock_terminal_map(&state.0).ok()?;
    guard.get(id).map(|terminal| terminal.info())
}

/// Stops the terminal-hosted backend bound to `profile_id`, if any. The
/// terminal is removed and dropped, which terminates its Job Object tree.
pub(crate) fn stop_backend_terminal_for_profile(
    state: &TerminalState,
    profile_id: &str,
) -> Result<Option<TerminalInfo>, String> {
    let removed = {
        let mut guard = lock_terminal_map(&state.0)?;
        let ids: Vec<String> = guard
            .values()
            .filter(|terminal| {
                terminal.kind == "terminal-backend"
                    && terminal.profile_id.as_deref() == Some(profile_id)
            })
            .map(|terminal| terminal.id.clone())
            .collect();
        let mut last_info = None;
        let mut removed = Vec::new();
        for id in ids {
            if let Some(terminal) = take_terminal(&mut guard, &id) {
                last_info = Some(terminal.info());
                removed.push(terminal);
            }
        }
        (removed, last_info)
    };
    drop(removed.0);
    Ok(removed.1)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn spawn_backend_terminal(
    app: &AppHandle,
    state: &TerminalState,
    id: &str,
    profile_id: &str,
    workspace: &str,
    argv: &[String],
    extra_env: &[(String, String)],
    on_exit: Option<Box<dyn Fn(i32) + Send>>,
) -> Result<TerminalInfo, String> {
    if argv.is_empty() {
        return Err("终端后端缺少命令".to_string());
    }
    let root = validate_workspace(workspace)?;
    let command_line = argv
        .iter()
        .map(|arg| quote_windows_arg(arg))
        .collect::<Vec<_>>()
        .join(" ");
    let output_id = id.to_string();
    let exit_id = id.to_string();
    let output_app = app.clone();
    let exit_app = app.clone();
    let terminal = spawn_terminal_with(
        SpawnConfig {
            id: id.to_string(),
            cwd: &root,
            display_cwd: None,
            cols: DEFAULT_COLS,
            rows: DEFAULT_ROWS,
            command_line: &command_line,
            shell: argv[0].clone(),
            kind: "terminal-backend",
            profile_id: Some(profile_id.to_string()),
            ssh_env: false,
            sanitize_stderr: false,
            extra_env,
        },
        move |chunk| {
            let _ = output_app.emit(
                "terminal://output",
                TerminalOutput {
                    id: output_id.clone(),
                    data: String::from_utf8_lossy(chunk).into_owned(),
                },
            );
        },
        move |code| {
            if let Some(hook) = on_exit.as_ref() {
                hook(code);
            }
            let _ = exit_app.emit(
                "terminal://exit",
                TerminalExit {
                    id: exit_id.clone(),
                    code,
                },
            );
        },
    )?;
    let info = terminal.info();
    let mut guard = lock_terminal_map(&state.0)?;
    insert_terminal(&mut guard, terminal)?;
    Ok(info)
}

#[tauri::command(async)]
pub fn terminal_start(
    backend: State<'_, crate::goose::BackendState>,
    app: AppHandle,
    state: State<'_, TerminalState>,
    workspace: String,
) -> Result<TerminalInfo, String> {
    crate::features::require(crate::features::TERMINAL)?;
    // FR-005: this command spawns a *local* PowerShell. Under a declared-remote
    // scope the `workspace` string is a POSIX path, so it must not be canonicalized
    // into a local directory and given a shell -- the same guard the path commands in
    // `workspace.rs` carry, taken before any filesystem or process action.
    crate::workspace_scope::require_local_scope(&backend)?;
    let root = validate_workspace(&workspace)?;
    {
        let guard = lock_state(&state)?;
        if guard.len() >= MAX_TERMINALS {
            return Err("终端数量已达上限".to_string());
        }
    }
    let (_, command_line) = powershell_command();
    let id = crate::goose::generate_token();
    let generation = state.1.load(Ordering::SeqCst);
    let terminal = spawn_for(&app, &id, &root, &command_line, "PowerShell")?;
    let info = terminal.info();
    let guard = lock_state(&state)?;
    insert_started_terminal(&state, guard, terminal, generation)?;
    Ok(info)
}

/// Creates a Terminal entry for an SSH session. The `cwd` is kept as-is (POSIX
/// format) since it refers to a remote path that must not be normalized through
/// the local filesystem. The child is boxed behind its own mutex so the output
/// thread can poll it without touching the terminal-state lock.
#[cfg(test)]
fn create_ssh_terminal(
    id: String,
    cwd: String,
    profile_id: String,
    child: Option<std::process::Child>,
) -> Terminal {
    Terminal {
        id,
        kind: "ssh".to_string(),
        profile_id: Some(profile_id),
        cwd,
        shell: "ssh".to_string(),
        cols: DEFAULT_COLS,
        rows: DEFAULT_ROWS,
        ring: Arc::new(Mutex::new(VecDeque::new())),
        running: Arc::new(AtomicBool::new(true)),
        exit_code: Arc::new(Mutex::new(None)),
        backend: TerminalBackend::Ssh {
            child: child.map(|child| Arc::new(Mutex::new(child))),
            stop: Arc::new(AtomicBool::new(false)),
        },
    }
}

/// Pumps an SSH child's stdout/stderr into the same ring and `terminal://output`
/// path a local terminal uses (stdout raw, stderr sanitized line by line),
/// then reports the exit through `terminal://exit`
/// (T012 finding d: nothing read the pipes, so the ring stayed empty, a full
/// pipe stalled the child, and `running`/`exitCode` never changed).
///
/// Both read handles are taken out of the child before any thread starts, and
/// the child itself is only locked for a non-blocking `try_wait`, so no reader
/// thread can hold or wait on the terminal-state lock.
#[cfg(test)]
fn start_ssh_pump<O, E>(terminal: &Terminal, on_output: O, on_exit: E) -> Result<(), String>
where
    O: Fn(&[u8]) + Send + 'static,
    E: Fn(i32) + Send + 'static,
{
    let TerminalBackend::Ssh { child, stop } = &terminal.backend else {
        return Err("仅 SSH 终端支持输出线程".to_string());
    };
    let Some(child) = child else {
        return Ok(());
    };
    let (stdout, stderr) = {
        let mut guard = child
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        (guard.stdout.take(), guard.stderr.take())
    };
    let (sender, receiver) = sync_channel::<ReaderMessage>(32);
    let ring = Arc::clone(&terminal.ring);
    let pump_child = Arc::clone(child);
    let pump_stop = Arc::clone(stop);
    std::thread::Builder::new()
        .name("zoder-ssh-reader".to_string())
        .spawn(move || {
            let mut buffer = vec![0u8; READ_CHUNK];
            let mut stdout = stdout;
            let mut stderr = stderr;
            let mut stderr_tail: Vec<u8> = Vec::new();
            let mut code: Option<i32> = None;
            let mut draining_since: Option<Instant> = None;
            loop {
                if pump_stop.load(Ordering::SeqCst) {
                    break;
                }
                let mut writers_open = false;
                if let Some(pipe) = stdout.as_ref() {
                    // SAFETY: this thread took the read half from the child and
                    // is its only reader; the buffer slice is in bounds and the
                    // child keeps the pipe alive.
                    let alive = unsafe {
                        drain_pipe(pipe.as_raw_handle(), &mut buffer, |chunk| {
                            emit_terminal_chunk(chunk, &ring, &sender)
                        })
                    };
                    if alive {
                        writers_open = true;
                    } else {
                        stdout = None;
                    }
                }
                if let Some(pipe) = stderr.as_ref() {
                    // SAFETY: as above — a read half owned exclusively by this
                    // thread, drained into a buffer it also owns.
                    let alive = unsafe {
                        drain_pipe(pipe.as_raw_handle(), &mut buffer, |chunk| {
                            feed_sanitized_stderr(chunk, &mut stderr_tail, &ring, &sender)
                        })
                    };
                    if alive {
                        writers_open = true;
                    } else {
                        stderr = None;
                        let _ = flush_sanitized_stderr(&mut stderr_tail, &ring, &sender);
                    }
                }
                match ssh_exit_status(&pump_child) {
                    Some(status) => {
                        code = Some(status.code().unwrap_or(-1));
                        if !writers_open {
                            break;
                        }
                        // The tail can still be in flight when the process is
                        // already gone, so keep draining for a short window.
                        let seen = *draining_since.get_or_insert_with(Instant::now);
                        if seen.elapsed() >= SSH_DRAIN_GRACE {
                            break;
                        }
                    }
                    None => draining_since = None,
                }
                std::thread::sleep(SSH_POLL_INTERVAL);
            }
            let _ = flush_sanitized_stderr(&mut stderr_tail, &ring, &sender);
            let code = code.unwrap_or_else(|| wait_for_ssh_exit(&pump_child));
            let _ = sender.send(ReaderMessage::Exit(code));
        })
        .map_err(|error| format!("无法启动 SSH 输出线程：{error}"))?;

    let flusher_running = Arc::clone(&terminal.running);
    let flusher_exit = Arc::clone(&terminal.exit_code);
    std::thread::Builder::new()
        .name("zoder-ssh-flusher".to_string())
        .spawn(move || flush_loop(receiver, on_output, on_exit, flusher_running, flusher_exit))
        .map_err(|error| {
            stop.store(true, Ordering::SeqCst);
            format!("无法启动 SSH 刷新线程：{error}")
        })?;
    Ok(())
}

fn spawn_ssh_for(
    app: &AppHandle,
    id: &str,
    workspace: &str,
    profile_id: &str,
    command_line: &str,
) -> Result<Terminal, String> {
    let local_cwd = std::env::temp_dir();
    let output_id = id.to_string();
    let exit_id = id.to_string();
    let output_app = app.clone();
    let exit_app = app.clone();
    spawn_terminal_with(
        SpawnConfig {
            id: id.to_string(),
            cwd: &local_cwd,
            display_cwd: Some(workspace),
            cols: DEFAULT_COLS,
            rows: DEFAULT_ROWS,
            command_line,
            shell: "ssh".to_string(),
            kind: "ssh",
            profile_id: Some(profile_id.to_string()),
            ssh_env: true,
            sanitize_stderr: true,
            extra_env: &[],
        },
        move |chunk| {
            let _ = output_app.emit(
                "terminal://output",
                TerminalOutput {
                    id: output_id.clone(),
                    data: String::from_utf8_lossy(chunk).into_owned(),
                },
            );
        },
        move |code| {
            let _ = exit_app.emit(
                "terminal://exit",
                TerminalExit {
                    id: exit_id.clone(),
                    code,
                },
            );
        },
    )
}

#[tauri::command(async)]
pub async fn terminal_start_ssh(
    profile_id: String,
    workspace: String,
    app: AppHandle,
    backend_state: State<'_, crate::goose::BackendState>,
    state: State<'_, TerminalState>,
) -> Result<TerminalInfo, String> {
    crate::features::require(crate::features::TERMINAL)?;
    let command_line = resolve_ssh_terminal(&profile_id, &workspace)?;
    {
        let guard = lock_terminal_map(&state.0)?;
        if guard.len() >= MAX_TERMINALS {
            return Err("终端数量已达上限".to_string());
        }
    }
    let id = crate::goose::generate_token();
    let generation = state.1.load(Ordering::SeqCst);
    let terminal = spawn_ssh_for(&app, &id, &workspace, &profile_id, &command_line)?;
    let info = terminal.info();
    let guard = lock_terminal_map(&state.0)?;
    insert_started_terminal(&state, guard, terminal, generation)?;

    let _ = backend_state;
    Ok(info)
}

fn write_terminal_input(
    state: &Mutex<HashMap<String, Terminal>>,
    id: &str,
    data: &str,
) -> Result<(), String> {
    let bytes = data.as_bytes();
    if bytes.is_empty() {
        return Ok(());
    }
    if bytes.len() > MAX_INPUT_BYTES {
        return Err("单次终端输入超过 64 KB".to_string());
    }
    // Never hold the terminal lock while writing: a child that stops reading
    // would block the pipe and freeze stop/resize behind the same lock.
    let handle: HANDLE = {
        let mut guard = lock_terminal_map(state)?;
        let terminal = terminal_by_id(&mut guard, id)?;
        let input = match &terminal.backend {
            TerminalBackend::Local { input, .. } => input,
            #[cfg(test)]
            TerminalBackend::Ssh { .. } => return Err("SSH 终端不支持直接输入".to_string()),
        };
        let mut duplicate: HANDLE = std::ptr::null_mut();
        // SAFETY: the source handle is live while the state lock is held, and
        // the duplicate is an independent handle that this thread owns.
        let duplicated = unsafe {
            DuplicateHandle(
                GetCurrentProcess(),
                input.raw(),
                GetCurrentProcess(),
                &mut duplicate,
                0,
                0,
                DUPLICATE_SAME_ACCESS,
            )
        };
        if duplicated == 0 {
            return Err("无法复制终端输入句柄".to_string());
        }
        duplicate
    };
    // SAFETY: `handle` is a live duplicate owned by this function; every slice
    // passed to WriteFile is in bounds and the handle is closed once at the end.
    let failure = unsafe {
        let mut written: u32 = 0;
        let mut offset = 0usize;
        let mut failure = None;
        while offset < bytes.len() {
            if WriteFile(
                handle,
                bytes[offset..].as_ptr(),
                (bytes.len() - offset) as u32,
                &mut written,
                std::ptr::null_mut(),
            ) == 0
            {
                failure = Some("无法写入终端".to_string());
                break;
            }
            if written == 0 {
                failure = Some("终端未接受输入".to_string());
                break;
            }
            offset += written as usize;
        }
        CloseHandle(handle);
        failure
    };
    failure.map_or(Ok(()), Err)
}

#[tauri::command(async)]
pub fn terminal_input(
    state: State<'_, TerminalState>,
    id: String,
    data: String,
) -> Result<(), String> {
    write_terminal_input(&state.0, &id, &data)
}

fn resize_terminal(
    state: &Mutex<HashMap<String, Terminal>>,
    id: &str,
    cols: u16,
    rows: u16,
) -> Result<TerminalInfo, String> {
    let mut guard = lock_terminal_map(state)?;
    let terminal = terminal_by_id(&mut guard, id)?;
    let (cols, rows) = clamp_size(cols, rows);
    match &terminal.backend {
        TerminalBackend::Local { hpc, .. } => {
            // SAFETY: `hpc` is a live pseudoconsole owned by the terminal held
            // under the state lock; ResizePseudoConsole only reads it.
            let result = unsafe {
                ResizePseudoConsole(
                    *hpc,
                    COORD {
                        X: cols as i16,
                        Y: rows as i16,
                    },
                )
            };
            if result < 0 {
                return Err(format!("无法调整终端尺寸（HRESULT {result}）"));
            }
        }
        #[cfg(test)]
        TerminalBackend::Ssh { .. } => return Err("SSH 终端不支持调整尺寸".to_string()),
    }
    terminal.cols = cols;
    terminal.rows = rows;
    Ok(terminal.info())
}

#[tauri::command(async)]
pub fn terminal_resize(
    state: State<'_, TerminalState>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<TerminalInfo, String> {
    resize_terminal(&state.0, &id, cols, rows)
}

#[tauri::command(async)]
pub fn terminal_stop(state: State<'_, TerminalState>, id: String) -> Result<(), String> {
    let removed = {
        let mut guard = lock_state(&state)?;
        take_terminal(&mut guard, &id)
    };
    drop(removed);
    Ok(())
}

fn drain_all_terminals(guard: &mut HashMap<String, Terminal>) -> Vec<Terminal> {
    guard.drain().map(|(_, terminal)| terminal).collect()
}

/// Stops every terminal and bumps the generation so in-flight starts are
/// rejected. Shared by the command and the Terminal kill switch (audit S4).
pub(crate) fn stop_all_terminals(state: &TerminalState) -> Result<(), String> {
    let removed = {
        let mut guard = lock_terminal_map(&state.0)?;
        let removed = drain_all_terminals(&mut guard);
        state.1.fetch_add(1, Ordering::SeqCst);
        removed
    };
    drop(removed);
    Ok(())
}

#[tauri::command(async)]
pub fn terminal_stop_all(state: State<'_, TerminalState>) -> Result<(), String> {
    stop_all_terminals(&state)
}

#[tauri::command(async)]
pub fn terminal_list(state: State<'_, TerminalState>) -> Result<Vec<TerminalInfo>, String> {
    let guard = lock_state(&state)?;
    Ok(guard.values().map(Terminal::info).collect())
}

#[derive(Debug, PartialEq)]
enum RestartTarget {
    Local,
    Ssh {
        profile_id: String,
        workspace: String,
    },
}

fn restart_target(terminal: &Terminal) -> Result<RestartTarget, String> {
    if terminal.kind == "ssh" {
        let profile_id = terminal
            .profile_id
            .clone()
            .ok_or_else(|| "SSH 终端缺少后端配置引用".to_string())?;
        Ok(RestartTarget::Ssh {
            profile_id,
            workspace: terminal.cwd.clone(),
        })
    } else {
        Ok(RestartTarget::Local)
    }
}

#[tauri::command(async)]
pub fn terminal_restart(
    backend: State<'_, crate::goose::BackendState>,
    app: AppHandle,
    state: State<'_, TerminalState>,
    id: String,
    workspace: String,
) -> Result<TerminalInfo, String> {
    let target = {
        let guard = lock_terminal_map(&state.0)?;
        let terminal = guard.get(&id).ok_or_else(|| "终端未启动".to_string())?;
        restart_target(terminal)?
    };
    match target {
        RestartTarget::Local => {
            // Same reasoning as `terminal_start`: the restart path re-spawns a local shell at
            // the validated workspace, so the scope is decided before anything is touched --
            // including before the entry is taken out of the map, which would otherwise leave a
            // remote-scoped call having mutated local terminal state.
            crate::workspace_scope::require_local_scope(&backend)?;
            let root = validate_workspace(&workspace)?;
            let (_, command_line) = powershell_command();
            let removed = {
                let mut guard = lock_terminal_map(&state.0)?;
                take_terminal(&mut guard, &id)
            };
            let Some(old) = removed else {
                return Err("终端未启动".to_string());
            };
            drop(old);
            // Audit C6: capture the generation before the spawn and re-check
            // after it, exactly like `terminal_start`; otherwise a
            // `terminal_stop_all` landing mid-restart leaves a live PTY with
            // no tab to stop it from.
            let generation = state.1.load(Ordering::SeqCst);
            let terminal = spawn_for(&app, &id, &root, &command_line, "PowerShell")?;
            let info = terminal.info();
            let guard = lock_terminal_map(&state.0)?;
            if guard.len() >= MAX_TERMINALS {
                return Err("终端数量已达上限".to_string());
            }
            insert_started_terminal(&state, guard, terminal, generation)?;
            Ok(info)
        }
        RestartTarget::Ssh {
            profile_id,
            workspace: remote_workspace,
        } => {
            let command_line = resolve_ssh_terminal(&profile_id, &remote_workspace)?;
            let removed = {
                let mut guard = lock_terminal_map(&state.0)?;
                take_terminal(&mut guard, &id)
            };
            let Some(old) = removed else {
                return Err("终端未启动".to_string());
            };
            drop(old);
            // Audit C6: same generation re-check as the local arm above.
            let generation = state.1.load(Ordering::SeqCst);
            let terminal = spawn_ssh_for(&app, &id, &remote_workspace, &profile_id, &command_line)?;
            let info = terminal.info();
            let guard = lock_terminal_map(&state.0)?;
            if guard.len() >= MAX_TERMINALS {
                return Err("终端数量已达上限".to_string());
            }
            insert_started_terminal(&state, guard, terminal, generation)?;
            Ok(info)
        }
    }
}

#[tauri::command(async)]
pub fn terminal_snapshot(state: State<'_, TerminalState>, id: String) -> Result<String, String> {
    let guard = lock_state(&state)?;
    let terminal = guard.get(&id).ok_or_else(|| "终端未启动".to_string())?;
    let ring = terminal
        .ring
        .lock()
        .map_err(|_| "终端缓冲不可用".to_string())?;
    let bytes: Vec<u8> = ring.iter().copied().collect();
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cmd_line(command: &str) -> String {
        format!("cmd.exe /C \"{command}\"")
    }

    /// Extracts the local backend's input handle for test writes.
    fn local_input(terminal: &Terminal) -> &SendHandle {
        match &terminal.backend {
            TerminalBackend::Local { input, .. } => input,
            TerminalBackend::Ssh { .. } => panic!("expected local terminal"),
        }
    }

    /// Extracts the local backend's HPCON for test resizes.
    fn local_hpc(terminal: &Terminal) -> HPCON {
        match &terminal.backend {
            TerminalBackend::Local { hpc, .. } => *hpc,
            TerminalBackend::Ssh { .. } => panic!("expected local terminal"),
        }
    }

    /// Takes the local backend's process handle for test manipulation.
    fn take_local_process(terminal: &mut Terminal) -> SendHandle {
        match &mut terminal.backend {
            TerminalBackend::Local { process, .. } => std::mem::replace(process, SendHandle(0)),
            TerminalBackend::Ssh { .. } => panic!("expected local terminal"),
        }
    }

    fn spawn_test<O, E>(command: &str, on_output: O, on_exit: E) -> Result<Terminal, String>
    where
        O: Fn(&[u8]) + Send + 'static,
        E: Fn(i32) + Send + 'static,
    {
        spawn_test_id("test", command, on_output, on_exit)
    }

    fn spawn_test_id<O, E>(
        id: &str,
        command: &str,
        on_output: O,
        on_exit: E,
    ) -> Result<Terminal, String>
    where
        O: Fn(&[u8]) + Send + 'static,
        E: Fn(i32) + Send + 'static,
    {
        spawn_terminal_with(
            SpawnConfig {
                id: id.to_string(),
                cwd: Path::new("C:\\"),
                display_cwd: None,
                cols: 80,
                rows: 24,
                command_line: command,
                shell: "cmd.exe".to_string(),
                kind: "local",
                profile_id: None,
                ssh_env: false,
                sanitize_stderr: false,
                extra_env: &[],
            },
            on_output,
            on_exit,
        )
    }

    #[test]
    fn merges_extra_env_case_insensitively_without_leaking_internal_names() {
        let base = vec![
            ("PATH".to_string(), "C:\\bin".to_string()),
            ("Agent_Token".to_string(), "old".to_string()),
        ]
        .into_iter()
        .map(|(name, value)| (OsString::from(name), OsString::from(value)));
        let merged = merged_env_vars(
            base,
            &[("AGENT_TOKEN".to_string(), "new-secret".to_string())],
        );
        let block = sanitized_env_block(merged.into_iter());
        let text = String::from_utf16_lossy(&block);
        assert!(text.contains("PATH=C:\\bin"));
        assert!(text.contains("AGENT_TOKEN=new-secret"));
        assert!(!text.to_lowercase().contains("agent_token=old"));
    }

    #[test]
    fn stops_only_the_backend_terminal_for_the_requested_profile() {
        let mut map = HashMap::new();
        let mut backend = spawn_test_id(
            "backend",
            &cmd_line("ping -n 5 127.0.0.1 >nul"),
            |_| {},
            |_| {},
        )
        .expect("spawn backend terminal");
        backend.kind = "terminal-backend".to_string();
        backend.profile_id = Some("cli-agent".to_string());
        let mut other = spawn_test_id(
            "other",
            &cmd_line("ping -n 5 127.0.0.1 >nul"),
            |_| {},
            |_| {},
        )
        .expect("spawn other terminal");
        other.profile_id = Some("other-agent".to_string());
        map.insert("backend".to_string(), backend);
        map.insert("other".to_string(), other);
        let state = TerminalState(Mutex::new(map), std::sync::atomic::AtomicU64::new(0));
        let removed = stop_backend_terminal_for_profile(&state, "cli-agent")
            .unwrap()
            .expect("removes matching backend terminal");
        assert_eq!(removed.profile_id.as_deref(), Some("cli-agent"));
        let guard = state.0.lock().unwrap();
        assert!(!guard.contains_key("backend"));
        assert!(guard.contains_key("other"));
    }

    #[test]
    fn sanitizes_the_environment_block() {
        let vars = [
            ("ZODER_SECRET_BROKER_TOKEN".into(), "secret".into()),
            ("GOOSE_SERVER__SECRET_KEY".into(), "secret".into()),
            ("PATH".into(), "C:\\bin".into()),
        ];
        let block = sanitized_env_block(vars.into_iter());
        let text = String::from_utf16_lossy(&block);
        assert!(text.contains("PATH=C:\\bin"));
        assert!(!text.contains("ZODER_"));
        assert!(!text.contains("GOOSE_SERVER__SECRET_KEY"));
    }

    #[test]
    fn runs_a_command_and_reports_its_exit() {
        let output = Arc::new(Mutex::new(Vec::new()));
        let (tx, rx) = std::sync::mpsc::channel();
        let sink = Arc::clone(&output);
        let terminal = spawn_test(
            &cmd_line("echo hello"),
            move |chunk| sink.lock().unwrap().extend_from_slice(chunk),
            move |code| {
                let _ = tx.send(code);
            },
        )
        .unwrap();

        let code = rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert_eq!(code, 0);
        let text = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
        assert!(text.contains("hello"), "{text}");
        drop(terminal);
    }

    #[test]
    fn injects_extra_env_values_into_the_terminal_child() {
        let output = Arc::new(Mutex::new(Vec::new()));
        let (tx, rx) = std::sync::mpsc::channel();
        let sink = Arc::clone(&output);
        let extra = vec![("AGENT_TEST_TOKEN".to_string(), "broker-value-1".to_string())];
        let terminal = spawn_terminal_with(
            SpawnConfig {
                id: "env-test".to_string(),
                cwd: Path::new("C:\\"),
                display_cwd: None,
                cols: 80,
                rows: 24,
                command_line: &cmd_line("echo %AGENT_TEST_TOKEN%"),
                shell: "cmd.exe".to_string(),
                kind: "terminal-backend",
                profile_id: Some("cli-agent".to_string()),
                ssh_env: false,
                sanitize_stderr: false,
                extra_env: &extra,
            },
            move |chunk| sink.lock().unwrap().extend_from_slice(chunk),
            move |code| {
                let _ = tx.send(code);
            },
        )
        .unwrap();
        let code = rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert_eq!(code, 0);
        let text = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
        assert!(text.contains("broker-value-1"), "{text}");
        drop(terminal);
    }

    #[test]
    fn accepts_input_and_reports_output() {
        let output = Arc::new(Mutex::new(Vec::new()));
        let (tx, rx) = std::sync::mpsc::channel();
        let sink = Arc::clone(&output);
        let terminal = spawn_test(
            "cmd.exe /Q",
            move |chunk| sink.lock().unwrap().extend_from_slice(chunk),
            move |code| {
                let _ = tx.send(code);
            },
        )
        .unwrap();

        std::thread::sleep(Duration::from_millis(400));
        // SAFETY: the terminal is alive and owns `input`; the byte slice is
        // valid for the duration of the call.
        unsafe {
            let bytes = b"echo terminal-input\r\nexit\r\n";
            let mut written = 0u32;
            WriteFile(
                local_input(&terminal).raw(),
                bytes.as_ptr(),
                bytes.len() as u32,
                &mut written,
                std::ptr::null_mut(),
            );
        }

        let code = rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert_eq!(code, 0);
        let text = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
        assert!(text.contains("terminal-input"), "{text}");
        drop(terminal);
    }

    #[test]
    fn resizes_the_pty() {
        let output = Arc::new(Mutex::new(Vec::new()));
        let (tx, rx) = std::sync::mpsc::channel();
        let sink = Arc::clone(&output);
        let terminal = spawn_test(
            "cmd.exe /Q",
            move |chunk| sink.lock().unwrap().extend_from_slice(chunk),
            move |code| {
                let _ = tx.send(code);
            },
        )
        .unwrap();

        // SAFETY: the terminal is alive and `hpc` is its live pseudoconsole.
        let resized = unsafe { ResizePseudoConsole(local_hpc(&terminal), COORD { X: 120, Y: 40 }) };
        assert!(resized >= 0);
        std::thread::sleep(Duration::from_millis(400));
        // SAFETY: the terminal is alive and owns `input`; the byte slice is
        // valid for the duration of the call.
        unsafe {
            let bytes = b"mode con\r\nexit\r\n";
            let mut written = 0u32;
            WriteFile(
                local_input(&terminal).raw(),
                bytes.as_ptr(),
                bytes.len() as u32,
                &mut written,
                std::ptr::null_mut(),
            );
        }
        let _ = rx.recv_timeout(Duration::from_secs(10));
        let text = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
        assert!(text.contains("120") || text.contains("Columns"), "{text}");
        drop(terminal);
    }

    #[test]
    fn stops_the_child_process() {
        let output = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&output);
        let terminal = spawn_test(
            "cmd.exe /Q",
            move |chunk| sink.lock().unwrap().extend_from_slice(chunk),
            |_| {},
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(300));
        drop(terminal);
        std::thread::sleep(Duration::from_millis(500));
    }

    #[test]
    fn drops_an_exited_terminal_without_hanging() {
        let (exited, exit_rx) = std::sync::mpsc::channel();
        let terminal = spawn_test(
            &cmd_line("echo bye"),
            |_| {},
            move |code| {
                let _ = exited.send(code);
            },
        )
        .unwrap();
        exit_rx.recv_timeout(Duration::from_secs(10)).unwrap();
        let (done, done_rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            drop(terminal);
            let _ = done.send(());
        });
        assert!(
            done_rx.recv_timeout(Duration::from_secs(5)).is_ok(),
            "dropping an exited terminal hung"
        );
    }

    #[test]
    fn reader_owns_its_own_process_handle() {
        let (exited, exit_rx) = std::sync::mpsc::channel();
        let mut terminal = spawn_test(
            "cmd.exe /Q",
            |_| {},
            move |code| {
                let _ = exited.send(code);
            },
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(300));

        // Simulate Drop closing the terminal's handle while the reader is still
        // draining; the reader must keep working through its own duplicate.
        let terminal_handle = take_local_process(&mut terminal).0;
        // SAFETY: we just took ownership of the original handle and close it
        // once, simulating Terminal::drop while the reader keeps its duplicate.
        unsafe {
            CloseHandle(terminal_handle as HANDLE);
        }

        // SAFETY: the terminal is alive and owns `input`; the byte slice is
        // valid for the duration of the call.
        unsafe {
            let bytes = b"echo alive\r\nexit\r\n";
            let mut written = 0u32;
            WriteFile(
                local_input(&terminal).raw(),
                bytes.as_ptr(),
                bytes.len() as u32,
                &mut written,
                std::ptr::null_mut(),
            );
        }

        let code = exit_rx
            .recv_timeout(Duration::from_secs(10))
            .expect("reader never observed the child exit after its handle was closed");
        assert_eq!(code, 0);
        drop(terminal);
    }

    #[test]
    fn ring_buffer_keeps_the_tail() {
        let mut ring: VecDeque<u8> = VecDeque::new();
        for value in 0..(RING_CAPACITY + 10) {
            ring.push_back((value % 251) as u8);
            while ring.len() > RING_CAPACITY {
                ring.pop_front();
            }
        }
        assert_eq!(ring.len(), RING_CAPACITY);
    }

    #[test]
    fn rejects_invalid_workspaces() {
        assert!(validate_workspace("").is_err());
        assert!(validate_workspace("C:\\__zoder_missing_workspace__").is_err());
    }

    #[test]
    fn splits_utf8_tails_without_corruption() {
        let chunks = std::cell::RefCell::new(Vec::<Vec<u8>>::new());
        let mut pending = vec![0xE4, 0xB8]; // first two bytes of 中
        let mut tail = Vec::new();
        flush_text(&mut pending, &mut tail, &|value| {
            chunks.borrow_mut().push(value.to_vec())
        });
        assert!(chunks.borrow().is_empty());
        let mut pending = vec![0xAD];
        flush_text(&mut pending, &mut tail, &|value| {
            chunks.borrow_mut().push(value.to_vec())
        });
        let text = String::from_utf8(chunks.into_inner().concat()).unwrap();
        assert_eq!(text, "中");
    }

    #[test]
    fn two_terminals_keep_their_output_separate() {
        let alpha = Arc::new(Mutex::new(Vec::new()));
        let beta = Arc::new(Mutex::new(Vec::new()));
        let (tx_a, rx_a) = std::sync::mpsc::channel();
        let (tx_b, rx_b) = std::sync::mpsc::channel();
        let a_sink = Arc::clone(&alpha);
        let b_sink = Arc::clone(&beta);
        let a = spawn_test_id(
            "a",
            &cmd_line("echo alpha"),
            move |chunk| a_sink.lock().unwrap().extend_from_slice(chunk),
            move |code| {
                let _ = tx_a.send(code);
            },
        )
        .unwrap();
        let b = spawn_test_id(
            "b",
            &cmd_line("echo beta"),
            move |chunk| b_sink.lock().unwrap().extend_from_slice(chunk),
            move |code| {
                let _ = tx_b.send(code);
            },
        )
        .unwrap();

        assert_eq!(rx_a.recv_timeout(Duration::from_secs(10)).unwrap(), 0);
        assert_eq!(rx_b.recv_timeout(Duration::from_secs(10)).unwrap(), 0);
        let a_text = String::from_utf8_lossy(&alpha.lock().unwrap()).into_owned();
        let b_text = String::from_utf8_lossy(&beta.lock().unwrap()).into_owned();
        assert!(
            a_text.contains("alpha") && !a_text.contains("beta"),
            "{a_text}"
        );
        assert!(
            b_text.contains("beta") && !b_text.contains("alpha"),
            "{b_text}"
        );
        drop(a);
        drop(b);
    }

    #[test]
    fn late_terminal_start_is_rejected_after_stop_all() {
        let state = TerminalState::default();
        let generation = state.1.load(Ordering::SeqCst);
        let terminal = create_ssh_terminal(
            "late".to_string(),
            "/srv/app".to_string(),
            "prod".to_string(),
            None,
        );
        let stop = match &terminal.backend {
            TerminalBackend::Ssh { stop, .. } => stop.clone(),
            _ => unreachable!("created an SSH terminal"),
        };
        {
            let mut guard = state.0.lock().unwrap();
            let removed = drain_all_terminals(&mut guard);
            state.1.fetch_add(1, Ordering::SeqCst);
            drop(removed);
        }
        let guard = state.0.lock().unwrap();
        let result = insert_started_terminal(&state, guard, terminal, generation);
        assert!(result.is_err());
        assert!(
            stop.load(Ordering::SeqCst),
            "the late terminal must be dropped and stopped"
        );
        assert!(state.0.lock().unwrap().is_empty());
    }

    #[test]
    fn stop_all_terminals_drains_every_instance() {
        let mut terminals: HashMap<String, Terminal> = HashMap::new();
        terminals.insert(
            "a".to_string(),
            spawn_test_id("a", "cmd.exe /Q", |_| {}, |_| {}).unwrap(),
        );
        terminals.insert(
            "b".to_string(),
            spawn_test_id("b", "cmd.exe /Q", |_| {}, |_| {}).unwrap(),
        );

        let removed = drain_all_terminals(&mut terminals);

        assert!(terminals.is_empty());
        drop(removed);
    }

    #[test]
    fn taking_one_terminal_leaves_the_other_running() {
        let mut terminals: HashMap<String, Terminal> = HashMap::new();
        let a = spawn_test_id("a", "cmd.exe /Q", |_| {}, |_| {}).unwrap();
        let b = spawn_test_id("b", "cmd.exe /Q", |_| {}, |_| {}).unwrap();
        terminals.insert("a".to_string(), a);
        terminals.insert("b".to_string(), b);

        let removed = take_terminal(&mut terminals, "a");
        assert!(removed.is_some());
        drop(removed);
        assert!(!terminals.contains_key("a"));
        assert!(terminals.get("b").unwrap().running.load(Ordering::SeqCst));
        assert!(take_terminal(&mut terminals, "missing").is_none());
    }

    // ---- T012: SSH terminal tests ----------------------------------------

    #[test]
    fn terminal_info_includes_kind_and_profile_id() {
        // Local terminal: kind="local", profile_id=None
        let local = spawn_test_id("loc", "cmd.exe /Q", |_| {}, |_| {}).unwrap();
        let info = local.info();
        assert_eq!(info.kind, "local");
        assert!(info.profile_id.is_none());
        let json = serde_json::to_value(&info).unwrap();
        assert_eq!(json["kind"], "local");
        assert!(json["profileId"].is_null());
        drop(local);

        // SSH terminal: kind="ssh", profile_id=Some(...)
        let ssh = create_ssh_terminal(
            "ssh-1".to_string(),
            "/home/deploy/project".to_string(),
            "my-profile".to_string(),
            None,
        );
        let info = ssh.info();
        assert_eq!(info.kind, "ssh");
        assert_eq!(info.profile_id.as_deref(), Some("my-profile"));
        let json = serde_json::to_value(&info).unwrap();
        assert_eq!(json["kind"], "ssh");
        assert_eq!(json["profileId"], "my-profile");
    }

    #[test]
    fn terminal_start_ssh_creates_ssh_terminal() {
        let terminal = create_ssh_terminal(
            "ssh-test".to_string(),
            "/home/user/workspace".to_string(),
            "profile-abc".to_string(),
            None,
        );
        assert_eq!(terminal.kind, "ssh");
        assert_eq!(terminal.profile_id.as_deref(), Some("profile-abc"));
        assert_eq!(terminal.shell, "ssh");
        let info = terminal.info();
        assert_eq!(info.kind, "ssh");
        assert_eq!(info.profile_id.as_deref(), Some("profile-abc"));
        assert!(info.running);
    }

    #[test]
    fn ssh_terminal_preserves_posix_cwd() {
        let posix_paths = [
            "/home/deploy/project",
            "/usr/local/bin",
            "/tmp/build output/with spaces",
        ];
        for path in &posix_paths {
            let terminal = create_ssh_terminal(
                format!("ssh-{path}"),
                path.to_string(),
                "prof".to_string(),
                None,
            );
            let info = terminal.info();
            // The cwd must be preserved exactly — no backslash conversion, no
            // canonicalization, no normalization of any kind.
            assert_eq!(info.cwd, *path, "POSIX cwd was modified for {path}");
        }
    }

    // ---- T014: SSH output reader + lifecycle tests -------------------------

    /// Spawns a child shaped like the SSH one — `Stdio::null()` stdin plus
    /// piped stdout/stderr, exactly what `remote_ssh::build_ssh_command` builds
    /// — so the reader thread can be exercised without a remote host.
    fn ssh_like_child(program: &str, args: &[&str]) -> std::process::Child {
        std::process::Command::new(program)
            .args(args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .expect("failed to spawn the stand-in ssh child")
    }

    /// Runs a short `cmd.exe` one-liner as the stand-in SSH child.
    fn ssh_script_child(script: &str) -> std::process::Child {
        let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
        ssh_like_child(
            &format!("{system_root}\\System32\\cmd.exe"),
            &["/C", script],
        )
    }

    /// A long-running child with no grandchild to outlive it, standing in for a
    /// live SSH session.
    fn ssh_session_child() -> std::process::Child {
        let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
        ssh_like_child(
            &format!("{system_root}\\System32\\ping.exe"),
            &["-n", "120", "127.0.0.1"],
        )
    }

    /// Mirrors `terminal_snapshot`'s read without needing a Tauri `State`.
    fn ring_text(terminal: &Terminal) -> String {
        let ring = terminal
            .ring
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let bytes: Vec<u8> = ring.iter().copied().collect();
        String::from_utf8_lossy(&bytes).into_owned()
    }

    /// Reports whether the OS process for `pid` is still running.
    fn process_is_alive(pid: u32) -> bool {
        use windows_sys::Win32::System::Threading::OpenProcess;
        // A query-only handle is enough for `GetExitCodeProcess` and needs no
        // `SYNCHRONIZE` right, unlike waiting on the process handle directly.
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        const STILL_ACTIVE: u32 = 259;
        // SAFETY: the handle is opened for a process this test spawned, read once
        // and closed on every path.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return false;
            }
            let mut code: u32 = 0;
            let read = GetExitCodeProcess(handle, &mut code);
            CloseHandle(handle);
            read != 0 && code == STILL_ACTIVE
        }
    }

    #[test]
    fn ssh_output_replays_from_the_ring() {
        let child = ssh_script_child("echo ssh-line-1&& echo ssh-line-2");
        let terminal = create_ssh_terminal(
            "ssh-replay".to_string(),
            "/srv/app".to_string(),
            "prod".to_string(),
            Some(child),
        );
        let streamed = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&streamed);
        let (tx, rx) = std::sync::mpsc::channel();
        start_ssh_pump(
            &terminal,
            move |chunk| sink.lock().unwrap().extend_from_slice(chunk),
            move |code| {
                let _ = tx.send(code);
            },
        )
        .unwrap();
        rx.recv_timeout(Duration::from_secs(10))
            .expect("ssh child produced no exit event");

        // The ring holds the same bytes the events carried, which is what a
        // remounted panel reads back through `terminal_snapshot`.
        let replayed = ring_text(&terminal);
        assert!(
            replayed.contains("ssh-line-1") && replayed.contains("ssh-line-2"),
            "ring was empty: {replayed:?}"
        );
        assert_eq!(
            String::from_utf8_lossy(&streamed.lock().unwrap()).into_owned(),
            replayed
        );
    }

    #[test]
    fn ssh_stderr_reaches_the_ring_too() {
        let child = ssh_script_child("echo on-stdout&& echo on-stderr 1>&2");
        let terminal = create_ssh_terminal(
            "ssh-stderr".to_string(),
            "/srv/app".to_string(),
            "prod".to_string(),
            Some(child),
        );
        let (tx, rx) = std::sync::mpsc::channel();
        start_ssh_pump(
            &terminal,
            |_| {},
            move |code| {
                let _ = tx.send(code);
            },
        )
        .unwrap();
        rx.recv_timeout(Duration::from_secs(10))
            .expect("ssh child produced no exit event");

        let replayed = ring_text(&terminal);
        assert!(replayed.contains("on-stdout"), "{replayed:?}");
        assert!(replayed.contains("on-stderr"), "{replayed:?}");
    }

    #[test]
    fn ssh_terminal_stderr_is_sanitized_before_the_ring_and_stream() {
        let child = ssh_script_child(
            r"echo on-stdout&& echo Identity file C:\Users\secret\.ssh\id_rsa not accessible 1>&2&& echo Password prompt 1>&2&& echo on-stderr 1>&2",
        );
        let terminal = create_ssh_terminal(
            "ssh-stderr-sensitive".to_string(),
            "/srv/app".to_string(),
            "prod".to_string(),
            Some(child),
        );
        let streamed = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&streamed);
        let (tx, rx) = std::sync::mpsc::channel();
        start_ssh_pump(
            &terminal,
            move |chunk| sink.lock().unwrap().extend_from_slice(chunk),
            move |code| {
                let _ = tx.send(code);
            },
        )
        .unwrap();
        rx.recv_timeout(Duration::from_secs(10))
            .expect("ssh child produced no exit event");

        let replayed = ring_text(&terminal);
        let streamed = String::from_utf8_lossy(&streamed.lock().unwrap()).into_owned();
        for output in [&replayed, &streamed] {
            assert!(output.contains("on-stdout"), "{output:?}");
            assert!(output.contains("on-stderr"), "{output:?}");
            let lower = output.to_lowercase();
            assert!(!lower.contains("identity"), "{output:?}");
            assert!(!lower.contains("id_rsa"), "{output:?}");
            assert!(!lower.contains("password"), "{output:?}");
        }
        assert_eq!(streamed, replayed);
    }

    #[test]
    fn ssh_exit_marks_the_terminal_stopped_with_its_code() {
        let child = ssh_script_child("exit 7");
        let terminal = create_ssh_terminal(
            "ssh-exit".to_string(),
            "/srv/app".to_string(),
            "prod".to_string(),
            Some(child),
        );
        let (tx, rx) = std::sync::mpsc::channel();
        start_ssh_pump(
            &terminal,
            |_| {},
            move |code| {
                let _ = tx.send(code);
            },
        )
        .unwrap();
        assert!(terminal.info().running);
        assert_eq!(terminal.info().exit_code, None);

        let code = rx
            .recv_timeout(Duration::from_secs(10))
            .expect("ssh exit was never reported");
        assert_eq!(code, 7);
        // The state the tab label and the header read from.
        assert!(!terminal.running.load(Ordering::SeqCst));
        assert_eq!(
            *terminal
                .exit_code
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()),
            Some(7)
        );
        let info = terminal.info();
        assert!(!info.running);
        assert_eq!(info.exit_code, Some(7));
        assert_eq!(info.kind, "ssh");
    }

    #[test]
    fn closing_an_ssh_tab_kills_and_waits_the_child() {
        let child = ssh_session_child();
        let pid = child.id();
        let terminal = create_ssh_terminal(
            "ssh-close".to_string(),
            "/srv/app".to_string(),
            "prod".to_string(),
            Some(child),
        );
        let (tx, rx) = std::sync::mpsc::channel();
        start_ssh_pump(
            &terminal,
            |_| {},
            move |code| {
                let _ = tx.send(code);
            },
        )
        .unwrap();
        let mut terminals: HashMap<String, Terminal> = HashMap::new();
        terminals.insert("ssh-close".to_string(), terminal);
        assert!(process_is_alive(pid), "stand-in session never started");

        let started = Instant::now();
        let removed = take_terminal(&mut terminals, "ssh-close").expect("ssh tab missing");
        drop(removed);

        assert!(
            started.elapsed() < Duration::from_secs(10),
            "closing an ssh tab blocked for {:?}",
            started.elapsed()
        );
        // Only the kill in `Terminal::drop` can end a 120-second ping this early,
        // and the exit event proves the reader noticed it instead of leaking.
        rx.recv_timeout(Duration::from_secs(10))
            .expect("no exit event after closing the ssh tab");
        assert!(
            !process_is_alive(pid),
            "the ssh child survived closing the tab"
        );
        assert!(terminals.is_empty());
    }

    #[test]
    fn stopping_every_terminal_closes_the_ssh_child() {
        let child = ssh_session_child();
        let pid = child.id();
        let ssh = create_ssh_terminal(
            "ssh-all".to_string(),
            "/srv/app".to_string(),
            "prod".to_string(),
            Some(child),
        );
        let mut terminals: HashMap<String, Terminal> = HashMap::new();
        terminals.insert("ssh-all".to_string(), ssh);

        let removed = drain_all_terminals(&mut terminals);

        assert!(terminals.is_empty());
        drop(removed);
        assert!(!process_is_alive(pid), "ssh child survived stop_all");
    }

    #[test]
    fn an_ssh_tab_joins_the_local_tabs_in_the_list() {
        let mut terminals: HashMap<String, Terminal> = HashMap::new();
        let local = spawn_test_id("local-1", "cmd.exe /Q", |_| {}, |_| {}).unwrap();
        let ssh = create_ssh_terminal(
            "ssh-1".to_string(),
            "/srv/app".to_string(),
            "prod".to_string(),
            None,
        );
        insert_terminal(&mut terminals, local).unwrap();
        insert_terminal(&mut terminals, ssh).unwrap();

        // This is the payload the tab bar renders for both kinds.
        let infos: Vec<TerminalInfo> = terminals.values().map(Terminal::info).collect();
        let json = serde_json::to_value(&infos).unwrap();
        let by_id: HashMap<&str, &serde_json::Value> = json
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| (entry["id"].as_str().unwrap(), entry))
            .collect();
        assert_eq!(by_id.len(), 2);
        assert_eq!(by_id["local-1"]["kind"], "local");
        assert!(by_id["local-1"]["profileId"].is_null());
        assert_eq!(by_id["ssh-1"]["kind"], "ssh");
        assert_eq!(by_id["ssh-1"]["profileId"], "prod");
        assert_eq!(by_id["ssh-1"]["cwd"], "/srv/app");
        assert_eq!(by_id["ssh-1"]["shell"], "ssh");
        assert!(by_id["ssh-1"]["running"].as_bool().unwrap());

        // Closing the SSH tab leaves the local one and its process alone.
        let removed = take_terminal(&mut terminals, "ssh-1").expect("ssh tab missing");
        drop(removed);
        assert!(terminals.contains_key("local-1"));
        assert!(terminals
            .get("local-1")
            .unwrap()
            .running
            .load(Ordering::SeqCst));
        drop(terminals);
    }

    #[test]
    fn pumping_an_ssh_terminal_rejects_a_local_one() {
        let local = spawn_test_id("local-2", "cmd.exe /Q", |_| {}, |_| {}).unwrap();
        let error = start_ssh_pump(&local, |_| {}, |_| {}).unwrap_err();
        assert!(error.contains("SSH"), "{error}");
        drop(local);
    }
    // ---- T022: ConPTY SSH terminal tests ----------------------------------

    fn test_ssh_conpty<O, E>(
        id: &str,
        command: &str,
        on_output: O,
        on_exit: E,
    ) -> Result<Terminal, String>
    where
        O: Fn(&[u8]) + Send + 'static,
        E: Fn(i32) + Send + 'static,
    {
        spawn_terminal_with(
            SpawnConfig {
                id: id.to_string(),
                cwd: Path::new("C:\\"),
                display_cwd: Some("/home/deploy/project"),
                cols: 80,
                rows: 24,
                command_line: command,
                shell: "ssh".to_string(),
                kind: "ssh",
                profile_id: Some("prod".to_string()),
                ssh_env: true,
                sanitize_stderr: true,
                extra_env: &[],
            },
            on_output,
            on_exit,
        )
    }

    fn test_ssh_profile() -> crate::backend::BackendTransport {
        crate::backend::BackendTransport::Ssh {
            host: "example.test".to_string(),
            user: "deploy".to_string(),
            port: 2222,
            identity_file: None,
            remote_command: "goose acp".to_string(),
            remote_workspace: "/home/deploy".to_string(),
            connect_timeout_ms: 10_000,
        }
    }

    #[test]
    fn posix_single_quote_escapes_quotes() {
        assert_eq!(posix_single_quote("/home/a b"), "'/home/a b'");
        assert_eq!(posix_single_quote("/home/o'neil"), "'/home/o'\\''neil'");
    }

    #[test]
    fn remote_shell_command_uses_the_fixed_template() {
        assert_eq!(
            remote_shell_command("/srv/o'neil app").unwrap(),
            "cd -- '/srv/o'\\''neil app' && exec \"${SHELL:-/bin/sh}\" -l"
        );
    }

    #[test]
    fn ssh_workspace_must_be_absolute_posix_without_controls() {
        assert!(validate_ssh_workspace("/home/deploy/project").is_ok());
        assert!(validate_ssh_workspace("").is_err());
        assert!(validate_ssh_workspace("relative/path").is_err());
        assert!(validate_ssh_workspace("C:\\Users\\deploy").is_err());
        assert!(validate_ssh_workspace("/home/a\nb").is_err());
        assert!(validate_ssh_workspace("/home/a\rb").is_err());
        assert!(validate_ssh_workspace("/home/a\0b").is_err());
    }

    #[test]
    fn windows_command_line_quotes_spaces_quotes_and_trailing_backslashes() {
        assert_eq!(quote_windows_arg("simple"), "simple");
        assert_eq!(quote_windows_arg("/srv/app dir"), "\"/srv/app dir\"");
        assert_eq!(quote_windows_arg("a\"b"), "\"a\\\"b\"");
        assert_eq!(
            quote_windows_arg("C:\\Program Files\\"),
            "\"C:\\Program Files\\\\\""
        );
    }

    #[test]
    fn ssh_terminal_command_line_keeps_hardening_and_uses_tty_flag() {
        let line = ssh_terminal_command_line(&test_ssh_profile(), "/srv/o'neil app").unwrap();
        assert!(line.starts_with("ssh -t -F none "), "{line}");
        assert!(line.contains("-o BatchMode=yes"), "{line}");
        assert!(line.contains("-o StrictHostKeyChecking=yes"), "{line}");
        assert!(line.contains("-o ClearAllForwardings=yes"), "{line}");
        assert!(line.contains("-o PermitLocalCommand=no"), "{line}");
        assert!(line.contains("-o ProxyCommand=none"), "{line}");
        assert!(line.contains("-p 2222"), "{line}");
        assert!(line.contains("-- deploy@example.test"), "{line}");
        assert!(line.contains("cd -- '/srv/o'\\''neil app'"), "{line}");
        assert!(line.contains("exec \\\"${SHELL:-/bin/sh}\\\" -l"), "{line}");
        assert!(!line.contains(" -T "), "{line}");
    }

    #[test]
    fn ssh_conpty_sanitizes_stderr_and_reports_exit() {
        let output = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&output);
        let (tx, rx) = std::sync::mpsc::channel();
        let terminal = test_ssh_conpty(
            "ssh-conpty",
            &cmd_line(
                "echo on-stdout&& echo Identity file C:\\Users\\secret\\.ssh\\id_rsa not accessible 1>&2&& echo Password prompt 1>&2&& echo on-stderr 1>&2&& exit 7",
            ),
            move |chunk| sink.lock().unwrap().extend_from_slice(chunk),
            move |code| {
                let _ = tx.send(code);
            },
        )
        .unwrap();

        let code = rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert_eq!(code, 7);
        let replayed = ring_text(&terminal);
        let streamed = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
        for text in [&replayed, &streamed] {
            assert!(text.contains("on-stdout"), "{text:?}");
            assert!(text.contains("on-stderr"), "{text:?}");
            let lower = text.to_lowercase();
            assert!(!lower.contains("identity"), "{text:?}");
            assert!(!lower.contains("id_rsa"), "{text:?}");
            assert!(!lower.contains("password"), "{text:?}");
        }
        assert_eq!(streamed, replayed);
        let info = terminal.info();
        assert_eq!(info.kind, "ssh");
        assert_eq!(info.profile_id.as_deref(), Some("prod"));
        assert_eq!(info.cwd, "/home/deploy/project");
        assert_eq!(info.shell, "ssh");
        assert!(!info.running);
        assert_eq!(info.exit_code, Some(7));
        drop(terminal);
    }

    #[test]
    fn ssh_conpty_accepts_input_and_resize() {
        let output = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&output);
        let (tx, rx) = std::sync::mpsc::channel();
        let terminal = test_ssh_conpty(
            "ssh-live",
            "cmd.exe /Q",
            move |chunk| sink.lock().unwrap().extend_from_slice(chunk),
            move |code| {
                let _ = tx.send(code);
            },
        )
        .unwrap();
        let state = TerminalState::default();
        {
            let mut guard = lock_terminal_map(&state.0).unwrap();
            guard.insert("ssh-live".to_string(), terminal);
        }

        std::thread::sleep(Duration::from_millis(400));
        let resized = resize_terminal(&state.0, "ssh-live", 120, 40).unwrap();
        assert_eq!((resized.cols, resized.rows), (120, 40));
        assert_eq!(resized.kind, "ssh");
        write_terminal_input(&state.0, "ssh-live", "echo ssh-input-ok\r\nexit\r\n").unwrap();

        let code = rx
            .recv_timeout(Duration::from_secs(10))
            .expect("ssh conpty child never exited");
        assert_eq!(code, 0);
        let text = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
        assert!(text.contains("ssh-input-ok"), "{text:?}");
        let guard = lock_terminal_map(&state.0).unwrap();
        let snapshot = ring_text(guard.get("ssh-live").unwrap());
        assert!(snapshot.contains("ssh-input-ok"), "{snapshot:?}");
        drop(guard);
        let removed = {
            let mut guard = lock_terminal_map(&state.0).unwrap();
            take_terminal(&mut guard, "ssh-live")
        };
        drop(removed);
    }

    #[test]
    fn ssh_conpty_drop_cleans_up_without_hanging() {
        let terminal = test_ssh_conpty(
            "ssh-drop",
            "cmd.exe /K ping -n 120 127.0.0.1",
            |_| {},
            |_| {},
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(300));
        let started = Instant::now();
        drop(terminal);
        assert!(
            started.elapsed() < Duration::from_secs(8),
            "dropping an SSH ConPTY terminal hung for {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn restart_target_keeps_ssh_profile_and_remote_workspace() {
        let ssh = test_ssh_conpty("ssh-restart", "cmd.exe /Q", |_| {}, |_| {}).unwrap();
        assert_eq!(
            restart_target(&ssh).unwrap(),
            RestartTarget::Ssh {
                profile_id: "prod".to_string(),
                workspace: "/home/deploy/project".to_string(),
            }
        );
        drop(ssh);

        let local = spawn_test_id("local-restart", "cmd.exe /Q", |_| {}, |_| {}).unwrap();
        assert_eq!(restart_target(&local).unwrap(), RestartTarget::Local);
        drop(local);

        let mut missing_profile =
            test_ssh_conpty("ssh-missing-profile", "cmd.exe /Q", |_| {}, |_| {}).unwrap();
        missing_profile.profile_id = None;
        let error = restart_target(&missing_profile).unwrap_err();
        assert!(error.contains("SSH"), "{error}");
        drop(missing_profile);
    }
}
