use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::Emitter;

#[derive(Default)]
pub struct WatchState {
    stop: Mutex<Option<Arc<AtomicBool>>>,
    handle: Mutex<Option<std::thread::JoinHandle<()>>>,
}

impl WatchState {
    fn stop_current(&self) {
        if let Ok(mut guard) = self.stop.lock() {
            if let Some(flag) = guard.take() {
                flag.store(true, Ordering::Relaxed);
            }
        }
        if let Ok(mut guard) = self.handle.lock() {
            if let Some(handle) = guard.take() {
                std::thread::spawn(move || {
                    let _ = handle.join();
                });
            }
        }
    }
}

fn watch(
    root: PathBuf,
    on_change: impl Fn(Vec<String>) + Send + 'static,
) -> (Arc<AtomicBool>, std::thread::JoinHandle<()>) {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&stop);
    let handle = std::thread::spawn(move || run_watch(root, flag, on_change));
    (stop, handle)
}

#[tauri::command]
pub fn watch_workspace(
    app: tauri::AppHandle,
    backend: tauri::State<'_, crate::goose::BackendState>,
    state: tauri::State<'_, WatchState>,
    workspace: String,
) -> Result<(), String> {
    crate::workspace_scope::require_local_scope(&backend)?;
    let root = PathBuf::from(&workspace)
        .canonicalize()
        .map_err(|error| error.to_string())?;
    if !root.is_dir() {
        return Err("工作区不是目录".into());
    }
    state.stop_current();
    let (flag, handle) = watch(root, move |paths| {
        let _ = app.emit("workspace-changed", paths);
    });
    if let Ok(mut guard) = state.stop.lock() {
        *guard = Some(flag);
    }
    if let Ok(mut guard) = state.handle.lock() {
        *guard = Some(handle);
    }
    Ok(())
}

#[tauri::command]
pub fn unwatch_workspace(state: tauri::State<'_, WatchState>) -> Result<(), String> {
    // R5 F3: unguarded on purpose. A watcher started while the workspace was local
    // keeps emitting `workspace-changed` into a remote session, and its handler then
    // hits the local-scope refusal -- so guarding the release turned teardown into an
    // error loop for the rest of the session. It takes no path, so nothing can land on
    // the local filesystem. See the module note in workspace_scope.rs.
    state.stop_current();
    Ok(())
}

#[cfg(not(windows))]
fn run_watch(
    _root: PathBuf,
    _stop: Arc<AtomicBool>,
    _on_change: impl Fn(Vec<String>) + Send + 'static,
) {
}

#[cfg(windows)]
const HEAVY_DIRS: &[&str] = &[
    ".build",
    ".git",
    ".idea",
    ".next",
    ".remember",
    ".superpowers",
    ".turbo",
    ".venv",
    ".vscode",
    ".worktrees",
    "__pycache__",
    "build",
    "dist",
    "eval",
    "node_modules",
    "target",
    "venv",
];

/// Drops change batches that only touch build output or ignored trees, which
/// would otherwise trigger a tree refresh on every file a build writes.
#[cfg(windows)]
struct ChangeFilter {
    matchers: Option<ignore::gitignore::Gitignore>,
}

#[cfg(windows)]
impl ChangeFilter {
    fn new(root: &Path) -> Self {
        let mut builder = ignore::gitignore::GitignoreBuilder::new(root);
        for name in [".gitignore", ".ignore"] {
            let path = root.join(name);
            if path.is_file() {
                let _ = builder.add(path);
            }
        }
        Self {
            matchers: builder.build().ok(),
        }
    }

    fn is_interesting(&self, name: &str) -> bool {
        let relative = name.replace('\\', "/");
        if relative.split('/').any(|part| {
            HEAVY_DIRS
                .iter()
                .any(|heavy| part.eq_ignore_ascii_case(heavy))
        }) {
            return false;
        }
        if let Some(matchers) = &self.matchers {
            if matchers
                .matched_path_or_any_parents(Path::new(&relative), false)
                .is_ignore()
            {
                return false;
            }
        }
        true
    }

