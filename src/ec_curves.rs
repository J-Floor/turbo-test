//! Keys, ECDSA and ECDH on P-256, P-384 and P-521 (`p256`, `p384`, `p521`), signatures as r and s of
//! the curve's width each, over any SHA digest. P-256 and P-384 signatures are deterministic
//! (RFC 6979), where OpenSSL's are random: both verify alike.

use crate::rsa_compat::rng;
use p256::ecdsa::signature::hazmat::{PrehashSigner, PrehashVerifier, RandomizedPrehashSigner};
use p256::elliptic_curve::sec1::ToEncodedPoint;
use p256::elliptic_curve::zeroize::Zeroizing;
use p256::pkcs8::spki::SubjectPublicKeyInfoRef;
use p256::pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey, EncodePublicKey};
use sha1_legacy::Sha1;
use sha2::{Digest, Sha224, Sha256, Sha384, Sha512};

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

pub(crate) enum Secret {
    P256(p256::SecretKey),
    P384(p384::SecretKey),
    P521(p521::SecretKey),
}

pub(crate) enum Public {
    P256(p256::PublicKey),
    P384(p384::PublicKey),
    P521(p521::PublicKey),
}

/// Runs `$body` with the key of whichever curve `$value` holds.
macro_rules! on_curve {
    ($value:expr, $kind:ident, $key:ident => $body:expr) => {
        match $value {
            $kind::P256($key) => $body,
            $kind::P384($key) => $body,
            $kind::P521($key) => $body,
        }
    };
}

fn digest(hash: &str, data: &[u8]) -> Result<Vec<u8>, String> {
    Ok(match hash {
        "sha1" => Sha1::digest(data).to_vec(),
        "sha224" => Sha224::digest(data).to_vec(),
        "sha256" => Sha256::digest(data).to_vec(),
        "sha384" => Sha384::digest(data).to_vec(),
        "sha512" => Sha512::digest(data).to_vec(),
        _ => return Err("Unsupported digest".into()),
    })
}

/// Whether an SPKI holds a compact point (tag 05 and x alone), which `sec1` reads and OpenSSL
/// refuses.
pub(crate) fn compact_point(spki: &[u8]) -> bool {
    SubjectPublicKeyInfoRef::try_from(spki)
        .is_ok_and(|info| info.subject_public_key.raw_bytes().first() == Some(&5))
}

fn refuse_compact(compact: bool) -> Result<(), String> {
    if compact {
        return Err("Compact EC points are not supported".into());
    }
    Ok(())
}

/// The digest as a scalar of `width` bytes: a shorter one is the same number, padded.
fn prehash(hash: &str, data: &[u8], width: usize) -> Result<Vec<u8>, String> {
    let digest = digest(hash, data)?;
    let mut padded = vec![0; width.saturating_sub(digest.len())];
    padded.extend_from_slice(&digest);
    Ok(padded)
}

/// The bytes of a scalar on the curve WebCrypto calls `name`.
fn width(name: &str) -> Result<usize, String> {
    match name {
        "P-256" => Ok(32),
        "P-384" => Ok(48),
        "P-521" => Ok(66),
        _ => Err(format!("Unsupported named curve: {name}")),
    }
}

/// ECDH: the x coordinate of `private * public`, as OpenSSL returns it.
macro_rules! shared_x {
    ($curve:ident, $secret:expr, $public:expr) => {{
        let point = $public.to_projective() * *$secret.to_nonzero_scalar();
        let encoded = $curve::AffinePoint::from(point).to_encoded_point(false);
        let x = encoded.x().ok_or("ECDH produced the point at infinity")?;
        Ok(x.to_vec())
    }};
}

