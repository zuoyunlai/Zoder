//! Read-only SFTP v3 on top of the system `ssh` binary.
//!
//! T015 of the remote-workspace SDD (FR-007). Zoder speaks only the
//! file-transfer protocol: the transport, host key verification and every form
//! of authentication belong to `ssh.exe`, which is spawned with the hardened
//! argv from [`crate::remote_ssh`] plus `-T` (no pseudo-terminal) and
//! `-s <user>@<host> sftp` (subsystem request). **Zoder never opens, reads or
//! parses a private key** — `identity_file` is handed to `ssh.exe` as the value
//! of `-i` and nothing else, which is what
//! [`zoder_never_opens_the_identity_file`](tests::zoder_never_opens_the_identity_file)
//! pins down.
//!
//! The write side of the protocol (WRITE / REMOVE / RENAME / MKDIR / SETSTAT)
//! is deliberately absent: no encoder exists for those opcodes, so a caller
//! cannot reach them, and [`SftpChannel::open`] always uses the read pflag.
//!
//! Every path a caller supplies is resolved lexically inside the profile's
//! `remote_workspace` by [`resolve_within`] before it leaves the process, so a
//! traversal cannot read outside the granted root. The containment is lexical
//! only — a symlink stored on the server still resolves server-side.
//!
//! T016 adds the command layer on top of that channel: the `remote_fs_*`
//! commands, the limits they enforce (500 entries, 200 KiB of text, a 20 MiB
//! file ceiling), and the one-channel-per-profile cache in [`SftpState`] that
//! keeps a directory browse from re-authenticating for every folder. A request
//! that the server does not answer is cut off after [`REQUEST_TIMEOUT`] — the
//! wait happens inside the channel, so no command can forget it and no caller
//! can be parked behind a silent `ssh.exe`.

use crate::backend::BackendTransport;
use crate::goose::BackendState;
use crate::remote_ssh::{
    apply_env_whitelist, classify_ssh_error, find_ssh_executable, sanitize_stderr, ssh_common_args,
    ssh_precheck, SshError,
};
use serde::Serialize;
use std::cell::RefCell;
use std::io::{Read, Write};
use std::os::windows::io::AsRawHandle;
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::State;
use windows_sys::Win32::System::Pipes::PeekNamedPipe;

/// The subsystem `ssh.exe` is asked to start. OpenSSH only ships v3 of the
/// file-transfer protocol, so the handshake has exactly one acceptable answer.
const SFTP_SUBSYSTEM: &str = "sftp";
const SFTP_VERSION: u32 = 3;

// -- Opcodes (draft-ietf-secsh-filexfer-02) ---------------------------------
const SSH_FXP_INIT: u8 = 1;
const SSH_FXP_VERSION: u8 = 2;
const SSH_FXP_OPEN: u8 = 3;
const SSH_FXP_CLOSE: u8 = 4;
const SSH_FXP_READ: u8 = 5;
const SSH_FXP_STAT: u8 = 7;
const SSH_FXP_OPENDIR: u8 = 11;
const SSH_FXP_READDIR: u8 = 12;
const SSH_FXP_REALPATH: u8 = 16;
const SSH_FXP_STATUS: u8 = 101;
const SSH_FXP_HANDLE: u8 = 102;
const SSH_FXP_DATA: u8 = 103;
const SSH_FXP_NAME: u8 = 104;
const SSH_FXP_ATTRS: u8 = 105;

// -- ATTRS presence flags ---------------------------------------------------
const ATTR_SIZE: u32 = 0x0000_0001;
const ATTR_UIDGID: u32 = 0x0000_0002;
const ATTR_PERMISSIONS: u32 = 0x0000_0004;
const ATTR_ACMODTIME: u32 = 0x0000_0008;

// -- Status codes -----------------------------------------------------------
const FX_OK: u32 = 0;
const FX_EOF: u32 = 1;
const FX_NO_SUCH_FILE: u32 = 2;
const FX_PERMISSION_DENIED: u32 = 3;
const FX_FAILURE: u32 = 4;
const FX_BAD_MESSAGE: u32 = 5;
const FX_NO_CONNECTION: u32 = 6;
const FX_CONNECTION_LOST: u32 = 7;
const FX_OP_UNSUPPORTED: u32 = 8;

/// `S_IFDIR` from the st_mode bits carried in ATTRS.permissions.
const MODE_IFDIR: u32 = 0o40000;
/// `S_IFREG` from the st_mode bits carried in ATTRS.permissions.
const MODE_IFREG: u32 = 0o10000;

/// OPEN pflags. Only READ is defined here: anything else would be a write.
const FXF_READ: u32 = 0x0000_0001;

/// Largest packet Zoder will accept from the server. A real v3 packet carries
/// at most a 32 KiB data chunk or a name list, so this is far above any
/// legitimate reply while still bounding an allocation from a hostile stream.
const MAX_PACKET_LEN: usize = 128 * 1024;
/// Largest chunk a single READ may request.
pub const MAX_READ_LEN: u32 = 32 * 1024;
/// Largest directory listing [`decode_names`] will parse. A sanity bound on one
/// NAME packet; callers pick their own, much smaller, cap.
const MAX_DIR_ENTRIES: usize = 10_000;
/// Longest path Zoder will put in a request (POSIX `PATH_MAX`). Without it a
/// caller could hand us a megabyte-long path whose packet overflows the child's
/// stdin pipe buffer, and the write would block with nobody draining the other
/// end.
const MAX_PATH_BYTES: usize = 4096;
/// Longest server-issued file handle accepted. Real OpenSSH handles are a few
/// bytes; the cap bounds what a later READ/CLOSE write can carry.
const MAX_HANDLE_LEN: usize = 1024;

// -- Timeouts ---------------------------------------------------------------

/// How long one request may wait for its reply. Every read on the channel is
/// bounded by this, which is what makes "the UI hangs on a silent server"
/// structurally impossible: the worst case for a command, for the state lock,
/// and for `remote_disconnect` is one request timeout.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
/// How often a bounded read peeks the pipe while waiting, mirroring the SSH
/// terminal pump in `terminal.rs`.
const REQUEST_POLL: Duration = Duration::from_millis(10);
/// Ceiling on the stderr tail kept for diagnostics, matching the
/// `remote_ssh::read_stderr` limit.
const STDERR_DRAIN_BYTES: usize = 64 * 1024;

// -- Command limits (FR-007) ------------------------------------------------

/// Directory entries one `remote_fs_list` returns, beyond which the listing is
/// reported as truncated. Same number as `workspace::MAX_ENTRIES`; the remote
/// side reports it instead of silently cutting like the local `list_dir` does.
pub const MAX_LIST_ENTRIES: usize = 500;
/// Bytes one `remote_fs_read_text` will serve. A file larger than this is
/// refused, exactly as `workspace::read_text_file` refuses it — no partial body,
/// so the preview needs one rule for local and remote alike.
pub const MAX_TEXT_BYTES: u64 = 200 * 1024;

// -- Encoding ---------------------------------------------------------------

/// Wraps a packet body in the 4-byte length prefix used by every SFTP packet.
fn frame(body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(body.len() + 4);
    out.extend_from_slice(&(body.len() as u32).to_be_bytes());
    out.extend_from_slice(body);
    out
}

/// Builds the INIT packet: type byte plus the protocol version we speak.
pub fn encode_init(version: u32) -> Vec<u8> {
    let mut body = Vec::with_capacity(5);
    body.push(SSH_FXP_INIT);
    body.extend_from_slice(&version.to_be_bytes());
    frame(&body)
}

/// Accumulates the fields of a request payload, in wire order.
#[derive(Default)]
pub struct Payload(Vec<u8>);

impl Payload {
    fn u32(&mut self, value: u32) -> &mut Self {
        self.0.extend_from_slice(&value.to_be_bytes());
        self
    }

    fn u64(&mut self, value: u64) -> &mut Self {
        self.0.extend_from_slice(&value.to_be_bytes());
        self
    }

    fn bytes(&mut self, value: &[u8]) -> &mut Self {
        self.u32(value.len() as u32);
        self.0.extend_from_slice(value);
        self
    }

    fn text(&mut self, value: &str) -> &mut Self {
        self.bytes(value.as_bytes())
    }

    fn attrs(&mut self, attrs: &Attrs) -> &mut Self {
        let mut flags = 0u32;
        if attrs.size.is_some() {
            flags |= ATTR_SIZE;
        }
        if attrs.uid.is_some() && attrs.gid.is_some() {
            flags |= ATTR_UIDGID;
        }
        if attrs.permissions.is_some() {
            flags |= ATTR_PERMISSIONS;
        }
        if attrs.atime.is_some() && attrs.mtime.is_some() {
            flags |= ATTR_ACMODTIME;
        }
        self.u32(flags);
        if let Some(size) = attrs.size {
            self.u64(size);
        }
        if flags & ATTR_UIDGID != 0 {
            // Safe: the flag is only set when both halves are present.
            self.u32(attrs.uid.unwrap_or_default());
            self.u32(attrs.gid.unwrap_or_default());
        }
        if let Some(permissions) = attrs.permissions {
            self.u32(permissions);
        }
        if flags & ATTR_ACMODTIME != 0 {
            self.u32(attrs.atime.unwrap_or_default());
            self.u32(attrs.mtime.unwrap_or_default());
        }
        self
    }
}

/// Frames `type + request-id + payload`, the shape of every request except INIT.
fn encode_request(kind: u8, id: u32, payload: &Payload) -> Vec<u8> {
    let mut body = Vec::with_capacity(payload.0.len() + 5);
    body.push(kind);
    body.extend_from_slice(&id.to_be_bytes());
    body.extend_from_slice(&payload.0);
    frame(&body)
}

/// OPEN with the read-only pflag and empty attributes.
pub fn encode_open(id: u32, path: &str) -> Vec<u8> {
    let mut payload = Payload::default();
    payload.text(path).u32(FXF_READ).attrs(&Attrs::default());
    encode_request(SSH_FXP_OPEN, id, &payload)
}

pub fn encode_read(id: u32, handle: &[u8], offset: u64, len: u32) -> Vec<u8> {
    let mut payload = Payload::default();
    payload.bytes(handle).u64(offset).u32(len);
    encode_request(SSH_FXP_READ, id, &payload)
}

pub fn encode_close(id: u32, handle: &[u8]) -> Vec<u8> {
    let mut payload = Payload::default();
    payload.bytes(handle);
    encode_request(SSH_FXP_CLOSE, id, &payload)
}

pub fn encode_opendir(id: u32, path: &str) -> Vec<u8> {
    let mut payload = Payload::default();
    payload.text(path);
    encode_request(SSH_FXP_OPENDIR, id, &payload)
}

pub fn encode_readdir(id: u32, handle: &[u8]) -> Vec<u8> {
    let mut payload = Payload::default();
    payload.bytes(handle);
    encode_request(SSH_FXP_READDIR, id, &payload)
}

pub fn encode_stat(id: u32, path: &str) -> Vec<u8> {
    let mut payload = Payload::default();
    payload.text(path);
    encode_request(SSH_FXP_STAT, id, &payload)
}

pub fn encode_realpath(id: u32, path: &str) -> Vec<u8> {
    let mut payload = Payload::default();
    payload.text(path);
    encode_request(SSH_FXP_REALPATH, id, &payload)
}

// -- Decoding ---------------------------------------------------------------

/// Reads fields off a packet body, left to right. Every accessor is bounds
/// checked, so a truncated or hostile packet yields an error instead of a
/// panic.
pub struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    pub fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        let end = self
            .pos
            .checked_add(n)
            .ok_or_else(|| "SFTP packet length overflow".to_string())?;
        if end > self.buf.len() {
            return Err(format!(
                "truncated SFTP packet: wanted {n} bytes at offset {}, {} available",
                self.pos,
                self.buf.len() - self.pos.min(self.buf.len())
            ));
        }
        let slice = &self.buf[self.pos..end];
        self.pos = end;
        Ok(slice)
    }

    pub fn u32(&mut self) -> Result<u32, String> {
        let bytes = self.take(4)?;
        Ok(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
    }

    pub fn u64(&mut self) -> Result<u64, String> {
        let bytes = self.take(8)?;
        let mut array = [0u8; 8];
        array.copy_from_slice(bytes);
        Ok(u64::from_be_bytes(array))
    }

    pub fn bytes(&mut self) -> Result<Vec<u8>, String> {
        let len = self.u32()?;
        Ok(self.take(len as usize)?.to_vec())
    }

    pub fn text(&mut self) -> Result<String, String> {
        Ok(String::from_utf8_lossy(&self.bytes()?).into_owned())
    }

    pub fn attrs(&mut self) -> Result<Attrs, String> {
        let flags = self.u32()?;
        let mut attrs = Attrs::default();
        if flags & ATTR_SIZE != 0 {
            attrs.size = Some(self.u64()?);
        }
        if flags & ATTR_UIDGID != 0 {
            attrs.uid = Some(self.u32()?);
            attrs.gid = Some(self.u32()?);
        }
        if flags & ATTR_PERMISSIONS != 0 {
            attrs.permissions = Some(self.u32()?);
        }
        if flags & ATTR_ACMODTIME != 0 {
            attrs.atime = Some(self.u32()?);
            attrs.mtime = Some(self.u32()?);
        }
        Ok(attrs)
    }
}

/// A packet after the length prefix: the type byte and whatever follows it.
#[derive(Clone, Debug, PartialEq)]
pub struct RawPacket {
    pub kind: u8,
    pub body: Vec<u8>,
}

/// Splits a framed packet (length prefix included) into kind + body.
pub fn split_packet(framed: &[u8]) -> Result<RawPacket, String> {
    if framed.len() < 4 {
        return Err("packet is shorter than its length prefix".to_string());
    }
    let mut prefix = [0u8; 4];
    prefix.copy_from_slice(&framed[..4]);
    let declared = u32::from_be_bytes(prefix) as usize;
    if declared == 0 {
        return Err("empty SFTP packet".to_string());
    }
    if declared > MAX_PACKET_LEN {
        return Err(format!(
            "SFTP packet of {declared} bytes exceeds the {MAX_PACKET_LEN} byte cap"
        ));
    }
    if framed.len() < 4 + declared {
        return Err(format!(
            "packet promises {declared} bytes, only {} present",
            framed.len() - 4
        ));
    }
    let body = &framed[4..4 + declared];
    Ok(RawPacket {
        kind: body[0],
        body: body[1..].to_vec(),
    })
}

/// The version a server announced in its VERSION reply.
pub fn decode_version(body: &[u8]) -> Result<u32, String> {
    Reader::new(body).u32()
}

// -- Status -----------------------------------------------------------------

/// Every status code v3 defines, plus the raw value for anything else.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SftpCode {
    Ok,
    Eof,
    NoSuchFile,
    PermissionDenied,
    Failure,
    BadMessage,
    NoConnection,
    ConnectionLost,
    OpUnsupported,
    Unknown(u32),
}

impl SftpCode {
    pub fn from_status(value: u32) -> Self {
        match value {
            FX_OK => SftpCode::Ok,
            FX_EOF => SftpCode::Eof,
            FX_NO_SUCH_FILE => SftpCode::NoSuchFile,
            FX_PERMISSION_DENIED => SftpCode::PermissionDenied,
            FX_FAILURE => SftpCode::Failure,
            FX_BAD_MESSAGE => SftpCode::BadMessage,
            FX_NO_CONNECTION => SftpCode::NoConnection,
            FX_CONNECTION_LOST => SftpCode::ConnectionLost,
            FX_OP_UNSUPPORTED => SftpCode::OpUnsupported,
            other => SftpCode::Unknown(other),
        }
    }

