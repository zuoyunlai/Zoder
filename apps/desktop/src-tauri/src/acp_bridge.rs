use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use rustls::pki_types::ServerName;
use rustls::{ClientConnection, StreamOwned};
use rustls_platform_verifier::BuilderVerifierExt;
use serde_json::{json, Value};
use std::io::{self, BufReader, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::process::{ChildStdin, ChildStdout};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use url::Url;

const MAX_CONNECTIONS: usize = 32;
const MAX_HEAD: usize = 64 * 1024;
/// Reclaim tunnels when neither side sends anything for this long. This is a
/// leak guard in addition to the WebSocket ping sent to the client.
const TUNNEL_IDLE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(30);
const HEARTBEAT_TIMEOUT: Duration = Duration::from_secs(90);
/// One NDJSON line, and one reassembled client message, may not exceed this.
const MAX_STDIO_MESSAGE: usize = 8 * 1024 * 1024;
/// How far a client may run ahead of a child that stopped reading its stdin.
const MAX_STDIO_QUEUE: usize = 4 * 1024 * 1024;
/// Bound on handing the stdin pipe back when a tunnel ends.
const STDIN_HAND_BACK: Duration = Duration::from_secs(2);
/// Readiness poll for the child's stdout: an OS pipe has no read timeout, and
/// the pump must stay interruptible while the child is quiet.
const PIPE_POLL: Duration = Duration::from_millis(10);
/// How long dialing, or the TLS handshake with, a remote upstream may take.
const REMOTE_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// A `rustls` stream cannot be cloned, so one pump thread owns it; this short
/// read timeout is what brings that thread back to flush whatever the client
/// queued while the remote was quiet.
const REMOTE_PUMP_POLL: Duration = Duration::from_millis(100);
/// How far a client may run ahead of a remote upstream that stopped reading.
const MAX_REMOTE_QUEUE: usize = 4 * 1024 * 1024;
/// A non-101 answer from the remote is relayed to the client, but only this
/// much of its body is.
const MAX_REMOTE_BODY: usize = 1024 * 1024;

/// Where the bridge sends authorized ACP traffic.
#[derive(Clone)]
enum Upstream {
    /// The bundled goose sidecar: a loopback port that may be swapped by a
    /// restart, plus the run secret the sidecar expects.
    Sidecar {
        port: Arc<AtomicU16>,
        secret: String,
    },
    /// An external ACP agent running as a child process: NDJSON in and out of
    /// its pipes, with the bridge answering the WebSocket handshake itself.
    /// The slot is the single-tunnel lock: a tunnel takes the pipes out, and a
    /// second connection while it runs finds `None` and is refused.
    ChildStdio {
        pipes: Arc<Mutex<Option<ChildStdioPipes>>>,
    },
    /// An external ACP agent reached over a WebSocket: the bridge dials it and
    /// performs the upgrade itself, so the WebView never learns the remote URL
    /// and the token stays in Rust.
    RemoteWs {
        target: RemoteWsTarget,
        token: Option<String>,
    },
}

/// The pipe handles of one stdio child. The supervisor keeps owning the child
/// process, its job object and its stderr; only these two handles move here.
pub(crate) struct ChildStdioPipes {
    pub(crate) stdin: ChildStdin,
    pub(crate) stdout: BufReader<ChildStdout>,
}

/// Loopback WebSocket bridge for the desktop WebView. The UI holds a per-run
/// ticket instead of the sidecar secret, and the bridge only forwards `/acp`.
pub struct AcpBridge {
    pub port: u16,
    pub ticket: String,
    stop: Arc<AtomicBool>,
    _handle: JoinHandle<()>,
}

impl Drop for AcpBridge {
    fn drop(&mut self) {
        // One flag, three readers: the accept loop stops taking new connections,
        // every live tunnel's watchdog sees it and tears that tunnel down, and the
        // `_handle` join is not needed because the accept loop exits on its own.
        // Before the flag reached the tunnels, dropping the bridge only closed the
        // listener: an established tunnel to an upstream the app never spawned (the
        // WebSocket transport) kept relaying ACP bytes after the runtime was retired.
        self.stop.store(true, Ordering::SeqCst);
    }
}

impl AcpBridge {
    pub fn start(port: Arc<AtomicU16>, secret: String) -> io::Result<Self> {
        Self::start_with(
            Upstream::Sidecar { port, secret },
            HEARTBEAT_INTERVAL,
            HEARTBEAT_TIMEOUT,
        )
    }

    /// Serves an external ACP agent that speaks NDJSON over the given child
    /// pipes. EB T008/T009 construct it from a `backend::StdioSupervisor`.
    pub(crate) fn start_child_stdio(pipes: ChildStdioPipes) -> io::Result<Self> {
        Self::start_with(
            Upstream::ChildStdio {
                pipes: Arc::new(Mutex::new(Some(pipes))),
            },
            HEARTBEAT_INTERVAL,
            HEARTBEAT_TIMEOUT,
        )
    }

    /// Serves an external ACP agent reachable over `ws://` or `wss://`. The URL
    /// policy is applied here, once, so no connection can be opened to an
    /// endpoint the user never could have configured. EB T008/T009 supply the
    /// resolved token (EB T019 supplies the value; until then it is `None`).
    pub(crate) fn start_remote_ws(url: &str, token: Option<String>) -> io::Result<Self> {
        let target = validate_remote_ws(url)
            .map_err(|message| io::Error::new(io::ErrorKind::InvalidInput, message))?;
        let token = token.filter(|token| !token.is_empty());
        if let Some(token) = token.as_deref() {
            // The token is written into a header; a line break in it would be an
            // injection, and a credential never needs one.
            if token.contains(['\r', '\n']) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "backend token contains a control character",
                ));
            }
        }
        Self::start_with(
            Upstream::RemoteWs { target, token },
            HEARTBEAT_INTERVAL,
            HEARTBEAT_TIMEOUT,
        )
    }

    fn start_with(
        upstream: Upstream,
        heartbeat_interval: Duration,
        heartbeat_timeout: Duration,
    ) -> io::Result<Self> {
        let ticket = crate::goose::generate_token();
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let stop = Arc::new(AtomicBool::new(false));
        let accept_stop = Arc::clone(&stop);
        let accept_ticket = ticket.clone();
        let active = Arc::new(AtomicUsize::new(0));
        let handle = thread::spawn(move || {
            while !accept_stop.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        // Accepted sockets inherit the listener's nonblocking
                        // mode on Windows; blocking is required for timeouts.
                        if let Err(error) = stream.set_nonblocking(false) {
                            crate::log_error!(
                                "acp-proxy",
                                "acp proxy could not make the socket blocking: {error}"
                            );
                            let _ = respond(stream, 500, "Internal Server Error", b"");
                            continue;
                        }
                        if active.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                            active.fetch_sub(1, Ordering::SeqCst);
                            let _ = respond(stream, 429, "Too Many Requests", b"");
                            continue;
                        }
                        let slot = ActiveSlot(Arc::clone(&active));
                        let ticket = accept_ticket.clone();
                        let upstream = upstream.clone();
                        // The connection thread gets its own handle on the *same*
                        // stop the accept loop reads, so `Drop` reaches a tunnel that
                        // is already established and not only the listener.
                        let conn_stop = Arc::clone(&accept_stop);
                        thread::spawn(move || {
                            let _slot = slot;
                            if let Err(error) = handle_client(
                                stream,
                                &upstream,
                                &ticket,
                                heartbeat_interval,
                                heartbeat_timeout,
                                conn_stop,
                            ) {
                                crate::log_error!(
                                    "acp-proxy",
                                    "acp proxy connection failed: {error}"
                                );
                            }
                        });
                    }
                    Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(50));
                    }
                    Err(error)
                        if matches!(
                            error.kind(),
                            io::ErrorKind::ConnectionAborted | io::ErrorKind::Interrupted
                        ) =>
                    {
                        // A queued connection can be reset before accept; the
                        // listener itself is still healthy.
                        thread::sleep(Duration::from_millis(10));
                    }
                    Err(error) => {
                        crate::log_error!("acp-proxy", "acp proxy stopped accepting: {error}");
                        break;
                    }
                }
            }
        });
        Ok(Self {
            port,
            ticket,
            stop,
            _handle: handle,
        })
    }
}

struct ActiveSlot(Arc<AtomicUsize>);

impl Drop for ActiveSlot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn handle_client(
    mut client: TcpStream,
    upstream: &Upstream,
    ticket: &str,
    heartbeat_interval: Duration,
    heartbeat_timeout: Duration,
    bridge_stop: Arc<AtomicBool>,
) -> io::Result<()> {
    client.set_nonblocking(false)?;
    client.set_read_timeout(Some(Duration::from_secs(10)))?;
    client.set_write_timeout(Some(Duration::from_secs(30)))?;
    let head = read_head(&mut client)?;
    if head.is_empty() {
        return Ok(());
    }

    let request = head.lines().next().unwrap_or_default();
    let mut parts = request.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let target = parts.next().unwrap_or_default();
    if method != "GET" {
        return respond(client, 405, "Method Not Allowed", b"");
    }
    if target.split('?').next() != Some("/acp") {
        return respond(client, 404, "Not Found", b"");
    }
    if !is_websocket_upgrade(&head) {
        return respond(client, 400, "Bad Request", b"");
    }
    let presented =
        crate::query::decode_query_value(query_param(target, "token").unwrap_or_default());
    let protocol_ticket = ticket_from_protocol(&head);
    let (authorized, strip_protocol) = match protocol_ticket {
        Some((ticket_value, protocol)) if constant_time_eq(ticket_value, ticket) => {
            (true, Some(protocol))
        }
        _ => (constant_time_eq(&presented, ticket), None),
    };
    if !authorized {
        return respond(client, 403, "Forbidden", b"");
    }

    match upstream {
        Upstream::Sidecar { port, secret } => relay_sidecar(
            client,
            port,
            secret,
            &head,
            strip_protocol,
            heartbeat_interval,
            heartbeat_timeout,
            bridge_stop,
        ),
        Upstream::ChildStdio { pipes } => relay_child_stdio(
            client,
            pipes,
            &head,
            strip_protocol,
            heartbeat_interval,
            heartbeat_timeout,
            bridge_stop,
        ),
        Upstream::RemoteWs { target, token } => relay_remote_ws(
            client,
            target,
            token.as_deref(),
            &head,
            heartbeat_interval,
            heartbeat_timeout,
            bridge_stop,
        ),
    }
}

/// Relay for the bundled sidecar, which is itself a WebSocket server: the bridge
/// forwards the (rewritten) handshake and then tunnels bytes in both directions.
#[allow(clippy::too_many_arguments)] // the tunnel's whole vocabulary; see relay_* callers
fn relay_sidecar(
    mut client: TcpStream,
    upstream_port: &Arc<AtomicU16>,
    secret: &str,
    head: &str,
    strip_protocol: Option<&str>,
    heartbeat_interval: Duration,
    heartbeat_timeout: Duration,
    bridge_stop: Arc<AtomicBool>,
) -> io::Result<()> {
    let port = upstream_port.load(Ordering::SeqCst);
    if port == 0 {
        return respond(client, 503, "Service Unavailable", b"");
    }
    let mut sidecar = match TcpStream::connect_timeout(
        &SocketAddr::from(([127, 0, 0, 1], port)),
        Duration::from_secs(5),
    ) {
        Ok(stream) => stream,
        Err(_) => return respond(client, 503, "Service Unavailable", b""),
    };
    // A restart may have swapped the sidecar while we were connecting; never
    // hand the secret to a port that is no longer the current backend.
    if upstream_port.load(Ordering::SeqCst) != port {
        let _ = sidecar.shutdown(Shutdown::Both);
        return respond(client, 503, "Service Unavailable", b"");
    }
    sidecar.set_write_timeout(Some(Duration::from_secs(30)))?;
    sidecar.set_read_timeout(Some(Duration::from_secs(10)))?;
    enable_keepalive(&sidecar, 60, 10);

    let rewritten = rewrite_head(head, port, secret, strip_protocol);
    sidecar.write_all(rewritten.as_bytes())?;
    sidecar.flush()?;

    let response = read_head(&mut sidecar)?;
    if response.is_empty() {
        return Ok(());
    }
    let response = match strip_protocol {
        Some(protocol) if response.starts_with("HTTP/1.1 101") => {
            with_subprotocol(&response, protocol)
        }
        _ => response,
    };
    client.write_all(response.as_bytes())?;
    client.flush()?;
    if !response.starts_with("HTTP/1.1 101") {
        let _ = io::copy(&mut sidecar, &mut client);
        return Ok(());
    }
    client.set_read_timeout(Some(TUNNEL_IDLE_TIMEOUT))?;
    sidecar.set_read_timeout(None)?;

    let done = Arc::new(AtomicBool::new(false));
    let activity = Arc::new(Mutex::new(Instant::now()));
    let client_writer = Arc::new(Mutex::new(client.try_clone()?));
    let (done_tx, done_rx) = mpsc::channel();

    let mut client_reader = client.try_clone()?;
    let mut sidecar_writer = sidecar.try_clone()?;
    let upstream_done = done_tx.clone();
    let upstream_activity = Arc::clone(&activity);
    let upstream_done_flag = Arc::clone(&done);
    let to_upstream = thread::spawn(move || {
        let mut buffer = [0u8; 8192];
        loop {
            match client_reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => {
                    if sidecar_writer.write_all(&buffer[..read]).is_err() {
                        break;
                    }
                    if let Ok(mut last) = upstream_activity.lock() {
                        *last = Instant::now();
                    }
                }
                Err(_) => break,
            }
        }
        let _ = sidecar_writer.shutdown(Shutdown::Write);
        upstream_done_flag.store(true, Ordering::SeqCst);
        let _ = upstream_done.send(());
    });

    let upstream_reader = BufReader::new(sidecar.try_clone()?);
    let client_done = done_tx.clone();
    let client_done_flag = Arc::clone(&done);
    let relay_writer = Arc::clone(&client_writer);
    let relay_activity = Arc::clone(&activity);
    let to_client = thread::spawn(move || {
        let _ = relay_server_frames(upstream_reader, relay_writer, relay_activity);
        client_done_flag.store(true, Ordering::SeqCst);
        let _ = client_done.send(());
    });

    spawn_keepalive(
        Arc::clone(&client_writer),
        Arc::clone(&activity),
        Arc::clone(&done),
        vec![client.try_clone()?, sidecar.try_clone()?],
        None,
        heartbeat_interval,
        heartbeat_timeout,
        bridge_stop,
    );

    drop(done_tx);
    // Whichever side stops first, tear down both directions so the other
    // copy cannot block forever on a half-closed socket.
    let _ = done_rx.recv();
    done.store(true, Ordering::SeqCst);
    let _ = client.shutdown(Shutdown::Both);
    let _ = sidecar.shutdown(Shutdown::Both);
    let _ = to_upstream.join();
    let _ = to_client.join();
    Ok(())
}

/// Which side ended a stdio tunnel first, so only a real upstream exit is
/// reported as one.
enum TunnelStop {
    Client,
    Upstream,
}

/// Classifies a child-side pump stop (stdout pump, stdin writer). A stop with
/// the shared `done` flag already set is this tunnel being torn down — the
/// watchdog reaped it, or another pump reported first — not the child dying, so
/// it has to stay neutral instead of logging an upstream exit.
fn classify_child_stop(done: bool, result: io::Result<()>) -> (TunnelStop, io::Result<()>) {
    if done {
        (TunnelStop::Client, Ok(()))
    } else {
        (TunnelStop::Upstream, result)
    }
}

/// Classifies a client-side pump stop. A queue overflow or a closed stdin is the
/// child's failure and has to be reported as an upstream exit; anything after
/// the tunnel was already asked to stop is neutral, which is what the sidecar
/// path does when the watchdog closes its sockets.
fn classify_client_stop(done: bool, result: io::Result<()>) -> (TunnelStop, io::Result<()>) {
    if done {
        return (TunnelStop::Client, Ok(()));
    }
    match &result {
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::WouldBlock | io::ErrorKind::BrokenPipe
            ) =>
        {
            (TunnelStop::Upstream, result)
        }
        _ => (TunnelStop::Client, result),
    }
}

/// Keeps the child's pipes recoverable: however this tunnel ends, the handles it
/// still owns go back into the slot, so the next connection can re-attach to a
/// child that is still running. Killing the child is the supervisor's job.
struct PipeReservation {
    slot: Arc<Mutex<Option<ChildStdioPipes>>>,
    pipes: Option<ChildStdioPipes>,
}

impl PipeReservation {
    fn take(&mut self) -> Option<ChildStdioPipes> {
        self.pipes.take()
    }

    fn restore(&mut self, pipes: ChildStdioPipes) {
        self.pipes = Some(pipes);
    }
}

impl Drop for PipeReservation {
    fn drop(&mut self) {
        let Some(pipes) = self.pipes.take() else {
            return;
        };
        match self.slot.lock() {
            Ok(mut slot) if slot.is_none() => *slot = Some(pipes),
            Ok(_) => crate::log_warn!("acp-proxy", "stdio upstream pipes were already restored"),
            Err(_) => crate::log_warn!("acp-proxy", "stdio upstream pipe slot was poisoned"),
        }
    }
}

