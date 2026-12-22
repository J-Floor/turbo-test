//! Node HTTPS uses rustls and the existing incremental HTTP decoder.
//! DNS and the TLS handshake stay off the isolate thread. Plain HTTP does no TLS work.
#[path = "http_tls_certificate.rs"]
mod certificate;
#[path = "http_tls_chain.rs"]
mod chain;
#[path = "http_tls_errors.rs"]
mod errors;
#[path = "http_tls_names.rs"]
mod names;
#[path = "http_tls_peers.rs"]
mod peers;
#[path = "http_tls_revocation.rs"]
mod revocation;
#[path = "http_tls_signature.rs"]
mod signature;
#[path = "http_tls_verifier.rs"]
mod verifier;
use super::{fail, io_error, Result};
pub(crate) use errors::caused_code;
use peers::terms;
pub(crate) use peers::Judge;
use rustls::{
    ClientConfig, ClientConnection, ConnectionCommon, ServerConfig, ServerConnection, SideData,
    StreamOwned, SupportedProtocolVersion,
};
use serde_json::Value;
use std::io::{Read, Write};
use std::net::{Shutdown, TcpStream, ToSocketAddrs};
use std::ops::Deref;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc, Mutex,
};
use std::time::{Duration, Instant};
use verifier::{AnyServer, Clients};