    /// Stable tag for the UI so it can pick a localized hint without matching
    /// on free-form server text.
    pub fn type_tag(self) -> &'static str {
        match self {
            SftpCode::Ok => "ok",
            SftpCode::Eof => "eof",
            SftpCode::NoSuchFile => "no_such_file",
            SftpCode::PermissionDenied => "permission_denied",
            SftpCode::Failure => "failure",
            SftpCode::BadMessage => "bad_message",
            SftpCode::NoConnection => "no_connection",
            SftpCode::ConnectionLost => "connection_lost",
            SftpCode::OpUnsupported => "op_unsupported",
            SftpCode::Unknown(_) => "unknown",
        }
    }
}

/// A STATUS reply: the code plus the server's own explanation.
#[derive(Clone, Debug, PartialEq)]
pub struct SftpStatus {
    pub code: SftpCode,
    pub message: String,
}

impl SftpStatus {
    pub fn is_ok(&self) -> bool {
        self.code == SftpCode::Ok
    }
}

impl std::fmt::Display for SftpStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let label = match self.code {
            SftpCode::Unknown(raw) => format!("sftp error {raw}"),
            _ => self.code.type_tag().replace('_', " "),
        };
        if self.message.is_empty() {
            write!(f, "{label}")
        } else {
            write!(f, "{label}: {}", self.message)
        }
    }
}

/// Parses a STATUS body: request id, code, message.
pub fn decode_status(body: &[u8]) -> Result<SftpStatus, String> {
    let mut reader = Reader::new(body);
    let _id = reader.u32()?;
    let code = SftpCode::from_status(reader.u32()?);
    // A missing or malformed message must not fail an otherwise readable
    // status: some servers send an empty string, none send garbage we care
    // about preserving.
    let message = reader.text().unwrap_or_default();
    Ok(SftpStatus { code, message })
}

// -- File attributes and directory entries ---------------------------------

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Attrs {
    pub size: Option<u64>,
    pub uid: Option<u32>,
    pub gid: Option<u32>,
    pub permissions: Option<u32>,
    pub atime: Option<u32>,
    pub mtime: Option<u32>,
}

impl Attrs {
    pub fn is_dir(&self) -> bool {
        matches!(self.permissions, Some(mode) if mode & MODE_IFDIR == MODE_IFDIR)
    }

    /// The mirror of [`Attrs::is_dir`], for the caller that has to know a read is
    /// meaningful before it asks for one.
    pub fn is_file(&self) -> bool {
        matches!(self.permissions, Some(mode) if mode & MODE_IFREG == MODE_IFREG)
    }
}

/// One entry of an SSH_FXP_NAME reply. `longname` is the `ls -l` string the
/// server sends for display; `attrs` is the parsed form of the same data.
#[derive(Clone, Debug, PartialEq)]
pub struct RemoteEntry {
    pub name: String,
    pub longname: String,
    pub attrs: Attrs,
}

/// Parses an SSH_FXP_NAME reply. The same packet shape carries the single
/// filename of a REALPATH answer, where `count` is 1.
pub fn decode_names(body: &[u8]) -> Result<Vec<RemoteEntry>, String> {
    let mut reader = Reader::new(body);
    let _id = reader.u32()?;
    let count = reader.u32()?;
    if count as usize > MAX_DIR_ENTRIES {
        return Err(format!(
            "directory reply claims {count} entries, over the {MAX_DIR_ENTRIES} cap"
        ));
    }
    let mut entries = Vec::with_capacity(count as usize);
    for _ in 0..count {
        let name = reader.text()?;
        let longname = reader.text()?;
        let attrs = reader.attrs()?;
        entries.push(RemoteEntry {
            name,
            longname,
            attrs,
        });
    }
    Ok(entries)
}

/// Parses the handle from an SSH_FXP_HANDLE reply (OPEN / OPENDIR).
pub fn decode_handle(body: &[u8]) -> Result<Vec<u8>, String> {
    let mut reader = Reader::new(body);
    let _id = reader.u32()?;
    let handle = reader.bytes()?;
    // The handle comes straight back to us on every READ and CLOSE, so an
    // unbounded one is an unbounded write on the request pipe.
    if handle.len() > MAX_HANDLE_LEN {
        return Err(format!(
            "server handle of {} bytes exceeds the {MAX_HANDLE_LEN} byte cap",
            handle.len()
        ));
    }
    Ok(handle)
}

/// Parses the chunk from an SSH_FXP_DATA reply (READ).
pub fn decode_data(body: &[u8]) -> Result<Vec<u8>, String> {
    let mut reader = Reader::new(body);
    let _id = reader.u32()?;
    reader.bytes()
}

/// Parses the ATTRS from an SSH_FXP_ATTRS reply (STAT).
pub fn decode_attrs(body: &[u8]) -> Result<Attrs, String> {
    let mut reader = Reader::new(body);
    let _id = reader.u32()?;
    reader.attrs()
}

// -- Paths ------------------------------------------------------------------

/// Splits a POSIX path into its non-empty segments.
fn segments(path: &str) -> Vec<&str> {
    path.split('/').filter(|s| !s.is_empty()).collect()
}

/// Resolves `path` inside `root`, refusing anything that lands above it.
///
/// A relative path is joined onto the root; an absolute one must already be at
/// or below it. `.` segments are dropped and `..` pops, but never past the
/// root itself. NUL bytes are rejected because they truncate the path at the
/// remote side, and an over-long path is rejected because it would turn into an
/// oversized request packet that can block on a pipe nobody drains.
pub fn resolve_within(root: &str, path: &str) -> Result<String, String> {
    if path.contains('\0') {
        return Err("remote path contains a NUL byte".to_string());
    }
    if path.len() > MAX_PATH_BYTES {
        return Err(format!("remote path is longer than {MAX_PATH_BYTES} bytes"));
    }
    let root_segments = segments(root);
    if root_segments.is_empty() {
        return Err("the SSH profile has no remote workspace path".to_string());
    }
    let root_depth = root_segments.len();

    let raw = path.trim();
    let tail: Vec<&str> = if let Some(rest) = raw.strip_prefix('/') {
        let given = segments(rest);
        if given.len() < root_segments.len() || given[..root_segments.len()] != root_segments {
            return Err(format!("`{path}` is outside the remote workspace"));
        }
        given[root_segments.len()..].to_vec()
    } else {
        segments(raw)
    };

    let mut out = root_segments;
    for segment in tail {
        match segment {
            "." => {}
            ".." => {
                if out.len() == root_depth {
                    return Err(format!("`{path}` escapes the remote workspace"));
                }
                out.pop();
            }
            other => out.push(other),
        }
    }
    Ok(format!("/{}", out.join("/")))
}

// -- The channel ------------------------------------------------------------

/// The kind of reply a request got, with its payload already parsed.
#[derive(Debug, PartialEq)]
enum Reply {
    Status(SftpStatus),
    Handle(Vec<u8>),
    Data(Vec<u8>),
    Names(Vec<RemoteEntry>),
    Attrs(Attrs),
}

/// Checks a VERSION reply and nothing else: the handshake has exactly one
/// acceptable answer, and a STATUS instead of a VERSION is reported with the
/// server's own reason.
fn check_version(packet: RawPacket) -> Result<(), String> {
    if packet.kind != SSH_FXP_VERSION {
        let detail = if packet.kind == SSH_FXP_STATUS {
            format!(": {}", decode_status(&packet.body)?)
        } else {
            String::new()
        };
        return Err(format!(
            "expected SSH_FXP_VERSION, got packet type {}{detail}",
            packet.kind
        ));
    }
    let version = decode_version(&packet.body)?;
    if version != SFTP_VERSION {
        return Err(format!(
            "remote sftp subsystem speaks version {version}, Zoder only speaks {SFTP_VERSION}"
        ));
    }
    Ok(())
}

/// Attaches a request id to the reply it belongs to and parses that reply. A
/// mismatched id means the stream is out of frame, so nothing further can be
/// trusted on this channel.
fn into_reply(packet: RawPacket, id: u32) -> Result<Reply, String> {
    let got = Reader::new(&packet.body).u32()?;
    if got != id {
        return Err(format!(
            "request {id} was answered with request id {got} — the channel is out of sync"
        ));
    }
    match packet.kind {
        SSH_FXP_STATUS => Ok(Reply::Status(decode_status(&packet.body)?)),
        SSH_FXP_HANDLE => Ok(Reply::Handle(decode_handle(&packet.body)?)),
        SSH_FXP_DATA => Ok(Reply::Data(decode_data(&packet.body)?)),
        SSH_FXP_NAME => Ok(Reply::Names(decode_names(&packet.body)?)),
        SSH_FXP_ATTRS => Ok(Reply::Attrs(decode_attrs(&packet.body)?)),
        other => Err(format!("unexpected SFTP packet type {other}")),
    }
}

/// A live SFTP session: the `ssh.exe` child, its protocol pipes, and the
/// request id counter. One channel per remote workspace; requests are
/// sequential, so no interior locking is needed.
///
/// The stdout half is read through `PeekNamedPipe` rather than a `BufReader`:
/// a server that stops answering then costs a timeout instead of a parked
/// thread, and nothing can be lost in a buffer the poller cannot see.
#[derive(Debug)]
pub struct SftpChannel {
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: Option<ChildStdout>,
    stderr: Option<ChildStderr>,
    root: String,
    next_id: u32,
    closed: bool,
    /// Set by the first failed write, read or framing check. The byte stream is
    /// no longer aligned to packet boundaries, so every later request must fail
    /// immediately instead of reporting the next desync as a server bug.
    poison: Option<String>,
    /// stderr collected when the child was reaped, kept so the reason survives
    /// the several `terminate` calls a failing session makes.
    stderr_tail: String,
    /// Shared deadline for every packet of the one command in flight, installed
    /// by `SftpState::with_channel`. `TECH.md` bounds *an operation* to
    /// [`REQUEST_TIMEOUT`], and one operation is many packets: a listing walks
    /// page after page, a read chunk after chunk. Without it a server that
    /// answers slowly but never actually stops could hold a caller for as long
    /// as it kept dribbling bytes.
    op_deadline: Option<Instant>,
}

/// Builds the argv for a hardened SFTP subsystem request. `-T` keeps `ssh.exe`
/// from asking for a pseudo-terminal, which would corrupt the binary stream.
pub fn build_sftp_argv(profile: &BackendTransport) -> Vec<String> {
    let common = ssh_common_args(profile);
    if common.is_empty() {
        return Vec::new();
    }
    let BackendTransport::Ssh { host, user, .. } = profile else {
        return Vec::new();
    };

    // `-T` comes from `ssh_common_args`, like every other chain; it is not repeated
    // here. The pin still holds because the shared list leads with it, and the
    // subsystem shape below is what keeps the binary stream clean.
    let mut argv = vec!["ssh".to_string()];
    argv.extend(common);
    argv.push("-s".to_string());
    argv.push(format!("{user}@{host}"));
    argv.push(SFTP_SUBSYSTEM.to_string());
    argv
}

/// Like `remote_ssh::build_ssh_command`, but with stdin piped: the SFTP
/// protocol needs to write requests. The environment stays on the whitelist,
/// so no key or token reaches the child.
pub fn build_sftp_command(
    profile: &BackendTransport,
    env: &[(String, String)],
) -> Result<Command, String> {
    let argv = build_sftp_argv(profile);
    if argv.is_empty() {
        return Err("profile is not an SSH transport".to_string());
    }
    // The same pre-check the backend transport runs, so a missing OpenSSH client
    // reads as "未找到 OpenSSH" here too instead of surfacing later as the SFTP
    // channel's secondary symptom (`SFTP reply pipe is closed: ssh.exe exited`).
    // Runs before the child is constructed, so no half-started process exists.
    // The pure `build_sftp_argv` stays host-independent on purpose: its tests
    // only feed a profile, and a probe there would make the answer depend on
    // whether this machine has OpenSSH installed.
    ssh_precheck(find_ssh_executable().is_some())?;

    let mut command = crate::platform::quiet_command(&argv[0]);
    command.args(&argv[1..]);
    apply_env_whitelist(&mut command, env);

    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    Ok(command)
}

impl SftpChannel {
    /// Spawns `ssh.exe`, requests the sftp subsystem, and completes the INIT /
    /// VERSION handshake. On any failure the child is killed and waited, so a
    /// rejected handshake never leaves an orphan.
    pub fn start(profile: &BackendTransport, env: &[(String, String)]) -> Result<Self, String> {
        let BackendTransport::Ssh {
            remote_workspace, ..
        } = profile
        else {
            return Err("profile is not an SSH transport".to_string());
        };

        let mut command = build_sftp_command(profile, env)?;
        let mut child = command
            .spawn()
            .map_err(|e| format!("SFTP spawn failed: {e}"))?;

        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let (Some(stdin), Some(stdout)) = (stdin, stdout) else {
            let _ = child.kill();
            let _ = child.wait();
            return Err("SFTP child is missing its protocol pipes".to_string());
        };

        let mut channel = Self {
            child,
            stdin: Some(stdin),
            stdout: Some(stdout),
            stderr,
            root: remote_workspace.clone(),
            next_id: 0,
            closed: false,
            poison: None,
            stderr_tail: String::new(),
            op_deadline: None,
        };

        if let Err(e) = channel.handshake() {
            return Err(describe_failure(&e, &channel.terminate()));
        }
        Ok(channel)
    }

    fn handshake(&mut self) -> Result<(), String> {
        let outcome = self
            .write(&encode_init(SFTP_VERSION))
            .and_then(|_| check_version(self.read_packet()?));
        if let Err(reason) = &outcome {
            self.fail(reason);
        }
        outcome
    }

    /// The workspace root every request path is confined to.
    pub fn root(&self) -> &str {
        &self.root
    }

    /// True once this channel stopped being trustworthy: an IO failure, a
    /// timeout or a reply that did not fit the request leaves the byte stream
    /// misaligned, so no further answer from it can be believed.
    pub fn is_poisoned(&self) -> bool {
        self.poison.is_some()
    }

    /// Why the stream stopped being trustworthy is carried by the error every
    /// later request returns; this is what `ssh.exe` said on stderr when it was
    /// reaped, which is the part a protocol message cannot know (FR-008). Raw on
    /// purpose: [`describe_failure`] is what sanitises it before the UI sees it.
    pub fn stderr_tail(&self) -> &str {
        &self.stderr_tail
    }

    /// Opens `path` read-only and returns the server's handle.
    pub fn open(&mut self, path: &str) -> Result<Vec<u8>, String> {
        let target = resolve_within(&self.root, path)?;
        let id = self.next_id();
        match self.request(&encode_open(id, &target), id)? {
            Reply::Handle(handle) => Ok(handle),
            Reply::Status(status) => Err(status.to_string()),
            other => Err(self.unusable(format!("OPEN: unexpected reply {other:?}"))),
        }
    }

    /// Reads up to `len` bytes at `offset`. An empty result means EOF.
    pub fn read(&mut self, handle: &[u8], offset: u64, len: u32) -> Result<Vec<u8>, String> {
        let len = len.min(MAX_READ_LEN);
        let id = self.next_id();
        match self.request(&encode_read(id, handle, offset, len), id)? {
            Reply::Data(chunk) => Ok(chunk),
            Reply::Status(status) if status.code == SftpCode::Eof => Ok(Vec::new()),
            Reply::Status(status) => Err(status.to_string()),
            other => Err(self.unusable(format!("READ: unexpected reply {other:?}"))),
        }
    }

    /// Releases a handle from `open` or `read_dir`.
    pub fn close(&mut self, handle: &[u8]) -> Result<(), String> {
        let id = self.next_id();
        match self.request(&encode_close(id, handle), id)? {
            Reply::Status(status) if status.is_ok() => Ok(()),
            Reply::Status(status) => Err(status.to_string()),
            other => Err(self.unusable(format!("CLOSE: unexpected reply {other:?}"))),
        }
    }