/// Relay for an external stdio agent. A pipe has no HTTP server, so the bridge
/// terminates the WebSocket handshake itself and then pumps one NDJSON line per
/// WebSocket text message in both directions. Nothing here logs payloads: an
/// NDJSON line carries session and prompt content, so diagnostics stay counts
/// and reasons.
fn relay_child_stdio(
    mut client: TcpStream,
    pipes: &Arc<Mutex<Option<ChildStdioPipes>>>,
    head: &str,
    strip_protocol: Option<&str>,
    heartbeat_interval: Duration,
    heartbeat_timeout: Duration,
    bridge_stop: Arc<AtomicBool>,
) -> io::Result<()> {
    let Some(key) = header_value(head, "sec-websocket-key").filter(|key| is_valid_ws_key(key))
    else {
        return respond(client, 400, "Bad Request", b"");
    };
    // Single tunnel: a second client would steal half of the child's lines.
    let Some(taken) = pipes.lock().ok().and_then(|mut slot| slot.take()) else {
        return respond(client, 503, "Service Unavailable", b"");
    };
    let mut reservation = PipeReservation {
        slot: Arc::clone(pipes),
        pipes: Some(taken),
    };

    let mut response = String::with_capacity(192);
    response.push_str("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ");
    response.push_str(&accept_key(key));
    response.push_str("\r\n");
    // Mirrors `with_subprotocol`: a ticket that arrived as a protocol item is
    // echoed back so the WebView knows it was understood.
    if let Some(protocol) = strip_protocol {
        response.push_str("Sec-WebSocket-Protocol: ");
        response.push_str(protocol);
        response.push_str("\r\n");
    }
    response.push_str("\r\n");
    client.write_all(response.as_bytes())?;
    client.flush()?;
    client.set_read_timeout(Some(TUNNEL_IDLE_TIMEOUT))?;

    // Fallible setup happens while the reservation still holds the pipes.
    let client_writer = Arc::new(Mutex::new(client.try_clone()?));
    let client_reader = client.try_clone()?;
    let watchdog_client = client.try_clone()?;
    let ChildStdioPipes { stdin, stdout } = reservation.take().expect("pipes were reserved above");

    let done = Arc::new(AtomicBool::new(false));
    let activity = Arc::new(Mutex::new(Instant::now()));
    let (stop_tx, stop_rx) = mpsc::channel::<(TunnelStop, io::Result<()>)>();

    // Child stdin writer: one NDJSON line per queued message, and the pipe goes
    // back to the tunnel when the queue closes so a later client can reuse it.
    let (queue_tx, queue_rx) = mpsc::channel::<Vec<u8>>();
    let queued = Arc::new(AtomicUsize::new(0));
    let (stdin_tx, stdin_rx) = mpsc::channel::<ChildStdin>();
    let writer_queued = Arc::clone(&queued);
    let writer_finish = stop_tx.clone();
    let writer_done = Arc::clone(&done);
    let stdin_writer = thread::spawn(move || {
        let (stdin, result) = write_child_stdin(stdin, queue_rx, writer_queued);
        if let Err(error) = result {
            let stop = classify_child_stop(writer_done.load(Ordering::SeqCst), Err(error));
            let _ = writer_finish.send(stop);
        }
        let _ = stdin_tx.send(stdin);
    });

    // Child stdout pump: `pipe_has_data` keeps the read interruptible, and the
    // pump hands the pipe back as its join value.
    let stdout_writer = Arc::clone(&client_writer);
    let stdout_activity = Arc::clone(&activity);
    let stdout_done = Arc::clone(&done);
    let stdout_finish = stop_tx.clone();
    let stdout_pump = thread::spawn(move || {
        let mut stdout = stdout;
        let result = pump_child_lines(
            &mut stdout,
            &stdout_writer,
            &stdout_done,
            &stdout_activity,
            pipe_has_data,
        );
        let stop = classify_child_stop(stdout_done.load(Ordering::SeqCst), result);
        let _ = stdout_finish.send(stop);
        stdout
    });

    let reader_writer = Arc::clone(&client_writer);
    let reader_activity = Arc::clone(&activity);
    let reader_done = Arc::clone(&done);
    let reader_finish = stop_tx.clone();
    let queue = WriteQueue {
        sender: queue_tx.clone(),
        queued: Arc::clone(&queued),
    };
    let client_reader_thread = thread::spawn(move || {
        let mut frames = ClientFrames::new(client_reader);
        let result = pump_client_frames(
            &mut frames,
            &reader_writer,
            &queue,
            &reader_activity,
            &reader_done,
        );
        // A queue overflow or a closed stdin is the child's failure, not the
        // client's: it has to be reported as an upstream exit. A teardown that
        // already happened is neutral.
        let stop = classify_client_stop(reader_done.load(Ordering::SeqCst), result);
        let _ = reader_finish.send(stop);
    });

    spawn_keepalive(
        Arc::clone(&client_writer),
        Arc::clone(&activity),
        Arc::clone(&done),
        vec![watchdog_client],
        None,
        heartbeat_interval,
        heartbeat_timeout,
        bridge_stop,
    );

    drop(stop_tx);
    let (stop, outcome) = stop_rx.recv().unwrap_or((TunnelStop::Client, Ok(())));
    done.store(true, Ordering::SeqCst);
    if matches!(stop, TunnelStop::Upstream) {
        // Say goodbye before the socket closes, so the WebView sees a clean
        // close instead of a reset.
        if let Ok(mut guard) = client_writer.lock() {
            let _ = guard.write_all(&[0x88, 0x00]).and_then(|()| guard.flush());
        }
    }
    let _ = client.shutdown(Shutdown::Both);
    drop(queue_tx);
    let _ = client_reader_thread.join();
    let stdin = stdin_rx.recv_timeout(STDIN_HAND_BACK).ok();
    let stdout = stdout_pump.join().ok();
    match (stdin, stdout) {
        (Some(stdin), Some(stdout)) => {
            let _ = stdin_writer.join();
            reservation.restore(ChildStdioPipes { stdin, stdout });
        }
        // A child that stopped reading its stdin keeps the writer blocked in a
        // pipe write; the handles are then gone and the tunnel is not reusable.
        _ => crate::log_warn!(
            "acp-proxy",
            "stdio upstream pipes were not returned; the child cannot be re-attached"
        ),
    }

    match stop {
        TunnelStop::Upstream => Err(match outcome {
            Ok(()) => io::Error::new(io::ErrorKind::BrokenPipe, "stdio upstream exited"),
            Err(error) => io::Error::new(error.kind(), format!("stdio upstream exited: {error}")),
        }),
        TunnelStop::Client => outcome,
    }
}

/// A remote ACP endpoint, validated once where the bridge is created so the
/// per-connection path never re-parses a user-supplied URL. It deliberately has
/// no `Debug`: it carries nothing secret, but the URL it came from sits next to
/// a token and must not be printable either.
#[derive(Clone)]
struct RemoteWsTarget {
    /// `wss://` when TLS is required.
    tls: bool,
    /// Host as dialing and the TLS server name want it: no IPv6 brackets.
    connect_host: String,
    /// Host as the `Host:` header spells it: an IPv6 address keeps its brackets.
    header_host: String,
    port: u16,
    /// Path and query, always starting with `/`.
    path_and_query: String,
}

impl RemoteWsTarget {
    fn default_port(&self) -> u16 {
        if self.tls {
            443
        } else {
            80
        }
    }

    fn host_header(&self) -> String {
        if self.port == self.default_port() {
            self.header_host.clone()
        } else {
            format!("{}:{}", self.header_host, self.port)
        }
    }

    /// Scheme and authority only. A query string is never logged, and the token
    /// never appears in either.
    fn describe(&self) -> String {
        format!(
            "{}://{}:{}",
            if self.tls { "wss" } else { "ws" },
            self.header_host,
            self.port
        )
    }

    fn server_name(&self) -> io::Result<ServerName<'static>> {
        ServerName::try_from(self.connect_host.clone()).map_err(|_| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "remote upstream host is not a valid TLS server name",
            )
        })
    }
}

/// The URL policy for a remote backend: `wss://` anywhere, `ws://` on loopback
/// only. There is no confirmation or override: a plaintext connection to a
/// remote host would put the token on the wire, so it is refused outright.
fn validate_remote_ws(url: &str) -> Result<RemoteWsTarget, String> {
    let parsed = Url::parse(url).map_err(|error| format!("invalid WebSocket URL: {error}"))?;
    let tls = match parsed.scheme() {
        "ws" => false,
        "wss" => true,
        scheme => {
            return Err(format!(
                "unsupported backend URL scheme '{scheme}'; use ws:// or wss://"
            ))
        }
    };
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("backend URL must not contain a username or password".to_string());
    }
    if parsed.fragment().is_some() {
        return Err("backend URL must not contain a fragment".to_string());
    }
    let host = parsed
        .host_str()
        .filter(|host| !host.is_empty())
        .ok_or_else(|| "backend URL has no host".to_string())?;
    // Parsed hosts are lowercase already; the bracket trimming is what turns an
    // IPv6 literal back into the `::1` the loopback policy and dialing expect.
    let connect_host = host.trim_start_matches('[').trim_end_matches(']');
    if parsed.query_pairs().any(|(key, _)| {
        matches!(
            key.to_ascii_lowercase().as_str(),
            "token" | "access_token" | "secret"
        )
    }) {
        return Err(
            "backend URL must not carry the token in a query parameter; the token is stored as a credential"
                .to_string(),
        );
    }
    if !tls && !matches!(connect_host, "127.0.0.1" | "localhost" | "::1") {
        return Err(
            "plaintext WebSocket is only allowed on loopback; use wss:// for remote hosts"
                .to_string(),
        );
    }
    let port = parsed
        .port_or_known_default()
        .ok_or_else(|| "backend URL has no port".to_string())?;
    let path = match parsed.path() {
        "" | "/" => "/acp",
        path => path,
    };
    let path_and_query = match parsed.query() {
        Some(query) => format!("{path}?{query}"),
        None => path.to_string(),
    };
    Ok(RemoteWsTarget {
        tls,
        connect_host: connect_host.to_string(),
        header_host: host.to_string(),
        port,
        path_and_query,
    })
}

/// Resolves and dials the remote, trying every address the name yields so a
/// host with an unreachable AAAA record still connects over IPv4.
fn dial_remote(target: &RemoteWsTarget) -> io::Result<TcpStream> {
    let address = (target.connect_host.as_str(), target.port).to_socket_addrs()?;
    let mut last = io::Error::new(
        io::ErrorKind::NotFound,
        "remote upstream host did not resolve to an address",
    );
    for candidate in address {
        match TcpStream::connect_timeout(&candidate, REMOTE_CONNECT_TIMEOUT) {
            Ok(stream) => {
                stream.set_nodelay(true)?;
                stream.set_read_timeout(Some(Duration::from_secs(10)))?;
                stream.set_write_timeout(Some(Duration::from_secs(30)))?;
                enable_keepalive(&stream, 60, 10);
                return Ok(stream);
            }
            Err(error) => last = error,
        }
    }
    Err(last)
}

/// TLS for a remote upstream trusts the OS store, so an enterprise TLS
/// interception proxy the machine already trusts works without a second bundle.
///
/// The crypto provider is explicit: this tree compiles both `aws-lc-rs` (what
/// `reqwest`'s rustls path uses) and `ring` (kept by the updater plugin), and
/// `rustls`'s implicit default would then be ambiguous. `aws-lc-rs` is chosen as
/// the provider that path already exercises; no feature flag removes the other.
fn remote_tls_config() -> io::Result<Arc<rustls::ClientConfig>> {
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let builder = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|error| io::Error::other(format!("TLS configuration failed: {error}")))?
        .with_platform_verifier()
        .map_err(|error| io::Error::other(format!("OS trust store unavailable: {error}")))?;
    Ok(Arc::new(builder.with_no_client_auth()))
}

/// Relay for an external ACP server reached over a WebSocket. The WebView only
/// ever speaks to the loopback bridge, so the bridge dials the remote itself and
/// builds the upgrade from the client's own head: same key, remote authority,
/// resolved token. Nothing here logs a header or a payload.
fn relay_remote_ws(
    client: TcpStream,
    target: &RemoteWsTarget,
    token: Option<&str>,
    head: &str,
    heartbeat_interval: Duration,
    heartbeat_timeout: Duration,
    bridge_stop: Arc<AtomicBool>,
) -> io::Result<()> {
    // Response splitting: a bare CR inside a client line would reach the remote
    // as a line of its own — a forged `Authorization` ahead of the injected one
    // — so the request is refused before the dial and before any byte is written.
    if !forwarded_head_is_control_free(head) {
        return respond(client, 400, "Bad Request", b"");
    }
    // Without a usable key the remote cannot compute the client's accept, and a
    // dial would only produce a confusing answer.
    if header_value(head, "sec-websocket-key")
        .filter(|key| is_valid_ws_key(key))
        .is_none()
    {
        return respond(client, 400, "Bad Request", b"");
    }
    let socket = match dial_remote(target) {
        Ok(socket) => socket,
        Err(error) => return remote_failure(client, target, "connect", &error),
    };
    if target.tls {
        relay_remote_tls(
            client,
            socket,
            target,
            token,
            head,
            heartbeat_interval,
            heartbeat_timeout,
            bridge_stop,
        )
    } else {
        relay_remote_plain(
            client,
            socket,
            target,
            token,
            head,
            heartbeat_interval,
            heartbeat_timeout,
            bridge_stop,
        )
    }
}

/// A remote that never completed its upgrade produces one sanitized diagnostic
/// and a 502. The target is described by scheme and authority only, and no
/// header — least of all the token — is part of the message.
fn remote_failure(
    client: TcpStream,
    target: &RemoteWsTarget,
    stage: &str,
    error: &io::Error,
) -> io::Result<()> {
    crate::log_error!(
        "acp-proxy",
        "remote acp upstream {stage} failed at {}: {error}",
        target.describe()
    );
    respond(client, 502, "Bad Gateway", b"")
}

/// A plaintext (`ws://` loopback) upstream is an ordinary socket, so both
/// directions keep their own thread, exactly like the sidecar tunnel. The bytes
/// are forwarded verbatim: client frames are already masked for a server and
/// remote frames already unmasked for a client.
#[allow(clippy::too_many_arguments)] // the tunnel's whole vocabulary; see relay_* callers
fn relay_remote_plain(
    mut client: TcpStream,
    mut remote: TcpStream,
    target: &RemoteWsTarget,
    token: Option<&str>,
    head: &str,
    heartbeat_interval: Duration,
    heartbeat_timeout: Duration,
    bridge_stop: Arc<AtomicBool>,
) -> io::Result<()> {
    match remote_upgrade(&mut client, &mut remote, target, token, head) {
        Ok(true) => {}
        Ok(false) => return Ok(()),
        Err(error) => return remote_failure(client, target, "handshake", &error),
    }
    // Both plain sockets poll on a short timeout so a broker stop or idle
    // reap can retire the tunnel even when the peer never hangs up. The idle
    // decision itself belongs to the watchdog, not to this read timeout.
    client.set_read_timeout(Some(REMOTE_PUMP_POLL))?;
    remote.set_read_timeout(Some(REMOTE_PUMP_POLL))?;

    let done = Arc::new(AtomicBool::new(false));
    let activity = Arc::new(Mutex::new(Instant::now()));
    let client_writer = Arc::new(Mutex::new(client.try_clone()?));
    let boundary = Arc::new(Mutex::new(FrameBoundary::default()));
    let (done_tx, done_rx) = mpsc::channel();

    let mut client_reader = client.try_clone()?;
    let mut remote_writer = remote.try_clone()?;
    let upstream_done = done_tx.clone();
    let upstream_activity = Arc::clone(&activity);
    let upstream_done_flag = Arc::clone(&done);
    let to_remote = thread::spawn(move || {
        let mut buffer = [0u8; 8192];
        loop {
            if upstream_done_flag.load(Ordering::SeqCst) {
                break;
            }
            match client_reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => {
                    if remote_writer.write_all(&buffer[..read]).is_err() {
                        break;
                    }
                    if let Ok(mut last) = upstream_activity.lock() {
                        *last = Instant::now();
                    }
                }
                // A quiet client is not an error: the read timeout is the poll.
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::WouldBlock
                            | io::ErrorKind::TimedOut
                            | io::ErrorKind::Interrupted
                    ) => {}
                Err(_) if upstream_done_flag.load(Ordering::SeqCst) => break,
                Err(_) => break,
            }
        }
        let _ = remote_writer.shutdown(Shutdown::Write);
        upstream_done_flag.store(true, Ordering::SeqCst);
        let _ = upstream_done.send(());
    });

    let mut remote_reader = remote.try_clone()?;
    let client_done = done_tx.clone();
    let client_done_flag = Arc::clone(&done);
    let relay_writer = Arc::clone(&client_writer);
    let relay_activity = Arc::clone(&activity);
    let relay_boundary = Arc::clone(&boundary);
    let to_client = thread::spawn(move || {
        // A broken remote ends the tunnel; there is no second side to report it
        // to, so the result only decides nothing here, as in the sidecar path.
        let _ = pump_raw(
            &mut remote_reader,
            &relay_writer,
            &relay_boundary,
            &relay_activity,
            &client_done_flag,
        );
        client_done_flag.store(true, Ordering::SeqCst);
        let _ = client_done.send(());
    });

    spawn_keepalive(
        Arc::clone(&client_writer),
        Arc::clone(&activity),
        Arc::clone(&done),
        vec![client.try_clone()?, remote.try_clone()?],
        Some(Arc::clone(&boundary)),
        heartbeat_interval,
        heartbeat_timeout,
        bridge_stop,
    );

    drop(done_tx);
    let _ = done_rx.recv();
    done.store(true, Ordering::SeqCst);
    let _ = client.shutdown(Shutdown::Both);
    let _ = remote.shutdown(Shutdown::Both);
    let _ = to_remote.join();
    let _ = to_client.join();
    Ok(())
}