type TlsStream = StreamOwned<ClientConnection, TcpStream>;
pub(crate) enum Socket {
    Plain(TcpStream),
    Secure(Box<TlsStream>),
    Accepted(
        Box<StreamOwned<ServerConnection, TcpStream>>,
        Arc<Listening>,
    ),
}
/// A server's TLS settings. `clients` judges a client certificate the handshake let through.
pub(crate) struct Listening {
    config: Arc<ServerConfig>,
    clients: Option<Arc<Clients>>,
}
impl Socket {
    /// A server's TLS over an accepted connection; the handshake is driven by `handshake`.
    pub fn accepted(listening: Arc<Listening>, tcp: TcpStream) -> Result<Self> {
        tcp.set_nonblocking(true).map_err(io_error)?;
        let session = ServerConnection::new(Arc::clone(&listening.config)).map_err(config_error)?;
        let stream = Box::new(StreamOwned::new(session, tcp));
        Ok(Self::Accepted(stream, listening))
    }
    /// What the handshake agreed on, or None while it goes on.
    pub fn handshake(&mut self) -> Result<Option<Value>> {
        match self {
            Self::Plain(_) => Ok(Some(Value::Null)),
            Self::Secure(tls) => {
                unanswered(&mut tls.conn, &mut tls.sock).or_else(handshake_error)?;
                Ok((!tls.conn.is_handshaking()).then(|| terms(&tls.conn)))
            }
            Self::Accepted(tls, listening) => {
                unanswered(&mut tls.conn, &mut tls.sock)
                    .or_else(handshake_error)
                    .map_err(hung_up)?;
                if tls.conn.is_handshaking() {
                    return Ok(None);
                }
                let agreed = agreed(&tls.conn, listening.clients.as_deref())?;
                sent_or_blocked(push(&mut tls.conn, &mut tls.sock)).map_err(io_error)?;
                Ok(Some(agreed))
            }
        }
    }
    /// TLS records still waiting for the peer to read: written here, not yet sent.
    pub fn unsent(&self) -> bool {
        match self {
            Self::Plain(_) => false,
            Self::Secure(tls) => tls.conn.wants_write(),
            Self::Accepted(tls, _) => tls.conn.wants_write(),
        }
    }
    /// Announce the end of a side's data, so that the peer does not see a truncation: true once
    /// that is out, or can no longer be.
    pub fn close_notify(&mut self) -> bool {
        match self {
            Self::Plain(_) => {}
            Self::Secure(tls) => tls.conn.send_close_notify(),
            Self::Accepted(tls, _) => tls.conn.send_close_notify(),
        }
        !matches!(self.flush(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    }
}
/// Hand every waiting record to the socket: `WouldBlock` once it takes no more. Unlike rustls's
/// own streams, which take in records while they send, so that a side that is blocked on either
/// one stops both.
fn push<S: SideData>(conn: &mut ConnectionCommon<S>, tcp: &mut TcpStream) -> std::io::Result<()> {
    while conn.wants_write() {
        match conn.write_tls(tcp) {
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            step => drop(step?),
        }
    }
    Ok(())
}
fn sent_or_blocked(step: std::io::Result<()>) -> std::io::Result<()> {
    match step {
        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => Ok(()),
        step => step,
    }
}
/// Encrypt some of `bytes`. rustls takes nothing while its buffer is full, which must not read
/// as a dead socket: the records before these go out first.
fn send<S: SideData>(
    conn: &mut ConnectionCommon<S>,
    tcp: &mut TcpStream,
    bytes: &[u8],
) -> std::io::Result<usize> {
    push(conn, tcp)?;
    let taken = conn.writer().write(bytes)?;
    sent_or_blocked(push(conn, tcp)).map(|()| taken)
}
/// Decrypted bytes, whether or not this side's own records can go out.
fn receive<S: SideData>(
    conn: &mut ConnectionCommon<S>,
    tcp: &mut TcpStream,
    bytes: &mut [u8],
) -> std::io::Result<usize> {
    loop {
        match conn.reader().read(bytes) {
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => take_in(conn, tcp)?,
            read => return read,
        };
    }
}
/// Take in what the peer sent; what is wrong with it goes back as an alert.
fn take_in<S: SideData>(
    conn: &mut ConnectionCommon<S>,
    tcp: &mut TcpStream,
) -> std::io::Result<usize> {
    let size = loop {
        match conn.read_tls(tcp) {
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            step => break step?,
        }
    };
    conn.process_new_packets().map_err(|error| {
        let _ = push(conn, tcp);
        std::io::Error::new(std::io::ErrorKind::InvalidData, error)
    })?;
    Ok(size)
}
/// A handshake up to this side's last flight, which stays unsent until the peer is judged: a
/// peer that is refused must not take the handshake for done (as in Node). `complete_io` would
/// send it.
fn unanswered<S: SideData>(
    conn: &mut ConnectionCommon<S>,
    tcp: &mut TcpStream,
) -> std::io::Result<()> {
    while conn.is_handshaking() {
        if conn.wants_write() {
            push(conn, tcp)?;
        } else if take_in(conn, tcp)? == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
    }
    Ok(())
}
/// A client TLS session over `tcp`, which may still be connecting, and its judge. The host
/// matters to `servername` only, which is empty when the client names none.
pub(crate) fn connecting(args: &Value, tcp: TcpStream) -> Result<(Socket, Judge)> {
    let mut open = args.clone();
    open["rejectUnauthorized"] = Value::Bool(false);
    let stream = StreamOwned::new(session(&open, "localhost")?, tcp);
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let judge = Judge::new(args, provider)?;
    Ok((Socket::Secure(Box::new(stream)), judge))
}
/// A server's side of a finished handshake; a client that does not count is hung up on.
fn agreed(session: &ServerConnection, clients: Option<&Clients>) -> Result<Value> {
    let refused = clients
        .and_then(|clients| clients.refusal(session.peer_certificates().unwrap_or_default()));
    if refused.is_some() && clients.is_some_and(|clients| clients.required) {
        return Err(fail("ECONNRESET", HUNG_UP));
    }
    let mut agreed = terms(session);
    agreed["servername"] = session.server_name().into();
    agreed["authorized"] = (clients.is_some() && refused.is_none()).into();
    agreed["authorizationError"] = refused.into();
    Ok(agreed)
}
const HUNG_UP: &str = "socket hang up";
/// The server's words for a client that left.
fn hung_up(mut failure: super::Failure) -> super::Failure {
    if failure.code == "ECONNRESET" {
        failure.message = HUNG_UP.into();
    }
    failure
}
impl From<TcpStream> for Socket {
    fn from(value: TcpStream) -> Self {
        Self::Plain(value)
    }
}
impl Deref for Socket {
    type Target = TcpStream;
    fn deref(&self) -> &TcpStream {
        match self {
            Self::Plain(tcp) => tcp,
            Self::Secure(tls) => &tls.sock,
            Self::Accepted(tls, _) => &tls.sock,
        }
    }
}
/// `net.Socket({ fd })` also takes a pipe or a terminal, which refuse a socket's calls.
fn or_pipe(
    done: std::io::Result<usize>,
    pipe: impl FnOnce() -> std::io::Result<usize>,
) -> std::io::Result<usize> {
    match done {
        Err(error) if pipe::refused(&error) => pipe(),
        done => done,
    }
}
#[cfg(unix)]
mod pipe {
    use std::io::{Error, Result};
    use std::net::TcpStream;
    use std::os::fd::AsRawFd;

    pub fn refused(error: &Error) -> bool {
        error.raw_os_error() == Some(libc::ENOTSOCK)
    }
    fn moved(count: isize) -> Result<usize> {
        usize::try_from(count).map_err(|_| Error::last_os_error())
    }
    pub fn read(file: &TcpStream, bytes: &mut [u8]) -> Result<usize> {
        // SAFETY: the buffer is live and as long as told; `file` owns the descriptor.
        moved(unsafe { libc::read(file.as_raw_fd(), bytes.as_mut_ptr().cast(), bytes.len()) })
    }
    pub fn write(file: &TcpStream, bytes: &[u8]) -> Result<usize> {
        // SAFETY: as in `read`.
        moved(unsafe { libc::write(file.as_raw_fd(), bytes.as_ptr().cast(), bytes.len()) })
    }
}
#[cfg(not(unix))]
mod pipe {
    use std::io::{Error, Result};
    use std::net::TcpStream;

    pub fn refused(_: &Error) -> bool {
        false
    }
    pub fn read(_: &TcpStream, _: &mut [u8]) -> Result<usize> {
        Ok(0)
    }
    pub fn write(_: &TcpStream, _: &[u8]) -> Result<usize> {
        Ok(0)
    }
}
impl Read for Socket {
    fn read(&mut self, bytes: &mut [u8]) -> std::io::Result<usize> {
        match self {
            Self::Plain(tcp) => or_pipe(tcp.read(bytes), || pipe::read(tcp, bytes)),
            Self::Secure(tls) => receive(&mut tls.conn, &mut tls.sock, bytes),
            // a client that closes without close_notify has still closed
            Self::Accepted(tls, _) => match receive(&mut tls.conn, &mut tls.sock, bytes) {
                Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => Ok(0),
                result => result,
            },
        }
    }
}
impl Write for Socket {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        match self {
            Self::Plain(tcp) => or_pipe(tcp.write(bytes), || pipe::write(tcp, bytes)),
            Self::Secure(tls) => send(&mut tls.conn, &mut tls.sock, bytes),
            Self::Accepted(tls, _) => send(&mut tls.conn, &mut tls.sock, bytes),
        }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            Self::Plain(tcp) => tcp.flush(),
            Self::Secure(tls) => push(&mut tls.conn, &mut tls.sock),
            Self::Accepted(tls, _) => push(&mut tls.conn, &mut tls.sock),
        }
    }
}
#[derive(Default)]
struct Control {
    cancelled: AtomicBool,
    socket: Mutex<Option<TcpStream>>,
}
impl Control {
    fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
        if let Some(socket) = self
            .socket
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
        {
            let _ = socket.shutdown(Shutdown::Both);
        }
    }
    fn check(&self) -> Result<()> {
        if self.cancelled.load(Ordering::Acquire) {
            Err(fail("ECONNRESET", "HTTPS request was cancelled"))
        } else {
            Ok(())
        }
    }
}
pub(super) struct Pending {
    receiver: mpsc::Receiver<Result<Socket>>,
    control: Option<Arc<Control>>,
    pub output: Vec<u8>,
    pub finish: bool,
    pub pending_ack: bool,
    pub head: bool,
    pub no_delay: bool,
}
impl Pending {
    pub fn new(args: &Value) -> Result<Self> {
        let control = Arc::new(Control::default());
        let worker_control = Arc::clone(&control);
        let args = args.clone();
        let head = args["head"].as_bool().unwrap_or(false);
        let (sender, receiver) = mpsc::channel();
        std::thread::Builder::new()
            .name("turbo-test-https".into())
            .spawn(move || {
                let _ = sender.send(connect(&args, &worker_control));
            })
            .map_err(io_error)?;
        Ok(Self {
            receiver,
            control: Some(control),
            output: Vec::new(),
            finish: false,
            pending_ack: false,
            head,
            no_delay: true,
        })
    }
    pub fn poll(&mut self) -> Option<Result<Socket>> {
        match self.receiver.try_recv() {
            Ok(result) => {
                self.control.take();
                Some(result)
            }
            Err(mpsc::TryRecvError::Empty) => None,
            Err(mpsc::TryRecvError::Disconnected) => Some(Err(fail(
                "ERR_TLS_HANDSHAKE_FAILED",
                "HTTPS handshake worker exited",
            ))),
        }
    }
}
impl Drop for Pending {
    fn drop(&mut self) {
        if let Some(control) = &self.control {
            control.cancel();
        }
    }
}

