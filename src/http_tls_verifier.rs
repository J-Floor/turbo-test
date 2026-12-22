//! The checks of a peer's certificate: webpki's, and the cases where OpenSSL, and so Node, says
//! something else. A development server often sends one self-signed certificate with `CA:TRUE`,
//! which its clients name in `ca`; webpki never takes a CA certificate for a peer's own. OpenSSL
//! wants the root itself in `ca` and in date, where webpki takes any certificate for an anchor.
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::client::{verify_server_name, WebPkiServerVerifier};
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::server::danger::ClientCertVerifier;
use rustls::server::ParsedCertificate;
use rustls::{CertificateError, DigitallySignedStruct, Error, OtherError, SignatureScheme};
use std::sync::Arc;
use x509_parser::prelude::{
    ASN1Time, AuthorityKeyIdentifier, ExtendedKeyUsage, FromDer, GeneralName, KeyIdentifier,
    KeyUsage, NSCertType, ParsedExtension, X509Certificate,
};

type Checked<T> = Result<T, Error>;

/// The certificates `ca` names, whole: a trust anchor keeps only the name and the key.
#[derive(Debug, Default)]
pub(super) struct Named {
    pub certificates: Vec<CertificateDer<'static>>,
    /// `crl` was given, so that a certificate without a list of its issuer does not count.
    pub revocation: bool,
}
#[derive(Debug)]
pub(super) struct ServerCertificates {
    /// None without any root.
    pub webpki: Option<Arc<WebPkiServerVerifier>>,
    pub named: Named,
    pub provider: Arc<CryptoProvider>,
}
#[derive(Debug)]
pub(super) struct ClientCertificates {
    /// None without any root.
    pub webpki: Option<Arc<dyn ClientCertVerifier>>,
    pub named: Named,
}

fn parsed<'a>(certificate: &'a CertificateDer<'_>) -> Checked<X509Certificate<'a>> {
    X509Certificate::from_der(certificate)
        .map(|(_, parsed)| parsed)
        .map_err(|_| CertificateError::BadEncoding.into())
}
pub(super) fn self_issued(certificate: &CertificateDer<'_>) -> bool {
    parsed(certificate).is_ok_and(|parsed| parsed.issuer() == parsed.subject())
}
/// Whether OpenSSL ends a chain at this certificate of `ca`: its own authority, and in date.
pub(super) fn is_root(certificate: &CertificateDer<'_>, now: UnixTime) -> bool {
    self_issued(certificate)
        && parsed(certificate)
            .is_ok_and(|root| may_be_issuer(&root, &root) && in_time(&root, now).is_ok())
}

/// webpki's refusal of a CA certificate as the peer's.
fn is_ca_refusal(error: &Error) -> bool {
    let Error::InvalidCertificate(CertificateError::Other(OtherError(cause))) = error else {
        return false;
    };
    matches!(
        cause.downcast_ref::<webpki::Error>(),
        Some(webpki::Error::CaUsedAsEndEntity)
    )
}
fn is_name_refusal(error: &Error) -> bool {
    use CertificateError::{NotValidForName, NotValidForNameContext};
    matches!(
        error,
        Error::InvalidCertificate(NotValidForName | NotValidForNameContext { .. })
    )
}