/// A `rustls` stream cannot be cloned, so one downstream pump thread owns it and
/// every write to the remote. The client's bytes wait in a bounded queue, and
/// the pump's short read timeout is what brings it back to flush them while the
/// remote is quiet.
#[allow(clippy::too_many_arguments)] // the tunnel's whole vocabulary; see relay_* callers
fn relay_remote_tls(
    mut client: TcpStream,
    socket: TcpStream,
    target: &RemoteWsTarget,
    token: Option<&str>,
    head: &str,
    heartbeat_interval: Duration,
    heartbeat_timeout: Duration,
    bridge_stop: Arc<AtomicBool>,
) -> io::Result<()> {
    // A second handle on the same socket, so the watchdog can close it even
    // though the socket itself now belongs to the pump thread.
    let watchdog_socket = match socket.try_clone() {
        Ok(socket) => socket,
        Err(error) => return remote_failure(client, target, "setup", &error),
    };
    let config = match remote_tls_config() {
        Ok(config) => config,
        Err(error) => return remote_failure(client, target, "setup", &error),
    };
    let server_name = match target.server_name() {
        Ok(server_name) => server_name,
        Err(error) => return remote_failure(client, target, "setup", &error),
    };
    let conn = match ClientConnection::new(config, server_name) {
        Ok(conn) => conn,
        Err(error) => {
            let error = io::Error::other(format!("TLS setup failed: {error}"));
            return remote_failure(client, target, "setup", &error);
        }
    };
    let mut stream = StreamOwned::new(conn, socket);

    match remote_upgrade(&mut client, &mut stream, target, token, head) {
        Ok(true) => {}
        Ok(false) => return Ok(()),
        Err(error) => return remote_failure(client, target, "handshake", &error),
    }
    client.set_read_timeout(Some(TUNNEL_IDLE_TIMEOUT))?;
    stream.sock.set_read_timeout(Some(REMOTE_PUMP_POLL))?;

    let done = Arc::new(AtomicBool::new(false));
    let activity = Arc::new(Mutex::new(Instant::now()));
    let client_writer = Arc::new(Mutex::new(client.try_clone()?));
    let queue = Arc::new(ByteQueue::default());
    let boundary = Arc::new(Mutex::new(FrameBoundary::default()));
    let (stop_tx, stop_rx) = mpsc::channel::<io::Result<()>>();

    let mut client_reader = client.try_clone()?;
    let reader_queue = Arc::clone(&queue);
    let reader_activity = Arc::clone(&activity);
    let reader_done = Arc::clone(&done);
    let client_pump = thread::spawn(move || {
        let result = pump_remote_client(
            &mut client_reader,
            &reader_queue,
            &reader_activity,
            &reader_done,
        );
        let _ = stop_tx.send(result);
    });

    spawn_keepalive(
        Arc::clone(&client_writer),
        Arc::clone(&activity),
        Arc::clone(&done),
        vec![client.try_clone()?, watchdog_socket],
        Some(Arc::clone(&boundary)),
        heartbeat_interval,
        heartbeat_timeout,
        bridge_stop,
    );

    let outcome = pump_tls_downstream(
        &mut stream,
        &client_writer,
        &queue,
        &boundary,
        &activity,
        &done,
        &stop_rx,
    );
    // However the tunnel ends, the client pump's read has to come back: closing
    // the client socket is what wakes it.
    done.store(true, Ordering::SeqCst);
    let _ = client.shutdown(Shutdown::Both);
    let _ = client_pump.join();
    outcome
}

/// Client → queue pump for the TLS tunnel. Pushing is bounded, so a remote that
/// stopped reading ends the tunnel instead of making this buffer grow.
fn pump_remote_client(
    reader: &mut TcpStream,
    queue: &ByteQueue,
    activity: &Mutex<Instant>,
    stop: &AtomicBool,
) -> io::Result<()> {
    let mut buffer = [0u8; 8192];
    loop {
        if stop.load(Ordering::SeqCst) {
            return Ok(());
        }
        let read = match reader.read(&mut buffer) {
            Ok(read) => read,
            // A client that vanished, or a socket the watchdog closed, is a
            // clean end rather than a connection failure.
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::UnexpectedEof
                        | io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                ) =>
            {
                return Ok(())
            }
            Err(_) if stop.load(Ordering::SeqCst) => return Ok(()),
            Err(error) => return Err(error),
        };
        if read == 0 {
            return Ok(());
        }
        queue.push(&buffer[..read])?;
        if let Ok(mut last) = activity.lock() {
            *last = Instant::now();
        }
    }
}

/// The single thread that owns the TLS stream: it flushes what the client
/// queued, forwards what the remote sent, and reports the first real failure.
fn pump_tls_downstream(
    stream: &mut (impl Read + Write),
    client_writer: &Mutex<TcpStream>,
    queue: &ByteQueue,
    boundary: &Mutex<FrameBoundary>,
    activity: &Mutex<Instant>,
    stop: &AtomicBool,
    client_stop: &mpsc::Receiver<io::Result<()>>,
) -> io::Result<()> {
    let mut buffer = [0u8; 8192];
    loop {
        if stop.load(Ordering::SeqCst) {
            return Ok(());
        }
        // Whatever the client queued goes out before the read that may block:
        // the short read timeout is what keeps this loop turning.
        let pending = queue.take();
        if !pending.is_empty() {
            stream.write_all(&pending).and_then(|()| stream.flush())?;
            queue.written(pending.len());
            if let Ok(mut last) = activity.lock() {
                *last = Instant::now();
            }
        }
        match client_stop.try_recv() {
            // The client is gone, or its queue overflowed: nothing more to send.
            Ok(result) => return result,
            Err(mpsc::TryRecvError::Empty) => {}
            Err(mpsc::TryRecvError::Disconnected) => return Ok(()),
        }
        match stream.read(&mut buffer) {
            Ok(0) => return Ok(()),
            Ok(read) => {
                let mut guard = client_writer
                    .lock()
                    .map_err(|_| io::Error::other("client writer poisoned"))?;
                guard.write_all(&buffer[..read])?;
                guard.flush()?;
                // Tracked under the writer's lock, which the ping thread also
                // holds before it writes: a heartbeat never lands inside this
                // frame, however the remote split it across reads.
                if let Ok(mut boundary) = boundary.lock() {
                    boundary.feed(&buffer[..read]);
                }
                drop(guard);
                if let Ok(mut last) = activity.lock() {
                    *last = Instant::now();
                }
            }
            // A quiet remote is not an error: the read timeout is the poll.
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                ) => {}
            Err(_) if stop.load(Ordering::SeqCst) => return Ok(()),
            Err(error) => return Err(error),
        }
    }
}

/// Where one remote frame ends, for a relay that forwards raw bytes rather than
/// whole frames. A WebSocket control frame may be injected between frames, but
/// never inside one, so the heartbeat ping consults this before writing; the
/// relay updates it while it holds the client writer's lock.
#[derive(Default)]
struct FrameBoundary {
    /// Payload bytes of the current frame that have not been relayed yet.
    remaining: u64,
    /// Accumulates a frame header: two bytes, plus two or eight for a long
    /// length. Remote frames are unmasked, so there is no mask here.
    header: [u8; 10],
    header_len: usize,
}

impl FrameBoundary {
    fn between_frames(&self) -> bool {
        self.remaining == 0 && self.header_len == 0
    }

    /// Accounts for `data` as it was written to the client.
    fn feed(&mut self, data: &[u8]) {
        let mut index = 0;
        while index < data.len() {
            if self.remaining > 0 {
                let available = (data.len() - index) as u64;
                let take = self.remaining.min(available);
                self.remaining -= take;
                index += take as usize;
                continue;
            }
            self.header[self.header_len] = data[index];
            self.header_len += 1;
            index += 1;
            let length_code = if self.header_len >= 2 {
                self.header[1] & 0x7f
            } else {
                continue;
            };
            let complete = match self.header_len {
                2 => length_code < 126,
                4 => length_code == 126,
                10 => length_code == 127,
                _ => false,
            };
            if complete {
                self.remaining = match length_code {
                    126 => u16::from_be_bytes([self.header[2], self.header[3]]) as u64,
                    // A set top bit is a protocol error the client will report;
                    // until then the stream is simply never between frames.
                    127 => u64::from_be_bytes(
                        self.header[2..10].try_into().expect("eight length bytes"),
                    ),
                    short => short as u64,
                };
                self.header_len = 0;
            }
        }
    }
}

/// Bounded client → remote buffer for the TLS tunnel. Only the client pump
/// pushes and only the downstream pump takes, so the check-and-add is exact
/// without holding the lock across both steps — the same reasoning the stdio
/// queue uses.
#[derive(Default)]
struct ByteQueue {
    bytes: Mutex<Vec<u8>>,
    queued: AtomicUsize,
}

impl ByteQueue {
    fn push(&self, data: &[u8]) -> io::Result<()> {
        let previous = self.queued.load(Ordering::SeqCst);
        if previous.saturating_add(data.len()) > MAX_REMOTE_QUEUE {
            return Err(invalid_data("remote upstream write queue exceeded 4 MiB"));
        }
        self.queued.fetch_add(data.len(), Ordering::SeqCst);
        match self.bytes.lock() {
            Ok(mut bytes) => {
                bytes.extend_from_slice(data);
                Ok(())
            }
            Err(_) => {
                self.queued.fetch_sub(data.len(), Ordering::SeqCst);
                Err(io::Error::other("remote upstream write queue poisoned"))
            }
        }
    }

    fn take(&self) -> Vec<u8> {
        match self.bytes.lock() {
            Ok(mut bytes) => std::mem::take(&mut *bytes),
            Err(_) => Vec::new(),
        }
    }

    /// Returns the room of bytes that actually reached the remote.
    fn written(&self, len: usize) {
        self.queued.fetch_sub(len, Ordering::SeqCst);
    }
}

/// Raw byte relay of one direction of a plaintext tunnel, under the client
/// writer's lock because the heartbeat pings share it.
fn pump_raw<R: Read, W: Write>(
    reader: &mut R,
    writer: &Mutex<W>,
    boundary: &Mutex<FrameBoundary>,
    activity: &Mutex<Instant>,
    stop: &AtomicBool,
) -> io::Result<()> {
    let mut buffer = [0u8; 8192];
    loop {
        if stop.load(Ordering::SeqCst) {
            return Ok(());
        }
        let read = match reader.read(&mut buffer) {
            Ok(0) => return Ok(()),
            Ok(read) => read,
            // A quiet remote is not an error: the read timeout is the poll.
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                        | io::ErrorKind::Interrupted
                ) =>
            {
                continue
            }
            Err(_) if stop.load(Ordering::SeqCst) => return Ok(()),
            Err(error) => return Err(error),
        };
        let mut guard = writer
            .lock()
            .map_err(|_| io::Error::other("client writer poisoned"))?;
        guard.write_all(&buffer[..read])?;
        guard.flush()?;
        // Tracked under the writer's lock, which the ping thread also holds
        // before it writes: a heartbeat never lands inside this frame.
        if let Ok(mut boundary) = boundary.lock() {
            boundary.feed(&buffer[..read]);
        }
        drop(guard);
        if let Ok(mut last) = activity.lock() {
            *last = Instant::now();
        }
    }
}

/// Whether the client's header lines can be forwarded as written. `lines()`
/// already removes the CRLF that ends each line, so a control byte still left in
/// a line is a bare one: written upstream it would begin a line the client never
/// sent, which is response splitting. Every control is refused, tab included —
/// the bridge cannot tell RFC-valid whitespace from a smuggle, and no client of
/// this loopback bridge needs a raw tab in a head.
fn forwarded_head_is_control_free(head: &str) -> bool {
    head.lines()
        .skip(1)
        .all(|line| !line.chars().any(char::is_control))
}

/// Builds the downstream upgrade from the client's own head. The client's
/// `Sec-WebSocket-Key` has to survive, because the remote's accept is computed
/// for it; the bridge's authority replaces the loopback one; and the token is
/// the only thing added. The ticket never leaves the loopback bridge, so every
/// `zoder-ticket.*` protocol item is dropped, and a client-supplied
/// `Authorization` is replaced rather than duplicated.
///
/// Lines are copied verbatim here, so the caller has already refused a head that
/// is not control free: no copy can add a line, and the single `Authorization`
/// written below stays the first and only one.
fn build_remote_head(head: &str, target: &RemoteWsTarget, token: Option<&str>) -> String {
    const TICKET_PREFIX: &str = "zoder-ticket.";
    let mut request = String::with_capacity(head.len() + 64);
    request.push_str("GET ");
    request.push_str(&target.path_and_query);
    request.push_str(" HTTP/1.1\r\n");
    for line in head.lines().skip(1) {
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("host:") {
            request.push_str(&format!("Host: {}\r\n", target.host_header()));
        } else if lower.starts_with("authorization:") {
            continue;
        } else if lower.starts_with("sec-websocket-protocol:") {
            let (_, value) = line.split_once(':').unwrap_or_default();
            let kept: Vec<&str> = value
                .split(',')
                .map(str::trim)
                .filter(|item| !item.is_empty() && !item.starts_with(TICKET_PREFIX))
                .collect();
            if !kept.is_empty() {
                request.push_str(&format!("Sec-WebSocket-Protocol: {}\r\n", kept.join(", ")));
            }
        } else {
            request.push_str(line);
            request.push_str("\r\n");
        }
    }
    if let Some(token) = token {
        request.push_str("Authorization: Bearer ");
        request.push_str(token);
        request.push_str("\r\n");
    }
    request.push_str("\r\n");
    request
}

/// Sends the downstream upgrade and reads the answer. `Ok(true)` means the
/// remote switched protocols and the caller owns the tunnel; `Ok(false)` means a
/// non-101 answer was relayed to the client and the connection is over.
fn remote_upgrade<S: Read + Write>(
    client: &mut TcpStream,
    stream: &mut S,
    target: &RemoteWsTarget,
    token: Option<&str>,
    head: &str,
) -> io::Result<bool> {
    let request = build_remote_head(head, target, token);
    stream.write_all(request.as_bytes())?;
    stream.flush()?;
    let response = read_head_stream(stream)?;
    if head_status(&response) == Some(101) {
        // Verbatim: the accept was computed for the client's key, so nothing
        // here needs rewriting.
        client.write_all(&response)?;
        client.flush()?;
        return Ok(true);
    }
    client.write_all(&response)?;
    let mut body = (&mut *stream).take(MAX_REMOTE_BODY as u64);
    let _ = io::copy(&mut body, client);
    let _ = client.flush();
    Ok(false)
}

/// Reads one HTTP head from a stream that cannot be peeked — a `rustls` stream
/// in particular — one byte at a time, so the tunnel that follows loses nothing
/// to a buffered over-read. Heads are small and this runs once per connection.
fn read_head_stream<R: Read>(stream: &mut R) -> io::Result<Vec<u8>> {
    let mut head = Vec::with_capacity(512);
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if stream.read(&mut byte)? == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "remote upstream closed during the handshake",
            ));
        }
        head.push(byte[0]);
        if head.len() > MAX_HEAD {
            return Err(invalid_data("remote upstream response head too large"));
        }
    }
    Ok(head)
}

/// The status code of a response head, or `None` when it is not an HTTP one.
fn head_status(head: &[u8]) -> Option<u16> {
    let text = String::from_utf8_lossy(head);
    text.lines().next()?.split_whitespace().nth(1)?.parse().ok()
}