impl Secret {
    /// The key whose scalar is the big-endian `bytes`, leading zeros left out or not.
    pub(crate) fn from_scalar(name: &str, bytes: &[u8]) -> Result<Self, String> {
        let width = width(name)?;
        let mut scalar = Zeroizing::new(vec![0; width.saturating_sub(bytes.len())]);
        scalar.extend_from_slice(bytes);
        match name {
            "P-256" => p256::SecretKey::from_slice(&scalar).map(Secret::P256),
            "P-384" => p384::SecretKey::from_slice(&scalar).map(Secret::P384),
            _ => p521::SecretKey::from_slice(&scalar).map(Secret::P521),
        }
        .map_err(text)
    }

    /// A SEC1 `ECPrivateKey`; its length tells the curve.
    pub(crate) fn from_sec1_der(der: &[u8]) -> Result<Self, String> {
        p256::SecretKey::from_sec1_der(der)
            .map(Secret::P256)
            .or_else(|_| p384::SecretKey::from_sec1_der(der).map(Secret::P384))
            .or_else(|_| p521::SecretKey::from_sec1_der(der).map(Secret::P521))
            .map_err(text)
    }

    pub(crate) fn public(&self) -> Public {
        match self {
            Secret::P256(key) => Public::P256(key.public_key()),
            Secret::P384(key) => Public::P384(key.public_key()),
            Secret::P521(key) => Public::P521(key.public_key()),
        }
    }

    pub(crate) fn agree(&self, public: &Public) -> Result<Vec<u8>, String> {
        match (self, public) {
            (Secret::P256(secret), Public::P256(public)) => shared_x!(p256, secret, public),
            (Secret::P384(secret), Public::P384(public)) => shared_x!(p384, secret, public),
            (Secret::P521(secret), Public::P521(public)) => shared_x!(p521, secret, public),
            _ => Err("The keys are on different curves".into()),
        }
    }

    /// `signature` (r and s) as the DER `ECDSA-Sig-Value`.
    pub(crate) fn der_signature(&self, signature: &[u8]) -> Result<Vec<u8>, String> {
        macro_rules! encode {
            ($curve:ident) => {
                $curve::ecdsa::Signature::from_slice(signature)
                    .map(|parsed| parsed.to_der().as_bytes().to_vec())
            };
        }
        match self {
            Secret::P256(_) => encode!(p256),
            Secret::P384(_) => encode!(p384),
            Secret::P521(_) => encode!(p521),
        }
        .map_err(text)
    }

    /// A new key on the curve WebCrypto calls `name`.
    pub(crate) fn generate(name: &str) -> Result<Self, String> {
        let mut random = rng()?;
        match name {
            "P-256" => Ok(Secret::P256(p256::SecretKey::random(&mut random))),
            "P-384" => Ok(Secret::P384(p384::SecretKey::random(&mut random))),
            "P-521" => Ok(Secret::P521(p521::SecretKey::random(&mut random))),
            _ => Err(format!("Unsupported named curve: {name}")),
        }
    }

    pub(crate) fn from_pkcs8(der: &[u8]) -> Result<Self, String> {
        p256::SecretKey::from_pkcs8_der(der)
            .map(Secret::P256)
            .or_else(|_| p384::SecretKey::from_pkcs8_der(der).map(Secret::P384))
            .or_else(|_| p521::SecretKey::from_pkcs8_der(der).map(Secret::P521))
            .map_err(text)
    }

    pub(crate) fn der(&self) -> Result<Vec<u8>, String> {
        let der = on_curve!(self, Secret, key => key.to_pkcs8_der());
        Ok(der.map_err(text)?.as_bytes().to_vec())
    }

    pub(crate) fn sign(&self, hash: &str, data: &[u8]) -> Result<Vec<u8>, String> {
        match self {
            Secret::P256(key) => {
                let signer = p256::ecdsa::SigningKey::from(key.clone());
                let z = prehash(hash, data, 32)?;
                let signature: p256::ecdsa::Signature = signer.sign_prehash(&z).map_err(text)?;
                Ok(signature.to_bytes().to_vec())
            }
            Secret::P384(key) => {
                let signer = p384::ecdsa::SigningKey::from(key.clone());
                let z = prehash(hash, data, 48)?;
                let signature: p384::ecdsa::Signature = signer.sign_prehash(&z).map_err(text)?;
                Ok(signature.to_bytes().to_vec())
            }
            Secret::P521(key) => sign_p521(key, &prehash(hash, data, 66)?),
        }
    }
}

