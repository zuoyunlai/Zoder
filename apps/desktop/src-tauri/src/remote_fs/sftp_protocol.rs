//! SFTP v3 packet codec and lexical path confinement.

use std::time::Duration;

/// The subsystem `ssh.exe` is asked to start. OpenSSH only ships v3 of the
/// file-transfer protocol, so the handshake has exactly one acceptable answer.
pub(crate) const SFTP_SUBSYSTEM: &str = "sftp";
pub(crate) const SFTP_VERSION: u32 = 3;

// -- Opcodes (draft-ietf-secsh-filexfer-02) ---------------------------------
pub(crate) const SSH_FXP_INIT: u8 = 1;
pub(crate) const SSH_FXP_VERSION: u8 = 2;
pub(crate) const SSH_FXP_OPEN: u8 = 3;
pub(crate) const SSH_FXP_CLOSE: u8 = 4;
pub(crate) const SSH_FXP_READ: u8 = 5;
pub(crate) const SSH_FXP_STAT: u8 = 7;
pub(crate) const SSH_FXP_OPENDIR: u8 = 11;
pub(crate) const SSH_FXP_READDIR: u8 = 12;
pub(crate) const SSH_FXP_REALPATH: u8 = 16;
pub(crate) const SSH_FXP_STATUS: u8 = 101;
pub(crate) const SSH_FXP_HANDLE: u8 = 102;
pub(crate) const SSH_FXP_DATA: u8 = 103;
pub(crate) const SSH_FXP_NAME: u8 = 104;
pub(crate) const SSH_FXP_ATTRS: u8 = 105;

// -- ATTRS presence flags ---------------------------------------------------
pub(crate) const ATTR_SIZE: u32 = 0x0000_0001;
pub(crate) const ATTR_UIDGID: u32 = 0x0000_0002;
pub(crate) const ATTR_PERMISSIONS: u32 = 0x0000_0004;
pub(crate) const ATTR_ACMODTIME: u32 = 0x0000_0008;

// -- Status codes -----------------------------------------------------------
pub(crate) const FX_OK: u32 = 0;
pub(crate) const FX_EOF: u32 = 1;
pub(crate) const FX_NO_SUCH_FILE: u32 = 2;
pub(crate) const FX_PERMISSION_DENIED: u32 = 3;
pub(crate) const FX_FAILURE: u32 = 4;
pub(crate) const FX_BAD_MESSAGE: u32 = 5;
pub(crate) const FX_NO_CONNECTION: u32 = 6;
pub(crate) const FX_CONNECTION_LOST: u32 = 7;
pub(crate) const FX_OP_UNSUPPORTED: u32 = 8;

/// `S_IFMT`: the file type mask in ATTRS.permissions.
pub(crate) const MODE_IFMT: u32 = 0o170000;
/// `S_IFDIR` from the st_mode bits carried in ATTRS.permissions.
pub(crate) const MODE_IFDIR: u32 = 0o40000;
/// `S_IFREG` from the st_mode bits carried in ATTRS.permissions.
pub(crate) const MODE_IFREG: u32 = 0o100000;

/// OPEN pflags. Only READ is defined here: anything else would be a write.
pub(crate) const FXF_READ: u32 = 0x0000_0001;

/// Largest packet Zoder will accept from the server. A real v3 packet carries
/// at most a 32 KiB data chunk or a name list, so this is far above any
/// legitimate reply while still bounding an allocation from a hostile stream.
pub(crate) const MAX_PACKET_LEN: usize = 128 * 1024;
/// Largest chunk a single READ may request.
pub const MAX_READ_LEN: u32 = 32 * 1024;
/// Largest directory listing [`decode_names`] will parse. A sanity bound on one
/// NAME packet; callers pick their own, much smaller, cap.
pub(crate) const MAX_DIR_ENTRIES: usize = 10_000;
/// Longest path Zoder will put in a request (POSIX `PATH_MAX`). Without it a
/// caller could hand us a megabyte-long path whose packet overflows the child's
/// stdin pipe buffer, and the write would block with nobody draining the other
/// end.
pub(crate) const MAX_PATH_BYTES: usize = 4096;
/// Longest server-issued file handle accepted. Real OpenSSH handles are a few
/// bytes; the cap bounds what a later READ/CLOSE write can carry.
pub(crate) const MAX_HANDLE_LEN: usize = 1024;

// -- Timeouts ---------------------------------------------------------------

/// How long one request may wait for its reply. Every read on the channel is
/// bounded by this, which is what makes "the UI hangs on a silent server"
/// structurally impossible: the worst case for a command, for the state lock,
/// and for `remote_disconnect` is one request timeout.
pub(crate) const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
/// How often a bounded read peeks the pipe while waiting, mirroring the SSH
/// terminal pump in `terminal.rs`.
pub(crate) const REQUEST_POLL: Duration = Duration::from_millis(10);
/// Ceiling on the stderr tail kept for diagnostics, matching the
/// `remote_ssh::read_stderr` limit.
pub(crate) const STDERR_DRAIN_BYTES: usize = crate::process_util::STDERR_LIMIT_BYTES;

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
pub(crate) fn frame(body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(body.len() + 4);
    out.extend_from_slice(&(body.len() as u32).to_be_bytes());
    out.extend_from_slice(body);
    out
}

/// Builds the INIT packet: type byte plus the protocol version we speak.
pub(crate) fn encode_init(version: u32) -> Vec<u8> {
    let mut body = Vec::with_capacity(5);
    body.push(SSH_FXP_INIT);
    body.extend_from_slice(&version.to_be_bytes());
    frame(&body)
}