    /// Lists `path`, returning at most `max_entries` and whether the caller left
    /// entries unread. Truncation is a normal result, not an error, so a large
    /// directory costs one page past the cap instead of failing the command.
    /// The directory handle is released on every exit path, and the path is
    /// resolved by the server before the OPENDIR goes out (AC-007).
    pub fn read_dir(
        &mut self,
        path: &str,
        max_entries: usize,
    ) -> Result<(Vec<RemoteEntry>, bool), String> {
        let target = self.resolve_via_server(path)?;
        let id = self.next_id();
        let handle = match self.request(&encode_opendir(id, &target), id)? {
            Reply::Handle(handle) => handle,
            Reply::Status(status) => return Err(status.to_string()),
            other => return Err(self.unusable(format!("OPENDIR: unexpected reply {other:?}"))),
        };

        // The page supplier is a statement-scoped closure, so `self` is free
        // again for the close below.
        let collected = collect_dir(&mut || self.readdir_page(&handle), max_entries);

        // A close failure must not mask the listing that already succeeded; a
        // poisoned channel answers this immediately instead of stalling again.
        let _ = self.close(&handle);
        collected
    }

    /// One READDIR answer: the decoded page, `None` at end of directory.
    fn readdir_page(&mut self, handle: &[u8]) -> DirPage {
        let id = self.next_id();
        match self.request(&encode_readdir(id, handle), id)? {
            Reply::Names(page) => Ok(if page.is_empty() { None } else { Some(page) }),
            Reply::Status(status) if status.code == SftpCode::Eof => Ok(None),
            Reply::Status(status) => Err(status.to_string()),
            other => Err(self.unusable(format!("READDIR: unexpected reply {other:?}"))),
        }
    }

    /// Reads `path` as text under the command limits: REALPATH (confinement),
    /// then STAT, then OPEN only if the file is small enough, then chunked READs
    /// up to the limit, then CLOSE on every exit path.
    pub fn read_text(&mut self, path: &str) -> Result<String, String> {
        let target = self.resolve_via_server(path)?;
        let io = ChannelIO::new(self);
        let outcome = fetch_text(
            &io.stat(&target)?,
            &mut || io.open(&target),
            &mut |offset, len| io.read_at(offset, len),
            &mut || io.close(),
        );
        // `io` is the channel's mutable borrow; anything after it needs that back.
        drop(io);
        outcome
    }

    /// Confines `path` with the server's help, then stats the canonical target.
    pub fn stat(&mut self, path: &str) -> Result<Attrs, String> {
        let target = self.resolve_via_server(path)?;
        self.stat_at(&target)
    }

    /// Stats an already-confined path. Used by [`SftpChannel::read_text`], which
    /// resolved once and must not pay for a second REALPATH.
    fn stat_at(&mut self, target: &str) -> Result<Attrs, String> {
        let id = self.next_id();
        match self.request(&encode_stat(id, target), id)? {
            Reply::Attrs(attrs) => Ok(attrs),
            Reply::Status(status) => Err(status.to_string()),
            other => Err(self.unusable(format!("STAT: unexpected reply {other:?}"))),
        }
    }

    /// Resolves `path` with the server and re-checks the answer, so what comes
    /// back is both canonical and inside the granted root. Costs one round-trip;
    /// it is the only cheap defence against a symlink that leaves the root, which
    /// the lexical guard in [`resolve_within`] cannot see (AC-007).
    fn resolve_via_server(&mut self, path: &str) -> Result<String, String> {
        // Cloned so the seam can hold `&str` while the closure needs `&mut self`.
        let root = self.root.clone();
        confine_via_server(&root, path, &mut |target| self.realpath_at(target))
    }

    /// Canonicalizes `path` on the server, keeping the result inside the root.
    pub fn realpath(&mut self, path: &str) -> Result<String, String> {
        let target = resolve_within(&self.root, path)?;
        let resolved = self.realpath_at(&target)?;
        // A canonical path outside the root means the request landed on
        // something we were not granted, so refuse it rather than hand it back.
        resolve_within(&self.root, &resolved).map_err(|_| {
            format!(
                "`{resolved}` resolves outside the remote workspace `{}`",
                self.root
            )
        })?;
        Ok(resolved)
    }

    /// The REALPATH request itself; makes no judgement about the answer.
    fn realpath_at(&mut self, target: &str) -> Result<String, String> {
        let id = self.next_id();
        let resolved = match self.request(&encode_realpath(id, target), id)? {
            Reply::Names(entries) => entries
                .into_iter()
                .next()
                .map(|entry| entry.name)
                .ok_or_else(|| "REALPATH: server returned no name".to_string())?,
            Reply::Status(status) => return Err(status.to_string()),
            other => {
                return Err(self.unusable(format!("REALPATH: unexpected reply {other:?}")));
            }
        };
        Ok(resolved)
    }

    /// Ends the session: kills `ssh.exe` and waits for it, so no child
    /// survives the channel. Idempotent, and bounded — nothing here can block
    /// on a remote party.
    pub fn shutdown(&mut self) {
        self.terminate();
    }

    /// Kills the child, waits for it, then collects whatever it left in the
    /// stderr pipe. Returns the raw stderr text so the caller can decorate an
    /// error with it.
    ///
    /// Waiting happens *before* the drain on purpose: after the process is gone
    /// its output is already buffered, and the drain only ever reads bytes the
    /// pipe says are available. A grandchild that inherited the pipe therefore
    /// cannot hold this function open the way a blocking read-to-EOF would.
    fn terminate(&mut self) -> String {
        if !self.closed {
            self.closed = true;
            // Closing the request stream first lets a well-behaved subsystem exit
            // on its own; kill covers the ones that do not.
            self.stdin = None;
            let _ = self.child.kill();
            let _ = self.child.wait();
            self.stderr_tail = self.drain_stderr();
            self.stdout = None;
        }
        self.stderr_tail.clone()
    }

    /// Collects the stderr already sitting in the pipe, up to the diagnostic cap.
    /// Peek-driven rather than read-to-EOF so it cannot park the caller.
    fn drain_stderr(&mut self) -> String {
        let Some(mut stderr) = self.stderr.take() else {
            return String::new();
        };
        let mut collected = Vec::new();
        loop {
            if collected.len() >= STDERR_DRAIN_BYTES {
                collected.extend_from_slice(b"\n[stderr truncated at 64 KiB]\n");
                break;
            }
            let available = match pipe_available(&stderr) {
                Ok(available) if available > 0 => available,
                // Broken pipe means EOF; a live-but-empty one means ssh.exe
                // wrote nothing, which is equally final once it has exited.
                _ => break,
            };
            let mut chunk = vec![0u8; (available as usize).min(STDERR_DRAIN_BYTES)];
            match stderr.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(read) => collected.extend_from_slice(&chunk[..read]),
            }
        }
        String::from_utf8_lossy(&collected).into_owned()
    }

    fn next_id(&mut self) -> u32 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);
        id
    }

    fn write(&mut self, packet: &[u8]) -> Result<(), String> {
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| "SFTP channel is closed".to_string())?;
        stdin
            .write_all(packet)
            .and_then(|_| stdin.flush())
            .map_err(|e| format!("SFTP write failed: {e}"))
    }

    /// Reads one whole packet, giving up at the deadline. A failed read means the
    /// stream cannot be trusted any more, so the channel retires itself and the
    /// child is reaped rather than left for the next caller to trip over.
    fn read_packet(&mut self) -> Result<RawPacket, String> {
        let deadline = self
            .op_deadline
            .unwrap_or_else(|| Instant::now() + REQUEST_TIMEOUT);
        let mut prefix = [0u8; 4];
        self.read_filled(&mut prefix, deadline)?;
        let declared = u32::from_be_bytes(prefix) as usize;
        // Checked before anything is allocated: a hostile length prefix must not
        // become a multi-gigabyte reservation on the way to the framing error.
        if declared == 0 || declared > MAX_PACKET_LEN {
            return Err(format!(
                "SFTP packet of {declared} bytes is outside the 1..{MAX_PACKET_LEN} range"
            ));
        }
        // One buffer, one decode path: `split_packet` is how every framed reply
        // becomes kind + body, here and in the codec tests.
        let mut framed = vec![0u8; 4 + declared];
        framed[..4].copy_from_slice(&prefix);
        self.read_filled(&mut framed[4..], deadline)?;
        split_packet(&framed)
    }

    /// Fills `buf` from the reply pipe, polling with `PeekNamedPipe` so a server
    /// that goes quiet costs a timeout instead of a thread. Distinguishes the
    /// three things a caller needs apart: a reply that never came, a pipe that
    /// closed, and a stream that ended mid-packet.
    fn read_filled(&mut self, buf: &mut [u8], deadline: Instant) -> Result<(), String> {
        let mut filled = 0;
        while filled < buf.len() {
            let Some(stdout) = self.stdout.as_mut() else {
                return Err("SFTP channel is closed".to_string());
            };
            let available = match pipe_available(stdout) {
                Ok(available) => available,
                Err(()) => {
                    return Err("SFTP reply pipe is closed by the remote side".to_string());
                }
            };
            if available == 0 {
                // A dead peer is the one case that cannot answer later, so say so
                // now instead of waiting out the clock: `ssh.exe` exiting means the
                // reply stream is finished even if a grandchild still holds it open.
                if let Ok(Some(_)) = self.child.try_wait() {
                    return Err("SFTP reply pipe is closed: ssh.exe exited".to_string());
                }
                if Instant::now() >= deadline {
                    return Err(format!(
                        "SFTP request timed out after {} seconds",
                        REQUEST_TIMEOUT.as_secs()
                    ));
                }
                std::thread::sleep(REQUEST_POLL);
                continue;
            }
            let want = (available as usize).min(buf.len() - filled);
            let read = stdout
                .read(&mut buf[filled..filled + want])
                .map_err(|e| format!("SFTP read failed: {e}"))?;
            if read == 0 {
                return Err("SFTP reply pipe is closed by the remote side".to_string());
            }
            filled += read;
        }
        Ok(())
    }

    /// Retires the channel after a failure that broke the framing or the pipes,
    /// reaping `ssh.exe` so a dead session cannot be reused or linger.
    fn fail(&mut self, reason: &str) {
        if self.poison.is_none() {
            self.poison = Some(reason.to_string());
        }
        self.terminate();
    }

    /// Turns a protocol violation into an error *and* a retired channel, so an
    /// unexpected reply shape — like a desynced pipe — cannot be answered again.
    fn unusable(&mut self, reason: String) -> String {
        self.fail(&reason);
        reason
    }

    /// Sends one request and reads its answer, refusing a mismatched request
    /// id. SFTP v3 is strictly sequential here, so one reply per request.
    fn request(&mut self, packet: &[u8], id: u32) -> Result<Reply, String> {
        if let Some(reason) = &self.poison {
            return Err(format!(
                "SFTP channel is unusable after a failure: {reason}"
            ));
        }
        let outcome = self
            .write(packet)
            .and_then(|_| into_reply(self.read_packet()?, id));
        if let Err(reason) = &outcome {
            self.fail(reason);
        }
        outcome
    }
}

/// Bytes waiting in a child's pipe without reading them, and an error once the
/// pipe is gone. Same non-blocking probe the SSH terminal pump uses
/// (`terminal.rs:337`), so an idle pipe never parks the polling thread.
///
/// # Safety
/// The handle comes from a pipe this process owns and must not be shared with a
/// concurrent reader; `PeekNamedPipe` only writes to the local `available`.
fn pipe_available(pipe: &impl AsRawHandle) -> Result<u32, ()> {
    let mut available: u32 = 0;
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
        return Err(());
    }
    Ok(available)
}

impl Drop for SftpChannel {
    fn drop(&mut self) {
        self.terminate();
    }
}

// -- Path, paging and text limits -------------------------------------------

/// A directory entry the tree must not show. A live `sftp-server` answers the
/// first READDIR page with 602 entries for a 600-file directory precisely
/// because it includes `.` and `..`.
fn is_dot(entry: &RemoteEntry) -> bool {
    entry.name == "." || entry.name == ".."
}

/// Resolves a request path the way the read commands need it: lexical confinement
/// first (free), then a REALPATH round-trip, then the *server's* answer re-checked
/// against the root. The second step is what closes the hole the lexical pass
/// cannot see — a symlink inside the root that points outside it (AC-007, SC-003)
/// is resolved by the server, so only its answer says where the read lands.
///
/// `realpath` is a seam so the ordering is testable without a server: the refusal
/// must happen before the caller's OPEN / READDIR / STAT, not after it.
fn confine_via_server(
    root: &str,
    path: &str,
    realpath: &mut dyn FnMut(&str) -> Result<String, String>,
) -> Result<String, String> {
    // Rejected here, at zero protocol cost, so an obvious `../` never buys a
    // round-trip either.
    let lexical = resolve_within(root, path)?;
    let resolved = realpath(&lexical)?;
    // The canonical target has to be inside the root too; this is the branch a
    // symlink escape lands in.
    resolve_within(root, &resolved)
        .map_err(|_| format!("`{resolved}` resolves outside the remote workspace `{root}`"))?;
    Ok(resolved)
}

/// One decoded READDIR answer: the page, or `None` once the server says EOF.
type DirPage = Result<Option<Vec<RemoteEntry>>, String>;

/// Collects at most `max_entries` *visible* entries from a stream of READDIR
/// pages and says whether the walk stopped at the cap.
///
/// Kept separate from [`SftpChannel::read_dir`] — which only supplies the pages —
/// so the cap, the dot filtering and the truncation flag are testable without a
/// server, and so the command layer never re-implements the paging loop. Two
/// details come from measured server behaviour: `.` / `..` are dropped before
/// counting (otherwise 500 slots buy 498 rows and the UI is told "more" wrongly),
/// and the cap is applied entry by entry, because a real page holds ~80 entries
/// and can straddle the boundary.
///
/// Hitting the cap is not by itself proof that entries were left behind: a
/// directory of exactly `max_entries` would otherwise show a "only the first 500"
/// banner above a complete listing. So the walk asks for one more page and only
/// reports truncation when that page, or entries already dropped from a straddling
/// page, actually held something. One extra round-trip, and only on a full
/// directory.
fn collect_dir(
    next_page: &mut dyn FnMut() -> DirPage,
    max_entries: usize,
) -> Result<(Vec<RemoteEntry>, bool), String> {
    let mut entries: Vec<RemoteEntry> = Vec::new();
    // Raw entries seen, dots included: the backstop for a server that keeps
    // answering without ever sending EOF.
    let mut seen = 0usize;
    // Real entries discarded because the cap was already reached. A page can
    // straddle the boundary, so the next page alone would miss these.
    let mut dropped = 0usize;
    let mut hit_cap = false;
    // Stopped for a reason other than the server saying EOF, so the walk is not
    // known to be finished even if it stayed under the entry cap.
    let mut abandoned = false;
    loop {
        let page = match next_page()? {
            None => break,
            Some(page) => page,
        };
        if page.is_empty() {
            // A server that answers with an empty NAME list is done, not stuck;
            // treating it as another page would spin here forever.
            break;
        }
        seen += page.len();
        for entry in page {
            if is_dot(&entry) {
                continue;
            }
            if entries.len() >= max_entries {
                dropped += 1;
                hit_cap = true;
                continue;
            }
            entries.push(entry);
        }
        if entries.len() >= max_entries {
            hit_cap = true;
            break;
        }
        if seen >= MAX_DIR_ENTRIES {
            abandoned = true;
            break;
        }
    }
    if hit_cap {
        if dropped > 0 {
            return Ok((entries, true));
        }
        let has_more = match next_page()? {
            None => false,
            Some(page) => page.iter().any(|entry| !is_dot(entry)),
        };
        return Ok((entries, has_more));
    }
    Ok((entries, abandoned))
}

