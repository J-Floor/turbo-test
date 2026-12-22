//! Node HTTPS uses rustls and the existing incremental HTTP decoder.
//! DNS and the TLS handshake stay off the isolate thread. Plain HTTP does no TLS work.
use super::{fail, io_error, Result};
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::{
    ClientConfig, ClientConnection, RootCertStore, ServerConfig, ServerConnection, StreamOwned,
    SupportedProtocolVersion,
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

type TlsStream = StreamOwned<ClientConnection, TcpStream>;
pub(crate) enum Socket {
    Plain(TcpStream),
    Secure(Box<TlsStream>),
    Accepted(
        Box<StreamOwned<ServerConnection, TcpStream>>,
        Arc<Listening>,
    ),
}
/// A server's TLS settings. `checks` judges a client certificate the handshake let through.
pub(crate) struct Listening {
    config: Arc<ServerConfig>,
    checks: Option<Arc<dyn ClientCertVerifier>>,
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
                if tls.conn.is_handshaking() {
                    settled(tls.conn.complete_io(&mut tls.sock))?;
                }
                Ok((!tls.conn.is_handshaking()).then(|| terms(&tls.conn)))
            }
            Self::Accepted(tls, listening) => {
                if tls.conn.is_handshaking() {
                    settled(tls.conn.complete_io(&mut tls.sock))?;
                }
                let done = !tls.conn.is_handshaking();
                Ok(done.then(|| agreed(&tls.conn, listening.checks.as_deref())))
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
    /// Announce the end of a server's data, so that the peer does not see a truncation.
    pub fn close_notify(&mut self) {
        match self {
            Self::Plain(_) => return,
            Self::Secure(tls) => tls.conn.send_close_notify(),
            Self::Accepted(tls, _) => tls.conn.send_close_notify(),
        }
        let _ = self.flush();
    }
}
/// A non-blocking step of a handshake: not ready yet is not a failure.
fn settled(step: std::io::Result<(usize, usize)>) -> Result<()> {
    step.map(drop).or_else(handshake_error)
}
/// What either end learns from a finished handshake.
fn terms(session: &rustls::CommonState) -> Value {
    let protocol = match session.protocol_version() {
        Some(rustls::ProtocolVersion::TLSv1_2) => "TLSv1.2",
        _ => "TLSv1.3",
    };
    let leaf = session.peer_certificates().and_then(<[_]>::first);
    serde_json::json!({
        "alpnProtocol": session.alpn_protocol().map(|name| String::from_utf8_lossy(name)),
        "protocol": protocol,
        "peerCertificate": leaf.map(|der| super::encoded(der)),
    })
}
/// `tls.connect`'s check of the server. The handshake lets any certificate the server proves
/// to own through, and this judges it before any data goes out, so that the error carries
/// Node's code (a self-signed certificate is told from an unknown issuer).
pub(crate) struct Judge {
    verifier: Arc<rustls::client::WebPkiServerVerifier>,
    name: rustls::pki_types::ServerName<'static>,
    /// `rejectUnauthorized`: a refused certificate fails the connection.
    pub required: bool,
}
impl Judge {
    /// Why the server's certificate does not count, as `authorizationError` names it.
    pub fn refusal(&self, socket: &Socket) -> Option<&'static str> {
        use rustls::client::danger::ServerCertVerifier;
        let Socket::Secure(tls) = socket else {
            return None;
        };
        let (leaf, rest) = tls.conn.peer_certificates()?.split_first()?;
        let now = rustls::pki_types::UnixTime::now();
        match self
            .verifier
            .verify_server_cert(leaf, rest, &self.name, &[], now)
        {
            Ok(_) => None,
            Err(error) => Some(refusal_code(error, leaf)),
        }
    }
}
fn refusal_code(error: rustls::Error, leaf: &[u8]) -> &'static str {
    match error {
        rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer)
            if self_issued(leaf) =>
        {
            "DEPTH_ZERO_SELF_SIGNED_CERT"
        }
        rustls::Error::InvalidCertificate(error) => certificate_code(&error),
        _ => "ERR_TLS_HANDSHAKE_FAILED",
    }
}
/// A client TLS session over `tcp`, which may still be connecting, and its judge.
pub(crate) fn connecting(args: &Value, host: &str, tcp: TcpStream) -> Result<(Socket, Judge)> {
    let mut open = args.clone();
    open["rejectUnauthorized"] = Value::Bool(false);
    let stream = StreamOwned::new(session(&open, host)?, tcp);
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let verifier = rustls::client::WebPkiServerVerifier::builder_with_provider(
        Arc::new(trust(args)?),
        provider,
    )
    .build()
    .map_err(config_error)?;
    let judge = Judge {
        verifier,
        name: server_name(args, host)?,
        required: args["rejectUnauthorized"] != false,
    };
    Ok((Socket::Secure(Box::new(stream)), judge))
}
/// Why the client's certificate does not count, as Node's `authorizationError` names it.
fn refusal(session: &ServerConnection, checks: &dyn ClientCertVerifier) -> Option<&'static str> {
    let Some((leaf, rest)) = session.peer_certificates().and_then(<[_]>::split_first) else {
        return Some("UNABLE_TO_GET_ISSUER_CERT");
    };
    match checks.verify_client_cert(leaf, rest, rustls::pki_types::UnixTime::now()) {
        Ok(_) => None,
        Err(rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer))
            if self_issued(leaf) =>
        {
            Some("DEPTH_ZERO_SELF_SIGNED_CERT")
        }
        Err(rustls::Error::InvalidCertificate(error)) => Some(certificate_code(&error)),
        Err(_) => Some("ERR_TLS_HANDSHAKE_FAILED"),
    }
}
fn self_issued(certificate: &[u8]) -> bool {
    x509_parser::parse_x509_certificate(certificate)
        .is_ok_and(|(_, parsed)| parsed.issuer() == parsed.subject())
}
fn agreed(session: &ServerConnection, checks: Option<&dyn ClientCertVerifier>) -> Value {
    let refused = checks.and_then(|checks| refusal(session, checks));
    let mut agreed = terms(session);
    agreed["servername"] = session.server_name().into();
    agreed["authorized"] = (checks.is_some() && refused.is_none()).into();
    agreed["authorizationError"] = refused.into();
    agreed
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
impl Read for Socket {
    fn read(&mut self, bytes: &mut [u8]) -> std::io::Result<usize> {
        match self {
            Self::Plain(tcp) => tcp.read(bytes),
            Self::Secure(tls) => tls.read(bytes),
            // a client that closes without close_notify has still closed
            Self::Accepted(tls, _) => match tls.read(bytes) {
                Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => Ok(0),
                result => result,
            },
        }
    }
}
impl Write for Socket {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        match self {
            Self::Plain(tcp) => tcp.write(bytes),
            Self::Secure(tls) => tls.write(bytes),
            Self::Accepted(tls, _) => tls.write(bytes),
        }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            Self::Plain(tcp) => tcp.flush(),
            Self::Secure(tls) => tls.flush(),
            Self::Accepted(tls, _) => tls.flush(),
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
    let tcp = connect_tcp(host, port, control)?;
    remember_socket(control, &tcp)?;
    let mut tls = StreamOwned::new(session(args, host)?, tcp);
    handshake(&mut tls, control)?;
    ready_socket(&mut tls)?;
    Ok(Socket::Secure(Box::new(tls)))
}
fn connect_tcp(host: &str, port: u16, control: &Control) -> Result<TcpStream> {
    let addresses = (host.trim_matches(['[', ']']), port)
        .to_socket_addrs()
        .map_err(|e| fail("ENOTFOUND", &e.to_string()))?;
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
    let code = match error
        .get_ref()
        .and_then(|cause| cause.downcast_ref::<rustls::Error>())
    {
        Some(rustls::Error::InvalidCertificate(certificate)) => certificate_code(certificate),
        _ => "ERR_TLS_HANDSHAKE_FAILED",
    };
    Err(fail(code, &error.to_string()))
}
fn certificate_code(error: &rustls::CertificateError) -> &'static str {
    use rustls::CertificateError::*;
    match error {
        UnknownIssuer => "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
        NotValidForName | NotValidForNameContext { .. } => "ERR_TLS_CERT_ALTNAME_INVALID",
        _ => certificate_time_code(error),
    }
}
fn certificate_time_code(error: &rustls::CertificateError) -> &'static str {
    use rustls::CertificateError::*;
    match error {
        Expired | ExpiredContext { .. } => "CERT_HAS_EXPIRED",
        NotValidYet | NotValidYetContext { .. } => "CERT_NOT_YET_VALID",
        _ => "ERR_TLS_HANDSHAKE_FAILED",
    }
}
fn add_pem(roots: &mut RootCertStore, pem: &[u8]) -> Result<()> {
    let certificates = rustls_pemfile::certs(&mut &*pem)
        .collect::<std::io::Result<Vec<_>>>()
        .map_err(io_error)?;
    if certificates.is_empty() {
        return Err(fail(
            "ERR_TLS_INVALID_CA",
            "CA contains no PEM certificates",
        ));
    }
    for certificate in certificates {
        roots
            .add(certificate)
            .map_err(|e| fail("ERR_TLS_INVALID_CA", &e.to_string()))?;
    }
    Ok(())
}
fn custom_trust(ca: &Value) -> Result<RootCertStore> {
    let mut roots = RootCertStore::empty();
    let certificates = ca.as_array().ok_or_else(|| {
        fail(
            "ERR_INVALID_ARG_TYPE",
            "HTTPS CA must be a list of PEM strings",
        )
    })?;
    for pem in certificates {
        let pem = pem
            .as_str()
            .ok_or_else(|| fail("ERR_INVALID_ARG_TYPE", "Invalid CA PEM"))?;
        add_pem(&mut roots, pem.as_bytes())?;
    }
    Ok(roots)
}
fn trust(args: &Value) -> Result<RootCertStore> {
    if let Some(ca) = args.get("ca") {
        return custom_trust(ca);
    }
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    if let Some(file) = args["extraCa"].as_str() {
        add_pem(&mut roots, &std::fs::read(file).map_err(io_error)?)?;
    }
    Ok(roots)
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
type Certificates = Vec<rustls::pki_types::CertificateDer<'static>>;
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
fn private_key(value: &Value) -> Result<rustls::pki_types::PrivateKeyDer<'static>> {
    let pem = strings(value).next().unwrap_or("");
    rustls_pemfile::private_key(&mut pem.as_bytes())
        .map_err(io_error)?
        .ok_or_else(|| fail("ERR_OSSL_UNSUPPORTED", "No PEM private key"))
}
fn certified(args: &Value) -> Result<Arc<rustls::sign::CertifiedKey>> {
    let provider = rustls::crypto::ring::default_provider();
    rustls::sign::CertifiedKey::from_der(
        certificates(&args["cert"])?,
        private_key(&args["key"])?,
        &provider,
    )
    .map(Arc::new)
    .map_err(key_error)
}
fn key_error(error: rustls::Error) -> super::Failure {
    match error {
        rustls::Error::InconsistentKeys(_) => {
            fail("ERR_OSSL_X509_KEY_VALUES_MISMATCH", "key values mismatch")
        }
        other => config_error(other),
    }
}
/// What `createServer` can tell about its certificate before it listens.
pub(super) fn check_identity(args: &Value) -> Result<()> {
    certified(args).map(drop)
}
/// The default certificate and the ones `server.addContext` names.
#[derive(Debug)]
struct ByName {
    default: Arc<rustls::sign::CertifiedKey>,
    names: Vec<(String, Arc<rustls::sign::CertifiedKey>)>,
}
fn matches_name(pattern: &str, name: &str) -> bool {
    match pattern.strip_prefix("*.") {
        Some(domain) => name.split_once('.').is_some_and(|(_, rest)| rest == domain),
        None => pattern.eq_ignore_ascii_case(name),
    }
}
impl rustls::server::ResolvesServerCert for ByName {
    fn resolve(
        &self,
        hello: rustls::server::ClientHello<'_>,
    ) -> Option<Arc<rustls::sign::CertifiedKey>> {
        let name = hello.server_name().unwrap_or("");
        // the context added last wins, as in Node
        let named = self.names.iter().rev().find(|(p, _)| matches_name(p, name));
        Some(Arc::clone(named.map_or(&self.default, |(_, key)| key)))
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
        default: certified(args)?,
        names,
    }))
}
/// `requestCert`: ask for a client certificate from the `ca` roots (the public ones without it).
fn client_checks(
    args: &Value,
    provider: &Arc<rustls::crypto::CryptoProvider>,
) -> Result<Option<Arc<dyn ClientCertVerifier>>> {
    if args["requestCert"] != true {
        return Ok(None);
    }
    rustls::server::WebPkiClientVerifier::builder_with_provider(
        Arc::new(trust(args)?),
        Arc::clone(provider),
    )
    .build()
    .map(Some)
    .map_err(config_error)
}
/// `rejectUnauthorized: false`: any certificate the client proves to own completes the
/// handshake, as in Node; `refusal` judges it afterwards.
#[derive(Debug)]
struct AnyClient(Arc<dyn ClientCertVerifier>);
impl ClientCertVerifier for AnyClient {
    fn client_auth_mandatory(&self) -> bool {
        false
    }
    fn root_hint_subjects(&self) -> &[rustls::DistinguishedName] {
        self.0.root_hint_subjects()
    }
    fn verify_client_cert(
        &self,
        _: &rustls::pki_types::CertificateDer<'_>,
        _: &[rustls::pki_types::CertificateDer<'_>],
        _: rustls::pki_types::UnixTime,
    ) -> std::result::Result<ClientCertVerified, rustls::Error> {
        Ok(ClientCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        self.0.verify_tls12_signature(message, cert, dss)
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        self.0.verify_tls13_signature(message, cert, dss)
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.supported_verify_schemes()
    }
}
fn handshake_verifier(
    args: &Value,
    checks: Option<&Arc<dyn ClientCertVerifier>>,
) -> Arc<dyn ClientCertVerifier> {
    match checks {
        None => rustls::server::WebPkiClientVerifier::no_client_auth(),
        Some(checks) if args["rejectUnauthorized"] == false => {
            Arc::new(AnyClient(Arc::clone(checks)))
        }
        Some(checks) => Arc::clone(checks),
    }
}
pub(crate) fn server_config(args: &Value) -> Result<Arc<Listening>> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let checks = client_checks(args, &provider)?;
    let verifier = handshake_verifier(args, checks.as_ref());
    let mut config = ServerConfig::builder_with_provider(provider)
        .with_protocol_versions(&versions(args)?)
        .map_err(config_error)?
        .with_client_cert_verifier(verifier)
        .with_cert_resolver(by_name(args)?);
    config.alpn_protocols = strings(&args["alpn"])
        .map(|name| name.as_bytes().to_vec())
        .collect();
    Ok(Arc::new(Listening {
        config: Arc::new(config),
        checks,
    }))
}
/// The client's own certificate, when it has one.
fn identified(
    builder: rustls::ConfigBuilder<ClientConfig, rustls::client::WantsClientCert>,
    args: &Value,
) -> Result<ClientConfig> {
    if args.get("cert").is_none() {
        return Ok(builder.with_no_client_auth());
    }
    builder
        .with_client_auth_cert(certificates(&args["cert"])?, private_key(&args["key"])?)
        .map_err(config_error)
}
fn config(args: &Value) -> Result<Arc<ClientConfig>> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = ClientConfig::builder_with_provider(Arc::clone(&provider))
        .with_protocol_versions(&versions(args)?)
        .map_err(config_error)?
        .with_root_certificates(trust(args)?);
    let mut config = identified(builder, args)?;
    // HTTPS requests speak HTTP/1.1; `tls.connect` names its own protocols
    config.alpn_protocols = match args["alpn"].as_array() {
        Some(_) => strings(&args["alpn"])
            .map(|name| name.as_bytes().to_vec())
            .collect(),
        None => vec![b"http/1.1".to_vec()],
    };
    config.enable_sni = args["servername"] != "";
    if args["rejectUnauthorized"] == false {
        config
            .dangerous()
            .set_certificate_verifier(Arc::new(NoCertificateVerification(provider)));
    }
    Ok(Arc::new(config))
}
#[derive(Debug)]
struct NoCertificateVerification(Arc<rustls::crypto::CryptoProvider>);
impl rustls::client::danger::ServerCertVerifier for NoCertificateVerification {
    fn verify_server_cert(
        &self,
        _: &rustls::pki_types::CertificateDer<'_>,
        _: &[rustls::pki_types::CertificateDer<'_>],
        _: &rustls::pki_types::ServerName<'_>,
        _: &[u8],
        _: rustls::pki_types::UnixTime,
    ) -> std::result::Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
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
    fn trust_replaces_default_roots_and_rejects_malformed_pem() {
        assert!(!trust(&json!({})).unwrap().is_empty());
        assert!(trust(&json!({"ca":[]})).unwrap().is_empty());
        assert_eq!(
            trust(&json!({"ca":[include_str!("../tests/data/https-089/ca.pem")]}))
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            trust(&json!({"ca":"not-a-list"})).unwrap_err().code,
            "ERR_INVALID_ARG_TYPE"
        );
        assert_eq!(
            trust(&json!({"ca":[42]})).unwrap_err().code,
            "ERR_INVALID_ARG_TYPE"
        );
        assert_eq!(
            trust(&json!({"ca":["not-a-cert"]})).unwrap_err().code,
            "ERR_TLS_INVALID_CA"
        );
    }
    #[test]
    fn certificate_errors_keep_node_codes_without_parsing_display_messages() {
        use rustls::CertificateError::*;
        let cases = [
            (UnknownIssuer, "UNABLE_TO_VERIFY_LEAF_SIGNATURE"),
            (NotValidForName, "ERR_TLS_CERT_ALTNAME_INVALID"),
            (Expired, "CERT_HAS_EXPIRED"),
            (NotValidYet, "CERT_NOT_YET_VALID"),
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
            connect_tcp("localhost", 0, &control).unwrap_err().code,
            "ECONNRESET"
        );
    }
}

#[cfg(test)]
#[path = "http_tls_safety_tests.rs"]
mod safety_tests;