    fn interesting_paths(&self, buffer: &[u8], transferred: usize) -> Vec<String> {
        if transferred < 12 || transferred > buffer.len() {
            return vec![String::new()];
        }
        let mut paths = Vec::new();
        let mut offset = 0usize;
        loop {
            if offset + 12 > transferred {
                return vec![String::new()];
            }
            let next = u32::from_ne_bytes(buffer[offset..offset + 4].try_into().unwrap()) as usize;
            let name_len =
                u32::from_ne_bytes(buffer[offset + 8..offset + 12].try_into().unwrap()) as usize;
            if !name_len.is_multiple_of(2) || offset + 12 + name_len > transferred {
                return vec![String::new()];
            }
            let units: Vec<u16> = (0..name_len / 2)
                .map(|index| {
                    let start = offset + 12 + index * 2;
                    u16::from_ne_bytes([buffer[start], buffer[start + 1]])
                })
                .collect();
            let name = String::from_utf16_lossy(&units);
            if self.is_interesting(&name) {
                paths.push(name.replace('\\', "/"));
            }
            if next == 0 {
                break;
            }
            if next < 12 {
                return vec![String::new()];
            }
            offset += next;
        }
        paths.sort();
        paths.dedup();
        paths
    }
}

#[cfg(windows)]
fn run_watch(
    root: PathBuf,
    stop: Arc<AtomicBool>,
    on_change: impl Fn(Vec<String>) + Send + 'static,
) {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_IO_PENDING, ERROR_OPERATION_ABORTED, INVALID_HANDLE_VALUE,
        WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, ReadDirectoryChangesW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OVERLAPPED,
        FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME,
        FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE, FILE_SHARE_DELETE, FILE_SHARE_READ,
        FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    use windows_sys::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

    let wide: Vec<u16> = root
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    // SAFETY: `wide` is NUL-terminated and outlives the call; the directory is
    // opened for overlapped change notifications.
    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            FILE_LIST_DIRECTORY,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return;
    }
    // SAFETY: null name and security attributes request an unnamed
    // auto-reset event; the handle is null-checked next.
    let event = unsafe { CreateEventW(std::ptr::null(), 0, 0, std::ptr::null()) };
    if event.is_null() {
        // SAFETY: `handle` was opened above and is closed once on this path.
        unsafe { CloseHandle(handle) };
        return;
    }

    let mut buffer = vec![0u8; 64 * 1024];
    let filter = FILE_NOTIFY_CHANGE_FILE_NAME
        | FILE_NOTIFY_CHANGE_DIR_NAME
        | FILE_NOTIFY_CHANGE_LAST_WRITE
        | FILE_NOTIFY_CHANGE_SIZE;
    let change_filter = ChangeFilter::new(&root);

    // Audit C8: the debounce sleep and the callback used to run on this
    // thread with no directory read pending, so every change landing inside
    // that window (and inside the callback) was silently lost. Batches are
    // handed to a drainer thread while the loop re-arms the read immediately;
    // the kernel queues changes while a batch is being delivered.
    let (tx, rx) = std::sync::mpsc::channel::<Vec<String>>();
    {
        let stop = Arc::clone(&stop);
        let on_change = on_change;
        std::thread::spawn(move || {
            while let Ok(paths) = rx.recv() {
                std::thread::sleep(std::time::Duration::from_millis(400));
                if stop.load(Ordering::Relaxed) {
                    break;
                }
                on_change(paths);
            }
        });
    }

    loop {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        // SAFETY: OVERLAPPED is plain-old-data; zeroing yields a valid value,
        // and `hEvent` is then set to the live event handle.
        let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
        overlapped.hEvent = event;
        // SAFETY: `handle` is a live overlapped directory handle, `buffer` is a
        // writable allocation of the given length, and `overlapped` outlives
        // the pending I/O until completion is observed below.
        let started = unsafe {
            ReadDirectoryChangesW(
                handle,
                buffer.as_mut_ptr() as *mut _,
                buffer.len() as u32,
                1,
                filter,
                std::ptr::null_mut(),
                &mut overlapped,
                None,
            )
        };
        // SAFETY: GetLastError has no preconditions and is read immediately
        // after the failing call.
        if started == 0 && unsafe { GetLastError() } != ERROR_IO_PENDING {
            break;
        }

        let mut completed = false;
        loop {
            if stop.load(Ordering::Relaxed) {
                break;
            }
            // SAFETY: `event` is a live event handle owned by this thread.
            let wait = unsafe { WaitForSingleObject(event, 250) };
            if wait == WAIT_OBJECT_0 {
                completed = true;
                break;
            }
            if wait != WAIT_TIMEOUT {
                break;
            }
        }

        if stop.load(Ordering::Relaxed) {
            // SAFETY: cancelling and waiting on the overlapped operation before
            // the buffers go out of scope keeps the kernel from touching them.
            unsafe {
                CancelIoEx(handle, &overlapped);
                WaitForSingleObject(event, 2000);
            }
            break;
        }
        if !completed {
            break;
        }

        let mut transferred = 0u32;
        // SAFETY: `overlapped` belongs to the completed ReadDirectoryChangesW
        // call and `transferred` is a valid out-param.
        let read = unsafe { GetOverlappedResult(handle, &overlapped, &mut transferred, 0) };
        if read == 0 {
            // SAFETY: GetLastError has no preconditions.
            if unsafe { GetLastError() } == ERROR_OPERATION_ABORTED {
                break;
            }
            continue;
        }

        let paths = change_filter.interesting_paths(&buffer, transferred as usize);
        if paths.is_empty() {
            continue;
        }

        // Audit C8: hand the batch off and let the loop re-arm the read at
        // once; the drainer thread owns the debounce and the callback.
        let _ = tx.send(paths);
    }

    // SAFETY: this is the final cleanup: cancel any outstanding I/O, wait for
    // the kernel to release the buffers, then close the handles owned here.
    unsafe {
        CancelIoEx(handle, std::ptr::null());
        WaitForSingleObject(event, 2000);
        CloseHandle(event);
        CloseHandle(handle);
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    #[test]
    fn reports_changes_in_the_workspace() {
        let root = std::env::temp_dir().join(format!(
            "zoder-watch-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();

        let (tx, rx) = mpsc::channel();
        let (stop, _handle) = watch(root.clone(), move |_| {
            let _ = tx.send(());
        });

        std::thread::sleep(Duration::from_millis(300));
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut hits = 0;
        while Instant::now() < deadline && hits == 0 {
            fs::write(root.join(format!("probe-{hits}.txt")), "x").ok();
            if rx.recv_timeout(Duration::from_millis(500)).is_ok() {
                hits += 1;
            }
        }

        stop.store(true, Ordering::Relaxed);
        assert_eq!(hits, 1);
        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn change_filter_skips_ignored_trees() {
        let root = std::env::temp_dir().join(format!(
            "zoder-watch-filter-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join(".gitignore"), "eval/\n*.log\n").unwrap();
        let filter = ChangeFilter::new(&root);

        assert!(!filter.is_interesting("target/debug/app.exe"));
        assert!(!filter.is_interesting("node_modules/pkg/index.js"));
        assert!(!filter.is_interesting(".git/index"));
        assert!(!filter.is_interesting("eval/report.md"));
        assert!(!filter.is_interesting("logs/app.log"));
        assert!(filter.is_interesting("src/main.rs"));

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn collects_interesting_paths_from_a_change_buffer() {
        fn record(name: &str) -> Vec<u8> {
            let units: Vec<u16> = name.encode_utf16().collect();
            let mut buffer = Vec::new();
            buffer.extend(0u32.to_ne_bytes());
            buffer.extend(0u32.to_ne_bytes());
            buffer.extend(((units.len() * 2) as u32).to_ne_bytes());
            for unit in units {
                buffer.extend(unit.to_ne_bytes());
            }
            buffer
        }

        let root = std::env::temp_dir().join(format!(
            "zoder-watch-paths-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        let filter = ChangeFilter::new(&root);

        let interesting = record("src\\main.rs");
        assert_eq!(
            filter.interesting_paths(&interesting, interesting.len()),
            vec!["src/main.rs"]
        );
        let ignored = record("target\\debug\\app.exe");
        assert!(filter.interesting_paths(&ignored, ignored.len()).is_empty());
        let malformed = vec![0u8; 8];
        assert_eq!(
            filter.interesting_paths(&malformed, malformed.len()),
            vec![String::new()]
        );
        assert_eq!(
            filter.interesting_paths(&interesting[..4], interesting.len()),
            vec![String::new()]
        );

        fs::remove_dir_all(root).ok();
    }

    #[test]
    fn stops_while_the_workspace_is_idle() {
        let root = std::env::temp_dir().join(format!(
            "zoder-watch-stop-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();

        let (stop, handle) = watch(root.clone(), |_| {});
        std::thread::sleep(Duration::from_millis(300));
        stop.store(true, Ordering::Relaxed);

        let (exited, done) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = handle.join();
            let _ = exited.send(());
        });
        assert!(
            done.recv_timeout(Duration::from_secs(5)).is_ok(),
            "watcher did not stop within 5s while idle"
        );

        fs::remove_dir_all(root).ok();
    }
}