/// Decides how much of one file a read may ask for. A file over
/// [`MAX_TEXT_BYTES`] is refused here — before the OPEN — so the limit costs a
/// STAT and nothing else, and the caller never receives half a file to explain.
fn plan_text_read(size: Option<u64>) -> Result<u64, String> {
    match size {
        Some(size) if size > MAX_TEXT_BYTES => {
            Err(format!("远程文件超过 {} KB", MAX_TEXT_BYTES / 1024))
        }
        // A server that omits the size is still read under the same budget; the
        // read loop stops there and the UTF-8 check judges what arrived.
        Some(size) => Ok(size),
        None => Ok(MAX_TEXT_BYTES),
    }
}

/// The text read policy as a seam over the STAT answer plus three transport
/// calls. A live `ssh.exe` cannot be scripted from a unit test and
/// `tauri::State` cannot be built, so the limits, the strict decoding and the
/// close-on-every-exit rule are pinned down here instead.
///
/// Mirrors `workspace::read_text_file`: not a file, too big, or not UTF-8 is an
/// error, never a truncated or lossy body.
fn fetch_text(
    attrs: &Attrs,
    open: &mut dyn FnMut() -> Result<(), String>,
    read_at: &mut dyn FnMut(u64, u32) -> Result<Vec<u8>, String>,
    close: &mut dyn FnMut() -> Result<(), String>,
) -> Result<String, String> {
    // Same refusal as the local command's `metadata.is_file()` check. A reply
    // without mode bits gives no reason to refuse, and the OPEN answers it.
    if attrs.permissions.is_some() && !attrs.is_file() {
        return Err("远程目标不是文件".to_string());
    }
    let budget = plan_text_read(attrs.size)?;
    if budget == 0 {
        return Ok(String::new());
    }
    // The handle is released whatever the transport calls did, including a failed
    // OPEN: `ChannelIO` only sends a CLOSE when it actually holds a handle, so
    // this cannot fabricate a request for a file that was never opened.
    let opened = open();
    let read = match opened {
        Ok(()) => read_budget(budget, read_at),
        Err(error) => Err(error),
    };
    // Every exit path — EOF, the byte cap, a failed or timed out read, a body
    // that turns out not to be UTF-8 — goes through here, so the server is not
    // left holding a handle until the channel dies. The read's own outcome is
    // what the caller needs; a close failure on a channel that is about to be
    // retired is noise.
    let _ = close();
    let (mut bytes, _) = read?;
    if (bytes.len() as u64) > budget {
        // A server that answers with more than asked still gets cut to the cap.
        bytes.truncate(budget as usize);
    }
    // Same strict rule as the local command: binary is a refusal, so the preview
    // shows one "this is not text" message for both filesystems (FR-007). The one
    // case the local command cannot hit is a read cut mid-character by the budget
    // when the server reported no size — `error_len() == None` says the buffer
    // merely ended early, so that tail is dropped and the complete prefix stands.
    // An `error_len() == Some(_)` is a genuinely invalid byte inside the body, and
    // trimming a hand-rolled prefix would silently pass damaged text as content.
    match String::from_utf8(bytes) {
        Ok(text) => Ok(text),
        Err(error) => {
            let err = error.utf8_error();
            if err.error_len().is_some() {
                return Err(format!("远程文件不是 UTF-8 文本: {err}"));
            }
            let whole = error.into_bytes();
            String::from_utf8(whole[..err.valid_up_to()].to_vec())
                .map_err(|error| format!("远程文件不是 UTF-8 文本: {error}"))
        }
    }
}

/// Pulls at most `budget` bytes through `read_at`. An empty chunk is the
/// server's EOF. The second tuple flag says the budget, not the file, stopped us.
fn read_budget(
    budget: u64,
    read_at: &mut dyn FnMut(u64, u32) -> Result<Vec<u8>, String>,
) -> Result<(Vec<u8>, bool), String> {
    let mut bytes = Vec::new();
    let mut offset = 0u64;
    while (bytes.len() as u64) < budget {
        let want = (budget - bytes.len() as u64).min(u64::from(MAX_READ_LEN)) as u32;
        let chunk = read_at(offset, want)?;
        if chunk.is_empty() {
            return Ok((bytes, false));
        }
        offset += chunk.len() as u64;
        bytes.extend_from_slice(&chunk);
    }
    Ok((bytes, true))
}

/// Borrows a channel through interior mutability so the three closures
/// [`fetch_text`] drives can share it, and remembers the OPEN handle so CLOSE
/// happens exactly once whatever the read did.
struct ChannelIO<'a> {
    channel: RefCell<&'a mut SftpChannel>,
    handle: RefCell<Vec<u8>>,
}

impl ChannelIO<'_> {
    fn new(channel: &mut SftpChannel) -> ChannelIO<'_> {
        ChannelIO {
            channel: RefCell::new(channel),
            handle: RefCell::new(Vec::new()),
        }
    }

    fn stat(&self, target: &str) -> Result<Attrs, String> {
        // `read_text` resolved the path already, so this is the plain STAT; going
        // through [`SftpChannel::stat`] would pay for a second REALPATH.
        self.channel.borrow_mut().stat_at(target)
    }

    fn open(&self, target: &str) -> Result<(), String> {
        let handle = self.channel.borrow_mut().open(target)?;
        *self.handle.borrow_mut() = handle;
        Ok(())
    }

    fn read_at(&self, offset: u64, len: u32) -> Result<Vec<u8>, String> {
        let handle = self.handle.borrow().clone();
        if handle.is_empty() {
            return Err("SFTP read asked for a handle that was never opened".to_string());
        }
        self.channel.borrow_mut().read(&handle, offset, len)
    }

    fn close(&self) -> Result<(), String> {
        let handle = {
            let mut stored = self.handle.borrow_mut();
            std::mem::take(&mut *stored)
        };
        if handle.is_empty() {
            return Ok(());
        }
        self.channel.borrow_mut().close(&handle)
    }
}

// -- Command layer ----------------------------------------------------------

/// A cached channel plus the profile it was opened for.
struct CachedChannel {
    profile_id: String,
    channel: SftpChannel,
}

/// The read-only file channel, kept alive across calls so expanding a tree does
/// not re-authenticate for every folder (NFR-008). Exactly one channel is
/// cached: asking for another profile retires it, and so does any failure that
/// left the stream untrustworthy.
///
/// Registered beside `terminal::TerminalState` in `main.rs`; `remote_disconnect`
/// and the app-exit hook call [`SftpState::close_all`] so no `ssh.exe` outlives
/// the session.
///
/// The slot sits behind an `Arc` and the state is `Clone` so a command can move
/// its own handle into `spawn_blocking`: every read here is blocking pipe I/O,
/// and `workspace_git_status` (`workspace.rs:1834`) is the standing precedent for
/// keeping that off the async runtime.
#[derive(Clone, Default)]
pub struct SftpState {
    slot: std::sync::Arc<Mutex<Option<CachedChannel>>>,
}

impl SftpState {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Option<CachedChannel>>, String> {
        self.slot
            .lock()
            .map_err(|_| "远程文件通道状态不可用".to_string())
    }

    /// Runs `use_channel` against the channel for `profile_id`, opening one when
    /// the cache is empty, belongs to another profile, or is poisoned.
    ///
    /// The lock serialises the protocol, which SFTP v3 as spoken here needs
    /// anyway: one request, one reply. Every operation it covers is bounded — a
    /// read gives up at [`REQUEST_TIMEOUT`] and a spawn cannot outlive the
    /// handshake read — so the wait a caller can observe is one request timeout,
    /// never an unbounded remote stall. A channel that has to go is collected and
    /// reaped **after** the guard is dropped, never killed while holding it.
    fn with_channel<R>(
        &self,
        profile_id: &str,
        transport: &BackendTransport,
        use_channel: impl FnOnce(&mut SftpChannel) -> Result<R, String>,
    ) -> Result<R, String> {
        let mut guard = self.lock()?;
        let mut retired: Vec<CachedChannel> = Vec::new();

        let reusable = matches!(
            guard.as_ref(),
            Some(cached) if cached.profile_id == profile_id && !cached.channel.is_poisoned()
        );
        if !reusable {
            retired.extend(guard.take());
            match SftpChannel::start(transport, &[]) {
                Ok(channel) => {
                    *guard = Some(CachedChannel {
                        profile_id: profile_id.to_string(),
                        channel,
                    });
                }
                Err(error) => {
                    // The channel refused to open; `SftpChannel::start` already
                    // reaped its own child, so only the stale one is left.
                    drop(guard);
                    for mut stale in retired {
                        stale.channel.shutdown();
                    }
                    return Err(error);
                }
            }
        }

        let cached = guard
            .as_mut()
            .ok_or_else(|| "远程文件通道不可用".to_string())?;
        let outcome = use_channel(&mut cached.channel);
        let outcome = outcome.map_err(|reason| {
            // A channel that had to be retired takes `ssh.exe`'s own words with
            // it: "the reply never came" and "connection reset by peer" are
            // different problems for the user, and only the child knows which
            // (FR-008). A STATUS reply leaves the session healthy, and its own
            // message already explains itself, so only a poisoned channel decorates.
            if cached.channel.is_poisoned() {
                describe_failure(&reason, cached.channel.stderr_tail())
            } else {
                reason
            }
        });
        // A failed or desynced channel is dropped rather than handed to the next
        // caller, which then transparently gets a fresh session.
        if outcome.is_err() || cached.channel.is_poisoned() {
            retired.extend(guard.take());
        }
        drop(guard);
        // Reaping happens with the lock released, and on purpose rather than by
        // accident: `shutdown` kills and waits, so a retired `ssh.exe` cannot
        // outlive the call that retired it.
        for mut stale in retired {
            stale.channel.shutdown();
        }
        outcome
    }

    /// Closes the cached channel, if there is one. Idempotent, and the only way
    /// a session ends apart from a profile switch: `remote_disconnect` and the
    /// app-exit hook both call it, so no `ssh.exe` is orphaned.
    ///
    /// The channel is taken out of the slot first and reaped with the lock
    /// released; the only thing that can make this wait is an in-flight request,
    /// which itself ends at the request timeout.
    pub fn close_all(&self) {
        let retired = self.lock().ok().and_then(|mut guard| guard.take());
        // The slot is released before the child is reaped, so a wedged
        // `terminate` can never block another caller's lock acquisition.
        if let Some(mut cached) = retired {
            cached.channel.shutdown();
        }
    }
}

/// One row of a remote listing, and the single row `remote_fs_stat` returns.
/// Shaped after `workspace::DirEntry` so the browser reuses the local tree
/// model, with the attributes FR-007 asks a remote listing to show.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteEntryView {
    pub name: String,
    /// Remote POSIX path, already confined to the workspace root; the UI passes
    /// it back verbatim instead of doing its own path arithmetic.
    pub path: String,
    /// The server's `ls -l` string. Empty on a STAT reply, which carries none.
    pub longname: String,
    pub is_dir: bool,
    pub size: Option<u64>,
    pub mtime_ms: Option<u64>,
}

/// `remote_fs_list`: the directory, its entries, and whether the 500-entry cap
/// left any behind. Truncation is always reported, never silent.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteListing {
    pub path: String,
    pub entries: Vec<RemoteEntryView>,
    pub truncated: bool,
}

/// `remote_fs_read_text`: the decoded text. There is no truncation flag because
/// there is no truncation — an oversized or non-UTF-8 file is an error, so what
/// arrives is always a whole body.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteTextFile {
    pub path: String,
    pub text: String,
}

/// Joins a directory onto an entry name, tolerating a root written with or
/// without its trailing slash.
fn join_remote(parent: &str, name: &str) -> String {
    if parent.is_empty() || parent.ends_with('/') {
        format!("{parent}{name}")
    } else {
        format!("{parent}/{name}")
    }
}

/// The final segment of a remote path, used as an entry name for STAT replies.
fn file_name_of(path: &str) -> &str {
    path.trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or(path)
}

/// Whether an entry is a directory: the parsed ATTRS first, then the leading `d`
/// of the server's long name, which some servers leave as the only type clue.
fn entry_is_dir(attrs: &Attrs, longname: &str) -> bool {
    attrs.is_dir() || longname.starts_with('d')
}

/// The timestamp SFTP carries is `uint32` seconds; the UI works in milliseconds
/// like the local file list does.
fn mtime_ms(attrs: &Attrs) -> Option<u64> {
    attrs.mtime.map(|seconds| u64::from(seconds) * 1000)
}

fn entry_view(parent: &str, entry: &RemoteEntry) -> RemoteEntryView {
    RemoteEntryView {
        name: entry.name.clone(),
        path: join_remote(parent, &entry.name),
        longname: entry.longname.clone(),
        is_dir: entry_is_dir(&entry.attrs, &entry.longname),
        size: entry.attrs.size,
        mtime_ms: mtime_ms(&entry.attrs),
    }
}

fn attrs_view(path: &str, attrs: &Attrs) -> RemoteEntryView {
    RemoteEntryView {
        name: file_name_of(path).to_string(),
        path: path.to_string(),
        longname: String::new(),
        is_dir: entry_is_dir(attrs, ""),
        size: attrs.size,
        mtime_ms: mtime_ms(attrs),
    }
}

/// The state guards every `remote_fs_*` command runs before it touches a file.
/// They are the mirror image of `require_local_scope`: these commands only make
/// sense inside a remote workspace, and only for the profile that is actually
/// connected — otherwise reading a remote file would bypass the "connect first"
/// step entirely (FR-005, T004/M2).
fn require_remote_authority(profile_id: &str, backend: &BackendState) -> Result<(), String> {
    crate::workspace_scope::require_remote_scope(backend)?;
    crate::workspace_scope::require_connected_profile(backend, profile_id)
}

/// Profile → transport, the same four steps as `terminal_start_ssh`: load
/// `backends.json`, find the profile, require the SSH variant, validate it, and
/// re-check the fingerprint the user trusted (FR-012).
fn trusted_ssh_transport(profile_id: &str) -> Result<BackendTransport, String> {
    let root = crate::data_root()?;
    let file = crate::backend::load(&root)?;
    let profile = file
        .profiles
        .iter()
        .find(|p| p.id == profile_id)
        .ok_or_else(|| format!("不存在的后端配置 id：{profile_id}"))?;

    if !matches!(profile.transport, BackendTransport::Ssh { .. }) {
        return Err("远程文件访问仅支持 SSH 后端配置".to_string());
    }
    let problems = crate::backend::validate_profile(profile);
    if !problems.is_empty() {
        return Err(problems.join("；"));
    }
    let hash = crate::backend::profile_fingerprint(profile);
    if profile.trusted_hash.as_deref() != Some(hash.as_str()) {
        return Err("后端配置已变更，请重新确认信任".to_string());
    }
    Ok(profile.transport.clone())
}

/// The whole pre-flight of a remote read: connection authority, then profile
/// trust. Nothing here opens a channel, so a refusal costs no `ssh.exe`.
fn authorize_remote_read(
    profile_id: &str,
    backend: &BackendState,
) -> Result<BackendTransport, String> {
    require_remote_authority(profile_id, backend)?;
    trusted_ssh_transport(profile_id)
}

