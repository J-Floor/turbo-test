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
use x509_parser::prelude::{
    ASN1Time, AuthorityKeyIdentifier, FromDer, KeyIdentifier, ParsedExtension, X509Certificate,
};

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

/// Whether one extension leaves the certificate to a TLS server.
fn allows_server(extension: &ParsedExtension<'_>) -> bool {
    match extension {
        ParsedExtension::KeyUsage(usage) => {
            usage.digital_signature() || usage.key_encipherment() || usage.key_agreement()
        }
        ParsedExtension::ExtendedKeyUsage(extended) => extended.server_auth,
        ParsedExtension::NSCertType(kinds) => kinds.ssl_server(),
        _ => true,
    }
}

/// The purpose OpenSSL asks of a server's certificate, in each extension that names one.
fn serves_tls(certificate: &X509Certificate<'_>) -> bool {
    certificate
        .extensions()
        .iter()
        .all(|extension| allows_server(extension.parsed_extension()))
}

/// OpenSSL trusts no certificate with a known extension that it cannot read.
fn is_readable(certificate: &X509Certificate<'_>) -> bool {
    let mut extensions = certificate.extensions().iter();
    !extensions.any(|extension| {
        matches!(
            extension.parsed_extension(),
            ParsedExtension::ParseError { .. }
        )
    })
}

fn subject_key<'a>(certificate: &'a X509Certificate<'a>) -> Option<&'a KeyIdentifier<'a>> {
    certificate
        .extensions()
        .iter()
        .find_map(|extension| match extension.parsed_extension() {
            ParsedExtension::SubjectKeyIdentifier(key) => Some(key),
            _ => None,
        })
}

fn authority<'a>(certificate: &'a X509Certificate<'a>) -> Option<&'a AuthorityKeyIdentifier<'a>> {
    certificate
        .extensions()
        .iter()
        .find_map(|extension| match extension.parsed_extension() {
            ParsedExtension::AuthorityKeyIdentifier(authority) => Some(authority),
            _ => None,
        })
}

/// Two values differ only where the certificate has both.
fn may_equal<T: PartialEq>(one: Option<T>, other: Option<T>) -> bool {
    one.is_none() || other.is_none() || one == other
}

/// Whether the authority of a self-issued certificate is the certificate itself: by the key
/// identifier and the serial number, where it has them.
fn is_own_authority(certificate: &X509Certificate<'_>) -> bool {
    authority(certificate).is_none_or(|authority| {
        may_equal(authority.key_identifier.as_ref(), subject_key(certificate))
            && may_equal(
                authority.authority_cert_serial,
                Some(certificate.raw_serial()),
            )
    })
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
    fn trusts(&self, leaf: &CertificateDer<'_>, certificate: &X509Certificate<'_>) -> bool {
        self.trusted.iter().any(|trusted| trusted == leaf)
            && is_readable(certificate)
            && is_own_authority(certificate)
    }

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
        if !self.trusts(leaf, &certificate) {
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