fn sign_p521(key: &p521::SecretKey, z: &[u8]) -> Result<Vec<u8>, String> {
    let signer = p521::ecdsa::SigningKey::from_slice(&key.to_bytes()).map_err(text)?;
    let signature: p521::ecdsa::Signature =
        signer.sign_prehash_with_rng(&mut rng()?, z).map_err(text)?;
    Ok(signature.to_bytes().to_vec())
}

impl Public {
    pub(crate) fn from_spki(der: &[u8]) -> Result<Self, String> {
        refuse_compact(compact_point(der))?;
        p256::PublicKey::from_public_key_der(der)
            .map(Public::P256)
            .or_else(|_| p384::PublicKey::from_public_key_der(der).map(Public::P384))
            .or_else(|_| p521::PublicKey::from_public_key_der(der).map(Public::P521))
            .map_err(text)
    }

    /// A compressed or uncompressed SEC1 point on the curve `name`.
    pub(crate) fn from_point(name: &str, point: &[u8]) -> Result<Self, String> {
        refuse_compact(point.first() == Some(&5))?;
        match name {
            "P-256" => p256::PublicKey::from_sec1_bytes(point).map(Public::P256),
            "P-384" => p384::PublicKey::from_sec1_bytes(point).map(Public::P384),
            "P-521" => p521::PublicKey::from_sec1_bytes(point).map(Public::P521),
            _ => return Err(format!("Unsupported named curve: {name}")),
        }
        .map_err(text)
    }

    /// r and s from a DER signature, if it is one for this key's curve.
    pub(crate) fn fixed_signature(&self, der: &[u8]) -> Option<Vec<u8>> {
        macro_rules! decode {
            ($curve:ident) => {
                $curve::ecdsa::Signature::from_der(der)
                    .map(|parsed| parsed.to_bytes().to_vec())
                    .ok()
            };
        }
        match self {
            Public::P256(_) => decode!(p256),
            Public::P384(_) => decode!(p384),
            Public::P521(_) => decode!(p521),
        }
    }

    pub(crate) fn der(&self) -> Result<Vec<u8>, String> {
        let der = on_curve!(self, Public, key => key.to_public_key_der());
        Ok(der.map_err(text)?.as_bytes().to_vec())
    }

    /// Whether `signature` (r and s) is this key's over `data`.
    pub(crate) fn verify(&self, hash: &str, data: &[u8], signature: &[u8]) -> Result<bool, String> {
        match self {
            Public::P256(key) => {
                let verifier = p256::ecdsa::VerifyingKey::from(*key);
                let z = prehash(hash, data, 32)?;
                let parsed = p256::ecdsa::Signature::from_slice(signature);
                Ok(parsed.is_ok_and(|parsed| verifier.verify_prehash(&z, &parsed).is_ok()))
            }
            Public::P384(key) => {
                let verifier = p384::ecdsa::VerifyingKey::from(*key);
                let z = prehash(hash, data, 48)?;
                let parsed = p384::ecdsa::Signature::from_slice(signature);
                Ok(parsed.is_ok_and(|parsed| verifier.verify_prehash(&z, &parsed).is_ok()))
            }
            Public::P521(key) => verify_p521(key, &prehash(hash, data, 66)?, signature),
        }
    }
}

fn verify_p521(key: &p521::PublicKey, z: &[u8], signature: &[u8]) -> Result<bool, String> {
    let point = key.to_sec1_bytes();
    let verifier = p521::ecdsa::VerifyingKey::from_sec1_bytes(&point).map_err(text)?;
    let parsed = p521::ecdsa::Signature::from_slice(signature);
    Ok(parsed.is_ok_and(|parsed| verifier.verify_prehash(z, &parsed).is_ok()))
}

#[cfg(test)]
#[path = "ec_curves_tests.rs"]
mod tests;