/// Lists a remote directory, capped at [`MAX_LIST_ENTRIES`] entries.
#[tauri::command(async)]
pub async fn remote_fs_list(
    profile_id: String,
    path: String,
    backend: State<'_, BackendState>,
    sftp: State<'_, SftpState>,
) -> Result<RemoteListing, String> {
    let transport = authorize_remote_read(&profile_id, &backend)?;
    let sftp = (*sftp).clone();
    tauri::async_runtime::spawn_blocking(move || {
        sftp.with_channel(&profile_id, &transport, |channel| {
            let dir = resolve_within(channel.root(), &path)?;
            let (entries, truncated) = channel.read_dir(&dir, MAX_LIST_ENTRIES)?;
            Ok(RemoteListing {
                path: dir.clone(),
                entries: entries
                    .iter()
                    .map(|entry| entry_view(&dir, entry))
                    .collect(),
                truncated,
            })
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Reads a remote file as text. Mirrors the local command: a file over
/// [`MAX_TEXT_BYTES`], or one that is not UTF-8, is an error — never a partial
/// body the preview would have to explain.
#[tauri::command(async)]
pub async fn remote_fs_read_text(
    profile_id: String,
    path: String,
    backend: State<'_, BackendState>,
    sftp: State<'_, SftpState>,
) -> Result<RemoteTextFile, String> {
    let transport = authorize_remote_read(&profile_id, &backend)?;
    let sftp = (*sftp).clone();
    tauri::async_runtime::spawn_blocking(move || {
        sftp.with_channel(&profile_id, &transport, |channel| {
            let target = resolve_within(channel.root(), &path)?;
            let text = channel.read_text(&target)?;
            Ok(RemoteTextFile { path: target, text })
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Stats one remote path.
#[tauri::command(async)]
pub async fn remote_fs_stat(
    profile_id: String,
    path: String,
    backend: State<'_, BackendState>,
    sftp: State<'_, SftpState>,
) -> Result<RemoteEntryView, String> {
    let transport = authorize_remote_read(&profile_id, &backend)?;
    let sftp = (*sftp).clone();
    tauri::async_runtime::spawn_blocking(move || {
        sftp.with_channel(&profile_id, &transport, |channel| {
            let target = resolve_within(channel.root(), &path)?;
            let attrs = channel.stat(&target)?;
            Ok(attrs_view(&target, &attrs))
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Canonicalizes a remote path on the server. T015's channel refuses a result
/// that lands outside the granted root, so the answer is always browsable.
#[tauri::command(async)]
pub async fn remote_fs_realpath(
    profile_id: String,
    path: String,
    backend: State<'_, BackendState>,
    sftp: State<'_, SftpState>,
) -> Result<String, String> {
    let transport = authorize_remote_read(&profile_id, &backend)?;
    let sftp = (*sftp).clone();
    tauri::async_runtime::spawn_blocking(move || {
        sftp.with_channel(&profile_id, &transport, |channel| channel.realpath(&path))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Turns a protocol-level failure plus the child's stderr into one message for
/// the UI. The classification runs on the **raw** stderr and only the *displayed*
/// detail is sanitized (NFR-005, FR-008) -- the two layers used to be inverted here,
/// which silently cancelled the classifier out: `sanitize_stderr` drops whole lines
/// containing `password` / `identity` / `passphrase` / `agent`, and OpenSSH's most
/// common authentication failure
/// (`deploy@example.com: Permission denied (publickey,password).`) is exactly such a
/// line, so it never reached `classify_ssh_error` and the user got a bare
/// `SFTP init failed` with neither `[tag]` nor the FR-008 named cause. Both connection
/// paths in `bootstrap.rs` already classify the raw text and sanitize afterwards; this
/// was the one place doing it the other way round.
///
/// A known class always prints its `[tag]`, even when sanitising left nothing to show.
/// `Unknown` still adds no tag, so a message ending without a `[tag]` is the unknown
/// case, and a message with neither detail nor tag is the empty-stderr branch.
fn describe_failure(reason: &str, stderr: &str) -> String {
    let classified = classify_ssh_error(stderr);
    let detail = sanitize_stderr(stderr);
    let detail = detail.trim();
    match classified {
        SshError::Unknown(_) if detail.is_empty() => reason.to_string(),
        SshError::Unknown(_) => format!("{reason} — ssh: {detail}"),
        known if detail.is_empty() => format!("{reason} [{}]", known.type_tag()),
        known => format!("{reason} — ssh: {detail} [{}]", known.type_tag()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const IDENTITY: &str = "/home/deploy/.ssh/id_ed25519";

    fn ssh_profile() -> BackendTransport {
        BackendTransport::Ssh {
            host: "example.com".to_string(),
            user: "deploy".to_string(),
            port: 2222,
            identity_file: Some(IDENTITY.to_string()),
            remote_command: "goose session".to_string(),
            remote_workspace: "/srv/app".to_string(),
            connect_timeout_ms: 10_000,
        }
    }

    /// The payload of a reply after the type byte: request id + fields.
    fn body(id: u32, rest: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(rest.len() + 4);
        out.extend_from_slice(&id.to_be_bytes());
        out.extend_from_slice(rest);
        out
    }

    fn status_body(id: u32, code: u32, message: &str) -> Vec<u8> {
        let mut rest = Vec::new();
        rest.extend_from_slice(&code.to_be_bytes());
        rest.extend_from_slice(&(message.len() as u32).to_be_bytes());
        rest.extend_from_slice(message.as_bytes());
        body(id, &rest)
    }

    #[test]
    fn sftp_init_packet_encodes_version_3() {
        let packet = encode_init(SFTP_VERSION);
        // 4-byte length prefix, then type 1 and uint32 version 3.
        assert_eq!(
            packet,
            vec![0x00, 0x00, 0x00, 0x05, SSH_FXP_INIT, 0x00, 0x00, 0x00, 0x03]
        );

        let decoded = split_packet(&packet).expect("init packet parses");
        assert_eq!(decoded.kind, SSH_FXP_INIT);
        assert_eq!(decode_version(&decoded.body), Ok(SFTP_VERSION));
    }

    #[test]
    fn sftp_packet_roundtrips_through_decode() {
        let id = 7u32;
        let path = "/srv/app/src/main.rs";
        let decoded = split_packet(&encode_open(id, path)).expect("open parses");
        assert_eq!(decoded.kind, SSH_FXP_OPEN);

        let mut reader = Reader::new(&decoded.body);
        assert_eq!(reader.u32(), Ok(id));
        assert_eq!(reader.text(), Ok(path.to_string()));
        assert_eq!(reader.u32(), Ok(FXF_READ));
        assert_eq!(reader.attrs(), Ok(Attrs::default()));
        // Nothing left: the OPEN payload is exactly these four fields.
        assert!(reader.u32().is_err());
    }

    #[test]
    fn sftp_attrs_roundtrip_keeps_every_present_field() {
        let attrs = Attrs {
            size: Some(4096),
            uid: Some(1000),
            gid: Some(1000),
            permissions: Some(MODE_IFDIR | 0o755),
            atime: Some(1_700_000_000),
            mtime: Some(1_700_000_001),
        };
        let mut payload = Payload::default();
        payload.attrs(&attrs);
        let mut reader = Reader::new(&payload.0);
        assert_eq!(reader.attrs(), Ok(attrs));
    }

    #[test]
    fn sftp_attrs_decode_optional_fields() {
        // Only SIZE and PERMISSIONS are flagged; UIDGID and ACMODTIME fields
        // must not be consumed, and a trailing byte proves the reader stopped
        // exactly where the flags said it should.
        let mut wire = Vec::new();
        wire.extend_from_slice(&(ATTR_SIZE | ATTR_PERMISSIONS).to_be_bytes());
        wire.extend_from_slice(&1234u64.to_be_bytes());
        wire.extend_from_slice(&(MODE_IFREG | 0o644u32).to_be_bytes());
        wire.push(0xAA);

        let attrs = Reader::new(&wire).attrs().expect("attrs decode");
        assert_eq!(attrs.size, Some(1234));
        assert_eq!(attrs.uid, None);
        assert_eq!(attrs.gid, None);
        assert_eq!(attrs.permissions, Some(MODE_IFREG | 0o644));
        assert_eq!(attrs.atime, None);
        assert_eq!(attrs.mtime, None);
        assert!(attrs.is_file());
        assert!(!attrs.is_dir());
    }

    #[test]
    fn sftp_attrs_flags_absent_entirely() {
        let wire = 0u32.to_be_bytes().to_vec();
        let attrs = Reader::new(&wire).attrs().expect("empty attrs");
        assert_eq!(attrs, Attrs::default());
        assert!(!attrs.is_dir());
        assert!(!attrs.is_file());
    }

    #[test]
    fn sftp_status_maps_error_codes() {
        assert_eq!(SftpCode::from_status(FX_OK), SftpCode::Ok);
        assert_eq!(SftpCode::from_status(FX_EOF), SftpCode::Eof);
        assert_eq!(SftpCode::from_status(FX_NO_SUCH_FILE), SftpCode::NoSuchFile);
        assert_eq!(
            SftpCode::from_status(FX_PERMISSION_DENIED),
            SftpCode::PermissionDenied
        );
        assert_eq!(SftpCode::from_status(FX_FAILURE), SftpCode::Failure);
        assert_eq!(SftpCode::from_status(FX_BAD_MESSAGE), SftpCode::BadMessage);
        assert_eq!(
            SftpCode::from_status(FX_NO_CONNECTION),
            SftpCode::NoConnection
        );
        assert_eq!(
            SftpCode::from_status(FX_CONNECTION_LOST),
            SftpCode::ConnectionLost
        );
        assert_eq!(
            SftpCode::from_status(FX_OP_UNSUPPORTED),
            SftpCode::OpUnsupported
        );
        assert_eq!(SftpCode::from_status(99), SftpCode::Unknown(99));

        assert_eq!(SftpCode::NoSuchFile.type_tag(), "no_such_file");
        assert_eq!(SftpCode::PermissionDenied.type_tag(), "permission_denied");
        assert_eq!(SftpCode::Unknown(99).type_tag(), "unknown");

        let status = decode_status(&status_body(3, FX_NO_SUCH_FILE, "no such file")).unwrap();
        assert_eq!(status.code, SftpCode::NoSuchFile);
        assert_eq!(status.message, "no such file");
        assert!(!status.is_ok());
        assert_eq!(status.to_string(), "no such file: no such file");
        assert!(decode_status(&status_body(3, FX_OK, "")).unwrap().is_ok());
    }

    #[test]
    fn sftp_status_survives_a_missing_message() {
        // Servers may truncate the message; the code still has to be readable.
        let code = FX_FAILURE.to_be_bytes();
        let wire = body(1, &code);
        let status = decode_status(&wire).expect("status with no message");
        assert_eq!(status.code, SftpCode::Failure);
        assert_eq!(status.message, "");
        assert_eq!(status.to_string(), "failure");
    }

    #[test]
    fn sftp_argv_requests_subsystem_without_terminal() {
        let argv = build_sftp_argv(&ssh_profile());
        assert_eq!(argv[0], "ssh");
        assert!(argv.contains(&"-T".to_string()), "no pseudo-terminal");
        assert!(argv.contains(&"-s".to_string()), "subsystem request");
        assert_eq!(argv.last().map(String::as_str), Some(SFTP_SUBSYSTEM));
        assert!(argv.contains(&"deploy@example.com".to_string()));
        assert!(argv.contains(&"-p".to_string()));
        assert!(argv.contains(&"2222".to_string()));

        // The same hardening the backend transport gets, from the same source.
        assert!(argv.contains(&"-F".to_string()));
        assert!(argv.contains(&"none".to_string()));
        assert!(argv.contains(&"BatchMode=yes".to_string()));
        assert!(argv.contains(&"StrictHostKeyChecking=yes".to_string()));
        assert!(
            !argv.iter().any(
                |a| a.starts_with("StrictHostKeyChecking=") && a != "StrictHostKeyChecking=yes"
            ),
            "host key verification may not be relaxed"
        );
        assert!(argv.contains(&"ClearAllForwardings=yes".to_string()));
        assert!(argv.contains(&"PermitLocalCommand=no".to_string()));
        assert!(argv.contains(&"ProxyCommand=none".to_string()));
        assert!(argv.contains(&"ProxyJump=none".to_string()));
        assert!(argv.contains(&"ConnectTimeout=10".to_string()));
        // Shape: `ssh` + the shared list + `-s` + destination + subsystem. The shared
        // list contributes exactly `common.len()` elements -- no hidden extras.
        assert_eq!(ssh_common_args(&ssh_profile()).len() + 4, argv.len());

        // A subsystem request replaces the remote command entirely, and exactly
        // one `-s` flag is present: nothing else may smuggle a subsystem name.
        assert!(!argv.contains(&"goose session".to_string()));
        assert_eq!(argv.iter().filter(|a| *a == "-s").count(), 1);
        assert_eq!(argv.iter().filter(|a| *a == SFTP_SUBSYSTEM).count(), 1);
        // The TTY pin arrives exactly once, from `ssh_common_args`. A second literal
        // here used to make it two: harmless to `ssh` (`ssh -G` reports the same
        // config for `-T -T` as for `-T`, requesttty false either way) but it made the
        // chain's shape differ from every other chain and hid behind the length
        // constant above, so the count is pinned rather than assumed.
        assert_eq!(argv.iter().filter(|a| *a == "-T").count(), 1);
    }

    #[test]
    fn sftp_argv_refuses_a_non_ssh_profile() {
        assert!(build_sftp_argv(&BackendTransport::Bundled).is_empty());
        let error = build_sftp_command(&BackendTransport::Bundled, &[])
            .expect_err("non-ssh profile is rejected");
        assert!(error.contains("not an SSH transport"), "{error}");
    }

    /// With no OpenSSH client installed, the SFTP reader must say so rather than
    /// let the channel die later with the secondary symptom
    /// `SFTP reply pipe is closed: ssh.exe exited` (FR-008, AC-014).
    #[test]
    fn sftp_reports_a_missing_client_instead_of_a_closed_pipe() {
        // The injected form of "no ssh.exe on PATH"; the process PATH is shared by
        // every test in this binary, so it is never mutated here.
        let error = ssh_precheck(false).expect_err("a failed probe means no client");
        assert_eq!(error, crate::remote_ssh::missing_ssh_error());
        assert_eq!(classify_ssh_error(&error).type_tag(), "missing_ssh");

        // Whichever way this machine is configured, the builder may only answer
        // with the guarded command or the pre-check sentence -- and the probed
        // path never enters argv.
        match build_sftp_command(&ssh_profile(), &[]) {
            Ok(command) => {
                assert_eq!(command.get_program(), "ssh");
                if let Some(probe) = find_ssh_executable() {
                    assert!(
                        !command.get_args().any(|arg| arg == probe.as_os_str()),
                        "the probed path must not enter argv"
                    );
                }
            }
            Err(error) => assert_eq!(error, crate::remote_ssh::missing_ssh_error(), "{error}"),
        }

        // A non-SSH profile still reports its own cause, ahead of the probe.
        let bundled = build_sftp_command(&BackendTransport::Bundled, &[])
            .expect_err("a bundled profile has no sftp subsystem");
        assert!(bundled.contains("not an SSH transport"), "{bundled}");
    }

    #[test]
    fn sftp_open_requests_read_only() {
        let decoded = split_packet(&encode_open(1, "/srv/app/a.txt")).unwrap();
        let mut reader = Reader::new(&decoded.body);
        let _id = reader.u32().unwrap();
        let _path = reader.text().unwrap();
        // Exactly the READ pflag: no WRITE, CREAT, TRUNC or APPEND bit.
        assert_eq!(reader.u32(), Ok(0x0000_0001));
    }

    #[test]
    fn sftp_read_carries_offset_and_length() {
        let handle = b"handle-42".to_vec();
        let decoded = split_packet(&encode_read(9, &handle, 8192, MAX_READ_LEN)).unwrap();
        assert_eq!(decoded.kind, SSH_FXP_READ);
        let mut reader = Reader::new(&decoded.body);
        assert_eq!(reader.u32(), Ok(9));
        assert_eq!(reader.bytes(), Ok(handle));
        assert_eq!(reader.u64(), Ok(8192));
        assert_eq!(reader.u32(), Ok(MAX_READ_LEN));
    }

    #[test]
    fn sftp_names_decode_directory_entries_and_realpath() {
        let mut rest = Vec::new();
        rest.extend_from_slice(&2u32.to_be_bytes());
        for (name, mode) in [("src", MODE_IFDIR | 0o755), ("main.rs", MODE_IFREG | 0o644)] {
            rest.extend_from_slice(&(name.len() as u32).to_be_bytes());
            rest.extend_from_slice(name.as_bytes());
            let long = format!("-rw-r--r-- 1 deploy deploy 0 Jan 1 00:00 {name}");
            rest.extend_from_slice(&(long.len() as u32).to_be_bytes());
            rest.extend_from_slice(long.as_bytes());
            rest.extend_from_slice(&ATTR_PERMISSIONS.to_be_bytes());
            rest.extend_from_slice(&mode.to_be_bytes());
        }
        let entries = decode_names(&body(5, &rest)).expect("names");
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].name, "src");
        assert!(entries[0].attrs.is_dir());
        assert_eq!(entries[1].name, "main.rs");
        assert!(entries[1].attrs.is_file());
        assert!(entries[0].longname.contains("deploy"));

        // REALPATH reuses the NAME shape with a single entry.
        let one = name_list(&[("/srv/app", "drwxr-xr-x 1 deploy deploy 0 Jan 1 00:00 .")]);
        let names = decode_names(&body(6, &one)).expect("realpath name");
        assert_eq!(names[0].name, "/srv/app");
    }

    /// Builds the count + entries part of an SSH_FXP_NAME payload.
    fn name_list(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut wire = Vec::new();
        wire.extend_from_slice(&(entries.len() as u32).to_be_bytes());
        for (name, longname) in entries {
            for text in [*name, *longname] {
                wire.extend_from_slice(&(text.len() as u32).to_be_bytes());
                wire.extend_from_slice(text.as_bytes());
            }
            wire.extend_from_slice(&0u32.to_be_bytes());
        }
        wire
    }

    #[test]
    fn sftp_handle_and_data_replies_decode() {
        // A HANDLE is a length-prefixed blob; the server's handle bytes are
        // opaque to Zoder and only ever echoed back on READ / CLOSE.
        let mut handle_rest = Vec::new();
        handle_rest.extend_from_slice(&(b"abc".len() as u32).to_be_bytes());
        handle_rest.extend_from_slice(b"abc");
        assert_eq!(decode_handle(&body(2, &handle_rest)), Ok(b"abc".to_vec()));

        let mut data_rest = Vec::new();
        data_rest.extend_from_slice(&(b"hello".len() as u32).to_be_bytes());
        data_rest.extend_from_slice(b"hello");
        assert_eq!(decode_data(&body(2, &data_rest)), Ok(b"hello".to_vec()));

        let mut attrs_rest = Vec::new();
        attrs_rest.extend_from_slice(&ATTR_SIZE.to_be_bytes());
        attrs_rest.extend_from_slice(&7u64.to_be_bytes());
        assert_eq!(
            decode_attrs(&body(2, &attrs_rest)),
            Ok(Attrs {
                size: Some(7),
                ..Attrs::default()
            })
        );
    }

    #[test]
    fn decoder_refuses_a_truncated_or_oversized_packet() {
        // Declares 9 bytes, supplies 3.
        let mut short = vec![0x00, 0x00, 0x00, 0x09, SSH_FXP_DATA, 0x00, 0x00];
        let err = split_packet(&short).unwrap_err();
        assert!(err.contains("promises 9 bytes"), "{err}");

        // Length prefix without a body at all.
        short = vec![0x00, 0x00, 0x00];
        assert!(split_packet(&short).unwrap_err().contains("length prefix"));

        // A zero-length packet is framing garbage, not an empty payload.
        assert!(split_packet(&[0, 0, 0, 0]).unwrap_err().contains("empty"));

        // A huge declared length must not be allocated.
        let hostile = vec![0x7f, 0xff, 0xff, 0xff, SSH_FXP_DATA];
        assert!(split_packet(&hostile)
            .unwrap_err()
            .contains("exceeds the 131072 byte cap"));

        // Fields past the end of a body error instead of panicking.
        let mut wire = ATTR_SIZE.to_be_bytes().to_vec();
        wire.push(0x01);
        assert!(Reader::new(&wire).attrs().is_err());
        assert!(Reader::new(&[]).u32().is_err());
        assert!(Reader::new(&[0, 0, 0, 4, 0x01]).bytes().is_err());
    }

    #[test]
    fn resolve_within_confines_paths_to_the_workspace() {
        assert_eq!(resolve_within("/srv/app", ""), Ok("/srv/app".to_string()));
        assert_eq!(resolve_within("/srv/app", "."), Ok("/srv/app".to_string()));
        assert_eq!(
            resolve_within("/srv/app", "src/main.rs"),
            Ok("/srv/app/src/main.rs".to_string())
        );
        assert_eq!(
            resolve_within("/srv/app", "./src/./a.txt"),
            Ok("/srv/app/src/a.txt".to_string())
        );
        assert_eq!(
            resolve_within("/srv/app", "/srv/app/docs"),
            Ok("/srv/app/docs".to_string())
        );
        assert_eq!(
            resolve_within("/srv/app", "sub/../readme.md"),
            Ok("/srv/app/readme.md".to_string())
        );
        assert_eq!(
            resolve_within("/srv/app/", "/srv/app"),
            Ok("/srv/app".to_string())
        );

        // Traversal above the granted root is refused, not clamped.
        for escape in [
            "..",
            "../etc/passwd",
            "src/../../etc/passwd",
            "/etc/passwd",
            "/srv",
            "/srv/application/notes",
            "/srv/app/../../etc/shadow",
        ] {
            let err = resolve_within("/srv/app", escape)
                .err()
                .unwrap_or_else(|| panic!("`{escape}` must not resolve"));
            assert!(
                err.contains("outside the remote workspace")
                    || err.contains("escapes the remote workspace"),
                "`{escape}`: {err}"
            );
        }

        // A NUL byte would truncate the path on the remote side.
        assert!(resolve_within("/srv/app", "a\0b")
            .unwrap_err()
            .contains("NUL"));
        // Without a granted root there is nothing to confine a path to.
        assert!(resolve_within("", "x")
            .unwrap_err()
            .contains("no remote workspace"));
        assert!(resolve_within("/", "x")
            .unwrap_err()
            .contains("no remote workspace"));
    }

    #[test]
    fn zoder_never_opens_the_identity_file() {
        let argv = build_sftp_argv(&ssh_profile());

        // The key path reaches ssh.exe as the value of `-i` and nowhere else.
        let dash_i = argv
            .iter()
            .position(|a| a == "-i")
            .expect("identity must be passed to ssh.exe as -i");
        assert_eq!(argv[dash_i + 1], IDENTITY);
        assert_eq!(argv.iter().filter(|a| *a == IDENTITY).count(), 1);

        // Neither module can open a file by path, so neither can read a key.
        let remote_fs = production_source(include_str!("remote_fs.rs"));
        for (name, source) in [
            ("remote_fs.rs", remote_fs.clone()),
            (
                "remote_ssh.rs",
                production_source(include_str!("remote_ssh.rs")),
            ),
        ] {
            for forbidden in [
                "File::",
                "File::create",
                "OpenOptions",
                "fs::",
                "fs::write",
                "read_to_string",
                "std::fs",
            ] {
                assert!(
                    !source.contains(forbidden),
                    "{name} touches the filesystem ({forbidden}); authentication \
                     belongs to ssh.exe, which owns the key"
                );
            }
        }

        // The command layer added in T016 must not have quietly started reading a
        // key, a config file, or the remote host's `known_hosts` either: the
        // profile's identity field is never named in code, only in the comment
        // that says whose job it is.
        for line in remote_fs.lines() {
            let text = line.trim();
            if text.contains("identity_file") {
                assert!(
                    text.starts_with("//"),
                    "remote_fs.rs reads the key path in code: {text}"
                );
            }
        }
        // `-o IdentityFile=` would smuggle a key path past the `-i` audit above,
        // and a proxy jump would route the whole read through a third host. The
        // hardened argv from `ssh_common_args` forbids both.
        assert!(
            !argv.iter().any(|a| a.contains("IdentityFile")),
            "the sftp argv must pass the key with -i only"
        );
        assert!(argv.iter().any(|a| a == "ProxyCommand=none"));
        assert!(!argv.iter().any(|a| a == "-J"));
    }

    /// A channel that cannot be opened must leave the cache empty, so the next
    /// call retries from scratch instead of reusing a half-built entry, and
    /// `close_all` on an empty cache is a no-op rather than a panic.
    #[test]
    fn a_channel_that_never_opened_is_not_cached() {
        let state = SftpState::default();
        let err = state
            .with_channel("ssh-prod", &BackendTransport::Bundled, |channel| {
                channel.stat("/srv/app")
            })
            .expect_err("a non-SSH profile cannot carry an SFTP channel");
        assert!(err.contains("not an SSH transport"), "{err}");
        assert!(
            state.lock().unwrap().is_none(),
            "a failed open left an entry behind"
        );
        state.close_all();
        state.close_all();
    }

    /// The module body without its test section, so the scan above does not
    /// match the forbidden literals it looks for.
    fn production_source(source: &str) -> String {
        match source.find("#[cfg(test)]") {
            Some(cut) => source[..cut].to_string(),
            None => source.to_string(),
        }
    }

    #[test]
    fn describe_failure_reports_ssh_stderr_without_leaking_it() {
        let plain = describe_failure("SFTP init failed", "");
        assert_eq!(plain, "SFTP init failed");

        let stderr = "deploy@example.com: Permission denied (publickey).\npassword: hunter2";
        let detail = describe_failure("SFTP init failed", stderr);
        assert!(detail.contains("auth_failed"), "{detail}");
        assert!(detail.contains("Permission denied"), "{detail}");
        assert!(!detail.contains("hunter2"), "prompt text leaked");

        let unrelated = describe_failure("SFTP init failed", "subsystem request failed");
        assert!(unrelated.starts_with("SFTP init failed — ssh: subsystem request failed"));
        assert!(!unrelated.contains('['), "{unrelated}");
    }

    /// B2, real string shape. The neighbouring test above uses
    /// `Permission denied (publickey).` plus a separate `password:` line, which is a
    /// shape OpenSSH never writes: the common authentication failure carries the
    /// mechanism list inline, `(publickey,password)`, and that whole line is one
    /// `sanitize_stderr` deletion away. With the layers inverted, the classifier never
    /// saw it and the user got a tagless message.
    #[test]
    fn describe_failure_classifies_the_real_auth_line_it_then_deletes() {
        const REAL: &str = "deploy@example.com: Permission denied (publickey,password).";
        let stderr = format!("{REAL}\nIdentity file /home/deploy/.ssh/id_ed25519 not accessible\n");
        let message = describe_failure("SFTP init failed", &stderr);

        // (a) the tag survives sanitising;
        assert!(message.contains("[auth_failed]"), "{message}");
        // (b) neither the deleted lines nor a key path is echoed.
        assert!(!message.contains("Permission denied"), "{message}");
        assert!(!message.contains("publickey"), "{message}");
        assert!(!message.contains("deploy@example.com"), "{message}");
        assert!(!message.contains("id_ed25519"), "{message}");
        assert!(!message.contains("/home/deploy"), "{message}");
    }

    /// Windows `ssh.exe` writes CRLF stderr (controller measured, 2026-12-13). This is
    /// not a B2 test, it is a pin on `sanitize_stderr`'s use of `str::lines()`: `lines()`
    /// strips a trailing `\r`, `split('\\n')` does not, and the result is user-visible
    /// text carrying a stray carriage return. Nothing else in the suite covered it.
    #[test]
    fn sanitize_stderr_leaves_no_carriage_return_behind() {
        let crlf_auth = "deploy@example.com: Permission denied (publickey,password).\r\n";
        assert!(
            !sanitize_stderr(crlf_auth).contains('\r'),
            "auth-only CRLF input"
        );
        assert!(
            describe_failure("SFTP init failed", crlf_auth).contains("[auth_failed]"),
            "a CRLF line must classify the same as an LF one"
        );

        // Kept lines are the ones that would carry the `\r` into the UI.
        let mixed = "subsystem request failed\r\npassword: hunter2\r\n";
        let kept = sanitize_stderr(mixed);
        assert!(kept.contains("subsystem request failed"), "{kept:?}");
        assert!(!kept.contains("hunter2"), "prompt text leaked");
        assert!(
            !kept.contains('\r'),
            "{kept:?} still carries a carriage return"
        );
    }

    #[test]
    fn handshake_accepts_only_a_v3_version_reply() {
        let version = |v: u32| {
            let mut body = vec![SSH_FXP_VERSION];
            body.extend_from_slice(&v.to_be_bytes());
            split_packet(&frame(&body)).unwrap()
        };
        assert_eq!(check_version(version(SFTP_VERSION)), Ok(()));

        let v2 = check_version(version(2)).unwrap_err();
        assert!(v2.contains("speaks version 2"), "{v2}");
        assert!(v2.contains("only speaks 3"), "{v2}");

        // A server that rejects the subsystem answers with STATUS, and its own
        // reason is what the user needs to see.
        let mut status = vec![SSH_FXP_STATUS];
        status.extend_from_slice(&status_body(0, FX_OP_UNSUPPORTED, "not here sftp"));
        let err = check_version(split_packet(&frame(&status)).unwrap()).unwrap_err();
        assert!(err.contains("expected SSH_FXP_VERSION"), "{err}");
        assert!(err.contains("op unsupported: not here sftp"), "{err}");

        let mut junk = vec![42u8];
        junk.extend_from_slice(&0u32.to_be_bytes());
        let err = check_version(split_packet(&frame(&junk)).unwrap()).unwrap_err();
        assert!(err.contains("packet type 42"), "{err}");
    }

    #[test]
    fn reply_must_carry_the_request_id_that_was_sent() {
        let handle = {
            let mut body = Vec::new();
            body.extend_from_slice(&3u32.to_be_bytes());
            body.extend_from_slice(&3u32.to_be_bytes());
            body.extend_from_slice(b"abc");
            RawPacket {
                kind: SSH_FXP_HANDLE,
                body,
            }
        };
        assert_eq!(
            into_reply(handle.clone(), 3),
            Ok(Reply::Handle(b"abc".to_vec()))
        );
        let err = into_reply(handle, 4).unwrap_err();
        assert!(
            err.contains("request 4 was answered with request id 3"),
            "{err}"
        );
        assert!(err.contains("out of sync"), "{err}");

        let data = RawPacket {
            kind: SSH_FXP_DATA,
            body: body(1, &{
                let mut wire = Vec::new();
                wire.extend_from_slice(&2u32.to_be_bytes());
                wire.extend_from_slice(b"hi");
                wire
            }),
        };
        assert_eq!(into_reply(data, 1), Ok(Reply::Data(b"hi".to_vec())));

        let status = RawPacket {
            kind: SSH_FXP_STATUS,
            body: status_body(1, FX_PERMISSION_DENIED, "nope"),
        };
        assert_eq!(
            into_reply(status, 1),
            Ok(Reply::Status(SftpStatus {
                code: SftpCode::PermissionDenied,
                message: "nope".to_string()
            }))
        );

        let unknown = RawPacket {
            kind: 9,
            body: body(1, &[]),
        };
        assert!(into_reply(unknown, 1)
            .unwrap_err()
            .contains("unexpected SFTP packet type 9"));
    }

    /// A channel wrapped around a long-lived stand-in for `ssh.exe`. Only used to
    /// exercise the lifecycle, the guards that run before any bytes are written,
    /// and the read deadline; protocol exchanges are covered through the pure
    /// codecs and the seams below, which need no process at all.
    ///
    /// `cmd.exe` running a silent `ping` keeps all three pipes open and answers
    /// nothing, which is exactly a server that went quiet.
    fn fake_channel() -> SftpChannel {
        quiet_channel("ping -n 30 127.0.0.1 >nul 2>&1")
    }

    fn quiet_channel(script: &str) -> SftpChannel {
        let mut command = crate::platform::quiet_command("cmd.exe");
        command
            .args(["/C", script])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command.spawn().expect("fake ssh.exe");
        SftpChannel {
            stdin: child.stdin.take(),
            stdout: child.stdout.take(),
            stderr: child.stderr.take(),
            child,
            root: "/srv/app".to_string(),
            next_id: 0,
            closed: false,
            poison: None,
            stderr_tail: String::new(),
            op_deadline: None,
        }
    }

    /// A child that pushes junk onto the reply stream and then hangs around, so
    /// the framing check has something to reject while the pipe stays open.
    /// `echo` writes CRLF-terminated ASCII: the four-byte length prefix decodes
    /// to ~1.4 GB, which is far outside the packet cap.
    fn junk_channel() -> SftpChannel {
        quiet_channel("echo X& echo Y& ping -n 30 127.0.0.1 >nul")
    }

    /// Every entry point must refuse an escaping path with the confinement
    /// message, and must refuse it *before* the request is built.
    fn refused_path<T: std::fmt::Debug>(label: &str, path: &str, outcome: Result<T, String>) {
        match outcome {
            Ok(value) => panic!("`{path}` was {label}ed ({value:?}); the guard must refuse it"),
            Err(err) => assert!(
                err.contains("outside the remote workspace")
                    || err.contains("escapes the remote workspace"),
                "`{path}` {label}: {err}"
            ),
        }
    }

    #[test]
    fn paths_are_confined_before_any_request_leaves_the_process() {
        let mut channel = fake_channel();
        for escape in [
            "../etc/passwd",
            "/etc/passwd",
            "src/../../shadow",
            "/srv/app/..",
            "/srv/application/notes",
        ] {
            refused_path("open", escape, channel.open(escape));
            refused_path("stat", escape, channel.stat(escape));
            refused_path("read", escape, channel.read_text(escape));
            refused_path("list", escape, channel.read_dir(escape, MAX_DIR_ENTRIES));
            refused_path("resolve", escape, channel.realpath(escape));
        }
        // No request id was consumed, so nothing reached the child, and a refused
        // path is not a channel failure: the next legitimate request still works.
        assert_eq!(channel.next_id, 0);
        assert!(!channel.is_poisoned());
        channel.shutdown();
    }

    // -- The symlink branch (AC-007 / convergence C7) -----------------------

    /// Name of the buffered reply inside the stand-in server's working directory.
    /// Kept quote-free and space-free so `cmd.exe` can address it by bare name.
    const PAYLOAD_NAME: &str = "realpath-reply.bin";

    /// The `SSH_FXP_NAME` a stand-in server answers a confinement REALPATH with
    /// when the queried path resolves outside the granted root. `id` has to be the
    /// request's own, or `into_reply` reports a desync instead of a refusal.
    fn realpath_escape_reply(id: u32, target: &str) -> Vec<u8> {
        let mut packet = vec![SSH_FXP_NAME];
        packet.extend_from_slice(&body(id, &name_list(&[(target, "")])));
        frame(&packet)
    }

    /// A channel whose child has exactly one reply buffered — the REALPATH that
    /// confinement always pays for — and then goes quiet, like a server that
    /// answered once. The packet travels through a temp file because the framing
    /// needs NUL bytes, which `cmd.exe`'s `echo` cannot produce; `bootstrap.rs`
    /// uses the same `type <payload>` stand-in shape for an `ssh.exe` that prints
    /// and exits.
    ///
    /// The payload is addressed by bare name with the child started inside its
    /// directory, deliberately: `cmd.exe` does not understand the backslash-escaped
    /// quotes a Rust `Command` emits for an embedded `"`, so a quoted path answers
    /// nothing at all and the guard would look like a timeout instead of a refusal.
    /// The directory comes back with the channel so the caller can remove it once
    /// the child is reaped — deleting it before `type` opens it would race.
    fn one_reply_channel(reply: &[u8]) -> (SftpChannel, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "zoder-remote-fs-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock after 1970")
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).expect("stand-in server directory");
        std::fs::write(dir.join(PAYLOAD_NAME), reply).expect("stand-in reply must write");

        let mut command = crate::platform::quiet_command("cmd.exe");
        command
            .current_dir(&dir)
            .args([
                "/C",
                &format!("type {PAYLOAD_NAME} & ping -n 30 127.0.0.1 >nul 2>&1"),
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command.spawn().expect("fake ssh.exe");
        let channel = SftpChannel {
            stdin: child.stdin.take(),
            stdout: child.stdout.take(),
            stderr: child.stderr.take(),
            child,
            root: "/srv/app".to_string(),
            next_id: 0,
            closed: false,
            poison: None,
            stderr_tail: String::new(),
            op_deadline: None,
        };
        (channel, dir)
    }

    /// Runs one command entry point against a server that answers its REALPATH
    /// with an escaping path, and proves both halves of the guard: the refusal
    /// names the *answer* as the escape, and it is the last request the channel
    /// ever makes. Asserting only the message would prove formatting; the request
    /// count is what proves confinement.
    fn escape_refused_by_one_request(
        label: &str,
        call: impl FnOnce(&mut SftpChannel) -> Result<(), String>,
    ) {
        let (mut channel, dir) = one_reply_channel(&realpath_escape_reply(0, "/etc/passwd"));
        // The premise: the input is lexically *inside* the root, so the lexical
        // pass cannot be what saves us here — only the server's answer can.
        assert!(
            resolve_within(channel.root(), "link/passwd").is_ok(),
            "{label}: the fixture has to be lexically valid"
        );

        let err = call(&mut channel).expect_err("an escaping symlink has to be refused");
        assert!(
            err.contains("resolves outside the remote workspace"),
            "{label} refused from the wrong branch: {err}"
        );
        // Exactly one request id was spent: the REALPATH confinement pays for.
        // Two means OPEN / OPENDIR / STAT went out for the escaped path, which is
        // the failure this guard exists to prevent.
        assert_eq!(
            channel.next_id, 1,
            "{label} built a request after the escape was refused"
        );
        // A refusal is not a channel failure, so the session stays usable.
        assert!(
            !channel.is_poisoned(),
            "{label} poisoned the channel over a refusal"
        );
        channel.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_symlink_escape_costs_no_open_or_stat_request() {
        escape_refused_by_one_request("stat", |channel| channel.stat("link/passwd").map(|_| ()));
        escape_refused_by_one_request("list", |channel| {
            channel.read_dir("link", MAX_DIR_ENTRIES).map(|_| ())
        });
        escape_refused_by_one_request("read", |channel| {
            channel.read_text("link/passwd").map(|_| ())
        });
    }

    /// The seam-level twin of the guard above. It pins *which* of the two
    /// `resolves outside` literals fires — the one after the `REALPATH` answer
    /// inside [`confine_via_server`], not the one in the `remote_fs_realpath`
    /// command — by calling the function directly, and it keeps a positive control
    /// so a break that refuses everything cannot pass either.
    #[test]
    fn confine_via_server_refuses_the_answer_and_not_the_input() {
        for (input, answer) in [
            // A root entry that is a symlink out of the workspace.
            ("logs/today.log", "/var/log/app/today.log"),
            // The string-prefix trap: `/srv/app` is a prefix of `/srv/application`
            // but not its parent directory.
            ("docs", "/srv/application/notes"),
            // A link that lands on the filesystem root.
            ("link", "/"),
        ] {
            assert!(
                resolve_within("/srv/app", input).is_ok(),
                "`{input}` has to stay lexically valid, or the wrong guard gets the credit"
            );
            let mut asked: Vec<String> = Vec::new();
            let err = confine_via_server("/srv/app", input, &mut |target| {
                asked.push(target.to_string());
                Ok(answer.to_string())
            })
            .expect_err("resolved outside the granted root");
            assert!(
                err.contains("resolves outside the remote workspace"),
                "`{input}`: {err}"
            );
            // The message carries both names: the escapee the user has to go and
            // look at, and the root that was granted.
            assert!(err.contains(answer) && err.contains("/srv/app"), "{err}");
            // Confinement asked the server exactly once, and asked about the
            // lexical path — the refusal follows the answer, it does not replace it.
            assert_eq!(asked.len(), 1, "`{input}`: {asked:?}");
        }

        // Positive control: an answer that stays inside the root is handed back
        // untouched, so this is a confinement check and not a blanket refusal.
        assert_eq!(
            confine_via_server("/srv/app", "logs/today.log", &mut |_| {
                Ok("/srv/app/logs/today.log".to_string())
            }),
            Ok("/srv/app/logs/today.log".to_string())
        );
    }

    /// A CLOSE for a handle that was never opened must not be fabricated: the
    /// request would desync the stream for the next caller.
    #[test]
    fn a_handle_that_was_never_opened_is_never_closed() {
        let mut channel = fake_channel();
        {
            let io = ChannelIO::new(&mut channel);
            assert!(io.close().is_ok());
            assert!(io
                .read_at(0, 1024)
                .expect_err("a read needs a handle")
                .contains("never opened"));
        }
        assert_eq!(
            channel.next_id, 0,
            "an unopened handle must not cost a request"
        );
        channel.shutdown();
    }

    // -- Paging and text limits ---------------------------------------------

    /// Supplies READDIR pages of the given lengths, then end of directory, while
    /// counting the pages that were actually pulled.
    struct PageScript {
        sizes: Vec<usize>,
        pulls: usize,
        served: usize,
    }

    impl PageScript {
        fn new(sizes: &[usize]) -> Self {
            PageScript {
                sizes: sizes.to_vec(),
                pulls: 0,
                served: 0,
            }
        }

        fn next(&mut self) -> DirPage {
            self.pulls += 1;
            let Some(&len) = self.sizes.get(self.pulls - 1) else {
                return Ok(None);
            };
            let page = (0..len)
                .map(|_| {
                    self.served += 1;
                    RemoteEntry {
                        name: format!("e{}", self.served),
                        longname: String::new(),
                        attrs: Attrs::default(),
                    }
                })
                .collect();
            Ok(Some(page))
        }
    }

    #[test]
    fn list_caps_at_500_entries_and_reports_truncation() {
        assert_eq!(MAX_LIST_ENTRIES, 500, "the brief's directory cap");

        // A directory that keeps going past the cap: exactly `MAX_LIST_ENTRIES`
        // come back, in order, and the caller is told entries were left behind.
        let mut script = PageScript::new(&[250, 250, 250]);
        let (entries, truncated) =
            collect_dir(&mut || script.next(), MAX_LIST_ENTRIES).expect("paging a live directory");
        assert_eq!(entries.len(), MAX_LIST_ENTRIES);
        assert_eq!(entries[0].name, "e1");
        assert_eq!(entries[MAX_LIST_ENTRIES - 1].name, "e500");
        assert!(truncated, "501+ entries existed");
        // One page past the cap is all it takes to learn there was more.
        assert_eq!(script.pulls, 3);

        // A directory that ends exactly on the cap must not claim truncation,
        // or the UI would offer a "load more" that returns nothing.
        let mut exact = PageScript::new(&[250, 250]);
        let (entries, truncated) = collect_dir(&mut || exact.next(), MAX_LIST_ENTRIES).unwrap();
        assert_eq!(entries.len(), MAX_LIST_ENTRIES);
        assert!(!truncated, "the directory simply ended there");
        assert_eq!(exact.pulls, 3, "the extra page proves the end");

        // A short directory never asks for the page that is not there twice.
        let mut small = PageScript::new(&[7]);
        let (entries, truncated) = collect_dir(&mut || small.next(), MAX_LIST_ENTRIES).unwrap();
        assert_eq!(entries.len(), 7);
        assert!(!truncated);
        assert_eq!(small.pulls, 2);

        // A page-level error stops the walk rather than looping forever, and the
        // entries already collected are not handed back as if they were complete.
        let mut failing = PageScript::new(&[250]);
        let mut pulls = 0usize;
        let mut next = || -> DirPage {
            pulls += 1;
            if pulls == 1 {
                failing.next()
            } else {
                Err("SSH_FXP_STATUS: connection lost".to_string())
            }
        };
        assert!(collect_dir(&mut next, MAX_LIST_ENTRIES).is_err());
        assert_eq!(pulls, 2, "the error is returned, not retried");
    }

    /// How the scripted transport behind [`fetch_text`] behaves.
    #[derive(Default)]
    struct FetchFaults {
        fail_open: bool,
        /// the 1-based READ that fails; stands in for a timed-out read
        fail_read: Option<usize>,
        /// bytes one READ returns, however many were asked for
        chunk: usize,
    }

    /// One scripted `fetch_text` run, with the request sequence recorded.
    struct ScriptedFetch {
        outcome: Result<String, String>,
        opens: usize,
        closes: usize,
        reads: Vec<(u64, u32)>,
    }

    /// Drives [`fetch_text`] against an in-memory file so the byte caps, the
    /// open-before-read rule and the close-on-every-exit rule are observable
    /// rather than implied by a live server.
    fn drive_fetch(size: Option<u64>, data: &[u8], faults: FetchFaults) -> ScriptedFetch {
        let chunk = if faults.chunk == 0 {
            MAX_READ_LEN as usize
        } else {
            faults.chunk
        };
        let mut opens = 0usize;
        let mut closes = 0usize;
        let mut reads: Vec<(u64, u32)> = Vec::new();
        let mut cursor = 0usize;
        let mut read_no = 0usize;
        let attrs = Attrs {
            size,
            ..Default::default()
        };
        let outcome = fetch_text(
            &attrs,
            &mut || {
                opens += 1;
                if faults.fail_open {
                    Err("permission denied".to_string())
                } else {
                    Ok(())
                }
            },
            &mut |offset, len| {
                reads.push((offset, len));
                read_no += 1;
                if faults.fail_read == Some(read_no) {
                    return Err("SFTP request timed out after 5 seconds".to_string());
                }
                let start = cursor.min(data.len());
                let end = (start + chunk.min(len as usize)).min(data.len());
                let slice = data[start..end].to_vec();
                cursor = end;
                Ok(slice)
            },
            &mut || {
                closes += 1;
                Ok(())
            },
        );
        ScriptedFetch {
            outcome,
            opens,
            closes,
            reads,
        }
    }

    #[test]
    fn read_text_returns_the_whole_file_when_it_fits() {
        assert_eq!(MAX_TEXT_BYTES, 200 * 1024, "the local command's text cap");
        let small = b"hello remote".to_vec();
        let run = drive_fetch(Some(small.len() as u64), &small, FetchFaults::default());
        assert_eq!(run.outcome.unwrap(), "hello remote");
        assert_eq!((run.opens, run.closes), (1, 1));
        assert_eq!(run.reads.len(), 1, "a 12 byte file costs one READ");
        assert_eq!(run.reads[0], (0, 12));

        // A chunked server that dribbles bytes out still delivers the whole file.
        let run = drive_fetch(
            Some(small.len() as u64),
            &small,
            FetchFaults {
                chunk: 5,
                ..Default::default()
            },
        );
        assert_eq!(run.outcome.unwrap(), "hello remote");
        assert_eq!(run.closes, 1);
    }

    #[test]
    fn plan_text_read_refuses_files_over_200_kib() {
        // Same rule as `workspace.rs:300-312`: over the cap is an error, never a
        // partial body the preview would have to explain.
        let oversized = MAX_TEXT_BYTES + 1;
        let err = plan_text_read(Some(oversized)).expect_err("200 KiB + 1 byte is refused");
        assert!(err.contains("200 KB"), "{err}");

        // The refusal costs a STAT and nothing else: no OPEN, no READ, and no
        // CLOSE for a handle that was never issued.
        let data = vec![b'a'; 4096];
        let run = drive_fetch(Some(oversized), &data, FetchFaults::default());
        assert!(run.outcome.is_err());
        assert_eq!((run.opens, run.closes), (0, 0));
        assert!(run.reads.is_empty());

        // The boundary itself is readable — 200 KiB exactly is the last file that
        // fits, so an off-by-one here silently shrinks the usable cap.
        assert_eq!(plan_text_read(Some(MAX_TEXT_BYTES)), Ok(MAX_TEXT_BYTES));
        assert_eq!(plan_text_read(Some(0)), Ok(0));
        assert_eq!(plan_text_read(None), Ok(MAX_TEXT_BYTES));
    }

    #[test]
    fn read_text_refuses_a_binary_file_like_the_local_command() {
        // Strict, not lossy: the preview shows one "this is not text" message for
        // both filesystems (FR-007), so a damaged prefix must not pass for content.
        let raw: Vec<u8> = vec![0xEF, 0xBB, 0xBF, b'h', b'i', 0xFF, 0x41, 0xC3, 0x28];
        let run = drive_fetch(Some(raw.len() as u64), &raw, FetchFaults::default());
        let err = run
            .outcome
            .expect_err("an invalid sequence is refused, not replaced");
        assert!(err.contains("不是 UTF-8"), "{err}");
        assert_eq!(
            run.closes, 1,
            "the refusal still releases the handle it opened"
        );

        // Valid UTF-8 with a BOM and a real multi-byte character is text.
        let utf8: Vec<u8> = "hi 世界".as_bytes().to_vec();
        let run = drive_fetch(Some(utf8.len() as u64), &utf8, FetchFaults::default());
        assert_eq!(run.outcome.unwrap(), "hi 世界");

        // NULs are data, not a terminator: a truncated C string stays intact.
        let with_nul: Vec<u8> = vec![b'a', 0x00, b'b'];
        let run = drive_fetch(
            Some(with_nul.len() as u64),
            &with_nul,
            FetchFaults::default(),
        );
        assert_eq!(run.outcome.unwrap(), "a\0b");
    }

    #[test]
    fn a_missing_size_still_buys_a_bounded_read() {
        // The server lied about (or omitted) the size, so the budget is the only
        // ceiling. These assertions pin the request sequence: no overlap, no gap,
        // no single READ over the protocol cap, and no byte asked past the budget.
        let data = vec![b'a'; 300 * 1024];
        let run = drive_fetch(None, &data, FetchFaults::default());
        assert_eq!(run.outcome.unwrap().len() as u64, MAX_TEXT_BYTES);
        assert_eq!((run.opens, run.closes), (1, 1));
        assert_eq!(run.reads.len(), 7);
        assert!(run
            .reads
            .iter()
            .all(|&(_, len)| len > 0 && len <= MAX_READ_LEN));
        let asked: u64 = u64::from(run.reads.iter().map(|(_, len)| *len).sum::<u32>());
        assert_eq!(asked, MAX_TEXT_BYTES);
        assert_eq!(run.reads[0].0, 0);
        assert!(
            run.reads
                .windows(2)
                .all(|pair| pair[0].0 + u64::from(pair[0].1) == pair[1].0),
            "reads advance without overlap or gap: {:?}",
            run.reads
        );
    }

    #[test]
    fn a_complete_file_ending_in_a_multibyte_character_survives() {
        // A whole, valid file must not lose its last character. Stripping trailing
        // continuation bytes would cut "世" down to nothing here, and would reject a
        // file ending in a 4-byte emoji outright — both are silent data loss.
        for tail in ["世", "\u{1F600}", "é"] {
            let raw = format!("done{tail}").into_bytes();
            let run = drive_fetch(Some(raw.len() as u64), &raw, FetchFaults::default());
            assert_eq!(
                run.outcome.unwrap(),
                format!("done{tail}"),
                "a valid file ending in {tail:?} must come back intact"
            );
        }
    }

    #[test]
    fn a_budget_cut_inside_a_character_is_dropped_not_replaced() {
        // The budget stopped the read two bytes into a three-byte character. That
        // tail is incomplete rather than invalid, so the complete prefix stands and
        // the UI gets no stray replacement glyph.
        let mut data = "hello".as_bytes().to_vec();
        data.extend_from_slice(&[0xE4, 0xB8]);
        let run = drive_fetch(None, &data, FetchFaults::default());
        assert_eq!(run.outcome.unwrap(), "hello");

        // The same rule at the real budget boundary, where the cut byte is the
        // second byte of a character that started inside it.
        let mut data = vec![b'a'; MAX_TEXT_BYTES as usize - 2];
        data.extend_from_slice(&[0xE7, 0x95]);
        assert_eq!(data.len(), MAX_TEXT_BYTES as usize);
        let run = drive_fetch(None, &data, FetchFaults::default());
        let text = run.outcome.unwrap();
        assert_eq!(text.chars().count(), MAX_TEXT_BYTES as usize - 2);
        assert!(
            !text.ends_with('\u{FFFD}'),
            "a mid-character cut must be dropped, not replaced"
        );
    }

    #[test]
    fn every_exit_path_closes_the_handle() {
        let data = vec![b'a'; 4096];

        // The ordinary path.
        let run = drive_fetch(Some(data.len() as u64), &data, FetchFaults::default());
        assert!(run.outcome.is_ok());
        assert_eq!((run.opens, run.closes), (1, 1));

        // A READ that times out: the caller sees the error, the server gets its
        // CLOSE, and the handle is not left held until the channel dies.
        let run = drive_fetch(
            Some(data.len() as u64),
            &data,
            FetchFaults {
                fail_read: Some(1),
                ..Default::default()
            },
        );
        assert!(run
            .outcome
            .expect_err("a failed read is the caller's problem")
            .contains("timed out"));
        assert_eq!((run.opens, run.closes), (1, 1));

        // A failure on the second chunk still closes.
        let run = drive_fetch(
            Some(data.len() as u64),
            &data,
            FetchFaults {
                chunk: 1024,
                fail_read: Some(3),
                ..Default::default()
            },
        );
        assert!(run.outcome.is_err());
        assert_eq!((run.opens, run.closes), (1, 1));

        // A failed OPEN closes once, and `ChannelIO::close` turns that into no
        // request at all because no handle was ever issued.
        let run = drive_fetch(
            Some(data.len() as u64),
            &data,
            FetchFaults {
                fail_open: true,
                ..Default::default()
            },
        );
        assert!(run
            .outcome
            .expect_err("a refused open is the caller's problem")
            .contains("permission denied"));
        assert_eq!((run.opens, run.closes), (1, 1));
        assert!(run.reads.is_empty(), "nothing is read after a refusal");

        // An empty file is served without a request at all: the budget is zero,
        // so there is nothing to open and nothing to close.
        let run = drive_fetch(Some(0), &[], FetchFaults::default());
        assert_eq!(run.outcome.unwrap(), String::new());
        assert_eq!((run.opens, run.closes), (0, 0));

        // A channel whose CLOSE the server never answers still drops the handle:
        // `read_dir` ignores the close outcome on purpose, and a poisoned channel
        // answers it immediately instead of stalling a second time.
        let mut channel = fake_channel();
        channel.fail("test: the stream desynced");
        assert!(channel.is_poisoned());
        let started = Instant::now();
        assert!(channel
            .close(b"whatever")
            .expect_err("a dead channel cannot close a handle")
            .contains("unusable after a failure"));
        assert!(
            started.elapsed() < REQUEST_TIMEOUT,
            "poison answers at once"
        );
        channel.shutdown();
    }

    // -- Timeout and poisoning ----------------------------------------------

    #[test]
    fn request_timeout_returns_instead_of_hanging() {
        let mut channel = fake_channel();
        // The child holds the pipes open and never answers, like an sftp server
        // wedged on a dead mount. `read_packet` must give up on its own.
        let started = Instant::now();
        let err = channel
            .read(b"some-handle", 0, MAX_READ_LEN)
            .expect_err("a silent server cannot be waited on forever");
        let waited = started.elapsed();
        assert!(err.contains("timed out"), "{err}");
        assert!(
            waited >= Duration::from_secs(4),
            "gave up after {waited:?}, long before the 5 second deadline"
        );
        assert!(
            waited < REQUEST_TIMEOUT + Duration::from_secs(10),
            "waited {waited:?}, so the deadline is not being honoured"
        );
        // The failure retires the channel and reaps the child, so the next caller
        // does not inherit a stream whose reply may still be on the way.
        assert!(channel.is_poisoned());
        assert!(channel.stdin.is_none());
        assert!(channel.stdout.is_none());
        assert!(channel.stderr.is_none());
        // Reaping happened: `terminate` waited for the child, so the process is
        // gone rather than lingering for someone else to notice.
        assert!(
            matches!(channel.child.try_wait(), Ok(Some(_))),
            "ssh.exe stand-in outlived the channel"
        );

        let started = Instant::now();
        let err = channel
            .stat("/srv/app/x.txt")
            .expect_err("a poisoned channel refuses without waiting");
        assert!(err.contains("unusable after a failure"), "{err}");
        assert!(err.contains("timed out"), "the reason is carried along");
        assert!(
            started.elapsed() < Duration::from_millis(500),
            "the poison path waited again"
        );
        channel.shutdown();
    }

    #[test]
    fn one_operation_shares_a_deadline_across_all_its_packets() {
        // `TECH.md:128` bounds an *operation* to 5 seconds, and an operation is
        // however many packets the server deigns to answer with. Per-packet
        // deadlines alone would let a server that dribbles one reply every four
        // seconds run a single listing for minutes.
        let mut channel = fake_channel();
        channel.op_deadline = Some(Instant::now());
        let started = Instant::now();
        let err = channel
            .stat("/srv/app/x.txt")
            .expect_err("an expired operation cannot keep asking");
        assert!(err.contains("timed out"), "{err}");
        assert!(
            started.elapsed() < Duration::from_millis(500),
            "the shared deadline was ignored and a full packet timeout was spent"
        );
        channel.shutdown();
    }

    #[test]
    fn a_framing_error_poisons_the_channel() {
        let mut channel = junk_channel();
        let err = channel
            .read(b"handle", 0, 1024)
            .expect_err("ASCII on the reply stream is not a packet");
        assert!(err.contains("outside the 1.."), "{err}");
        assert!(channel.is_poisoned(), "a desync cannot be un-seen");
        let reason = err;

        // Every later request fails fast with the original reason, rather than
        // misreading the leftover bytes as the next server's answer.
        let started = Instant::now();
        for attempt in 0..3 {
            let err = channel
                .realpath("/srv/app")
                .expect_err("a poisoned channel must not answer");
            assert!(
                err.contains("unusable after a failure"),
                "attempt {attempt}: {err}"
            );
            assert!(
                err.contains(&reason),
                "attempt {attempt} lost the original reason: {err}"
            );
        }
        assert!(started.elapsed() < Duration::from_millis(500));

        // The child is gone, so nothing lingers to be reaped later, and the
        // listing entry points inherit the same refusal.
        assert!(channel.stdin.is_none() && channel.stderr.is_none());
        assert!(channel
            .read_dir("/srv/app", MAX_LIST_ENTRIES)
            .expect_err("a dead channel cannot list")
            .contains("unusable after a failure"));
        channel.shutdown();
    }

    #[test]
    fn a_dead_child_reports_the_closed_pipe_instead_of_a_timeout() {
        // `exit` closes the reply pipe: the caller needs to know the session went
        // away, not that the server was slow. The leading `ping` keeps the child
        // alive long enough for the request itself to be written, so the failure
        // comes from the read and is attributable.
        let mut channel = quiet_channel("ping -n 3 127.0.0.1 >nul& exit");
        let started = Instant::now();
        let err = channel
            .read(b"handle", 0, 1024)
            .expect_err("a closed pipe answers nothing");
        assert!(
            err.contains("closed"),
            "{err} should say the pipe went away"
        );
        assert!(
            started.elapsed() < REQUEST_TIMEOUT,
            "no need to wait it out"
        );
        assert!(channel.is_poisoned());
        channel.shutdown();
    }

    // -- Command guards ------------------------------------------------------

    #[test]
    fn commands_require_the_connected_profile() {
        use crate::bootstrap::RemoteConnectionState;
        use crate::workspace_scope::test_backend_state;

        let backend = test_backend_state();
        // A local workspace (the default) has no remote files to read, and the
        // scope check runs before any profile lookup or spawn.
        assert_eq!(
            require_remote_authority("ssh-prod", &backend).unwrap_err(),
            "此操作只在远程工作区模式下可用"
        );

        // Dialing and failed sessions are not Connected, so neither can be browsed.
        for state in [
            RemoteConnectionState::Connecting,
            RemoteConnectionState::Error,
        ] {
            *backend.remote_state.write().unwrap() = state;
            assert!(require_remote_authority("ssh-prod", &backend).is_err());
        }

        // Connected, but to a different profile: the authority check is the only
        // thing standing between a stale profile id and a fresh ssh.exe.
        *backend.remote_state.write().unwrap() = RemoteConnectionState::Connected;
        let err = require_remote_authority("ssh-prod", &backend)
            .expect_err("nothing is connected to ssh-prod");
        assert_eq!(err, "远程文件访问只能使用当前已连接的后端配置");

        *backend.remote_profile_id.write().unwrap() = Some("ssh-prod".to_string());
        assert!(require_remote_authority("ssh-prod", &backend).is_ok());
        // The id has to match exactly; an empty one never does, and neither does
        // one that was merely saved but never connected.
        assert!(require_remote_authority("", &backend).is_err());
        assert!(require_remote_authority("ssh-staging", &backend).is_err());

        // Both halves run before `trusted_ssh_transport`, which is where the
        // profile is loaded and its fingerprint re-checked; that order is what
        // keeps a refusal from ever spawning `ssh.exe`.
        let err = crate::workspace_scope::require_connected_profile(&backend, "")
            .expect_err("an empty profile id is not the connected one");
        assert_eq!(err, "远程文件访问只能使用当前已连接的后端配置");
    }

    #[test]
    fn shutdown_kills_the_child_and_refuses_further_requests() {
        // A child that outlives its usefulness stands in for a hung ssh.exe:
        // shutdown must reclaim it rather than leak it, and it must not hang.
        let mut channel = fake_channel();

        let started = std::time::Instant::now();
        // The first shutdown does the work; the second one is a no-op, which is
        // what makes Drop safe after an explicit shutdown.
        channel.shutdown();
        channel.shutdown();
        assert!(
            started.elapsed() < std::time::Duration::from_secs(20),
            "shutdown waited on a live child"
        );
        assert!(channel.closed);
        assert!(channel.stdin.is_none());
        assert!(channel.stdout.is_none());
        assert!(channel.stderr.is_none());

        let err = channel
            .read(b"handle", 0, 1024)
            .expect_err("requests fail after shutdown");
        assert!(err.contains("channel is closed"), "{err}");
        assert_eq!(channel.root(), "/srv/app");
    }
}