/// Move task_execution tool-notification data into a goose session update so
/// the client receives one native event instead of re-parsing tool metadata.
fn lift_subagent_task(payload: &str) -> Option<(String, Option<String>)> {
    let mut value: Value = serde_json::from_str(payload).ok()?;
    let session_id = value
        .pointer("/params/sessionId")
        .and_then(Value::as_str)?
        .to_string();
    let tool_call_id = value
        .pointer("/params/update/toolCallId")
        .and_then(Value::as_str)?
        .to_string();
    let data = value.pointer("/params/update/_meta/toolNotification/params/data")?;
    if data.get("type").and_then(Value::as_str) != Some("task_execution") {
        return None;
    }
    let event = data.clone();

    if let Some(meta) = value
        .pointer_mut("/params/update/_meta")
        .and_then(Value::as_object_mut)
    {
        meta.remove("toolNotification");
        if meta.is_empty() {
            if let Some(update) = value
                .pointer_mut("/params/update")
                .and_then(Value::as_object_mut)
            {
                update.remove("_meta");
            }
        }
    }

    let native = json!({
        "jsonrpc": "2.0",
        "method": "_goose/unstable/session/update",
        "params": {
            "sessionId": session_id,
            "update": {
                "sessionUpdate": "subagent_task",
                "parentToolCallId": tool_call_id,
                "event": event,
            }
        }
    });
    Some((value.to_string(), Some(native.to_string())))
}

fn write_server_text_frame(writer: &mut impl Write, payload: &[u8]) -> io::Result<()> {
    let length = payload.len();
    if length < 126 {
        writer.write_all(&[0x81, length as u8])?;
    } else if length <= u16::MAX as usize {
        writer.write_all(&[0x81, 126, (length >> 8) as u8, length as u8])?;
    } else {
        writer.write_all(&[0x81, 127])?;
        writer.write_all(&(length as u64).to_be_bytes())?;
    }
    writer.write_all(payload)
}

fn write_server_control_frame(
    writer: &mut impl Write,
    opcode: u8,
    payload: &[u8],
) -> io::Result<()> {
    if payload.len() > 125 {
        return Err(invalid_data("control frame payload exceeds 125 bytes"));
    }
    writer.write_all(&[0x80 | opcode, payload.len() as u8])?;
    writer.write_all(payload)
}

fn relay_server_frames(
    mut reader: BufReader<TcpStream>,
    writer: Arc<Mutex<TcpStream>>,
    activity: Arc<Mutex<Instant>>,
) -> io::Result<()> {
    const MAX_FRAME: u64 = 64 * 1024 * 1024;
    loop {
        let mut first = [0u8; 2];
        reader.read_exact(&mut first)?;
        let length_code = first[1] & 0x7f;
        let mut header = first.to_vec();
        let payload_len = match length_code {
            126 => {
                let mut extended = [0u8; 2];
                reader.read_exact(&mut extended)?;
                header.extend_from_slice(&extended);
                u16::from_be_bytes(extended) as u64
            }
            127 => {
                let mut extended = [0u8; 8];
                reader.read_exact(&mut extended)?;
                header.extend_from_slice(&extended);
                u64::from_be_bytes(extended)
            }
            value => value as u64,
        };
        if payload_len > MAX_FRAME {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "websocket frame too large",
            ));
        }

        let opcode = first[0] & 0x0f;
        let fin = first[0] & 0x80 != 0;
        if opcode == 0x1 && fin {
            let mut payload = vec![0u8; payload_len as usize];
            reader.read_exact(&mut payload)?;
            let lifted = std::str::from_utf8(&payload)
                .ok()
                .and_then(lift_subagent_task);
            let mut guard = writer
                .lock()
                .map_err(|_| io::Error::other("client writer poisoned"))?;
            match lifted {
                Some((message, native)) => {
                    write_server_text_frame(&mut *guard, message.as_bytes())?;
                    if let Some(native) = native {
                        write_server_text_frame(&mut *guard, native.as_bytes())?;
                    }
                }
                None => {
                    guard.write_all(&header)?;
                    guard.write_all(&payload)?;
                }
            }
            guard.flush()?;
            drop(guard);
        } else {
            let mut guard = writer
                .lock()
                .map_err(|_| io::Error::other("client writer poisoned"))?;
            guard.write_all(&header)?;
            let mut remaining = payload_len;
            let mut buffer = [0u8; 8192];
            while remaining > 0 {
                let take = remaining.min(buffer.len() as u64) as usize;
                let read = reader.read(&mut buffer[..take])?;
                if read == 0 {
                    return Err(io::Error::new(
                        io::ErrorKind::UnexpectedEof,
                        "websocket frame truncated",
                    ));
                }
                guard.write_all(&buffer[..read])?;
                remaining -= read as u64;
            }
            guard.flush()?;
            drop(guard);
        }
        if let Ok(mut last) = activity.lock() {
            *last = Instant::now();
        }
    }
}

/// One client heartbeat plus idle watchdog, shared by every upstream kind: the
/// ping thread keeps the connection warm, and the watchdog closes it when
/// neither side has moved anything for `heartbeat_timeout`. Both threads are
/// detached, exactly as the sidecar tunnel always ran them.
///
/// `ping_gate` is for the upstreams that forward raw bytes: a ping may not cut
/// into a frame the remote is still streaming, so the ping is only written
/// between frames. The sidecar and stdio paths write whole frames while holding
/// the writer's lock and pass `None`.
#[allow(clippy::too_many_arguments)] // every tunnel passes the same set
fn spawn_keepalive(
    writer: Arc<Mutex<TcpStream>>,
    activity: Arc<Mutex<Instant>>,
    done: Arc<AtomicBool>,
    idle_sockets: Vec<TcpStream>,
    ping_gate: Option<Arc<Mutex<FrameBoundary>>>,
    heartbeat_interval: Duration,
    heartbeat_timeout: Duration,
    bridge_stop: Arc<AtomicBool>,
) {
    let ping_done = Arc::clone(&done);
    thread::spawn(move || loop {
        thread::sleep(heartbeat_interval);
        if ping_done.load(Ordering::SeqCst) {
            return;
        }
        let Ok(mut writer) = writer.lock() else {
            return;
        };
        // Read under the writer's lock, so the state matches the bytes already
        // on the wire: the relay updates it inside the same critical section.
        if let Some(gate) = &ping_gate {
            let between = gate
                .lock()
                .map(|gate| gate.between_frames())
                .unwrap_or(false);
            if !between {
                continue;
            }
        }
        if writer.write_all(&[0x89, 0x00]).is_err() || writer.flush().is_err() {
            return;
        }
    });

    thread::spawn(move || {
        let check = (heartbeat_timeout / 3).max(Duration::from_millis(20));
        loop {
            thread::sleep(check);
            if done.load(Ordering::SeqCst) {
                return;
            }
            let idle = activity
                .lock()
                .map(|last| last.elapsed())
                .unwrap_or_default();
            // Two reasons to reap a live tunnel: it went silent, or the bridge it
            // belongs to was dropped. The second is what makes `Drop` reach an
            // established connection instead of only the listener. It matters most
            // for the WebSocket transport, whose upstream is an agent this app never
            // spawned: no `supervisor.stop()` and no `child.kill()` can reach it, so
            // before the stop flag was wired in here a retired runtime left its
            // tunnel relaying ACP traffic indefinitely. The bound is one `check`
            // tick -- `heartbeat_timeout / 3`, 30s in production -- where the
            // previous bound was "until the peer or the WebView gave up".
            if idle >= heartbeat_timeout || bridge_stop.load(Ordering::SeqCst) {
                // Flag the teardown before the sockets go: a pump that then sees
                // the socket fail reads a `done` tunnel and ends neutrally,
                // instead of blaming the child or the connection.
                done.store(true, Ordering::SeqCst);
                for socket in &idle_sockets {
                    let _ = socket.shutdown(Shutdown::Both);
                }
                return;
            }
        }
    });
}

/// A frame decoded from the WebView. Text frames are reassembled inside
/// [`ClientFrames`], so a caller only ever sees a whole message.
#[derive(Debug, PartialEq, Eq)]
enum ClientFrame {
    Text(Vec<u8>),
    Ping(Vec<u8>),
    Pong,
    Close(Vec<u8>),
}

/// Decodes masked client frames. The WebView is the only client, so everything a
/// browser could not send anyway (an unmasked frame, a binary payload, reserved
/// bits) is a protocol error instead of something to tolerate.
struct ClientFrames<R> {
    reader: R,
    /// Accumulates a text message that arrives in several fragments.
    message: Vec<u8>,
    fragmented: bool,
}

impl<R: Read> ClientFrames<R> {
    fn new(reader: R) -> Self {
        Self {
            reader,
            message: Vec::new(),
            fragmented: false,
        }
    }

    /// The next complete message, or the next control frame. Fragments are
    /// consumed here; control frames may arrive in the middle of a message.
    fn next_frame(&mut self) -> io::Result<ClientFrame> {
        loop {
            let mut header = [0u8; 2];
            self.reader.read_exact(&mut header)?;
            if header[0] & 0x70 != 0 {
                return Err(invalid_data("client frame sets reserved bits"));
            }
            let fin = header[0] & 0x80 != 0;
            let opcode = header[0] & 0x0f;
            if header[1] & 0x80 == 0 {
                return Err(invalid_data("client frame is not masked"));
            }
            let length = match (header[1] & 0x7f) as u64 {
                126 => {
                    let mut extended = [0u8; 2];
                    self.reader.read_exact(&mut extended)?;
                    u16::from_be_bytes(extended) as u64
                }
                127 => {
                    let mut extended = [0u8; 8];
                    self.reader.read_exact(&mut extended)?;
                    let length = u64::from_be_bytes(extended);
                    // RFC 6455 §5.2: the 64-bit form must leave the most
                    // significant bit clear.
                    if length & (1 << 63) != 0 {
                        return Err(invalid_data(
                            "client frame sets the most significant length bit",
                        ));
                    }
                    length
                }
                short => short,
            };
            let mut mask = [0u8; 4];
            self.reader.read_exact(&mut mask)?;

            if opcode >= 0x8 {
                if !fin || length > 125 {
                    return Err(invalid_data(
                        "client control frame is fragmented or oversized",
                    ));
                }
                let mut payload = Vec::new();
                read_masked(&mut self.reader, length, &mask, &mut payload)?;
                return match opcode {
                    0x8 => Ok(ClientFrame::Close(payload)),
                    0x9 => Ok(ClientFrame::Ping(payload)),
                    0xa => Ok(ClientFrame::Pong),
                    _ => Err(invalid_data("client sent an unknown control frame")),
                };
            }

            match opcode {
                0x1 if !self.fragmented => self.message.clear(),
                0x1 => {
                    return Err(invalid_data(
                        "client started a message before finishing the previous one",
                    ))
                }
                0x0 if self.fragmented => {}
                0x0 => return Err(invalid_data("client sent a continuation without a message")),
                0x2 => return Err(invalid_data("client sent a binary frame")),
                _ => return Err(invalid_data("client sent an unknown frame")),
            }
            // The cap is on the whole message and applies before the payload is
            // read, so an oversized frame is never allocated. The frame length is
            // attacker controlled, so the single-frame rejection comes first and
            // the running total is added with checked arithmetic.
            if length > MAX_STDIO_MESSAGE as u64 {
                return Err(invalid_data("client message exceeds 8 MiB"));
            }
            let total = usize::try_from(length)
                .ok()
                .and_then(|length| self.message.len().checked_add(length));
            if !matches!(total, Some(total) if total <= MAX_STDIO_MESSAGE) {
                return Err(invalid_data("client message exceeds 8 MiB"));
            }
            read_masked(&mut self.reader, length, &mask, &mut self.message)?;
            if fin {
                self.fragmented = false;
                return Ok(ClientFrame::Text(std::mem::take(&mut self.message)));
            }
            self.fragmented = true;
        }
    }
}

/// Reads `length` masked payload bytes of one frame into `sink`, unmasking them
/// in place. The mask index restarts at every frame, as RFC 6455 requires.
fn read_masked(
    reader: &mut impl Read,
    length: u64,
    mask: &[u8; 4],
    sink: &mut Vec<u8>,
) -> io::Result<()> {
    // Belt and braces: a frame length must never reach `resize` without having
    // been bounded first, so the arithmetic here is exact and capped too.
    let end = usize::try_from(length)
        .ok()
        .and_then(|length| sink.len().checked_add(length))
        .filter(|end| *end <= MAX_STDIO_MESSAGE)
        .ok_or_else(|| invalid_data("client frame length exceeds 8 MiB"))?;
    let start = sink.len();
    sink.resize(end, 0);
    let length = end - start;
    let mut position = 0usize;
    while position < length {
        let read = reader.read(&mut sink[start + position..end])?;
        if read == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "client frame is truncated",
            ));
        }
        for (offset, byte) in sink[start + position..start + position + read]
            .iter_mut()
            .enumerate()
        {
            *byte ^= mask[(position + offset) % 4];
        }
        position += read;
    }
    Ok(())
}

/// One WebSocket text message must be exactly one NDJSON line: a single trailing
/// newline is tolerated, an embedded line break is a framing error because the
/// child would read it as a second JSON-RPC message.
fn ndjson_line(mut payload: Vec<u8>) -> io::Result<Vec<u8>> {
    if payload.last() == Some(&b'\n') {
        payload.pop();
        if payload.last() == Some(&b'\r') {
            payload.pop();
        }
    }
    if payload.iter().any(|byte| *byte == b'\n' || *byte == b'\r') {
        return Err(invalid_data("client message is not a single NDJSON line"));
    }
    Ok(payload)
}

/// Bounded hand-off between the client reader and the child-stdin writer. The
/// cap is what a child that stopped reading can make the tunnel buffer; beyond
/// it the tunnel ends instead of growing.
struct WriteQueue {
    sender: mpsc::Sender<Vec<u8>>,
    queued: Arc<AtomicUsize>,
}

impl WriteQueue {
    /// Only the client reader thread pushes, so the read-modify-write is exact
    /// without a lock.
    fn push(&self, mut line: Vec<u8>) -> io::Result<()> {
        line.push(b'\n');
        let length = line.len();
        let previous = self.queued.fetch_add(length, Ordering::SeqCst);
        // The cap is on the backlog, not on one line: a single message may use
        // the whole per-message budget while the queue is empty, and a child
        // that stopped reading still cannot make the tunnel buffer past 4 MiB.
        if previous > 0 && previous.saturating_add(length) > MAX_STDIO_QUEUE {
            self.queued.fetch_sub(length, Ordering::SeqCst);
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "stdio upstream write queue exceeded 4 MiB",
            ));
        }
        if self.sender.send(line).is_err() {
            self.queued.fetch_sub(length, Ordering::SeqCst);
            return Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "stdio upstream stdin writer stopped",
            ));
        }
        Ok(())
    }
}

/// Drains queued NDJSON lines into the child's stdin. Returns the pipe so the
/// tunnel can put it back; the error is only set when the child stopped reading,
/// because a closed queue just means the tunnel is ending.
fn write_child_stdin<W: Write>(
    mut stdin: W,
    queue: mpsc::Receiver<Vec<u8>>,
    queued: Arc<AtomicUsize>,
) -> (W, io::Result<()>) {
    while let Ok(line) = queue.recv() {
        let written = stdin.write_all(&line).and_then(|()| stdin.flush());
        queued.fetch_sub(line.len(), Ordering::SeqCst);
        if let Err(error) = written {
            return (stdin, Err(error));
        }
    }
    (stdin, Ok(()))
}

/// Decodes client frames until the client closes, the tunnel is torn down, or a
/// frame violates the protocol.
fn pump_client_frames<R: Read, W: Write>(
    frames: &mut ClientFrames<R>,
    writer: &Mutex<W>,
    queue: &WriteQueue,
    activity: &Mutex<Instant>,
    stop: &AtomicBool,
) -> io::Result<()> {
    loop {
        if stop.load(Ordering::SeqCst) {
            return Ok(());
        }
        let frame = match frames.next_frame() {
            Ok(frame) => frame,
            // A client that vanished without a close frame is still gone, and so
            // is a socket the watchdog closed or a read that hit the idle
            // timeout: neither is a connection failure.
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::UnexpectedEof
                        | io::ErrorKind::WouldBlock
                        | io::ErrorKind::TimedOut
                ) =>
            {
                return Ok(())
            }
            // The read can also fail outright once the watchdog shut the socket
            // down; the stop flag is what tells the two apart.
            Err(_) if stop.load(Ordering::SeqCst) => return Ok(()),
            Err(error) => return Err(error),
        };
        // Any frame from the client counts as activity, the same way every byte
        // of the sidecar tunnel does.
        if let Ok(mut last) = activity.lock() {
            *last = Instant::now();
        }
        match frame {
            ClientFrame::Text(payload) => queue.push(ndjson_line(payload)?)?,
            ClientFrame::Ping(payload) => {
                let mut guard = writer
                    .lock()
                    .map_err(|_| io::Error::other("client writer poisoned"))?;
                write_server_control_frame(&mut *guard, 0xa, &payload)?;
                guard.flush()?;
            }
            ClientFrame::Pong => {}
            ClientFrame::Close(payload) => {
                if let Ok(mut guard) = writer.lock() {
                    // Echo the peer's close so both sides agree on the reason.
                    let _ = write_server_control_frame(&mut *guard, 0x8, &payload);
                    let _ = guard.flush();
                }
                return Ok(());
            }
        }
    }
}

