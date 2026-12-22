//! Who the peer is: both ends let the handshake finish with any certificate the peer proves to
//! own, and judge it before any data goes out, as Node does. So the error has Node's code and the
//! peer that is refused sees the connection close.
use super::errors::certificate_code;
use super::verifier::{self_issued, ClientCertificates, Named, ServerCertificates};
use super::{config_error, fail, named_certificates, strings, trust, Result, Socket};
use rustls::client::danger::HandshakeSignatureValid;
use rustls::client::WebPkiServerVerifier;
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::{CertificateDer, CertificateRevocationListDer, UnixTime};
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::{
    CertificateError, CommonState, DigitallySignedStruct, DistinguishedName, Error, RootCertStore,
    ServerConnection, SignatureScheme,
};
use serde_json::Value;
use std::sync::Arc;
use x509_parser::prelude::{CertificateRevocationList, FromDer};

type Verdict = std::result::Result<(), Error>;

/// `tls.connect`'s check of the server's chain.
pub(crate) struct Judge(Arc<ServerCertificates>);
impl Judge {
    pub(super) fn new(args: &Value, provider: Arc<CryptoProvider>) -> Result<Self> {
        let roots = Arc::new(trust(args)?);
        server_certificates(args, roots, provider).map(Self)
    }
    /// Why the server's certificate does not count, as `authorizationError` names it.
    pub fn refusal(&self, socket: &Socket) -> Option<&'static str> {
        let Socket::Secure(tls) = socket else {
            return None;
        };
        let (leaf, rest) = tls.conn.peer_certificates()?.split_first()?;
        let verdict = self.0.chain(leaf, rest, UnixTime::now());
        refusal_code(verdict, leaf, rest)
    }
}
fn refusal_code(
    verdict: Verdict,
    leaf: &CertificateDer<'_>,
    rest: &[CertificateDer<'_>],
) -> Option<&'static str> {
    match verdict.err()? {
        Error::InvalidCertificate(CertificateError::UnknownIssuer) => {
            Some(unknown_code(leaf, rest))
        }
        Error::InvalidCertificate(error) => Some(certificate_code(&error)),
        _ => Some("ERR_TLS_HANDSHAKE_FAILED"),
    }
}
/// OpenSSL tells where the chain of an unknown issuer broke off.
fn unknown_code(leaf: &CertificateDer<'_>, rest: &[CertificateDer<'_>]) -> &'static str {
    if self_issued(leaf) {
        return "DEPTH_ZERO_SELF_SIGNED_CERT";
    }
    match rest.last() {
        None => "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
        Some(last) if self_issued(last) => "SELF_SIGNED_CERT_IN_CHAIN",
        Some(_) => "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    }
}

/// `crl`: the revocation lists, as DER.
fn revocation_lists(args: &Value) -> Result<Vec<CertificateRevocationListDer<'static>>> {
    let mut lists = Vec::new();
    for pem in strings(&args["crl"]) {
        lists.push(revocation_list(pem)?);
    }
    Ok(lists)
}
fn revocation_list(pem: &str) -> Result<CertificateRevocationListDer<'static>> {
    let list = rustls_pemfile::crls(&mut pem.as_bytes())
        .next()
        .and_then(std::result::Result::ok)
        .ok_or_else(|| fail("ERR_CRYPTO_OPERATION_FAILED", "Failed to parse CRL"))?;
    match webpki::BorrowedCertRevocationList::from_der(&list) {
        Ok(_) => Ok(list),
        Err(_) if is_version_1(&list) => Err(fail(
            "ERR_TLS_UNSUPPORTED_OPTION",
            "a version 1 CRL is not supported; one with the crlNumber extension has version 2",
        )),
        Err(_) => Err(fail("ERR_CRYPTO_OPERATION_FAILED", "Failed to parse CRL")),
    }
}
/// webpki reads only the version that has extensions.
fn is_version_1(list: &[u8]) -> bool {
    CertificateRevocationList::from_der(list).is_ok_and(|(_, list)| list.version().is_none())
}
pub(super) fn check_revocation_lists(args: &Value) -> Result<()> {
    revocation_lists(args).map(drop)
}
fn named(args: &Value) -> Result<Named> {
    Ok(Named {
        certificates: named_certificates(args)?,
        revocation: strings(&args["crl"]).next().is_some(),
    })
}

