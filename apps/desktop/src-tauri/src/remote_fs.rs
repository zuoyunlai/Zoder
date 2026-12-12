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
#![allow(dead_code)] // T016 adds the command layer that consumes this surface.

use crate::backend::BackendTransport;
use crate::remote_ssh::{
    apply_env_whitelist, classify_ssh_error, read_stderr, sanitize_stderr, ssh_common_args,
    SshError,
};
use std::io::{BufReader, Read, Write};
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio};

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
/// Largest directory listing returned by [`SftpChannel::read_dir`].
const MAX_DIR_ENTRIES: usize = 10_000;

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

    pub fn u8(&mut self) -> Result<u8, String> {
        Ok(self.take(1)?[0])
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
    reader.bytes()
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
/// remote side.
pub fn resolve_within(root: &str, path: &str) -> Result<String, String> {
    if path.contains('\0') {
        return Err("remote path contains a NUL byte".to_string());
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
#[derive(Debug)]
pub struct SftpChannel {
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: Option<BufReader<ChildStdout>>,
    stderr: Option<ChildStderr>,
    root: String,
    next_id: u32,
    closed: bool,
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

    let mut argv = vec!["ssh".to_string(), "-T".to_string()];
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
            stdout: Some(BufReader::new(stdout)),
            stderr,
            root: remote_workspace.clone(),
            next_id: 0,
            closed: false,
        };

        if let Err(e) = channel.handshake() {
            return Err(describe_failure(&e, &channel.terminate()));
        }
        Ok(channel)
    }

    fn handshake(&mut self) -> Result<(), String> {
        self.write(&encode_init(SFTP_VERSION))?;
        check_version(self.read_packet()?)
    }

    /// The workspace root every request path is confined to.
    pub fn root(&self) -> &str {
        &self.root
    }

    /// Opens `path` read-only and returns the server's handle.
    pub fn open(&mut self, path: &str) -> Result<Vec<u8>, String> {
        let target = resolve_within(&self.root, path)?;
        let id = self.next_id();
        match self.request(&encode_open(id, &target), id)? {
            Reply::Handle(handle) => Ok(handle),
            Reply::Status(status) => Err(status.to_string()),
            other => Err(format!("OPEN: unexpected reply {other:?}")),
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
            other => Err(format!("READ: unexpected reply {other:?}")),
        }
    }

    /// Releases a handle from `open` or `read_dir`.
    pub fn close(&mut self, handle: &[u8]) -> Result<(), String> {
        let id = self.next_id();
        match self.request(&encode_close(id, handle), id)? {
            Reply::Status(status) if status.is_ok() => Ok(()),
            Reply::Status(status) => Err(status.to_string()),
            other => Err(format!("CLOSE: unexpected reply {other:?}")),
        }
    }

    /// Lists a directory. Every page of the listing is collected, then the
    /// directory handle is closed even when a page fails.
    pub fn read_dir(&mut self, path: &str) -> Result<Vec<RemoteEntry>, String> {
        let target = resolve_within(&self.root, path)?;
        let id = self.next_id();
        let handle = match self.request(&encode_opendir(id, &target), id)? {
            Reply::Handle(handle) => handle,
            Reply::Status(status) => return Err(status.to_string()),
            other => return Err(format!("OPENDIR: unexpected reply {other:?}")),
        };

        let mut entries = Vec::new();
        let result = loop {
            if entries.len() >= MAX_DIR_ENTRIES {
                break Err(format!(
                    "directory `{target}` has more than {MAX_DIR_ENTRIES} entries"
                ));
            }
            let id = self.next_id();
            match self.request(&encode_readdir(id, &handle), id) {
                Ok(Reply::Names(page)) => {
                    if page.is_empty() {
                        break Ok(entries);
                    }
                    entries.extend(page);
                }
                Ok(Reply::Status(status)) if status.code == SftpCode::Eof => break Ok(entries),
                Ok(Reply::Status(status)) => break Err(status.to_string()),
                Ok(other) => break Err(format!("READDIR: unexpected reply {other:?}")),
                Err(e) => break Err(e),
            }
        };

        // Release the handle. A close failure must not mask the reason the
        // listing itself stopped, and shutdown reclaims it either way.
        let _ = self.close(&handle);
        result
    }

    /// Stats `path`; a final symlink is followed, which is what browsing wants.
    pub fn stat(&mut self, path: &str) -> Result<Attrs, String> {
        let target = resolve_within(&self.root, path)?;
        let id = self.next_id();
        match self.request(&encode_stat(id, &target), id)? {
            Reply::Attrs(attrs) => Ok(attrs),
            Reply::Status(status) => Err(status.to_string()),
            other => Err(format!("STAT: unexpected reply {other:?}")),
        }
    }

    /// Canonicalizes `path` on the server, keeping the result inside the root.
    pub fn realpath(&mut self, path: &str) -> Result<String, String> {
        let target = resolve_within(&self.root, path)?;
        let id = self.next_id();
        let resolved = match self.request(&encode_realpath(id, &target), id)? {
            Reply::Names(entries) => entries
                .into_iter()
                .next()
                .map(|entry| entry.name)
                .ok_or_else(|| "REALPATH: server returned no name".to_string())?,
            Reply::Status(status) => return Err(status.to_string()),
            other => return Err(format!("REALPATH: unexpected reply {other:?}")),
        };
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

    /// Ends the session: kills `ssh.exe` and waits for it, so no child
    /// survives the channel. Idempotent.
    pub fn shutdown(&mut self) {
        self.terminate();
    }

    /// Kills the child, drains stderr once the pipe reaches EOF, then waits.
    /// Returns the raw stderr text so the caller can decorate an error with it.
    fn terminate(&mut self) -> String {
        if self.closed {
            return String::new();
        }
        self.closed = true;
        // Closing the request stream first lets a well-behaved subsystem exit on
        // its own; kill covers the ones that do not.
        self.stdin = None;
        let _ = self.child.kill();
        let detail = self.drain_stderr();
        let _ = self.child.wait();
        self.stdout = None;
        detail
    }

    /// Reads everything `ssh.exe` wrote to stderr. Only valid after the child is
    /// dead, because the read blocks until the pipe closes.
    fn drain_stderr(&mut self) -> String {
        let mut stderr = match self.stderr.take() {
            Some(stderr) => stderr,
            None => return String::new(),
        };
        read_stderr(&mut stderr)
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

    fn read_packet(&mut self) -> Result<RawPacket, String> {
        let stdout = self
            .stdout
            .as_mut()
            .ok_or_else(|| "SFTP channel is closed".to_string())?;
        let mut prefix = [0u8; 4];
        stdout
            .read_exact(&mut prefix)
            .map_err(|e| format!("SFTP read failed: {e}"))?;
        let declared = u32::from_be_bytes(prefix) as usize;
        if declared == 0 || declared > MAX_PACKET_LEN {
            return Err(format!(
                "SFTP packet of {declared} bytes is outside the 1..{MAX_PACKET_LEN} range"
            ));
        }
        let mut body = vec![0u8; declared];
        stdout
            .read_exact(&mut body)
            .map_err(|e| format!("SFTP read failed: {e}"))?;
        Ok(RawPacket {
            kind: body[0],
            body: body[1..].to_vec(),
        })
    }

    /// Sends one request and reads its answer, refusing a mismatched request
    /// id. SFTP v3 is strictly sequential here, so one reply per request.
    fn request(&mut self, packet: &[u8], id: u32) -> Result<Reply, String> {
        self.write(packet)?;
        into_reply(self.read_packet()?, id)
    }
}

impl Drop for SftpChannel {
    fn drop(&mut self) {
        self.terminate();
    }
}

/// Turns a protocol-level failure plus the child's stderr into one message for
/// the UI. The stderr is stripped of key paths and prompt lines before it
/// leaves this function, then tagged with the same classification the
/// connection banner already uses (NFR-005, FR-008).
fn describe_failure(reason: &str, stderr: &str) -> String {
    let detail = sanitize_stderr(stderr);
    let detail = detail.trim();
    if detail.is_empty() {
        return reason.to_string();
    }
    match classify_ssh_error(detail) {
        SshError::Unknown(_) => format!("{reason} — ssh: {detail}"),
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
        assert!(argv.contains(&"ClearAllForwardings=yes".to_string()));
        assert!(argv.contains(&"PermitLocalCommand=no".to_string()));
        assert!(argv.contains(&"ProxyCommand=none".to_string()));
        assert!(argv.contains(&"ProxyJump=none".to_string()));
        assert!(argv.contains(&"ConnectTimeout=10".to_string()));
        assert_eq!(ssh_common_args(&ssh_profile()).len() + 5, argv.len());

        // A subsystem request replaces the remote command entirely, and exactly
        // one `-s` flag is present: nothing else may smuggle a subsystem name.
        assert!(!argv.contains(&"goose session".to_string()));
        assert_eq!(argv.iter().filter(|a| *a == "-s").count(), 1);
        assert_eq!(argv.iter().filter(|a| *a == SFTP_SUBSYSTEM).count(), 1);
    }

    #[test]
    fn sftp_argv_refuses_a_non_ssh_profile() {
        assert!(build_sftp_argv(&BackendTransport::Bundled).is_empty());
        let error = build_sftp_command(&BackendTransport::Bundled, &[])
            .expect_err("non-ssh profile is rejected");
        assert!(error.contains("not an SSH transport"), "{error}");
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
        for (name, source) in [
            (
                "remote_fs.rs",
                production_source(include_str!("remote_fs.rs")),
            ),
            (
                "remote_ssh.rs",
                production_source(include_str!("remote_ssh.rs")),
            ),
        ] {
            for forbidden in [
                "File::open",
                "File::create",
                "OpenOptions",
                "fs::read",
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

    /// A channel wrapped around a long-lived stand-in for `ssh.exe`. Only used
    /// to exercise the lifecycle and the guards that run before any bytes are
    /// written; protocol exchanges are covered through the pure codecs above.
    fn fake_channel() -> SftpChannel {
        let mut command = crate::platform::quiet_command("cmd.exe");
        command
            .args(["/C", "ping -n 60 127.0.0.1"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = command.spawn().expect("fake ssh.exe");
        SftpChannel {
            stdin: child.stdin.take(),
            stdout: child.stdout.take().map(BufReader::new),
            stderr: child.stderr.take(),
            child,
            root: "/srv/app".to_string(),
            next_id: 0,
            closed: false,
        }
    }

    #[test]
    fn paths_are_confined_before_any_request_leaves_the_process() {
        let mut channel = fake_channel();
        // Rejected by the guard, so nothing is written and the request counter
        // stays where it started.
        for escape in ["../etc/passwd", "/etc/passwd", "src/../../shadow"] {
            let err = channel
                .open(escape)
                .err()
                .unwrap_or_else(|| panic!("`{escape}` must not open"));
            assert!(
                err.contains("outside the remote workspace")
                    || err.contains("escapes the remote workspace"),
                "`{escape}`: {err}"
            );
        }
        assert!(channel
            .read_dir("/srv/app/..")
            .expect_err("the root's parent is not listable")
            .contains("escapes the remote workspace"));
        // No request id was consumed, so nothing reached the child.
        assert_eq!(channel.next_id, 0);
        channel.shutdown();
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