/// Turns the child's NDJSON lines into unmasked text frames. `goose`'s
/// `lift_subagent_task` rewrite is deliberately not applied: it munges goose
/// metadata, and an external child agent is not goose.
///
/// `wait_for_data` is what makes the blocking pipe read interruptible while the
/// child is quiet; tests pass a closure that is always ready.
fn pump_child_lines<R: Read, W: Write>(
    reader: &mut R,
    writer: &Mutex<W>,
    stop: &AtomicBool,
    activity: &Mutex<Instant>,
    wait_for_data: impl Fn(&R) -> io::Result<bool>,
) -> io::Result<()> {
    let mut pending: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        if stop.load(Ordering::SeqCst) {
            return Ok(());
        }
        if !wait_for_data(reader)? {
            thread::sleep(PIPE_POLL);
            continue;
        }
        let read = reader.read(&mut chunk)?;
        if read == 0 {
            // A last line without its terminator is a half line: dropped, the
            // same rule a truncated JSON-RPC message gets.
            return Ok(());
        }
        pending.extend_from_slice(&chunk[..read]);
        let mut start = 0;
        let mut lines: Vec<Vec<u8>> = Vec::new();
        while let Some(offset) = pending[start..].iter().position(|byte| *byte == b'\n') {
            let end = start + offset;
            let mut line = pending[start..end].to_vec();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            start = end + 1;
            if !line.is_empty() {
                lines.push(line);
            }
        }
        pending.drain(..start);
        for line in lines {
            let mut guard = writer
                .lock()
                .map_err(|_| io::Error::other("client writer poisoned"))?;
            write_server_text_frame(&mut *guard, &line)?;
            guard.flush()?;
            drop(guard);
            if let Ok(mut last) = activity.lock() {
                *last = Instant::now();
            }
        }
        // A line that never terminates may still not grow past the cap.
        if pending.len() > MAX_STDIO_MESSAGE {
            return Err(invalid_data("stdio upstream line exceeds 8 MiB"));
        }
    }
}

/// Whether the child's stdout has bytes waiting. A pipe has no read timeout, so
/// the child → client pump polls readiness instead of blocking inside a read:
/// that is what lets a client disconnect end the pump while the child is quiet.
#[cfg(windows)]
fn pipe_has_data(stdout: &BufReader<ChildStdout>) -> io::Result<bool> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{ERROR_BROKEN_PIPE, ERROR_PIPE_NOT_CONNECTED};
    use windows_sys::Win32::System::Pipes::PeekNamedPipe;

    let mut available = 0u32;
    // SAFETY: the pipe handle outlives the call and every out-pointer is valid.
    let peeked = unsafe {
        PeekNamedPipe(
            stdout.get_ref().as_raw_handle() as _,
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            &mut available,
            std::ptr::null_mut(),
        )
    };
    if peeked != 0 {
        return Ok(available > 0);
    }
    let error = io::Error::last_os_error();
    match error.raw_os_error().map(|code| code as u32) {
        // The child closed its stdout: report ready so the read sees the end.
        Some(ERROR_BROKEN_PIPE) | Some(ERROR_PIPE_NOT_CONNECTED) => Ok(true),
        _ => Err(error),
    }
}

#[cfg(not(windows))]
fn pipe_has_data(_stdout: &BufReader<ChildStdout>) -> io::Result<bool> {
    Ok(true)
}

fn invalid_data(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.to_string())
}

/// The RFC 6455 §4.2.2 handshake answer for a client key.
fn accept_key(key: &str) -> String {
    const GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    let mut input = String::with_capacity(key.len() + GUID.len());
    input.push_str(key);
    input.push_str(GUID);
    BASE64.encode(sha1(input.as_bytes()))
}

/// RFC 6455 §4.1: the key is base64 for exactly 16 random bytes.
fn is_valid_ws_key(key: &str) -> bool {
    BASE64
        .decode(key.trim())
        .is_ok_and(|bytes| bytes.len() == 16)
}

/// SHA-1, needed only for the WebSocket accept key. This is protocol plumbing,
/// not a security boundary: the run ticket stays the thing that authorizes a
/// connection, and no new dependency is worth pulling in for one handshake.
struct Sha1 {
    state: [u32; 5],
    length: u64,
    buffer: [u8; 64],
    buffered: usize,
}

impl Sha1 {
    fn new() -> Self {
        Self {
            state: [
                0x6745_2301,
                0xefcd_ab89,
                0x98ba_dcfe,
                0x1032_5476,
                0xc3d2_e1f0,
            ],
            length: 0,
            buffer: [0u8; 64],
            buffered: 0,
        }
    }

    fn update(&mut self, mut data: &[u8]) {
        self.length = self.length.wrapping_add(data.len() as u64);
        if self.buffered > 0 {
            let take = (64 - self.buffered).min(data.len());
            self.buffer[self.buffered..self.buffered + take].copy_from_slice(&data[..take]);
            self.buffered += take;
            data = &data[take..];
            if self.buffered == 64 {
                let block = self.buffer;
                self.compress(&block);
                self.buffered = 0;
            }
        }
        while data.len() >= 64 {
            let (block, rest) = data.split_at(64);
            self.compress(block.try_into().expect("64-byte block"));
            data = rest;
        }
        if !data.is_empty() {
            self.buffer[..data.len()].copy_from_slice(data);
            self.buffered = data.len();
        }
    }

    fn finish(mut self) -> [u8; 20] {
        // The bit count is read before the padding changes the length.
        let bits = self.length.wrapping_mul(8);
        self.update(&[0x80]);
        while self.buffered != 56 {
            self.update(&[0x00]);
        }
        self.update(&bits.to_be_bytes());
        let mut digest = [0u8; 20];
        for (index, word) in self.state.iter().enumerate() {
            digest[index * 4..index * 4 + 4].copy_from_slice(&word.to_be_bytes());
        }
        digest
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut words = [0u32; 80];
        for (index, chunk) in block.as_chunks::<4>().0.iter().enumerate() {
            words[index] = u32::from_be_bytes(*chunk);
        }
        for index in 16..80 {
            words[index] =
                (words[index - 3] ^ words[index - 8] ^ words[index - 14] ^ words[index - 16])
                    .rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = self.state;
        for (index, word) in words.iter().enumerate() {
            let (f, k) = match index {
                0..=19 => ((b & c) | (!b & d), 0x5a82_7999),
                20..=39 => (b ^ c ^ d, 0x6ed9_eba1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8f1b_bcdc),
                _ => (b ^ c ^ d, 0xca62_c1d6),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(*word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        for (state, value) in self.state.iter_mut().zip([a, b, c, d, e]) {
            *state = state.wrapping_add(value);
        }
    }
}

fn sha1(data: &[u8]) -> [u8; 20] {
    let mut hasher = Sha1::new();
    hasher.update(data);
    hasher.finish()
}

fn rewrite_head(
    head: &str,
    upstream_port: u16,
    secret: &str,
    strip_protocol: Option<&str>,
) -> String {
    let mut rewritten = String::new();
    for (index, line) in head.lines().enumerate() {
        if index == 0 {
            rewritten.push_str("GET /acp?token=");
            rewritten.push_str(secret);
            rewritten.push_str(" HTTP/1.1\r\n");
            continue;
        }
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("host:") {
            rewritten.push_str(&format!("Host: 127.0.0.1:{upstream_port}\r\n"));
        } else if lower.starts_with("sec-websocket-protocol:") {
            let (_, value) = line.split_once(':').unwrap_or_default();
            let kept: Vec<&str> = value
                .split(',')
                .map(str::trim)
                .filter(|item| !item.is_empty())
                .filter(|item| Some(*item) != strip_protocol)
                .collect();
            if !kept.is_empty() {
                rewritten.push_str(&format!("Sec-WebSocket-Protocol: {}\r\n", kept.join(", ")));
            }
        } else {
            rewritten.push_str(line);
            rewritten.push_str("\r\n");
        }
    }
    rewritten.push_str("\r\n");
    rewritten
}

fn with_subprotocol(head: &str, protocol: &str) -> String {
    match head.find("\r\n\r\n") {
        Some(index) => format!(
            "{}\r\nSec-WebSocket-Protocol: {}{}",
            &head[..index],
            protocol,
            &head[index..]
        ),
        None => head.to_string(),
    }
}

fn respond(mut stream: TcpStream, status: u16, reason: &str, body: &[u8]) -> io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()
}

fn read_head(stream: &mut TcpStream) -> io::Result<String> {
    let mut header = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        let available = stream.peek(&mut chunk)?;
        if available == 0 {
            break;
        }
        let search_from = header.len().saturating_sub(3);
        let appended_at = header.len();
        header.extend_from_slice(&chunk[..available]);
        if let Some(position) = header[search_from..]
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
        {
            let end = search_from + position + 4;
            let consume = end - appended_at;
            let mut scratch = vec![0u8; consume];
            stream.read_exact(&mut scratch)?;
            return Ok(String::from_utf8_lossy(&header[..end]).into_owned());
        }
        stream.read_exact(&mut chunk[..available])?;
        if header.len() > MAX_HEAD {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "request head too large",
            ));
        }
    }
    Ok(String::from_utf8_lossy(&header).into_owned())
}

fn query_param<'a>(target: &'a str, name: &str) -> Option<&'a str> {
    let (_, query) = target.split_once('?')?;
    for pair in query.split('&') {
        if let Some((key, value)) = pair.split_once('=') {
            if key == name {
                return Some(value);
            }
        }
    }
    None
}

fn ticket_from_protocol(head: &str) -> Option<(&str, &str)> {
    const PREFIX: &str = "zoder-ticket.";
    let value = header_value(head, "sec-websocket-protocol")?;
    for item in value.split(',') {
        let item = item.trim();
        if let Some(ticket) = item.strip_prefix(PREFIX) {
            if !ticket.is_empty() {
                return Some((ticket, item));
            }
        }
    }
    None
}

fn is_websocket_upgrade(head: &str) -> bool {
    let upgrade =
        header_value(head, "upgrade").is_some_and(|value| value.eq_ignore_ascii_case("websocket"));
    let connection = header_value(head, "connection").is_some_and(|value| {
        value
            .split(',')
            .any(|token| token.trim().eq_ignore_ascii_case("upgrade"))
    });
    upgrade && connection
}

fn header_value<'a>(head: &'a str, name: &str) -> Option<&'a str> {
    head.lines().find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim().eq_ignore_ascii_case(name).then(|| value.trim())
    })
}

fn constant_time_eq(left: &str, right: &str) -> bool {
    let left = left.as_bytes();
    let right = right.as_bytes();
    if left.len() != right.len() {
        return false;
    }
    left.iter()
        .zip(right)
        .fold(0u8, |acc, (a, b)| acc | (a ^ b))
        == 0
}

#[cfg(windows)]
fn enable_keepalive(stream: &TcpStream, idle_secs: u32, interval_secs: u32) {
    use std::os::windows::io::AsRawSocket;
    use windows_sys::Win32::Networking::WinSock::{tcp_keepalive, WSAIoctl, SIO_KEEPALIVE_VALS};

    let alive = tcp_keepalive {
        onoff: 1,
        keepalivetime: idle_secs * 1000,
        keepaliveinterval: interval_secs * 1000,
    };
    let mut returned = 0u32;
    // SAFETY: the socket handle is live, `alive` matches tcp_keepalive with its
    // exact size, and all out-pointers are valid for the call.
    unsafe {
        WSAIoctl(
            stream.as_raw_socket() as _,
            SIO_KEEPALIVE_VALS,
            &alive as *const _ as *const _,
            std::mem::size_of::<tcp_keepalive>() as u32,
            std::ptr::null_mut(),
            0,
            &mut returned,
            std::ptr::null_mut(),
            None,
        );
    }
}