/// The check of the server's certificate against `roots`.
pub(super) fn server_certificates(
    args: &Value,
    roots: Arc<RootCertStore>,
    provider: Arc<CryptoProvider>,
) -> Result<Arc<ServerCertificates>> {
    // rustls builds no verifier without a root
    let webpki = match roots.is_empty() {
        true => None,
        false => Some(server_verifier(args, roots, Arc::clone(&provider))?),
    };
    Ok(Arc::new(ServerCertificates {
        webpki,
        named: named(args)?,
        provider,
    }))
}
fn server_verifier(
    args: &Value,
    roots: Arc<RootCertStore>,
    provider: Arc<CryptoProvider>,
) -> Result<Arc<WebPkiServerVerifier>> {
    WebPkiServerVerifier::builder_with_provider(roots, provider)
        .with_crls(revocation_lists(args)?)
        .enforce_revocation_expiration()
        .build()
        .map_err(config_error)
}
/// `requestCert`: ask for a client certificate from the `ca` roots (the public ones without it).
fn client_certificates(args: &Value, provider: &Arc<CryptoProvider>) -> Result<ClientCertificates> {
    let roots = Arc::new(trust(args)?);
    let webpki = match roots.is_empty() {
        true => None,
        false => Some(
            rustls::server::WebPkiClientVerifier::builder_with_provider(
                roots,
                Arc::clone(provider),
            )
            .with_crls(revocation_lists(args)?)
            .enforce_revocation_expiration()
            .build()
            .map_err(config_error)?,
        ),
    };
    Ok(ClientCertificates {
        webpki,
        named: named(args)?,
    })
}

/// What a server with `requestCert` asks of its clients.
#[derive(Debug)]
pub(super) struct Clients {
    checks: ClientCertificates,
    provider: Arc<CryptoProvider>,
    hints: Vec<DistinguishedName>,
    /// `rejectUnauthorized`: a client without a certificate that counts is turned away.
    pub required: bool,
}
impl Clients {
    pub fn new(args: &Value, provider: &Arc<CryptoProvider>) -> Result<Option<Arc<Self>>> {
        if args["requestCert"] != true {
            return Ok(None);
        }
        Ok(Some(Arc::new(Self {
            checks: client_certificates(args, provider)?,
            provider: Arc::clone(provider),
            hints: trust(args)?.subjects(),
            required: args["rejectUnauthorized"] != false,
        })))
    }
    /// Why the client's certificate does not count, as Node's `authorizationError` names it.
    pub fn refusal(&self, session: &ServerConnection) -> Option<&'static str> {
        let Some((leaf, rest)) = session.peer_certificates().and_then(<[_]>::split_first) else {
            return Some("UNABLE_TO_GET_ISSUER_CERT");
        };
        refusal_code(self.checks.chain(leaf, rest, UnixTime::now()), leaf, rest)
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
    ) -> std::result::Result<ClientCertVerified, Error> {
        Ok(ClientCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, Error> {
        let algorithms = &self.provider.signature_verification_algorithms;
        verify_tls12_signature(message, cert, dss, algorithms)
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, Error> {
        let algorithms = &self.provider.signature_verification_algorithms;
        verify_tls13_signature(message, cert, dss, algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

/// What either end learns from a finished handshake.
pub(super) fn terms(session: &CommonState) -> Value {
    let protocol = match session.protocol_version() {
        Some(rustls::ProtocolVersion::TLSv1_2) => "TLSv1.2",
        _ => "TLSv1.3",
    };
    let suite = session.negotiated_cipher_suite();
    let sent: Vec<_> = session.peer_certificates().into_iter().flatten().collect();
    serde_json::json!({
        "alpnProtocol": session.alpn_protocol().map(latin1),
        "protocol": protocol,
        "cipher": suite.map(|suite| format!("{:?}", suite.suite())),
        "peerCertificates": sent.iter().map(|der| super::super::encoded(der)).collect::<Vec<_>>(),
    })
}
fn latin1(name: &[u8]) -> String {
    name.iter().map(|byte| char::from(*byte)).collect()
}
/// `ALPNProtocols`: the bytes of each name, one to a character.
pub(super) fn protocols(names: &Value) -> Vec<Vec<u8>> {
    strings(names)
        .map(|name| name.chars().map(|letter| letter as u8).collect())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    const VERSION_1: &str = "-----BEGIN X509 CRL-----\n\
MIGrMFQwCgYIKoZIzj0EAwIwETEPMA0GA1UEAwwGVGVzdENBFw0yNjEyMjIyMTA1\n\
MjJaFw0yNjEyMjcyMTA1MjJaMBUwEwICEAIXDTI2MTIyMjIxMDUyMlowCgYIKoZI\n\
zj0EAwIDRwAwRAIgaiPyU6ycqnRACjESt3BrgrHugkdQysA/t+9G8b+yTOUCIG1z\n\
BBytPWXrDhQfJbJSWyW3jmN2UAsMaronEj39jmBV\n\
-----END X509 CRL-----\n";
    #[test]
    fn a_revocation_list_that_cannot_be_used_is_refused_by_its_reason() {
        for (list, code) in [
            (VERSION_1, "ERR_TLS_UNSUPPORTED_OPTION"),
            ("junk", "ERR_CRYPTO_OPERATION_FAILED"),
        ] {
            let error = check_revocation_lists(&json!({ "crl": [list] })).unwrap_err();
            assert_eq!(error.code, code);
        }
        check_revocation_lists(&json!({})).unwrap();
    }
}