/// Accumulates the fields of a request payload, in wire order.
#[derive(Default)]
pub(crate) struct Payload(pub(crate) Vec<u8>);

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

    pub(crate) fn attrs(&mut self, attrs: &Attrs) -> &mut Self {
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
pub(crate) fn encode_request(kind: u8, id: u32, payload: &Payload) -> Vec<u8> {
    let mut body = Vec::with_capacity(payload.0.len() + 5);
    body.push(kind);
    body.extend_from_slice(&id.to_be_bytes());
    body.extend_from_slice(&payload.0);
    frame(&body)
}

/// OPEN with the read-only pflag and empty attributes.
pub(crate) fn encode_open(id: u32, path: &str) -> Vec<u8> {
    let mut payload = Payload::default();
    payload.text(path).u32(FXF_READ).attrs(&Attrs::default());
    encode_request(SSH_FXP_OPEN, id, &payload)
}

pub(crate) fn encode_read(id: u32, handle: &[u8], offset: u64, len: u32) -> Vec<u8> {
    let mut payload = Payload::default();
    payload.bytes(handle).u64(offset).u32(len);
    encode_request(SSH_FXP_READ, id, &payload)
}

pub(crate) fn encode_close(id: u32, handle: &[u8]) -> Vec<u8> {
    let mut payload = Payload::default();
    payload.bytes(handle);
    encode_request(SSH_FXP_CLOSE, id, &payload)
}

pub(crate) fn encode_opendir(id: u32, path: &str) -> Vec<u8> {
    let mut payload = Payload::default();
    payload.text(path);
    encode_request(SSH_FXP_OPENDIR, id, &payload)
}

pub(crate) fn encode_readdir(id: u32, handle: &[u8]) -> Vec<u8> {
    let mut payload = Payload::default();
    payload.bytes(handle);
    encode_request(SSH_FXP_READDIR, id, &payload)
}

pub(crate) fn encode_stat(id: u32, path: &str) -> Vec<u8> {
    let mut payload = Payload::default();
    payload.text(path);
    encode_request(SSH_FXP_STAT, id, &payload)
}

pub(crate) fn encode_realpath(id: u32, path: &str) -> Vec<u8> {
    let mut payload = Payload::default();
    payload.text(path);
    encode_request(SSH_FXP_REALPATH, id, &payload)
}

// -- Decoding ---------------------------------------------------------------

/// Reads fields off a packet body, left to right. Every accessor is bounds
/// checked, so a truncated or hostile packet yields an error instead of a
/// panic.
pub(crate) struct Reader<'a> {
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
pub(crate) struct RawPacket {
    pub kind: u8,
    pub body: Vec<u8>,
}

/// Splits a framed packet (length prefix included) into kind + body.
pub(crate) fn split_packet(framed: &[u8]) -> Result<RawPacket, String> {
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
pub(crate) fn decode_version(body: &[u8]) -> Result<u32, String> {
    Reader::new(body).u32()
}

// -- Status -----------------------------------------------------------------

/// Every status code v3 defines, plus the raw value for anything else.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum SftpCode {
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
pub(crate) struct SftpStatus {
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
pub(crate) fn decode_status(body: &[u8]) -> Result<SftpStatus, String> {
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
pub(crate) struct Attrs {
    pub size: Option<u64>,
    pub uid: Option<u32>,
    pub gid: Option<u32>,
    pub permissions: Option<u32>,
    pub atime: Option<u32>,
    pub mtime: Option<u32>,
}

impl Attrs {
    pub fn is_dir(&self) -> bool {
        matches!(self.permissions, Some(mode) if mode & MODE_IFMT == MODE_IFDIR)
    }

    /// The mirror of [`Attrs::is_dir`], for the caller that has to know a read is
    /// meaningful before it asks for one.
    pub fn is_file(&self) -> bool {
        matches!(self.permissions, Some(mode) if mode & MODE_IFMT == MODE_IFREG)
    }
}

/// One entry of an SSH_FXP_NAME reply. `longname` is the `ls -l` string the
/// server sends for display; `attrs` is the parsed form of the same data.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct RemoteEntry {
    pub name: String,
    pub longname: String,
    pub attrs: Attrs,
}

/// Parses an SSH_FXP_NAME reply. The same packet shape carries the single
/// filename of a REALPATH answer, where `count` is 1.
pub(crate) fn decode_names(body: &[u8]) -> Result<Vec<RemoteEntry>, String> {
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
pub(crate) fn decode_handle(body: &[u8]) -> Result<Vec<u8>, String> {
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
pub(crate) fn decode_data(body: &[u8]) -> Result<Vec<u8>, String> {
    let mut reader = Reader::new(body);
    let _id = reader.u32()?;
    reader.bytes()
}

/// Parses the ATTRS from an SSH_FXP_ATTRS reply (STAT).
pub(crate) fn decode_attrs(body: &[u8]) -> Result<Attrs, String> {
    let mut reader = Reader::new(body);
    let _id = reader.u32()?;
    reader.attrs()
}

// -- Paths ------------------------------------------------------------------

/// Splits a POSIX path into its non-empty segments.
pub(crate) fn segments(path: &str) -> Vec<&str> {
    path.split('/').filter(|s| !s.is_empty()).collect()
}

/// Resolves `path` inside `root`, refusing anything that lands above it.
///
/// A relative path is joined onto the root; an absolute one must already be at
/// or below it. `.` segments are dropped and `..` pops, but never past the
/// root itself. NUL bytes are rejected because they truncate the path at the
/// remote side, and an over-long path is rejected because it would turn into an
/// oversized request packet that can block on a pipe nobody drains.
pub(crate) fn resolve_within(root: &str, path: &str) -> Result<String, String> {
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
