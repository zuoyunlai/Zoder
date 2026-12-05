use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::Emitter;

#[derive(Default)]
pub struct WatchState {
    stop: Mutex<Option<Arc<AtomicBool>>>,
}

impl WatchState {
    fn stop_current(&self) {
        if let Ok(mut guard) = self.stop.lock() {
            if let Some(flag) = guard.take() {
                flag.store(true, Ordering::Relaxed);
            }
        }
    }
}

fn watch(
    root: PathBuf,
    on_change: impl Fn() + Send + 'static,
) -> (Arc<AtomicBool>, std::thread::JoinHandle<()>) {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&stop);
    let handle = std::thread::spawn(move || run_watch(root, flag, on_change));
    (stop, handle)
}

#[tauri::command]
pub fn watch_workspace(
    app: tauri::AppHandle,
    state: tauri::State<'_, WatchState>,
    workspace: String,
) -> Result<(), String> {
    let root = PathBuf::from(&workspace)
        .canonicalize()
        .map_err(|error| error.to_string())?;
    if !root.is_dir() {
        return Err("工作区不是目录".into());
    }
    state.stop_current();
    let (flag, _handle) = watch(root, move || {
        let _ = app.emit("workspace-changed", ());
    });
    if let Ok(mut guard) = state.stop.lock() {
        *guard = Some(flag);
    }
    Ok(())
}

#[tauri::command]
pub fn unwatch_workspace(state: tauri::State<'_, WatchState>) {
    state.stop_current();
}

#[cfg(not(windows))]
fn run_watch(_root: PathBuf, _stop: Arc<AtomicBool>, _on_change: impl Fn() + Send + 'static) {}

#[cfg(windows)]
fn run_watch(root: PathBuf, stop: Arc<AtomicBool>, on_change: impl Fn() + Send + 'static) {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_IO_PENDING, ERROR_OPERATION_ABORTED, INVALID_HANDLE_VALUE,
        WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, ReadDirectoryChangesW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OVERLAPPED,
        FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME,
        FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE, FILE_SHARE_DELETE,
        FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
    };
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::Threading::{CreateEventW, WaitForSingleObject};

    let wide: Vec<u16> = root
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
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
    let event = unsafe { CreateEventW(std::ptr::null(), 0, 0, std::ptr::null()) };
    if event.is_null() {
        unsafe { CloseHandle(handle) };
        return;
    }

    let mut buffer = vec![0u8; 64 * 1024];
    let filter = FILE_NOTIFY_CHANGE_FILE_NAME
        | FILE_NOTIFY_CHANGE_DIR_NAME
        | FILE_NOTIFY_CHANGE_LAST_WRITE
        | FILE_NOTIFY_CHANGE_SIZE;

    loop {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
        overlapped.hEvent = event;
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
        if started == 0 && unsafe { GetLastError() } != ERROR_IO_PENDING {
            break;
        }

        let mut completed = false;
        loop {
            if stop.load(Ordering::Relaxed) {
                break;
            }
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
        let read = unsafe { GetOverlappedResult(handle, &overlapped, &mut transferred, 0) };
        if read == 0 {
            if unsafe { GetLastError() } == ERROR_OPERATION_ABORTED {
                break;
            }
            continue;
        }

        std::thread::sleep(std::time::Duration::from_millis(150));
        if stop.load(Ordering::Relaxed) {
            break;
        }
        on_change();
    }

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
        let (stop, _handle) = watch(root.clone(), move || {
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

        let (stop, handle) = watch(root.clone(), || {});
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
