use std::collections::VecDeque;
use std::process::Child;

pub(crate) const STDERR_LIMIT_BYTES: usize = 64 * 1024;

#[derive(Debug, Default)]
pub(crate) struct StderrTail {
    bytes: VecDeque<u8>,
}

impl StderrTail {
    pub(crate) fn clear(&mut self) {
        self.bytes.clear();
    }

    pub(crate) fn push(&mut self, chunk: &[u8]) {
        self.bytes.extend(chunk.iter().copied());
        let excess = self.bytes.len().saturating_sub(STDERR_LIMIT_BYTES);
        if excess > 0 {
            self.bytes.drain(..excess);
        }
    }

    pub(crate) fn text(&self) -> String {
        let bytes: Vec<u8> = self.bytes.iter().copied().collect();
        // Trimming from the front can split a UTF-8 sequence; one replacement
        // character is preferable to losing the whole tail.
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

/// Kills the child and waits for its exit. `Ok` is the only exit proof; a failed
/// wait is reported as `stop_unknown` so callers never claim `exited` without it
/// (P0 T005 / NFR-002).
pub(crate) fn kill_and_wait(child: &mut Child) -> Result<(), String> {
    let _ = child.kill();
    child
        .wait()
        .map(|_| ())
        .map_err(|error| format!("stop_unknown: {error}"))
}

#[cfg(windows)]
pub(crate) fn pipe_available(
    pipe: &impl std::os::windows::io::AsRawHandle,
) -> std::io::Result<u32> {
    use windows_sys::Win32::System::Pipes::PeekNamedPipe;

    let mut available: u32 = 0;
    // SAFETY: the pipe handle outlives the call and every out-pointer is valid.
    let peeked = unsafe {
        PeekNamedPipe(
            pipe.as_raw_handle(),
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            &mut available,
            std::ptr::null_mut(),
        )
    };
    if peeked == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(available)
}

#[cfg(test)]
mod tests {
    use super::StderrTail;
    use super::STDERR_LIMIT_BYTES;

    #[test]
    fn keeps_only_the_most_recent_stderr_bytes() {
        let mut tail = StderrTail::default();
        tail.push(&vec![b'a'; STDERR_LIMIT_BYTES + 5]);
        tail.push(b"tail");

        let text = tail.text();
        assert_eq!(text.len(), STDERR_LIMIT_BYTES);
        assert!(text.ends_with("tail"));
    }

    #[cfg(windows)]
    #[test]
    fn kill_and_wait_reports_exit_proof_after_the_child_exits() {
        let mut child = std::process::Command::new("cmd")
            .args(["/C", "exit", "0"])
            .spawn()
            .unwrap();
        // Either the kill lands or the child already exited; both must end in a
        // proved exit (`Ok`), never an error-free silent success without a wait.
        assert!(super::kill_and_wait(&mut child).is_ok());
    }
}
