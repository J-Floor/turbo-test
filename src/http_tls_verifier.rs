//! Who a peer is. rustls asks one of these about the certificate; the verdict is OpenSSL's
//! (`http_tls_chain.rs`), because Node's is.
use super::certificate::{Certificate, Uses, CLIENT, SERVER};
use super::chain::{self, Terms};
use super::names;
use super::revocation::List;
use super::signature::{self, Version};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::{
    CertificateError, DigitallySignedStruct, DistinguishedName, Error, OtherError, SignatureScheme,
};
use std::sync::Arc;

type Checked<T> = Result<T, Error>;

/// Node's code for a certificate that does not count, as rustls carries it.
#[derive(Debug)]
pub(super) struct Refused(pub &'static str);
impl std::fmt::Display for Refused {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "the certificate was refused: {}", self.0)
    }
}
impl std::error::Error for Refused {}

/// What a peer's certificate must lead to.
#[derive(Debug, Default)]
pub(super) struct Trust {
    /// What `ca` names, or else the public roots and the ones of `NODE_EXTRA_CA_CERTS`.
    pub store: Vec<CertificateDer<'static>>,
    pub partial: bool,
    /// `crl`, as DER.
    pub lists: Vec<Vec<u8>>,
}
/// The ones that can be read; the others are nobody's issuer.
fn all<'a>(certificates: &'a [CertificateDer<'_>]) -> Vec<Certificate<'a>> {
    let read = |one: &'a CertificateDer<'_>| Certificate::read(one.as_ref());
    certificates.iter().filter_map(read).collect()
}
impl Trust {
    fn refusal(
        &self,
        leaf: &CertificateDer<'_>,
        rest: &[CertificateDer<'_>],
        uses: &Uses,
        now: UnixTime,
    ) -> Option<&'static str> {
        let Some(leaf) = Certificate::read(leaf) else {
            return Some("ERR_TLS_HANDSHAKE_FAILED");
        };
        let lists: Vec<_> = self
            .lists
            .iter()
            .filter_map(|one| List::read(one))
            .collect();
        let terms = Terms {
            store: &all(&self.store),
            partial: self.partial,
            lists: &lists,
            uses,
            now,
        };
        chain::refusal(&leaf, &all(rest), &terms)
    }
    /// The names a server gives its clients to choose a certificate by.
    fn subjects(&self) -> Vec<DistinguishedName> {
        let roots = all(&self.store);
        let name = |root: &Certificate<'_>| root.parsed.subject().as_raw().to_vec().into();
        roots.iter().map(name).collect()
    }
}
/// `leaf` and its issuers from `store`, as far as they go: what OpenSSL sends when `cert` has no
/// more than the certificate itself.
pub(super) fn with_issuers(
    leaf: CertificateDer<'static>,
    store: &[CertificateDer<'static>],
) -> Vec<CertificateDer<'static>> {
    let issuers = Certificate::read(&leaf).map(|own| {
        let store = all(store);
        let (path, _) = chain::path(&own, &[], &store, false, UnixTime::now());
        let above = path.chain.iter().skip(1);
        above.map(|one| one.der.to_vec().into()).collect::<Vec<_>>()
    });
    std::iter::once(leaf)
        .chain(issuers.into_iter().flatten())
        .collect()
}

/// A client's check of the server.
#[derive(Debug)]
pub(super) struct ServerCertificates {
    pub trust: Trust,
    pub provider: Arc<CryptoProvider>,
}
impl ServerCertificates {
    /// Everything but the host name, which `tls.connect` leaves to `checkServerIdentity`.
    pub fn refusal(
        &self,
        leaf: &CertificateDer<'_>,
        rest: &[CertificateDer<'_>],
        now: UnixTime,
    ) -> Option<&'static str> {
        self.trust.refusal(leaf, rest, &SERVER, now)
    }
}
impl ServerCertVerifier for ServerCertificates {
    fn verify_server_cert(
        &self,
        leaf: &CertificateDer<'_>,
        rest: &[CertificateDer<'_>],
        name: &ServerName<'_>,
        _: &[u8],
        now: UnixTime,
    ) -> Checked<ServerCertVerified> {
        if let Some(code) = self.refusal(leaf, rest, now) {
            let refused = OtherError(Arc::new(Refused(code)));
            return Err(CertificateError::Other(refused).into());
        }
        match Certificate::read(leaf).is_some_and(|leaf| names::names(&leaf, name)) {
            true => Ok(ServerCertVerified::assertion()),
            false => Err(CertificateError::NotValidForName.into()),
        }
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signed: &DigitallySignedStruct,
    ) -> Checked<HandshakeSignatureValid> {
        signature::proves(&self.provider, Version::Tls12, message, certificate, signed)
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signed: &DigitallySignedStruct,
    ) -> Checked<HandshakeSignatureValid> {
        signature::proves(&self.provider, Version::Tls13, message, certificate, signed)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        schemes(&self.provider)
    }
}
fn schemes(provider: &CryptoProvider) -> Vec<SignatureScheme> {
    provider
        .signature_verification_algorithms
        .supported_schemes()
}

/// What a server with `requestCert` asks of its clients.
#[derive(Debug)]
pub(super) struct Clients {
    trust: Trust,
    provider: Arc<CryptoProvider>,
    hints: Vec<DistinguishedName>,
    /// `rejectUnauthorized`: a client without a certificate that counts is turned away.
    pub required: bool,
}
impl Clients {
    pub fn new(trust: Trust, provider: Arc<CryptoProvider>, required: bool) -> Self {
        Self {
            hints: trust.subjects(),
            trust,
            provider,
            required,
        }
    }
    /// Why the client's certificate does not count, as Node's `authorizationError` names it.
    pub fn refusal(&self, sent: &[CertificateDer<'_>]) -> Option<&'static str> {
        let Some((leaf, rest)) = sent.split_first() else {
            return Some("UNABLE_TO_GET_ISSUER_CERT");
        };
        self.trust.refusal(leaf, rest, &CLIENT, UnixTime::now())
    }
}
/// Any certificate the client proves to own completes the handshake; `refusal` judges it.
impl ClientCertVerifier for Clients {
    fn client_auth_mandatory(&self) -> bool {
        self.required
    }
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &self.hints
    }
    fn verify_client_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: UnixTime,
    ) -> Checked<ClientCertVerified> {
        Ok(ClientCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signed: &DigitallySignedStruct,
    ) -> Checked<HandshakeSignatureValid> {
        signature::proves(&self.provider, Version::Tls12, message, certificate, signed)
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signed: &DigitallySignedStruct,
    ) -> Checked<HandshakeSignatureValid> {
        signature::proves(&self.provider, Version::Tls13, message, certificate, signed)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        schemes(&self.provider)
    }
}

/// `rejectUnauthorized: false`: any server that proves to own its certificate.
#[derive(Debug)]
pub(super) struct AnyServer(pub Arc<CryptoProvider>);
impl ServerCertVerifier for AnyServer {
    fn verify_server_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Checked<ServerCertVerified> {
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signed: &DigitallySignedStruct,
    ) -> Checked<HandshakeSignatureValid> {
        signature::proves(&self.0, Version::Tls12, message, certificate, signed)
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signed: &DigitallySignedStruct,
    ) -> Checked<HandshakeSignatureValid> {
        signature::proves(&self.0, Version::Tls13, message, certificate, signed)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        schemes(&self.0)
    }
}

#[cfg(test)]
#[path = "http_tls_verifier_tests.rs"]
mod tests;