#[cfg(not(windows))]
fn enable_keepalive(_stream: &TcpStream, _idle_secs: u32, _interval_secs: u32) {}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn read_test_head(stream: &mut TcpStream) -> String {
        let mut bytes = Vec::new();
        let mut byte = [0u8; 1];
        while !bytes.ends_with(b"\r\n\r\n") {
            stream.read_exact(&mut byte).unwrap();
            bytes.push(byte[0]);
        }
        String::from_utf8(bytes).unwrap()
    }

    fn handshake(port: u16, ticket: &str) -> String {
        format!(
            "GET /acp?token={ticket} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
        )
    }

    fn server_frame(payload: &[u8]) -> Vec<u8> {
        assert!(payload.len() < 126);
        let mut frame = vec![0x81, payload.len() as u8];
        frame.extend_from_slice(payload);
        frame
    }

    fn read_server_frame(stream: &mut TcpStream) -> Vec<u8> {
        let mut header = [0u8; 2];
        stream.read_exact(&mut header).unwrap();
        assert_eq!(header[0], 0x81);
        let mut payload = vec![0u8; header[1] as usize];
        stream.read_exact(&mut payload).unwrap();
        payload
    }

    #[test]
    fn forwards_handshake_with_the_sidecar_secret() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(String::new()));
        let seen_in_thread = Arc::clone(&seen);
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            *seen_in_thread.lock().unwrap() = read_test_head(&mut conn);
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
            let mut ping = [0u8; 4];
            conn.read_exact(&mut ping).unwrap();
            assert_eq!(&ping, b"ping");
            conn.write_all(&server_frame(b"pong")).unwrap();
            conn.flush().unwrap();
        });

        let proxy = AcpBridge::start(
            Arc::new(AtomicU16::new(upstream_port)),
            "sidecar-secret".to_string(),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        client.write_all(b"ping").unwrap();
        assert_eq!(read_server_frame(&mut client), b"pong");
        server.join().unwrap();

        let head = seen.lock().unwrap().clone();
        assert!(
            head.starts_with("GET /acp?token=sidecar-secret HTTP/1.1"),
            "{head}"
        );
        assert!(
            head.contains(&format!("Host: 127.0.0.1:{upstream_port}")),
            "{head}"
        );
        assert!(!head.contains(&proxy.ticket), "{head}");
    }

    #[test]
    fn keeps_the_tunnel_open_across_idle_gaps() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let _ = read_test_head(&mut conn);
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
            for _ in 0..2 {
                let mut ping = [0u8; 4];
                conn.read_exact(&mut ping).unwrap();
                assert_eq!(&ping, b"ping");
                conn.write_all(&server_frame(b"pong")).unwrap();
                conn.flush().unwrap();
            }
        });

        let proxy = AcpBridge::start(
            Arc::new(AtomicU16::new(upstream_port)),
            "sidecar-secret".to_string(),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");

        client.write_all(b"ping").unwrap();
        assert_eq!(read_server_frame(&mut client), b"pong");

        // Regression guard: accepted sockets must not inherit the listener's
        // nonblocking mode, which made an idle gap tear down the tunnel.
        thread::sleep(Duration::from_millis(400));
        client.write_all(b"ping").unwrap();
        assert_eq!(read_server_frame(&mut client), b"pong");
        server.join().unwrap();
    }

    #[test]
    fn accepts_the_ticket_from_a_subprotocol_and_strips_it() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(String::new()));
        let seen_in_thread = Arc::clone(&seen);
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let head = read_test_head(&mut conn);
            *seen_in_thread.lock().unwrap() = head;
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
        });

        let proxy = AcpBridge::start(
            Arc::new(AtomicU16::new(upstream_port)),
            "sidecar-secret".to_string(),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        let request = format!(
            "GET /acp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: zoder-ticket.{}\r\n\r\n",
            proxy.port, proxy.ticket
        );
        client.write_all(request.as_bytes()).unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        server.join().unwrap();

        let head = seen.lock().unwrap().clone();
        assert!(
            head.starts_with("GET /acp?token=sidecar-secret HTTP/1.1"),
            "{head}"
        );
        assert!(
            !head.to_ascii_lowercase().contains("zoder-ticket"),
            "{head}"
        );
        assert!(!head.contains(&proxy.ticket), "{head}");
    }

    #[test]
    fn echoes_the_ticket_subprotocol_back_to_the_client() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let _ = read_test_head(&mut conn);
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
        });

        let proxy = AcpBridge::start(
            Arc::new(AtomicU16::new(upstream_port)),
            "sidecar-secret".to_string(),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        let protocol = format!("zoder-ticket.{}", proxy.ticket);
        let request = format!(
            "GET /acp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: {protocol}\r\n\r\n",
            proxy.port
        );
        client.write_all(request.as_bytes()).unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        assert!(
            response.to_ascii_lowercase().contains(&format!(
                "sec-websocket-protocol: {}",
                protocol.to_ascii_lowercase()
            )),
            "{response}"
        );
        server.join().unwrap();
    }

    #[test]
    fn pings_the_client_and_closes_an_unresponsive_tunnel() {
        let upstream = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let upstream_port = upstream.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut conn, _) = upstream.accept().unwrap();
            let _ = read_test_head(&mut conn);
            conn.write_all(
                b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
            )
            .unwrap();
            let mut byte = [0u8; 1];
            let _ = conn.read(&mut byte);
        });

        let proxy = AcpBridge::start_with(
            Upstream::Sidecar {
                port: Arc::new(AtomicU16::new(upstream_port)),
                secret: "sidecar-secret".to_string(),
            },
            Duration::from_millis(50),
            Duration::from_millis(200),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_millis(200)))
            .unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");

        let deadline = Instant::now() + Duration::from_secs(2);
        let mut saw_ping = false;
        let mut buffer = [0u8; 16];
        loop {
            match client.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => {
                    if read >= 2 && buffer[0] == 0x89 {
                        saw_ping = true;
                    }
                }
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                    ) =>
                {
                    if Instant::now() >= deadline {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        assert!(saw_ping, "proxy never sent a WebSocket ping");
        server.join().unwrap();
    }

    #[test]
    fn rejects_a_bad_ticket_before_reaching_upstream() {
        let proxy =
            AcpBridge::start(Arc::new(AtomicU16::new(1)), "sidecar-secret".to_string()).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(handshake(proxy.port, "wrong").as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 403"), "{response}");
    }

    #[test]
    fn rejects_plain_http_requests() {
        let proxy =
            AcpBridge::start(Arc::new(AtomicU16::new(1)), "sidecar-secret".to_string()).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(
                format!(
                    "GET /acp?token={} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
                    proxy.ticket, proxy.port
                )
                .as_bytes(),
            )
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 400"), "{response}");
    }

    #[test]
    fn lifts_task_execution_into_a_native_session_event() {
        let payload = json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "s1",
                "update": {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": "t1",
                    "status": "in_progress",
                    "_meta": {
                        "toolNotification": {
                            "type": "message",
                            "params": {
                                "data": {
                                    "type": "task_execution",
                                    "subtype": "tasks_update",
                                    "stats": { "total": 1, "completed": 0 },
                                    "tasks": []
                                }
                            }
                        }
                    }
                }
            }
        })
        .to_string();

        let (message, native) = lift_subagent_task(&payload).expect("lifted");
        let message: Value = serde_json::from_str(&message).unwrap();
        assert!(message
            .pointer("/params/update/_meta/toolNotification")
            .is_none());

        let native: Value = serde_json::from_str(&native.expect("native event")).unwrap();
        assert_eq!(native["method"], "_goose/unstable/session/update");
        assert_eq!(native["params"]["update"]["sessionUpdate"], "subagent_task");
        assert_eq!(native["params"]["update"]["parentToolCallId"], "t1");
        assert_eq!(
            native["params"]["update"]["event"]["subtype"],
            "tasks_update"
        );
    }

    #[test]
    fn leaves_other_tool_notifications_alone() {
        let payload = json!({
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "s1",
                "update": {
                    "sessionUpdate": "tool_call_update",
                    "toolCallId": "t1",
                    "_meta": {
                        "toolNotification": {
                            "type": "message",
                            "params": {
                                "data": { "type": "subagent_tool_request" }
                            }
                        }
                    }
                }
            }
        })
        .to_string();

        assert!(lift_subagent_task(&payload).is_none());
    }

    fn hex(bytes: &[u8]) -> String {
        use std::fmt::Write as _;
        let mut text = String::with_capacity(bytes.len() * 2);
        for byte in bytes {
            let _ = write!(text, "{byte:02x}");
        }
        text
    }

    #[test]
    fn sha1_matches_the_public_vectors() {
        assert_eq!(hex(&sha1(b"")), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
        assert_eq!(
            hex(&sha1(b"abc")),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        assert_eq!(
            hex(&sha1(
                b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
            )),
            "84983e441c3bd26ebaae4aa1f95129e5e54670f1"
        );

        let mut hasher = Sha1::new();
        let chunk = vec![b'a'; 1000];
        for _ in 0..1000 {
            hasher.update(&chunk);
        }
        assert_eq!(
            hex(&hasher.finish()),
            "34aa973cd4c4daa4f61eeb2bdbad27316534016f"
        );
    }

    #[test]
    fn sha1_matches_across_split_updates() {
        let input = b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq";
        let mut hasher = Sha1::new();
        for chunk in input.chunks(7) {
            hasher.update(chunk);
        }
        assert_eq!(hasher.finish(), sha1(input));
    }

    #[test]
    fn accept_key_matches_the_rfc_6455_vector() {
        assert_eq!(
            accept_key("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
        assert!(is_valid_ws_key("dGhlIHNhbXBsZSBub25jZQ=="));
        // Not base64, and not 16 bytes once decoded.
        assert!(!is_valid_ws_key("not base64!"));
        assert!(!is_valid_ws_key("YWJj"));
    }

    const TEST_MASK: [u8; 4] = [0x37, 0xfa, 0x21, 0x3d];

    fn client_frame(opcode: u8, fin: bool, payload: &[u8]) -> Vec<u8> {
        let mut frame = vec![(if fin { 0x80 } else { 0x00 }) | opcode];
        match payload.len() {
            length if length < 126 => frame.push(0x80 | length as u8),
            length if length <= u16::MAX as usize => {
                frame.push(0x80 | 126);
                frame.extend_from_slice(&(length as u16).to_be_bytes());
            }
            length => {
                frame.push(0x80 | 127);
                frame.extend_from_slice(&(length as u64).to_be_bytes());
            }
        }
        frame.extend_from_slice(&TEST_MASK);
        frame.extend(
            payload
                .iter()
                .enumerate()
                .map(|(index, byte)| byte ^ TEST_MASK[index % 4]),
        );
        frame
    }

    /// A frame header with an arbitrary 64-bit length and no payload at all: the
    /// decoder has to judge it from the header alone.
    fn header_only_frame(opcode: u8, fin: bool, length: u64) -> Vec<u8> {
        let mut frame = vec![(if fin { 0x80 } else { 0x00 }) | opcode, 0x80 | 127];
        frame.extend_from_slice(&length.to_be_bytes());
        frame.extend_from_slice(&TEST_MASK);
        frame
    }

    fn decode_frames(bytes: &[u8]) -> io::Result<Vec<ClientFrame>> {
        let mut frames = ClientFrames::new(std::io::Cursor::new(bytes.to_vec()));
        let mut decoded = Vec::new();
        loop {
            match frames.next_frame() {
                Ok(frame) => decoded.push(frame),
                Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(decoded),
                Err(error) => return Err(error),
            }
        }
    }

    fn run_client_pump(bytes: &[u8]) -> (io::Result<()>, Vec<u8>, mpsc::Receiver<Vec<u8>>) {
        let mut frames = ClientFrames::new(std::io::Cursor::new(bytes.to_vec()));
        let writer = Mutex::new(Vec::new());
        let (sender, receiver) = mpsc::channel();
        let queue = WriteQueue {
            sender,
            queued: Arc::new(AtomicUsize::new(0)),
        };
        let result = pump_client_frames(
            &mut frames,
            &writer,
            &queue,
            &Mutex::new(Instant::now()),
            &AtomicBool::new(false),
        );
        (result, writer.into_inner().unwrap(), receiver)
    }

    fn run_child_pump(bytes: &[u8]) -> (io::Result<()>, Vec<u8>) {
        let mut reader = std::io::Cursor::new(bytes.to_vec());
        let writer = Mutex::new(Vec::new());
        let result = pump_child_lines(
            &mut reader,
            &writer,
            &AtomicBool::new(false),
            &Mutex::new(Instant::now()),
            |_| Ok(true),
        );
        (result, writer.into_inner().unwrap())
    }

    #[test]
    fn decodes_a_masked_text_frame() {
        let decoded = decode_frames(&client_frame(0x1, true, br#"{"id":1}"#)).unwrap();

        assert_eq!(decoded, vec![ClientFrame::Text(br#"{"id":1}"#.to_vec())]);
    }

    #[test]
    fn reassembles_a_fragmented_message() {
        let mut bytes = client_frame(0x1, false, b"{\"id\"");
        // A control frame may cut into a fragmented message.
        bytes.extend(client_frame(0x9, true, b"keep"));
        bytes.extend(client_frame(0x0, false, b":1,"));
        bytes.extend(client_frame(0x0, true, b"\"x\":2}"));

        let decoded = decode_frames(&bytes).unwrap();

        assert_eq!(
            decoded,
            vec![
                ClientFrame::Ping(b"keep".to_vec()),
                ClientFrame::Text(b"{\"id\":1,\"x\":2}".to_vec()),
            ]
        );
    }

    #[test]
    fn rejects_binary_frames() {
        let error = decode_frames(&client_frame(0x2, true, b"x")).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(error.to_string().contains("binary"), "{error}");
    }

    #[test]
    fn rejects_reserved_bits() {
        let mut bytes = client_frame(0x1, true, b"x");
        bytes[0] |= 0x40;

        let error = decode_frames(&bytes).unwrap_err();

        assert!(error.to_string().contains("reserved bits"), "{error}");
    }

    #[test]
    fn rejects_unmasked_client_frames() {
        // A client frame without the mask bit, as an HTTP client would send it.
        let error = decode_frames(&[0x81, 0x02, b'h', b'i']).unwrap_err();

        assert!(error.to_string().contains("not masked"), "{error}");
    }

    #[test]
    fn rejects_an_orphan_continuation() {
        let error = decode_frames(&client_frame(0x0, true, b"x")).unwrap_err();

        assert!(error.to_string().contains("continuation"), "{error}");
    }

    #[test]
    fn rejects_a_message_over_the_cap_without_reading_it() {
        // Header only: the cap has to be enforced from the length field, before
        // the 8 MiB payload would be allocated.
        let mut bytes = vec![0x81, 0x80 | 127];
        bytes.extend_from_slice(&(MAX_STDIO_MESSAGE as u64 + 1).to_be_bytes());
        bytes.extend_from_slice(&TEST_MASK);

        let error = decode_frames(&bytes).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(error.to_string().contains("8 MiB"), "{error}");
    }

    #[test]
    fn rejects_a_fragment_whose_length_overflows_the_message_cap() {
        // One byte of text, then a continuation claiming 2^64 - 1 bytes: the
        // running total must not wrap into a "small enough" message. §5.2
        // rejects that length from its own top bit, before any arithmetic.
        let mut bytes = client_frame(0x1, false, b"{");
        bytes.extend(header_only_frame(0x0, false, u64::MAX));

        let error = decode_frames(&bytes).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(
            error.to_string().contains("most significant length bit"),
            "{error}"
        );
    }

    #[test]
    fn rejects_a_fragment_length_over_the_cap_with_the_top_bit_clear() {
        // The largest length §5.2 allows is still far past the message cap, and
        // is refused from the header alone, before any allocation.
        let mut bytes = client_frame(0x1, false, b"{");
        bytes.extend(header_only_frame(0x0, false, u64::MAX >> 1));

        let error = decode_frames(&bytes).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(error.to_string().contains("8 MiB"), "{error}");
    }

    #[test]
    fn rejects_a_fragmented_message_that_just_exceeds_the_cap() {
        // The same wrap-free total, but only one byte over: the cap is exact.
        let mut bytes = client_frame(0x1, false, &vec![b'x'; MAX_STDIO_MESSAGE]);
        bytes.extend(header_only_frame(0x0, true, 2));

        let error = decode_frames(&bytes).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(error.to_string().contains("8 MiB"), "{error}");
    }

    #[test]
    fn rejects_a_64_bit_length_with_the_top_bit_set() {
        // RFC 6455 §5.2: the 64-bit length form must have its MSB clear.
        let error =
            decode_frames(&header_only_frame(0x1, true, 0x8000_0000_0000_0000)).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(
            error.to_string().contains("most significant length bit"),
            "{error}"
        );
    }

    #[test]
    fn answers_a_ping_and_echoes_the_close() {
        let mut bytes = client_frame(0x9, true, b"hi");
        bytes.extend(client_frame(0x8, true, b"\x03\xe8"));

        let (result, written, queue) = run_client_pump(&bytes);

        result.unwrap();
        assert_eq!(
            written,
            vec![0x8a, 0x02, b'h', b'i', 0x88, 0x02, 0x03, 0xe8]
        );
        assert!(queue.try_recv().is_err(), "a control frame queued a line");
    }

    #[test]
    fn queues_one_line_per_message() {
        let mut bytes = client_frame(0x1, true, br#"{"jsonrpc":"2.0"}"#);
        // One trailing newline is tolerated on the wire.
        bytes.extend(client_frame(0x1, true, b"{\"id\":1}\r\n"));

        let (result, _, queue) = run_client_pump(&bytes);

        result.unwrap();
        // Queued lines carry their terminator, ready for the stdin writer.
        assert_eq!(
            queue.try_recv().unwrap(),
            b"{\"jsonrpc\":\"2.0\"}\n".to_vec()
        );
        assert_eq!(queue.try_recv().unwrap(), b"{\"id\":1}\n".to_vec());
        assert!(queue.try_recv().is_err());
    }

    #[test]
    fn rejects_a_message_that_is_several_lines() {
        let (result, _, _) = run_client_pump(&client_frame(0x1, true, b"{\"a\":1}\n{\"b\":2}\n"));

        let error = result.unwrap_err();

        assert!(error.to_string().contains("single NDJSON line"), "{error}");
    }

    #[test]
    fn writes_one_line_per_message_to_the_child() {
        let mut bytes = client_frame(0x1, true, br#"{"jsonrpc":"2.0"}"#);
        bytes.extend(client_frame(0x1, true, b"{\"id\":1}"));
        let mut frames = ClientFrames::new(std::io::Cursor::new(bytes));
        let writer = Mutex::new(Vec::new());
        let (sender, receiver) = mpsc::channel();
        let queued = Arc::new(AtomicUsize::new(0));
        let queue = WriteQueue {
            sender,
            queued: Arc::clone(&queued),
        };
        pump_client_frames(
            &mut frames,
            &writer,
            &queue,
            &Mutex::new(Instant::now()),
            &AtomicBool::new(false),
        )
        .unwrap();
        drop(queue);

        let (stdin, result) = write_child_stdin(Vec::new(), receiver, Arc::clone(&queued));

        result.unwrap();
        assert_eq!(stdin, b"{\"jsonrpc\":\"2.0\"}\n{\"id\":1}\n");
        assert_eq!(queued.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn rejects_a_write_queue_over_the_cap() {
        let (sender, _receiver) = mpsc::channel();
        let queue = WriteQueue {
            sender,
            queued: Arc::new(AtomicUsize::new(0)),
        };
        // Each queued line also carries its newline, so three quarters fit and
        // the fourth does not.
        let chunk = vec![b'x'; MAX_STDIO_QUEUE / 4];
        for _ in 0..3 {
            queue.push(chunk.clone()).unwrap();
        }

        let error = queue.push(chunk).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::WouldBlock);
        assert!(error.to_string().contains("4 MiB"), "{error}");
    }

    #[test]
    fn forwards_a_single_message_over_the_queue_cap() {
        let (sender, receiver) = mpsc::channel();
        let queued = Arc::new(AtomicUsize::new(0));
        let queue = WriteQueue {
            sender,
            queued: Arc::clone(&queued),
        };
        // A legal 5 MiB message on an empty queue is backlog, not overflow: the
        // cap bounds how far a client may run ahead of a stalled child, and the
        // per-message budget is what bounds one line.
        let line = vec![b'x'; MAX_STDIO_QUEUE + MAX_STDIO_QUEUE / 4];
        assert!(line.len() <= MAX_STDIO_MESSAGE);
        queue.push(line.clone()).unwrap();
        assert_eq!(receiver.try_recv().unwrap().len(), line.len() + 1);

        // Backlog past the cap still tears the tunnel down.
        let error = queue.push(vec![b'y']).unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::WouldBlock);
        assert!(error.to_string().contains("4 MiB"), "{error}");
        assert_eq!(queued.load(Ordering::SeqCst), line.len() + 1);
    }

    #[test]
    fn a_reap_is_not_an_upstream_exit() {
        // The stdout pump and the stdin writer only blame the child when the
        // tunnel was not already being torn down.
        assert!(matches!(
            classify_child_stop(false, Ok(())).0,
            TunnelStop::Upstream
        ));
        let (stop, outcome) = classify_child_stop(true, Err(invalid_data("socket gone")));
        assert!(matches!(stop, TunnelStop::Client));
        assert!(outcome.is_ok());

        // Queue overflow and closed stdin are still upstream failures...
        let overflow = Err(io::Error::new(io::ErrorKind::WouldBlock, "queue full"));
        assert!(matches!(
            classify_client_stop(false, overflow).0,
            TunnelStop::Upstream
        ));
        // ...but a stop after the watchdog fired is neutral, which is how the
        // sidecar path ends.
        let shutdown = Err(io::Error::new(io::ErrorKind::ConnectionAborted, "closed"));
        let (stop, outcome) = classify_client_stop(true, shutdown);
        assert!(matches!(stop, TunnelStop::Client));
        assert!(outcome.is_ok());
    }

    #[test]
    fn forwards_lines_and_skips_the_noise() {
        let (result, written) = run_child_pump(b"one\r\n\n two\n");

        result.unwrap();
        assert_eq!(
            written,
            [0x81, 3, b'o', b'n', b'e', 0x81, 4, b' ', b't', b'w', b'o']
        );
    }

    #[test]
    fn drops_a_half_line_at_eof() {
        let (result, written) = run_child_pump(b"done\n{\"partial\"");

        result.unwrap();
        assert_eq!(written, [0x81, 4, b'd', b'o', b'n', b'e']);
    }

    #[test]
    fn rejects_a_line_over_the_cap() {
        let bytes = vec![b'x'; MAX_STDIO_MESSAGE + 1];

        let (result, _) = run_child_pump(&bytes);

        let error = result.unwrap_err();
        assert!(error.to_string().contains("8 MiB"), "{error}");
    }

    /// The stdio tests need a real Windows child; `cmd.exe` built-ins write
    /// their output straight to the pipe, without the line buffering `findstr`
    /// and friends add when their stdout is redirected.
    #[cfg(windows)]
    fn spawn_child(arguments: &[&str]) -> (std::process::Child, ChildStdioPipes) {
        let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
        let mut child = std::process::Command::new(format!(r"{system_root}\System32\cmd.exe"))
            .args(arguments)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("cmd.exe");
        let pipes = ChildStdioPipes {
            stdin: child.stdin.take().expect("stdin pipe"),
            stdout: BufReader::new(child.stdout.take().expect("stdout pipe")),
        };
        (child, pipes)
    }

    /// Reads one line from stdin and echoes it, then exits.
    #[cfg(windows)]
    fn echo_child() -> (std::process::Child, ChildStdioPipes) {
        spawn_child(&["/v:on", "/d", "/c", "set /p line=& echo(!line!"])
    }

    /// Stays alive without ever writing to the child's stdin.
    #[cfg(windows)]
    fn quiet_child() -> (std::process::Child, ChildStdioPipes) {
        spawn_child(&["/d", "/c", "ping", "-n", "30", "127.0.0.1"])
    }

    /// Stays alive and never writes a byte, so nothing but a teardown can end an
    /// idle tunnel on it.
    #[cfg(windows)]
    fn silent_child() -> (std::process::Child, ChildStdioPipes) {
        spawn_child(&["/d", "/c", "ping -n 30 127.0.0.1 >nul"])
    }

    #[cfg(windows)]
    #[test]
    fn answers_the_handshake_and_pumps_a_line_each_way() {
        let (mut child, pipes) = echo_child();
        let proxy = AcpBridge::start_child_stdio(pipes).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();

        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        assert!(
            response.contains("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo="),
            "{response}"
        );

        // The tunnel owns the child: a second authorized client is refused.
        let mut second = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        second
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        let refused = read_test_head(&mut second);
        assert!(refused.starts_with("HTTP/1.1 503"), "{refused}");

        let line = br#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
        client.write_all(&client_frame(0x1, true, line)).unwrap();
        assert_eq!(read_server_frame(&mut client), line);

        // The child exits right after echoing, so the bridge owes the client a
        // close frame instead of a reset.
        let mut goodbye = [0u8; 2];
        client.read_exact(&mut goodbye).unwrap();
        assert_eq!(goodbye, [0x88, 0x00]);

        let _ = child.wait();
    }

    #[cfg(windows)]
    #[test]
    fn rejects_a_child_stdio_handshake_without_a_key() {
        let (mut child, pipes) = echo_child();
        let proxy = AcpBridge::start_child_stdio(pipes).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(
                format!(
                    "GET /acp?token={} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n\r\n",
                    proxy.ticket, proxy.port
                )
                .as_bytes(),
            )
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 400"), "{response}");

        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(
                format!(
                    "GET /acp?token={} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: not-a-key\r\nSec-WebSocket-Version: 13\r\n\r\n",
                    proxy.ticket, proxy.port
                )
                .as_bytes(),
            )
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 400"), "{response}");

        let _ = child.kill();
        let _ = child.wait();
    }

    #[cfg(windows)]
    #[test]
    fn echoes_the_ticket_subprotocol_on_a_child_stdio_handshake() {
        let (mut child, pipes) = echo_child();
        let proxy = AcpBridge::start_child_stdio(pipes).unwrap();
        let protocol = format!("zoder-ticket.{}", proxy.ticket);
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(
                format!(
                    "GET /acp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: {protocol}\r\n\r\n",
                    proxy.port
                )
                .as_bytes(),
            )
            .unwrap();

        let response = read_test_head(&mut client);

        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        assert!(
            response.contains(&format!("Sec-WebSocket-Protocol: {protocol}")),
            "{response}"
        );
        let _ = child.kill();
        let _ = child.wait();
    }

    #[cfg(windows)]
    #[test]
    fn a_reconnecting_client_finds_the_same_child() {
        let (mut child, pipes) = quiet_child();
        let proxy = AcpBridge::start_child_stdio(pipes).unwrap();
        let mut first = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        first
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        assert!(read_test_head(&mut first).starts_with("HTTP/1.1 101"));
        drop(first);

        // The tunnel has to notice the disconnect and put the pipes back before
        // the next client can attach to the child that is still running.
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
            client
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            client
                .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
                .unwrap();
            let response = read_test_head(&mut client);
            if response.starts_with("HTTP/1.1 101") {
                break;
            }
            assert!(response.starts_with("HTTP/1.1 503"), "{response}");
            assert!(
                Instant::now() < deadline,
                "the child's pipes were never handed back"
            );
            thread::sleep(Duration::from_millis(50));
        }

        let _ = child.kill();
        let _ = child.wait();
    }

    #[cfg(windows)]
    #[test]
    fn a_frame_length_overflow_ends_the_tunnel_and_frees_the_pipes() {
        let (mut child, pipes) = silent_child();
        let proxy = AcpBridge::start_child_stdio(pipes).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        assert!(read_test_head(&mut client).starts_with("HTTP/1.1 101"));

        // A fragmented message whose continuation claims 2^64 - 1 bytes: it has
        // to be refused from the header alone, without allocating and without
        // wedging the tunnel with the pipes still reserved.
        let mut bytes = client_frame(0x1, false, b"{");
        bytes.extend(header_only_frame(0x0, false, u64::MAX));
        client.write_all(&bytes).unwrap();

        let mut sink = Vec::new();
        let _ = client.read_to_end(&mut sink);

        // The pipes have to be back in the slot; otherwise every later
        // connection is refused with 503 forever.
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let mut second = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
            second
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            second
                .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
                .unwrap();
            let response = read_test_head(&mut second);
            if response.starts_with("HTTP/1.1 101") {
                break;
            }
            assert!(response.starts_with("HTTP/1.1 503"), "{response}");
            assert!(
                Instant::now() < deadline,
                "the child's pipes were never handed back"
            );
            thread::sleep(Duration::from_millis(50));
        }

        let _ = child.kill();
        let _ = child.wait();
    }

    fn accepted(url: &str) -> RemoteWsTarget {
        validate_remote_ws(url)
            .unwrap_or_else(|error| panic!("an acceptable URL was rejected: {error}"))
    }

    /// The rejection message for a URL the policy must refuse. The target has no
    /// `Debug` on purpose, and a failing assertion prints the reason rather than
    /// the URL, so no fixture credential can end up in a test message.
    fn rejection(url: &str) -> String {
        match validate_remote_ws(url) {
            Ok(_) => panic!("a URL the policy must refuse was accepted"),
            Err(error) => error,
        }
    }

    /// A head with its Authorization value removed: even a fake token is not
    /// worth printing in a failure message.
    fn redacted(head: &str) -> String {
        head.lines()
            .map(|line| {
                if line.to_ascii_lowercase().starts_with("authorization:") {
                    "Authorization: <redacted>".to_string()
                } else {
                    line.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join("\r\n")
    }

    /// A client upgrade whose ticket arrived as a query parameter; `extra` is
    /// appended as further header lines.
    fn remote_client_head(extra: &str) -> String {
        format!(
            "GET /acp?token=ticket-value HTTP/1.1\r\nHost: 127.0.0.1:1234\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n{extra}\r\n"
        )
    }

    #[test]
    fn accepts_loopback_plaintext_and_remote_tls() {
        let local = accepted("ws://127.0.0.1:8080");
        assert!(!local.tls);
        assert_eq!(local.port, 8080);
        assert_eq!(local.host_header(), "127.0.0.1:8080");
        assert_eq!(local.path_and_query, "/acp");

        let named = accepted("ws://localhost/acp");
        assert_eq!(named.port, 80);
        assert_eq!(named.host_header(), "localhost");

        let v6 = accepted("ws://[::1]:9000");
        assert_eq!(v6.connect_host, "::1");
        assert_eq!(v6.header_host, "[::1]");
        assert_eq!(v6.host_header(), "[::1]:9000");

        let remote = accepted("wss://example.com/acp");
        assert!(remote.tls);
        assert_eq!(remote.port, 443);
        assert_eq!(remote.path_and_query, "/acp");
        assert_eq!(remote.host_header(), "example.com");
        // An empty path defaults to the ACP endpoint.
        assert_eq!(accepted("wss://example.com").path_and_query, "/acp");
        assert_eq!(
            accepted("wss://example.com:8443/x?y=1").path_and_query,
            "/x?y=1"
        );
        assert_eq!(
            accepted("wss://example.com:8443/x?y=1").host_header(),
            "example.com:8443"
        );
    }

    #[test]
    fn rejects_plaintext_to_a_remote_host() {
        for url in [
            "ws://example.com",
            "ws://192.168.1.10:1234",
            "ws://10.0.0.2",
        ] {
            let error = rejection(url);
            assert!(
                error.contains("plaintext WebSocket is only allowed on loopback"),
                "{error}"
            );
            assert!(error.contains("use wss://"), "{error}");
        }
    }

    #[test]
    fn rejects_other_schemes_and_credentials() {
        for url in ["https://example.com", "ftp://x", "http://127.0.0.1:8080"] {
            let error = rejection(url);
            assert!(error.contains("unsupported backend URL scheme"), "{error}");
        }
        let error = rejection("ws://user:s3cret@127.0.0.1");
        assert!(error.contains("username or password"), "{error}");
        assert!(!error.contains("s3cret"), "{error}");
    }

    #[test]
    fn rejects_a_token_in_the_query_a_fragment_and_an_empty_host() {
        for url in [
            "wss://example.com/acp?token=abc",
            "wss://example.com/acp?access_token=abc",
            "wss://example.com/acp?secret=abc",
            "wss://example.com/acp?TOKEN=abc",
        ] {
            let error = rejection(url);
            assert!(error.contains("query parameter"), "{error}");
            assert!(!error.contains("abc"), "{error}");
        }
        let error = rejection("wss://example.com/acp#frag");
        assert!(error.contains("fragment"), "{error}");
        // An authority with no host at all does not even parse.
        for url in ["ws://", "wss://", "ws://:8080/acp"] {
            let error = rejection(url);
            assert!(error.contains("invalid WebSocket URL"), "{error}");
        }
    }

    #[test]
    fn builds_a_remote_head_with_the_token_and_the_clients_key() {
        let target = accepted("wss://example.com/acp");
        let head = remote_client_head("Authorization: Bearer stale\r\n");
        let built = build_remote_head(&head, &target, Some("resolved-token"));

        assert!(
            built.starts_with("GET /acp HTTP/1.1\r\n"),
            "{}",
            redacted(&built)
        );
        assert!(
            built.contains("\r\nHost: example.com\r\n"),
            "{}",
            redacted(&built)
        );
        assert!(
            built.contains("\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"),
            "{}",
            redacted(&built)
        );
        assert!(
            built.contains("\r\nSec-WebSocket-Version: 13\r\n"),
            "{}",
            redacted(&built)
        );
        // The client's own Authorization is replaced, never duplicated.
        assert_eq!(
            built.matches("Authorization:").count(),
            1,
            "{}",
            redacted(&built)
        );
        assert!(
            built.contains("Authorization: Bearer resolved-token\r\n"),
            "{}",
            redacted(&built)
        );
        assert!(!built.contains("stale"), "{}", redacted(&built));
        // The token is only ever in that header: the request line is the
        // target's path, and the bridge ticket stays behind.
        let request_line = built.lines().next().unwrap();
        assert_eq!(request_line, "GET /acp HTTP/1.1");
        assert!(!request_line.contains("resolved-token"), "{request_line}");
        assert!(!built.contains("ticket-value"), "{}", redacted(&built));
    }

    #[test]
    fn strips_the_ticket_protocol_and_keeps_the_others() {
        let target = accepted("wss://example.com/acp");
        let head =
            remote_client_head("Sec-WebSocket-Protocol: zoder-ticket.ticket-value, acp.v1\r\n");
        let built = build_remote_head(&head, &target, None);
        assert!(
            built.contains("\r\nSec-WebSocket-Protocol: acp.v1\r\n"),
            "{}",
            redacted(&built)
        );
        assert!(
            !built.to_ascii_lowercase().contains("zoder-ticket"),
            "{}",
            redacted(&built)
        );
        assert!(!built.contains("ticket-value"), "{}", redacted(&built));

        let only_ticket =
            remote_client_head("Sec-WebSocket-Protocol: zoder-ticket.ticket-value\r\n");
        let built = build_remote_head(&only_ticket, &target, None);
        assert!(
            !built
                .to_ascii_lowercase()
                .contains("sec-websocket-protocol"),
            "{}",
            redacted(&built)
        );
    }

    #[test]
    fn omits_authorization_without_a_token() {
        let target = accepted("wss://example.com/acp");
        let head = remote_client_head("Authorization: Basic bG9jYWw=\r\n");
        let built = build_remote_head(&head, &target, None);
        assert!(
            !built.to_ascii_lowercase().contains("authorization:"),
            "{}",
            redacted(&built)
        );
        assert!(!built.contains("bG9jYWw="), "{}", redacted(&built));
    }

    #[test]
    fn builds_the_host_header_for_default_and_custom_ports() {
        for (url, expected) in [
            ("wss://example.com/acp", "example.com"),
            ("wss://example.com:8443/acp", "example.com:8443"),
            ("ws://127.0.0.1:8080", "127.0.0.1:8080"),
            ("ws://localhost/acp", "localhost"),
        ] {
            let built = build_remote_head(&remote_client_head(""), &accepted(url), None);
            assert!(
                built.contains(&format!("\r\nHost: {expected}\r\n")),
                "{url}: {built}"
            );
        }
    }

    #[test]
    fn builds_a_tls_config_on_the_platform_trust_store() {
        // No network here: this only proves the crypto provider choice is
        // unambiguous and the OS trust store loads. The wss round trip is manual.
        assert!(remote_tls_config().is_ok());
    }

    #[test]
    fn rejects_a_remote_queue_over_the_cap() {
        let queue = ByteQueue::default();
        let chunk = vec![b'x'; MAX_REMOTE_QUEUE / 2];
        queue.push(&chunk).unwrap();
        queue.push(&chunk).unwrap();

        let error = queue.push(b"x").unwrap_err();

        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(error.to_string().contains("4 MiB"), "{error}");
        // Taking the bytes gives that room back to the queue.
        assert_eq!(queue.take().len(), MAX_REMOTE_QUEUE);
        queue.written(MAX_REMOTE_QUEUE);
        queue.push(&chunk).unwrap();
    }

    #[test]
    fn tracks_where_a_remote_frame_ends() {
        let mut boundary = FrameBoundary::default();
        assert!(boundary.between_frames());

        // A whole frame delivered one byte at a time: only its last byte leaves
        // the stream between frames.
        let frame = server_frame(b"hi!");
        for (index, byte) in frame.iter().enumerate() {
            boundary.feed(&[*byte]);
            assert_eq!(
                boundary.between_frames(),
                index + 1 == frame.len(),
                "byte {index}"
            );
        }

        // A 16-bit length header and its payload in one chunk.
        let mut long = vec![0x82, 126, 0x01, 0x00];
        long.extend(std::iter::repeat_n(0u8, 256));
        boundary.feed(&long);
        assert!(boundary.between_frames());

        // Two frames in one chunk still end between frames.
        let mut pair = server_frame(b"a");
        pair.extend(server_frame(b"b"));
        boundary.feed(&pair);
        assert!(boundary.between_frames());

        // Half a payload: a heartbeat must not be written here.
        let mut split = vec![0x81, 126, 0x00, 0x82];
        split.extend(std::iter::repeat_n(b'x', 100));
        boundary.feed(&split);
        assert!(!boundary.between_frames());
    }

    #[test]
    fn relays_a_plain_remote_upgrade_and_one_frame() {
        let remote = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let remote_port = remote.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(String::new()));
        let seen_in_thread = Arc::clone(&seen);
        let line = br#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
        let server = thread::spawn(move || {
            let (mut conn, _) = remote.accept().unwrap();
            let head = read_test_head(&mut conn);
            *seen_in_thread.lock().unwrap() = head;
            let response = format!(
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n",
                accept_key("dGhlIHNhbXBsZSBub25jZQ==")
            );
            conn.write_all(response.as_bytes()).unwrap();
            // The client's frame arrives masked for a server, verbatim.
            let expected = client_frame(0x1, true, line);
            let mut received = vec![0u8; expected.len()];
            conn.read_exact(&mut received).unwrap();
            assert_eq!(received, expected);
            conn.write_all(&server_frame(line)).unwrap();
            conn.flush().unwrap();
            // Stay open long enough that the echo is not raced by the teardown
            // the dropped socket would cause.
            thread::sleep(Duration::from_millis(200));
        });

        let proxy = AcpBridge::start_remote_ws(
            &format!("ws://127.0.0.1:{remote_port}"),
            Some("resolved-token".to_string()),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let protocol = format!("zoder-ticket.{}, acp.v1", proxy.ticket);
        client
            .write_all(
                format!(
                    "GET /acp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: {protocol}\r\nAuthorization: Bearer client-secret\r\nX-Zoder-Test: keep-me\r\n\r\n",
                    proxy.port
                )
                .as_bytes(),
            )
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        assert!(
            response.contains(&format!(
                "Sec-WebSocket-Accept: {}",
                accept_key("dGhlIHNhbXBsZSBub25jZQ==")
            )),
            "{response}"
        );
        // The token is a Rust-side secret: it never reaches the WebView, not in
        // the head and not in the frames it will read.
        assert!(!response.contains("resolved-token"), "{response}");

        client.write_all(&client_frame(0x1, true, line)).unwrap();
        assert_eq!(read_server_frame(&mut client), line);
        server.join().unwrap();

        let head = seen.lock().unwrap().clone();
        assert!(head.starts_with("GET /acp HTTP/1.1"), "{}", redacted(&head));
        assert!(
            head.contains(&format!("Host: 127.0.0.1:{remote_port}")),
            "{}",
            redacted(&head)
        );
        assert!(
            head.contains("Authorization: Bearer resolved-token"),
            "{}",
            redacted(&head)
        );
        // The client's own Authorization is replaced, not added to: exactly one
        // travels upstream. And its other headers survive unchanged.
        assert_eq!(
            head.matches("Authorization:").count(),
            1,
            "{}",
            redacted(&head)
        );
        assert!(!head.contains("client-secret"), "{}", redacted(&head));
        assert!(
            head.contains("\r\nX-Zoder-Test: keep-me\r\n"),
            "{}",
            redacted(&head)
        );
        // Nothing is a line break except the CRLFs the bridge itself wrote.
        assert!(
            head.lines().all(|line| !line.contains('\r')),
            "{}",
            redacted(&head)
        );
        assert!(
            !head.to_ascii_lowercase().contains("zoder-ticket"),
            "{}",
            redacted(&head)
        );
        assert!(!head.contains(&proxy.ticket), "{}", redacted(&head));
        assert!(!head.contains("token="), "{}", redacted(&head));
    }

    #[test]
    fn rejects_a_bare_cr_in_a_forwarded_line_without_dialling() {
        // A live listener, so a dial would succeed and show up here: the point is
        // that no connection is ever attempted.
        let remote = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        remote.set_nonblocking(true).unwrap();
        let remote_port = remote.local_addr().unwrap().port();
        let proxy = AcpBridge::start_remote_ws(
            &format!("ws://127.0.0.1:{remote_port}"),
            Some("resolved-token".to_string()),
        )
        .unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let protocol = format!("zoder-ticket.{}", proxy.ticket);
        // The bare CR would split this line upstream, forging a second
        // Authorization ahead of the one the bridge injects.
        client
            .write_all(
                format!(
                    "GET /acp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: {protocol}\r\nX-Ignore: a\rAuthorization: Bearer evil\r\n\r\n",
                    proxy.port
                )
                .as_bytes(),
            )
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 400"), "{response}");

        // Long enough that a dial, were there one, would have landed.
        thread::sleep(Duration::from_millis(300));
        match remote.accept() {
            Err(error) => assert_eq!(error.kind(), io::ErrorKind::WouldBlock, "{error}"),
            Ok(_) => panic!("the bridge dialled the remote for a rejected head"),
        }
    }

    #[test]
    fn answers_502_when_the_remote_refuses_the_connection() {
        // Bind and drop: the port is closed, so the dial is refused.
        let closed = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = closed.local_addr().unwrap().port();
        drop(closed);

        let proxy = AcpBridge::start_remote_ws(&format!("ws://127.0.0.1:{port}"), None).unwrap();
        let mut client = TcpStream::connect(("127.0.0.1", proxy.port)).unwrap();
        client
            .write_all(handshake(proxy.port, &proxy.ticket).as_bytes())
            .unwrap();
        let response = read_test_head(&mut client);
        assert!(response.starts_with("HTTP/1.1 502"), "{response}");
    }

    #[cfg(windows)]
    #[test]
    fn a_watchdog_reap_ends_the_tunnel_without_an_upstream_exit() {
        let (mut child, pipes) = silent_child();
        let slot = Arc::new(Mutex::new(Some(pipes)));
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let request = format!(
            "GET /acp?token=t HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
            addr.port()
        );
        // A client that handshakes and then says nothing, and does not even
        // read: only the watchdog can end this tunnel, and the child stays alive
        // and quiet throughout.
        let client = thread::spawn(move || {
            let mut client = TcpStream::connect(addr).unwrap();
            client.write_all(request.as_bytes()).unwrap();
            thread::sleep(Duration::from_secs(2));
            // A real client drops the socket as soon as the tunnel closes; a
            // pending recv on Windows only ends when the peer does.
            drop(client);
        });

        let (mut server, _) = listener.accept().unwrap();
        let head = read_test_head(&mut server);
        let started = Instant::now();
        let result = relay_child_stdio(
            server,
            &slot,
            &head,
            None,
            Duration::from_millis(50),
            Duration::from_millis(150),
            // A bridge that was never dropped: this case is about the idle reap.
            Arc::new(AtomicBool::new(false)),
        );

        // A reaped idle tunnel is a clean end, not "stdio upstream exited".
        assert!(
            result.is_ok(),
            "a reaped idle tunnel was reported as a failure: {:?}",
            result.err()
        );
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "the reaped tunnel did not end"
        );
        assert!(
            slot.lock().unwrap().is_some(),
            "the child's pipes were not handed back"
        );

        client.join().unwrap();
        let _ = child.kill();
        let _ = child.wait();
    }

    /// R1 finding 4, with the premise corrected by measurement: `Drop` used to set a
    /// flag the accept loop alone read, so dropping the bridge closed the listener
    /// and left every established tunnel running. Where the upstream is a child this
    /// app spawned, the kill that follows closes that hole by other means; where it
    /// is not -- the WebSocket transport dials an agent nobody here owns, so no
    /// `supervisor.stop()` or `child.kill()` can reach it -- the tunnel was simply
    /// unbounded. This case pins the flag itself onto the tunnel's existing teardown.
    ///
    /// The timings carry the causal claim, and they are what separates this from
    /// "`the upstream died`": the idle reap cannot fire before `heartbeat_timeout`
    /// (10s) of silence, the child is a live `ping` for the whole test, and nothing
    /// here kills it -- so a tunnel that ends at roughly one watchdog tick
    /// (`heartbeat_timeout / 3`, ~3.3s) can only have been stopped by the bridge.
    #[cfg(windows)]
    #[test]
    fn the_bridge_stop_ends_a_live_tunnel_and_returns_the_pipes() {
        let (mut child, pipes) = silent_child();
        let slot = Arc::new(Mutex::new(Some(pipes)));
        let bridge_stop = Arc::new(AtomicBool::new(false));
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let request = format!(
            "GET /acp?token=t HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
            addr.port()
        );

        // Handshakes, waits for the 101 -- the tunnel is live and holds the pipes --
        // and only then raises the flag a bridge `Drop` would raise. Then it blocks
        // on the socket: the peer going away is the observable end of the tunnel.
        let stop = Arc::clone(&bridge_stop);
        let client = thread::spawn(move || {
            let mut client = TcpStream::connect(addr).unwrap();
            client
                .set_read_timeout(Some(Duration::from_secs(10)))
                .unwrap();
            client.write_all(request.as_bytes()).unwrap();
            let head = read_test_head(&mut client);
            stop.store(true, Ordering::SeqCst);
            client
                .set_read_timeout(Some(Duration::from_secs(6)))
                .unwrap();
            let mut sink = [0u8; 8];
            let closed = client.read(&mut sink);
            (head, closed.map(|read| read as u8))
        });

        let (mut server, _) = listener.accept().unwrap();
        let head = read_test_head(&mut server);
        let started = Instant::now();
        let result = relay_child_stdio(
            server,
            &slot,
            &head,
            None,
            Duration::from_secs(10),
            Duration::from_secs(10),
            Arc::clone(&bridge_stop),
        );
        let elapsed = started.elapsed();

        assert!(
            result.is_ok(),
            "a bridge-stopped tunnel was reported as a failure: {:?}",
            result.err()
        );
        assert!(
            elapsed < Duration::from_secs(6),
            "the tunnel only ended after {elapsed:?}; the idle reap is parked at 10s, \
             so anything later than one watchdog tick is not the bridge stop"
        );
        assert!(
            slot.lock().unwrap().is_some(),
            "the child's pipes were not handed back when the bridge stopped"
        );

        let (head, closed) = client.join().unwrap();
        assert!(head.starts_with("HTTP/1.1 101"), "{head}");
        assert!(
            matches!(closed, Ok(0) | Err(_)),
            "the client socket stayed open after the bridge stopped: {closed:?}"
        );

        // Still alive: the tunnel ended because the bridge said so, not because the
        // upstream went away.
        assert_eq!(child.try_wait().unwrap(), None);
        let _ = child.kill();
        let _ = child.wait();
    }

    /// The module body without its test section, so the scans below cannot match the
    /// literals they look for inside their own assertions. Same idiom as the structural
    /// locks in `remote_ssh.rs` and `remote_fs.rs`.
    fn production_source(source: &str) -> String {
        match source.find("#[cfg(test)]") {
            Some(cut) => source[..cut].to_string(),
            None => source.to_string(),
        }
    }

    /// A2b P2, the other half: `relay_remote_tls` is reached the same way and tears down
    /// through the same shared watchdog, but no behavioral case can drive it —
    /// `remote_tls_config` verifies against the OS trust store, so a loopback upstream
    /// would need a trusted certificate this repo will not add (no new dependencies, no
    /// key material on disk). What the fix changed is one condition in `spawn_keepalive`,
    /// and each branch has to reach it, so this pins that both relay branches hand the
    /// flag to the watchdog and that the watchdog still reads it.
    #[test]
    fn both_ws_relay_branches_hand_the_bridge_stop_to_the_watchdog() {
        let source = production_source(include_str!("acp_bridge.rs"));
        for relay in ["fn relay_remote_plain(", "fn relay_remote_tls("] {
            let start = source
                .find(relay)
                .unwrap_or_else(|| panic!("{relay} is gone"));
            let call = source[start..]
                .find("spawn_keepalive(")
                .unwrap_or_else(|| panic!("{relay} spawns no keepalive"));
            let arguments = &source[start + call..];
            let arguments = &arguments[..arguments.find(");").expect("unterminated call")];
            assert!(
                arguments.contains("bridge_stop"),
                "{relay} no longer hands the bridge stop flag to the watchdog"
            );
        }

        let watchdog = &source[source
            .find("fn spawn_keepalive(")
            .expect("spawn_keepalive is gone")..];
        assert!(
            watchdog.contains("idle >= heartbeat_timeout || bridge_stop.load"),
            "the stop flag is no longer a reason to reap a live tunnel, which is the \
             only mechanism a retired runtime has against a WebSocket upstream"
        );
    }

    /// A2b P2: both cases above drive `relay_child_stdio`, where the stop flag is only
    /// the *second* thing that could end a tunnel -- killing the child closes it too.
    /// The WebSocket transport is the branch `91f359c` exists for: `bootstrap.rs:1119`
    /// stores a bridge and nothing else, so there is no supervisor to `stop()` and no
    /// child to `kill()`, and `bridge_stop` is the only mechanism that reaches a live
    /// WS tunnel. This drives `relay_remote_ws` itself against a loopback upstream that
    /// keeps sending, so the tunnel is provably alive when the flag goes up and the idle
    /// reap has no reason to fire before `heartbeat_timeout` (9s). The timed claim is the
    /// client-facing close: `shutdown(Both)` sends the FIN, so a tunnel that stops at one
    /// watchdog tick (`heartbeat_timeout / 3` = 3s) was stopped by the bridge, and there
    /// is no upstream process here for anyone else to have killed. Measured while writing
    /// this: with the flag removed the same fixture is never reaped at all -- a busy
    /// upstream keeps `activity` fresh, so the bound is "until the peer gives up", exactly
    /// the hole `91f359c` closed. The relay's *return* is also timed while the peer
    /// stays connected: both plain pumps poll on a short read timeout, so the stop is
    /// observed without waiting for a peer hangup.
    #[test]
    fn the_bridge_stop_ends_a_live_ws_tunnel() {
        // An upstream that completes the upgrade and then keeps the tunnel *busy*: a
        // frame every 250 ms, so `activity` stays fresh and only the flag can end this.
        // It stops writing when the watchdog closes the socket, which is the count the
        // test reports as "the tunnel really was relaying".
        let remote = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let remote_port = remote.local_addr().unwrap().port();
        let stop_sending = Arc::new(AtomicBool::new(false));
        let upstream_stop = Arc::clone(&stop_sending);
        let upstream = thread::spawn(move || {
            let (mut conn, _) = remote.accept().unwrap();
            let head = read_test_head(&mut conn);
            assert!(head.starts_with("GET /acp HTTP/1.1"), "{}", redacted(&head));
            conn.write_all(
                format!(
                    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n",
                    accept_key("dGhlIHNhbXBsZSBub25jZQ==")
                )
                .as_bytes(),
            )
            .unwrap();
            let began = Instant::now();
            let mut sent = 0usize;
            while !upstream_stop.load(Ordering::SeqCst) && began.elapsed() < Duration::from_secs(30)
            {
                if conn.write_all(&server_frame(b"tick")).is_err() || conn.flush().is_err() {
                    break;
                }
                sent += 1;
                thread::sleep(Duration::from_millis(250));
            }
            sent
        });

        // The WebView half: `relay_remote_ws` owns the accepted end, this test reads
        // the other one, so a relayed frame and the eventual closure are both visible.
        let webview = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = webview.local_addr().unwrap();
        let mut probe = TcpStream::connect(addr).unwrap();
        probe
            .set_read_timeout(Some(Duration::from_secs(8)))
            .unwrap();
        let (client, _) = webview.accept().unwrap();
        let head = format!(
            "GET /acp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
            addr.port()
        );
        let bridge_stop = Arc::new(AtomicBool::new(false));
        let target = accepted(&format!("ws://127.0.0.1:{remote_port}"));
        let (outcome_tx, outcome_rx) = mpsc::channel();
        let relay_stop = Arc::clone(&bridge_stop);
        let relay = thread::spawn(move || {
            let result = relay_remote_ws(
                client,
                &target,
                Some("resolved-token"),
                &head,
                Duration::from_secs(9),
                Duration::from_secs(9),
                relay_stop,
            );
            let _ = outcome_tx.send(result);
        });

        // Live, and relaying: the upgrade reached the client and an upstream frame came
        // back through the tunnel.
        let response = read_test_head(&mut probe);
        assert!(response.starts_with("HTTP/1.1 101"), "{response}");
        assert_eq!(read_server_frame(&mut probe), b"tick");

        // The premise of the whole case: had the tunnel already been over, the flag
        // would prove nothing. Nothing here has raised it yet.
        assert!(
            matches!(outcome_rx.try_recv(), Err(mpsc::TryRecvError::Empty)),
            "the WS tunnel ended on its own before the bridge was stopped"
        );

        bridge_stop.store(true, Ordering::SeqCst);
        let started = Instant::now();
        // Deterministic wait, no polling: the watchdog's `shutdown(Both)` sends the FIN,
        // so the client's own blocking read ends. Bytes already in the kernel buffer may
        // still be read first, so only the end of the stream (or an error) closes this.
        let mut ended = None;
        let mut buffer = [0u8; 64];
        while ended.is_none() && started.elapsed() < Duration::from_secs(20) {
            match probe.read(&mut buffer) {
                Ok(0) => ended = Some("eof"),
                Ok(_) => {}
                Err(_) => ended = Some("error"),
            }
        }
        let elapsed = started.elapsed();

        assert!(
            elapsed < Duration::from_secs(5),
            "the client side of the WS tunnel only closed after {elapsed:?} ({}); \
             one watchdog tick is 3s and the silent-connection reap is 9s, so a close \
             this late was not the bridge stop",
            ended.unwrap_or("still open")
        );

        // The relay's own return: the peer is still connected here, so a prompt
        // return can only come from the plain pumps seeing the stop through the
        // short read poll, not from a hangup waking a blocking recv.
        stop_sending.store(true, Ordering::SeqCst);
        let result = match outcome_rx.recv_timeout(Duration::from_secs(5)) {
            Ok(result) => result,
            Err(_) => panic!("relay_remote_ws never returned after the bridge stopped"),
        };
        drop(probe);
        assert!(
            result.is_ok(),
            "a bridge-stopped WS tunnel was reported as a failure: {:?}",
            result.err()
        );

        let frames = upstream.join().unwrap();
        assert!(
            frames >= 2,
            "the upstream never kept the tunnel busy: {frames}"
        );
        let _ = relay.join();
    }
}
