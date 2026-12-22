//! The client's check of a server certificate: webpki's, and one case that webpki has no answer
//! for. A development server often sends one self-signed certificate with `CA:TRUE`, which its
//! clients name in `ca`. OpenSSL, and so Node, takes it for the server; webpki never takes a CA
//! certificate for one. Every other check still applies to it, here.
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::client::{verify_server_name, WebPkiServerVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::server::ParsedCertificate;
use rustls::{CertificateError, DigitallySignedStruct, Error, OtherError, SignatureScheme};
use std::sync::Arc;
use x509_parser::prelude::{ASN1Time, FromDer, X509Certificate};

type Checked<T> = Result<T, Error>;

#[derive(Debug)]
pub(super) struct ServerCertificates {
    pub webpki: Arc<WebPkiServerVerifier>,
    /// The certificates `ca` names, whole: a trust anchor keeps only the name and the key.
    pub trusted: Vec<CertificateDer<'static>>,
}

/// webpki's refusal of a CA certificate as the server's.
fn is_ca_refusal(error: &Error) -> bool {
    let Error::InvalidCertificate(CertificateError::Other(OtherError(cause))) = error else {
        return false;
    };
    matches!(
        cause.downcast_ref::<webpki::Error>(),
        Some(webpki::Error::CaUsedAsEndEntity)
    )
}

/// The purpose OpenSSL asks of a server's certificate: a key usage that TLS has a use for, and
/// `serverAuth`, each only where the certificate has the extension.
fn serves_tls(certificate: &X509Certificate<'_>) -> bool {
    let (Ok(usage), Ok(extended)) = (certificate.key_usage(), certificate.extended_key_usage())
    else {
        return false;
    };
    let usable = usage.is_none_or(|usage| {
        let usage = usage.value;
        usage.digital_signature() || usage.key_encipherment() || usage.key_agreement()
    });
    usable && extended.is_none_or(|extended| extended.value.server_auth)
}

fn in_time(certificate: &X509Certificate<'_>, now: UnixTime) -> Checked<()> {
    let now = i64::try_from(now.as_secs())
        .ok()
        .and_then(|seconds| ASN1Time::from_timestamp(seconds).ok())
        .ok_or(Error::FailedToGetCurrentTime)?;
    let validity = certificate.validity();
    if now < validity.not_before {
        return Err(CertificateError::NotValidYet.into());
    }
    if now > validity.not_after {
        return Err(CertificateError::Expired.into());
    }
    Ok(())
}

impl ServerCertificates {
    /// A self-signed CA certificate that `ca` names, checked for `name` at `now`. `refusal` is
    /// what webpki said of it.
    fn own(
        &self,
        leaf: &CertificateDer<'_>,
        name: &ServerName<'_>,
        now: UnixTime,
        refusal: Error,
    ) -> Checked<ServerCertVerified> {
        let (_, certificate) =
            X509Certificate::from_der(leaf).map_err(|_| CertificateError::BadEncoding)?;
        if certificate.issuer() != certificate.subject() {
            return Err(refusal);
        }
        if !self.trusted.iter().any(|trusted| trusted == leaf) {
            return Err(CertificateError::UnknownIssuer.into());
        }
        in_time(&certificate, now)?;
        if !serves_tls(&certificate) {
            return Err(CertificateError::InvalidPurpose.into());
        }
        verify_server_name(&ParsedCertificate::try_from(leaf)?, name)?;
        Ok(ServerCertVerified::assertion())
    }
}

impl ServerCertVerifier for ServerCertificates {
    fn verify_server_cert(
        &self,
        leaf: &CertificateDer<'_>,
        rest: &[CertificateDer<'_>],
        name: &ServerName<'_>,
        ocsp: &[u8],
        now: UnixTime,
    ) -> Checked<ServerCertVerified> {
        self.webpki
            .verify_server_cert(leaf, rest, name, ocsp, now)
            .or_else(|error| {
                if is_ca_refusal(&error) {
                    return self.own(leaf, name, now, error);
                }
                Err(error)
            })
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Checked<HandshakeSignatureValid> {
        self.webpki
            .verify_tls12_signature(message, certificate, signature)
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Checked<HandshakeSignatureValid> {
        self.webpki
            .verify_tls13_signature(message, certificate, signature)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.webpki.supported_verify_schemes()
    }
}

#[cfg(test)]
#[path = "http_tls_verifier_tests.rs"]
mod tests;