fn endpoint(args: &Value) -> Result<(&str, u16)> {
    let host = args["host"]
        .as_str()
        .ok_or_else(|| fail("ERR_INVALID_ARG_TYPE", "Missing HTTPS hostname"))?;
    let port = args["port"]
        .as_u64()
        .filter(|port| *port <= 65535)
        .ok_or_else(|| fail("ERR_SOCKET_BAD_PORT", "Invalid HTTPS port"))?;
    Ok((host, port as u16))
}
fn remember_socket(control: &Control, tcp: &TcpStream) -> Result<()> {
    *control.socket.lock().unwrap_or_else(|e| e.into_inner()) =
        Some(tcp.try_clone().map_err(io_error)?);
    control.check()
}
fn server_name(args: &Value, host: &str) -> Result<rustls::pki_types::ServerName<'static>> {
    let name = args["servername"]
        .as_str()
        .filter(|name| !name.is_empty())
        .unwrap_or(host)
        .trim_matches(['[', ']'])
        .to_owned();
    rustls::pki_types::ServerName::try_from(name)
        .map_err(|_| fail("ERR_TLS_INVALID_SERVER_NAME", "Invalid TLS server name"))
}
fn session(args: &Value, host: &str) -> Result<ClientConnection> {
    let name = server_name(args, host)?;
    ClientConnection::new(config(args)?, name)
        .map_err(|e| fail("ERR_TLS_HANDSHAKE_FAILED", &e.to_string()))
}
fn ready_socket(tls: &mut TlsStream) -> Result<()> {
    tls.sock.set_read_timeout(None).map_err(io_error)?;
    tls.sock.set_write_timeout(None).map_err(io_error)?;
    tls.sock.set_nonblocking(true).map_err(io_error)
}
fn connect(args: &Value, control: &Control) -> Result<Socket> {
    let (host, port) = endpoint(args)?;
    let tcp = connect_tcp(&hosts(args, host), port, control)?;
    remember_socket(control, &tcp)?;
    let mut tls = StreamOwned::new(session(args, host)?, tcp);
    handshake(&mut tls, control)?;
    ready_socket(&mut tls)?;
    Ok(Socket::Secure(Box::new(tls)))
}
/// The addresses a request's `lookup` found, else the host itself.
fn hosts<'a>(args: &'a Value, host: &'a str) -> Vec<&'a str> {
    match args["addresses"].as_array() {
        Some(found) => found.iter().filter_map(Value::as_str).collect(),
        None => vec![host],
    }
}
fn socket_addresses(hosts: &[&str], port: u16) -> std::io::Result<Vec<std::net::SocketAddr>> {
    let mut addresses = Vec::new();
    for host in hosts {
        addresses.extend((host.trim_matches(['[', ']']), port).to_socket_addrs()?);
    }
    Ok(addresses)
}
fn connect_tcp(hosts: &[&str], port: u16, control: &Control) -> Result<TcpStream> {
    let addresses = socket_addresses(hosts, port).map_err(|e| fail("ENOTFOUND", &e.to_string()))?;
    let mut failure = fail("ENOTFOUND", "HTTPS hostname has no addresses");
    for address in addresses {
        control.check()?;
        match TcpStream::connect_timeout(&address, Duration::from_secs(5)) {
            Ok(tcp) => {
                tcp.set_nodelay(true).map_err(io_error)?;
                return Ok(tcp);
            }
            Err(error) => failure = io_error(error),
        }
    }
    Err(failure)
}
fn handshake_timeouts(tls: &mut TlsStream) -> Result<()> {
    tls.sock
        .set_read_timeout(Some(Duration::from_millis(100)))
        .map_err(io_error)?;
    tls.sock
        .set_write_timeout(Some(Duration::from_millis(100)))
        .map_err(io_error)
}
fn handshake(tls: &mut TlsStream, control: &Control) -> Result<()> {
    handshake_timeouts(tls)?;
    let deadline = Instant::now() + Duration::from_secs(10);
    while tls.conn.is_handshaking() {
        control.check()?;
        if Instant::now() >= deadline {
            return Err(fail("ETIMEDOUT", "TLS handshake timed out"));
        }
        if let Err(error) = tls.conn.complete_io(&mut tls.sock) {
            handshake_error(error)?;
        }
    }
    Ok(())
}
fn handshake_error(error: std::io::Error) -> Result<()> {
    if matches!(
        error.kind(),
        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
    ) {
        return Ok(());
    }
    let code = errors::handshake_code(&error);
    let message = match code.as_str() {
        "ECONNRESET" => {
            "Client network socket disconnected before secure TLS connection was established".into()
        }
        _ => error.to_string(),
    };
    Err(fail(&code, &message))
}
fn config_error(error: impl std::fmt::Display) -> super::Failure {
    fail("ERR_TLS_CONFIG", &error.to_string())
}
/// The position of a `minVersion` / `maxVersion` name among Node's four.
fn version_rank(value: &Value, fallback: usize) -> Result<usize> {
    let Some(name) = value.as_str() else {
        return Ok(fallback);
    };
    ["TLSv1", "TLSv1.1", "TLSv1.2", "TLSv1.3"]
        .iter()
        .position(|known| *known == name)
        .ok_or_else(|| {
            fail(
                "ERR_TLS_INVALID_PROTOCOL_VERSION",
                &format!("{name:?} is not a valid TLS protocol version"),
            )
        })
}
/// TLS 1.2 and 1.3, cut to the asked range; older versions do not exist here.
fn versions(args: &Value) -> Result<Vec<&'static SupportedProtocolVersion>> {
    let minimum = version_rank(&args["minVersion"], 2)?;
    let maximum = version_rank(&args["maxVersion"], 3)?;
    let allowed: Vec<_> = [(2, &rustls::version::TLS12), (3, &rustls::version::TLS13)]
        .into_iter()
        .filter(|(rank, _)| (minimum..=maximum).contains(rank))
        .map(|(_, version)| version)
        .collect();
    if allowed.is_empty() {
        return Err(fail(
            "ERR_TLS_PROTOCOL_VERSION_CONFLICT",
            "Only TLSv1.2 and TLSv1.3 are supported",
        ));
    }
    Ok(allowed)
}
type Certificate = rustls::pki_types::CertificateDer<'static>;
type Certificates = Vec<Certificate>;
fn strings(value: &Value) -> impl Iterator<Item = &str> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
}
fn certificates(value: &Value) -> Result<Certificates> {
    let pem = strings(value).collect::<Vec<_>>().join("\n");
    rustls_pemfile::certs(&mut pem.as_bytes())
        .collect::<std::io::Result<Vec<_>>>()
        .map_err(io_error)
}
/// The certificates of a text up to one that cannot be read, by either label they have.
fn pem_certificates(text: &str) -> Certificates {
    let text = text.replace("X509 CERTIFICATE-----", "CERTIFICATE-----");
    rustls_pemfile::certs(&mut text.as_bytes())
        .map_while(std::result::Result::ok)
        .collect()
}
fn private_key(value: &Value) -> Result<rustls::pki_types::PrivateKeyDer<'static>> {
    let pem = strings(value).next().unwrap_or("");
    let read = rustls_pemfile::private_key(&mut pem.as_bytes());
    read.ok().flatten().ok_or_else(|| {
        fail(
            "ERR_OSSL_UNSUPPORTED",
            "error:1E08010C:DECODER routines::unsupported",
        )
    })
}
/// The certificates to send: a single one gets its issuers from `ca`, as OpenSSL does.
fn own_chain(args: &Value) -> Result<Certificates> {
    let mut chain = certificates(&args["cert"])?;
    match chain.pop() {
        Some(leaf) if chain.is_empty() && args.get("ca").is_some() => {
            Ok(verifier::with_issuers(leaf, &peers::store(args)?))
        }
        last => {
            chain.extend(last);
            Ok(chain)
        }
    }
}
fn certified(args: &Value) -> Result<Arc<rustls::sign::CertifiedKey>> {
    let provider = rustls::crypto::ring::default_provider();
    rustls::sign::CertifiedKey::from_der(own_chain(args)?, private_key(&args["key"])?, &provider)
        .map(Arc::new)
        .map_err(key_error)
}
fn key_error(error: rustls::Error) -> super::Failure {
    match error {
        rustls::Error::InconsistentKeys(_) => fail(
            "ERR_OSSL_X509_KEY_VALUES_MISMATCH",
            "error:05800074:x509 certificate routines::key values mismatch",
        ),
        other => config_error(other),
    }
}
/// What `createServer` can tell about its certificate before it listens.
pub(super) fn check_identity(args: &Value) -> Result<()> {
    certified(args).map(drop)
}
/// What `createSecureContext` can tell about its options: a certificate or a key may be alone.
pub(crate) fn check_context(args: &Value) -> Result<()> {
    if args.get("cert").is_some() && certificates(&args["cert"])?.is_empty() {
        return Err(fail(
            "ERR_OSSL_PEM_NO_START_LINE",
            "error:0480006C:PEM routines::no start line",
        ));
    }
    if args.get("key").is_some() {
        private_key(&args["key"])?;
    }
    if has_identity(args) {
        certified(args)?;
    }
    versions(args)?;
    peers::revocation_lists(args).map(drop)
}
fn has_identity(args: &Value) -> bool {
    ["cert", "key"].iter().all(|name| args.get(*name).is_some())
}
/// The default certificate and the ones `server.addContext` names.
#[derive(Debug)]
struct ByName {
    /// None fails each handshake that no name answers, as in Node.
    default: Option<Arc<rustls::sign::CertifiedKey>>,
    names: Vec<(String, Arc<rustls::sign::CertifiedKey>)>,
}
/// `*` stands for any part of one label.
fn matches_label(pattern: &str, label: &str) -> bool {
    let Some((start, rest)) = pattern.split_once('*') else {
        return pattern == label;
    };
    let ends = |at: usize| label.is_char_boundary(at) && matches_label(rest, &label[at..]);
    label.starts_with(start) && (start.len()..=label.len()).any(ends)
}
fn matches_name(pattern: &str, name: &str) -> bool {
    let (pattern, name) = (pattern.to_ascii_lowercase(), name.to_ascii_lowercase());
    let labels: Vec<_> = name.split('.').collect();
    let patterns: Vec<_> = pattern.split('.').collect();
    let mut pairs = patterns.iter().zip(&labels);
    !name.is_empty()
        && patterns.len() == labels.len()
        && pairs.all(|(pattern, label)| matches_label(pattern, label))
}
impl rustls::server::ResolvesServerCert for ByName {
    fn resolve(
        &self,
        hello: rustls::server::ClientHello<'_>,
    ) -> Option<Arc<rustls::sign::CertifiedKey>> {
        let name = hello.server_name().unwrap_or("");
        // the context added last wins, as in Node
        let named = self.names.iter().rev().find(|(p, _)| matches_name(p, name));
        named.map(|(_, key)| key).or(self.default.as_ref()).cloned()
    }
}
fn by_name(args: &Value) -> Result<Arc<ByName>> {
    let names = args["contexts"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|context| {
            let name = context["name"].as_str().unwrap_or("").to_owned();
            Ok((name, certified(context)?))
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(Arc::new(ByName {
        default: has_identity(args).then(|| certified(args)).transpose()?,
        names,
    }))
}
pub(crate) fn server_config(args: &Value) -> Result<Arc<Listening>> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let clients = peers::clients(args, &provider)?;
    let verifier = match &clients {
        None => rustls::server::WebPkiClientVerifier::no_client_auth(),
        Some(clients) => Arc::clone(clients) as Arc<dyn rustls::server::danger::ClientCertVerifier>,
    };
    let mut config = ServerConfig::builder_with_provider(provider)
        .with_protocol_versions(&versions(args)?)
        .map_err(config_error)?
        .with_client_cert_verifier(verifier)
        .with_cert_resolver(by_name(args)?);
    config.alpn_protocols = peers::protocols(&args["alpn"]);
    Ok(Arc::new(Listening {
        config: Arc::new(config),
        clients,
    }))
}
/// The client's own certificate, when it has one.
fn identified(
    builder: rustls::ConfigBuilder<ClientConfig, rustls::client::WantsClientCert>,
    args: &Value,
) -> Result<ClientConfig> {
    if !has_identity(args) {
        return Ok(builder.with_no_client_auth());
    }
    builder
        .with_client_auth_cert(own_chain(args)?, private_key(&args["key"])?)
        .map_err(config_error)
}
/// How a client checks the server.
fn server_check(
    args: &Value,
    provider: Arc<rustls::crypto::CryptoProvider>,
) -> Result<Arc<dyn rustls::client::danger::ServerCertVerifier>> {
    if args["rejectUnauthorized"] == false {
        return Ok(Arc::new(AnyServer(provider)));
    }
    Ok(Arc::new(peers::server_certificates(args, provider)?))
}
fn config(args: &Value) -> Result<Arc<ClientConfig>> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = ClientConfig::builder_with_provider(Arc::clone(&provider))
        .with_protocol_versions(&versions(args)?)
        .map_err(config_error)?
        .dangerous()
        .with_custom_certificate_verifier(server_check(args, provider)?);
    let mut config = identified(builder, args)?;
    // HTTPS requests speak HTTP/1.1; `tls.connect` names its own protocols
    config.alpn_protocols = match args["alpn"].as_array() {
        Some(_) => peers::protocols(&args["alpn"]),
        None => vec![b"http/1.1".to_vec()],
    };
    config.enable_sni = args["servername"] != "";
    Ok(Arc::new(config))
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn endpoint_validation_does_not_invent_invalid_port_errors() {
        assert_eq!(
            endpoint(&json!({"host":"localhost","port":0})).unwrap(),
            ("localhost", 0)
        );
        assert_eq!(
            endpoint(&json!({"port":443})).unwrap_err().code,
            "ERR_INVALID_ARG_TYPE"
        );
        assert_eq!(
            endpoint(&json!({"host":"localhost","port":65536}))
                .unwrap_err()
                .code,
            "ERR_SOCKET_BAD_PORT"
        );
    }
    #[test]
    fn certificate_errors_keep_node_codes_without_parsing_display_messages() {
        use rustls::CertificateError::*;
        let cases = [
            (NotValidForName, "ERR_TLS_CERT_ALTNAME_INVALID"),
            (BadEncoding, "ERR_TLS_HANDSHAKE_FAILED"),
        ];
        for (error, code) in cases {
            let error = std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                rustls::Error::InvalidCertificate(error),
            );
            assert_eq!(handshake_error(error).unwrap_err().code, code);
        }
        assert!(handshake_error(std::io::ErrorKind::TimedOut.into()).is_ok());
        assert!(handshake_error(std::io::ErrorKind::WouldBlock.into()).is_ok());
    }
    #[test]
    fn server_settings_outside_what_exists_are_refused() {
        assert_eq!(
            versions(&json!({"minVersion":"SSLv3"})).unwrap_err().code,
            "ERR_TLS_INVALID_PROTOCOL_VERSION"
        );
        assert_eq!(
            versions(&json!({"maxVersion":"TLSv1.1"})).unwrap_err().code,
            "ERR_TLS_PROTOCOL_VERSION_CONFLICT"
        );
        let other = rustls::Error::General("unusable".into());
        assert_eq!(key_error(other).code, "ERR_TLS_CONFIG");
        assert!(matches_name("*.example.test", "a.example.test"));
        assert!(!matches_name("*.example.test", "example.test"));
        assert!(matches_name("*", "LOCALHOST"));
        assert!(!matches_name("*", ""));
        assert!(!matches_name("*", "a.test"));
        assert!(matches_name("q*x*.test", "qaxb.test"));
        assert!(!matches_name("q*x*.test", "qab.test"));
    }
    #[test]
    fn a_plain_socket_has_no_handshake_to_wait_for() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let tcp = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let mut socket = Socket::from(tcp);
        assert_eq!(socket.handshake().unwrap(), Some(Value::Null));
        assert!(!socket.unsent());
    }
    #[test]
    fn cancelled_control_cannot_start_a_new_connection() {
        let control = Control::default();
        control.cancel();
        assert_eq!(control.check().unwrap_err().code, "ECONNRESET");
        assert_eq!(
            connect_tcp(&["localhost"], 0, &control).unwrap_err().code,
            "ECONNRESET"
        );
    }
}

#[cfg(test)]
#[path = "http_tls_safety_tests.rs"]
mod safety_tests;
