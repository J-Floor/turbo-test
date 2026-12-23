//! Signatures over certificates, revocation lists and handshakes, by the key alone: whether the
//! certificate around it counts is another question.
use super::certificate::{signing, Certificate};
use super::der;
use rustls::client::danger::HandshakeSignatureValid;
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{SignatureVerificationAlgorithm, SubjectPublicKeyInfoDer};
use rustls::{CertificateError, DigitallySignedStruct, Error, SignatureScheme};
use x509_parser::asn1_rs::BitString;
use x509_parser::prelude::AlgorithmIdentifier;

/// A certificate or a revocation list, and the parts of it that the signature is about.
pub(super) struct Document<'d> {
    pub der: &'d [u8],
    pub algorithm: &'d AlgorithmIdentifier<'d>,
    pub message: &'d [u8],
    pub signature: &'d BitString<'d>,
}
/// By the algorithm that the document names, both times that it does, and by no other: ring's
/// first, then the ones that only the crates behind `node:crypto` have.
pub(super) fn is_signed(key: &SubjectPublicKeyInfoDer<'_>, document: &Document<'_>) -> bool {
    let Some(named) = der::algorithm(document.der) else {
        return false;
    };
    let (message, signature) = (document.message, &document.signature.data[..]);
    document.signature.unused_bits == 0
        && (is_signed_by_ring(key, named, message, signature)
            || is_signed_otherwise(key, document.algorithm, message, signature))
}
fn is_signed_by_ring(
    key: &SubjectPublicKeyInfoDer<'_>,
    named: &[u8],
    message: &[u8],
    signature: &[u8],
) -> bool {
    let all = rustls::crypto::ring::default_provider()
        .signature_verification_algorithms
        .all;
    webpki::RawPublicKeyEntity::try_from(key).is_ok_and(|key| {
        all.iter()
            .filter(|one| one.signature_alg_id().as_ref() == named)
            .any(|one| key.verify_signature(*one, message, signature).is_ok())
    })
}
fn is_signed_otherwise(
    key: &SubjectPublicKeyInfoDer<'_>,
    algorithm: &AlgorithmIdentifier<'_>,
    message: &[u8],
    signature: &[u8],
) -> bool {
    match signing(algorithm) {
        Some(("rsa", digest)) => {
            crate::rsa_compat::is_signed(digest, message, key.as_ref(), signature)
        }
        Some(("ec", digest)) => is_ec_signed(key.as_ref(), digest, message, signature),
        _ => false,
    }
}
fn is_ec_signed(key: &[u8], digest: &str, message: &[u8], signature: &[u8]) -> bool {
    crate::ec_curves::Public::from_spki(key).is_ok_and(|key| {
        key.fixed_signature(signature)
            .is_some_and(|fixed| key.verify(digest, message, &fixed) == Ok(true))
    })
}

/// The digest of an RSA scheme, and whether it is PSS: ring takes no key under 2048 bits, which a
/// client that lets any server through still can meet.
fn rsa_scheme(scheme: SignatureScheme) -> Option<(&'static str, bool)> {
    use SignatureScheme as Scheme;
    let known = [
        (Scheme::RSA_PSS_SHA256, "sha256", true),
        (Scheme::RSA_PSS_SHA384, "sha384", true),
        (Scheme::RSA_PSS_SHA512, "sha512", true),
        (Scheme::RSA_PKCS1_SHA256, "sha256", false),
        (Scheme::RSA_PKCS1_SHA384, "sha384", false),
        (Scheme::RSA_PKCS1_SHA512, "sha512", false),
    ];
    let found = known.into_iter().find(|(one, _, _)| *one == scheme);
    found.map(|(_, digest, pss)| (digest, pss))
}
/// The version of the handshake: TLS 1.3 ties each scheme to one kind of key, and has no PKCS#1.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Version {
    Tls12,
    Tls13,
}
fn is_rsa_signed(
    version: Version,
    key: &[u8],
    message: &[u8],
    signed: &DigitallySignedStruct,
) -> bool {
    match rsa_scheme(signed.scheme) {
        Some((digest, true)) => {
            crate::rsa_compat::is_pss_signed(digest, message, key, signed.signature())
        }
        Some((digest, false)) if version == Version::Tls12 => {
            crate::rsa_compat::is_signed(digest, message, key, signed.signature())
        }
        _ => false,
    }
}
fn is_ring_signed(
    provider: &CryptoProvider,
    version: Version,
    key: &SubjectPublicKeyInfoDer<'_>,
    message: &[u8],
    signed: &DigitallySignedStruct,
) -> bool {
    let mapping = provider.signature_verification_algorithms.mapping;
    let found = mapping.iter().find(|(one, _)| *one == signed.scheme);
    let algorithms = found.map_or(&[][..], |(_, algorithms)| algorithms);
    let usable = match version {
        Version::Tls12 => algorithms,
        Version::Tls13 => &algorithms[..algorithms.len().min(1)],
    };
    webpki::RawPublicKeyEntity::try_from(key).is_ok_and(|key| {
        let good = |one: &&dyn SignatureVerificationAlgorithm| {
            key.verify_signature(*one, message, signed.signature())
                .is_ok()
        };
        is_offered(version, signed.scheme) && usable.iter().any(good)
    })
}
fn is_offered(version: Version, scheme: SignatureScheme) -> bool {
    version == Version::Tls12 || !matches!(rsa_scheme(scheme), Some((_, false)))
}
/// Whether the peer has the key of its certificate: its signature over the handshake.
pub(super) fn proves(
    provider: &CryptoProvider,
    version: Version,
    message: &[u8],
    certificate: &[u8],
    signed: &DigitallySignedStruct,
) -> Result<HandshakeSignatureValid, Error> {
    let certificate = Certificate::read(certificate).ok_or(CertificateError::BadEncoding)?;
    let key = certificate.key();
    if is_ring_signed(provider, version, &key, message, signed)
        || is_rsa_signed(version, key.as_ref(), message, signed)
    {
        return Ok(HandshakeSignatureValid::assertion());
    }
    Err(CertificateError::BadSignature.into())
}