/// What one end's certificate must allow, in each extension that names a use.
struct Uses {
    key: fn(&KeyUsage) -> bool,
    extended: fn(&ExtendedKeyUsage<'_>) -> bool,
    netscape: fn(&NSCertType) -> bool,
}
const SERVER: Uses = Uses {
    key: |usage| usage.digital_signature() || usage.key_encipherment() || usage.key_agreement(),
    extended: |extended| extended.server_auth,
    netscape: |kinds| kinds.ssl_server(),
};
const CLIENT: Uses = Uses {
    key: |usage| usage.digital_signature() || usage.key_agreement(),
    extended: |extended| extended.client_auth,
    netscape: |kinds| kinds.ssl_client(),
};
impl Uses {
    fn allowed_by(&self, extension: &ParsedExtension<'_>) -> bool {
        match extension {
            ParsedExtension::KeyUsage(usage) => (self.key)(usage),
            ParsedExtension::ExtendedKeyUsage(extended) => (self.extended)(extended),
            ParsedExtension::NSCertType(kinds) => (self.netscape)(kinds),
            _ => true,
        }
    }
    /// The purpose OpenSSL asks of the certificate.
    fn suit(&self, certificate: &X509Certificate<'_>) -> bool {
        certificate
            .extensions()
            .iter()
            .all(|extension| self.allowed_by(extension.parsed_extension()))
    }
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

/// Whether `issuer` can be the authority of a certificate: by the key identifier and the serial
/// number, where they have them.
fn may_be_issuer(certificate: &X509Certificate<'_>, issuer: &X509Certificate<'_>) -> bool {
    authority(certificate).is_none_or(|authority| {
        may_equal(authority.key_identifier.as_ref(), subject_key(issuer))
            && may_equal(authority.authority_cert_serial, Some(issuer.raw_serial()))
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

/// Whether `root` may issue certificates. Name constraints are webpki's to judge, so not here.
fn may_issue(root: &X509Certificate<'_>) -> bool {
    let is_ca = root
        .basic_constraints()
        .is_ok_and(|limits| limits.is_some_and(|limits| limits.value.ca));
    let free = root.name_constraints().is_ok_and(|names| names.is_none());
    is_ca
        && free
        && root
            .key_usage()
            .is_ok_and(|usage| usage.is_none_or(|usage| usage.value.key_cert_sign()))
}
fn signed_by(certificate: &X509Certificate<'_>, root: &CertificateDer<'_>) -> bool {
    let provider = rustls::crypto::ring::default_provider();
    let algorithms = provider.signature_verification_algorithms.all;
    let (signed, signature) = (
        certificate.tbs_certificate.as_ref(),
        &certificate.signature_value.data,
    );
    webpki::EndEntityCert::try_from(root).is_ok_and(|root| {
        algorithms
            .iter()
            .any(|algorithm| root.verify_signature(*algorithm, signed, signature).is_ok())
    })
}
/// Whether `root`, one of `ca`, issued this certificate itself.
fn issued_by(certificate: &X509Certificate<'_>, root: &CertificateDer<'_>, now: UnixTime) -> bool {
    is_root(root, now)
        && parsed(root).is_ok_and(|parent| {
            certificate.issuer() == parent.subject()
                && may_be_issuer(certificate, &parent)
                && may_issue(&parent)
        })
        && signed_by(certificate, root)
}

impl Named {
    /// Whether `ca` names this self-issued certificate, and it stands for itself.
    fn trusts(&self, leaf: &CertificateDer<'_>, certificate: &X509Certificate<'_>) -> bool {
        self.certificates.iter().any(|named| named == leaf)
            && is_readable(certificate)
            && may_be_issuer(certificate, certificate)
    }
    /// What the peer sent, and the certificates of `ca` that can only stand between it and a root.
    fn between<'a>(&'a self, rest: &'a [CertificateDer<'a>]) -> Vec<CertificateDer<'a>> {
        let own = self.certificates.iter().filter(|named| !self_issued(named));
        rest.iter().chain(own).cloned().collect()
    }
    /// webpki's verdict on `leaf`, looked at again where Node's may differ.
    fn judged(
        &self,
        verdict: Checked<()>,
        leaf: &CertificateDer<'_>,
        rest: &[CertificateDer<'_>],
        now: UnixTime,
        uses: &Uses,
    ) -> Checked<()> {
        let certificate = parsed(leaf)?;
        // the same name and key do not make it the certificate that `ca` names
        if self_issued(leaf) && !self.trusts(leaf, &certificate) {
            in_time(&certificate, now)?;
            return Err(CertificateError::UnknownIssuer.into());
        }
        match verdict {
            Err(error) if is_ca_refusal(&error) => self.vouched(leaf, &certificate, rest, now)?,
            Err(Error::InvalidCertificate(CertificateError::UnknownIssuer)) => {
                return Err(self.unknown(&certificate, rest, now))
            }
            verdict => verdict?,
        }
        if !uses.suit(&certificate) {
            return Err(CertificateError::InvalidPurpose.into());
        }
        Ok(())
    }
    /// A peer's own CA certificate counts when `ca` names it, or names the root that issued it.
    fn vouched(
        &self,
        leaf: &CertificateDer<'_>,
        certificate: &X509Certificate<'_>,
        rest: &[CertificateDer<'_>],
        now: UnixTime,
    ) -> Checked<()> {
        in_time(certificate, now)?;
        let issued = |root| issued_by(certificate, root, now);
        if !self_issued(leaf) && !self.certificates.iter().any(issued) {
            return Err(self.unknown(certificate, rest, now));
        }
        if self.revocation {
            return Err(CertificateError::UnknownRevocationStatus.into());
        }
        Ok(())
    }
    /// Why no root was found: a root of `ca` that is out of date is no root.
    fn unknown(
        &self,
        certificate: &X509Certificate<'_>,
        rest: &[CertificateDer<'_>],
        now: UnixTime,
    ) -> Error {
        let between = self.between(rest);
        let chain: Vec<_> = between.iter().filter_map(|one| parsed(one).ok()).collect();
        let named = self.certificates.iter().filter(|named| self_issued(named));
        named
            .filter_map(|root| parsed(root).ok())
            .filter(|root| {
                let mut issuers = chain.iter().chain([certificate]).map(|one| one.issuer());
                issuers.any(|issuer| issuer == root.subject())
            })
            .find_map(|root| in_time(&root, now).err())
            .unwrap_or_else(|| CertificateError::UnknownIssuer.into())
    }
}

/// The name in a certificate without any alternative name, as Node still reads it.
fn is_common_name(certificate: &X509Certificate<'_>, name: &ServerName<'_>) -> bool {
    let ServerName::DnsName(host) = name else {
        return false;
    };
    let named = |names: &[GeneralName<'_>]| {
        names
            .iter()
            .any(|name| matches!(name, GeneralName::DNSName(_)))
    };
    let alternatives = certificate.subject_alternative_name();
    if !alternatives
        .is_ok_and(|names| !names.is_some_and(|names| named(&names.value.general_names)))
    {
        return false;
    }
    let mut common = certificate.subject().iter_common_name();
    common.any(|one| {
        one.as_str()
            .is_ok_and(|one| one.eq_ignore_ascii_case(host.as_ref()))
    })
}
fn names_host(leaf: &CertificateDer<'_>, name: &ServerName<'_>) -> Checked<()> {
    verify_server_name(&ParsedCertificate::try_from(leaf)?, name).or_else(|error| {
        let common = is_common_name(&parsed(leaf)?, name);
        common.then_some(()).ok_or(error)
    })
}

fn unknown() -> Checked<()> {
    Err(CertificateError::UnknownIssuer.into())
}
impl ServerCertificates {
    /// Everything but the host name, which `tls.connect` leaves to `checkServerIdentity`.
    pub fn chain(
        &self,
        leaf: &CertificateDer<'_>,
        rest: &[CertificateDer<'_>],
        now: UnixTime,
    ) -> Checked<()> {
        let anyone = ServerName::IpAddress(std::net::Ipv4Addr::LOCALHOST.into());
        let verdict = self.webpki.as_ref().map_or_else(unknown, |webpki| {
            webpki
                .verify_server_cert(leaf, &self.named.between(rest), &anyone, &[], now)
                .map(drop)
                // webpki looks at the name last
                .or_else(|error| is_name_refusal(&error).then_some(()).ok_or(error))
        });
        self.named.judged(verdict, leaf, rest, now, &SERVER)
    }
}
impl ClientCertificates {
    pub fn chain(
        &self,
        leaf: &CertificateDer<'_>,
        rest: &[CertificateDer<'_>],
        now: UnixTime,
    ) -> Checked<()> {
        let verdict = self.webpki.as_ref().map_or_else(unknown, |webpki| {
            let between = self.named.between(rest);
            webpki.verify_client_cert(leaf, &between, now).map(drop)
        });
        self.named.judged(verdict, leaf, rest, now, &CLIENT)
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
        self.chain(leaf, rest, now)?;
        names_host(leaf, name)?;
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Checked<HandshakeSignatureValid> {
        let algorithms = &self.provider.signature_verification_algorithms;
        verify_tls12_signature(message, certificate, signature, algorithms)
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Checked<HandshakeSignatureValid> {
        let algorithms = &self.provider.signature_verification_algorithms;
        verify_tls13_signature(message, certificate, signature, algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

#[cfg(test)]
#[path = "http_tls_verifier_tests.rs"]
mod tests;
