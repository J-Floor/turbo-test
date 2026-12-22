//! WebCrypto's RSA and ECDSA over PKCS#8 / SPKI keys: RSA signatures and RSA-OAEP on the `rsa`
//! crate (keys and JWKs are `src/rsa_compat.rs`), ECDSA on the curves of `src/ec_curves.rs`.

use crate::ec_curves::{Public, Secret};
use crate::rsa_compat::{private, public, rng};
use rsa::pkcs1v15;
use rsa::pss::{BlindedSigningKey, VerifyingKey};
use rsa::signature::{RandomizedSigner, SignatureEncoding, Verifier};
use rsa::Oaep;
use sha1_legacy::Sha1;
use sha2::digest::const_oid::AssociatedOid;
use sha2::digest::{Digest, DynDigest, FixedOutputReset};
use sha2::{Sha224, Sha256, Sha384, Sha512};

#[derive(Debug, PartialEq)]
enum Output {
    Bytes(Vec<u8>),
    Verified(bool),
}

/// One operation's inputs: the key's DER, the data, and a signature or OAEP label.
struct Request<'a> {
    hash: &'a str,
    key: &'a [u8],
    data: &'a [u8],
    extra: &'a [u8],
    salt: usize,
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// Calls the generic `$operation` with the digest `$request.hash` names.
macro_rules! with_hash {
    ($operation:ident, $request:expr) => {
        match $request.hash {
            "sha1" => $operation::<Sha1>($request),
            "sha224" => $operation::<Sha224>($request),
            "sha256" => $operation::<Sha256>($request),
            "sha384" => $operation::<Sha384>($request),
            "sha512" => $operation::<Sha512>($request),
            _ => Err("Unsupported digest".into()),
        }
    };
}

fn pss_sign<D: Digest + FixedOutputReset>(request: &Request) -> Result<Output, String> {
    let signer = BlindedSigningKey::<D>::new_with_salt_len(private(request.key)?, request.salt);
    let signature = signer
        .try_sign_with_rng(&mut rng()?, request.data)
        .map_err(text)?;
    Ok(Output::Bytes(signature.to_vec()))
}

fn pss_verify<D: Digest + FixedOutputReset>(request: &Request) -> Result<Output, String> {
    let verifier = VerifyingKey::<D>::new_with_salt_len(public(request.key)?, request.salt);
    let signature = rsa::pss::Signature::try_from(request.extra);
    Ok(Output::Verified(signature.is_ok_and(|signature| {
        verifier.verify(request.data, &signature).is_ok()
    })))
}

/// The OAEP padding; rsa 0.9 takes a label only as text.
fn oaep<D: 'static + Digest + DynDigest + Send + Sync>(label: &[u8]) -> Result<Oaep, String> {
    if label.is_empty() {
        return Ok(Oaep::new::<D>());
    }
    let label = std::str::from_utf8(label).map_err(|_| "OAEP labels must be UTF-8")?;
    Ok(Oaep::new_with_label::<D, _>(label))
}

fn oaep_encrypt<D: 'static + Digest + DynDigest + Send + Sync>(
    request: &Request,
) -> Result<Output, String> {
    let padding = oaep::<D>(request.extra)?;
    let key = public(request.key)?;
    let sealed = key.encrypt(&mut rng()?, padding, request.data);
    Ok(Output::Bytes(sealed.map_err(text)?))
}

fn oaep_decrypt<D: 'static + Digest + DynDigest + Send + Sync>(
    request: &Request,
) -> Result<Output, String> {
    let padding = oaep::<D>(request.extra)?;
    let key = private(request.key)?;
    let opened = key.decrypt_blinded(&mut rng()?, padding, request.data);
    Ok(Output::Bytes(opened.map_err(text)?))
}

fn ec_sign(request: &Request) -> Result<Output, String> {
    let secret = Secret::from_pkcs8(request.key)?;
    Ok(Output::Bytes(secret.sign(request.hash, request.data)?))
}

fn ec_verify(request: &Request) -> Result<Output, String> {
    let public = Public::from_spki(request.key)?;
    let valid = public.verify(request.hash, request.data, request.extra)?;
    Ok(Output::Verified(valid))
}

/// `key` is the curve's name.
fn ec_generate(request: &Request) -> Result<Output, String> {
    let name = String::from_utf8_lossy(request.key);
    Ok(Output::Bytes(Secret::generate(&name)?.der()?))
}

/// A private key's canonical PKCS#8; fails for one that is no key.
fn ec_private(request: &Request) -> Result<Output, String> {
    Ok(Output::Bytes(Secret::from_pkcs8(request.key)?.der()?))
}

/// A public key's canonical SPKI; fails for a point off the curve.
fn ec_public(request: &Request) -> Result<Output, String> {
    Ok(Output::Bytes(Public::from_spki(request.key)?.der()?))
}

fn pkcs1_sign<D: Digest + AssociatedOid>(request: &Request) -> Result<Output, String> {
    let signer = pkcs1v15::SigningKey::<D>::new(private(request.key)?);
    let signature = signer
        .try_sign_with_rng(&mut rng()?, request.data)
        .map_err(text)?;
    Ok(Output::Bytes(signature.to_vec()))
}

fn pkcs1_verify<D: Digest + AssociatedOid>(request: &Request) -> Result<Output, String> {
    let verifier = pkcs1v15::VerifyingKey::<D>::new(public(request.key)?);
    let signature = pkcs1v15::Signature::try_from(request.extra);
    Ok(Output::Verified(signature.is_ok_and(|signature| {
        verifier.verify(request.data, &signature).is_ok()
    })))
}

/// The SPKI of a SEC1 point: `key` is the curve's name, `data` the point.
fn ec_point(request: &Request) -> Result<Output, String> {
    let name = String::from_utf8_lossy(request.key);
    Ok(Output::Bytes(
        Public::from_point(&name, request.data)?.der()?,
    ))
}

type Operation = fn(&Request) -> Result<Output, String>;

const OPERATIONS: [(&str, Operation); 12] = [
    ("pkcs1-sign", |request| with_hash!(pkcs1_sign, request)),
    ("pkcs1-verify", |request| with_hash!(pkcs1_verify, request)),
    ("pss-sign", |request| with_hash!(pss_sign, request)),
    ("pss-verify", |request| with_hash!(pss_verify, request)),
    ("oaep-encrypt", |request| with_hash!(oaep_encrypt, request)),
    ("oaep-decrypt", |request| with_hash!(oaep_decrypt, request)),
    ("ec-sign", ec_sign),
    ("ec-verify", ec_verify),
    ("ec-generate", ec_generate),
    ("ec-private", ec_private),
    ("ec-public", ec_public),
    ("ec-point", ec_point),
];

fn operation(name: &str, request: &Request) -> Result<Output, String> {
    let found = OPERATIONS.iter().find(|(known, _)| *known == name);
    let (_, run) = found.ok_or("Unsupported WebCrypto operation")?;
    run(request)
}

/// `__ttWebCrypto(operation, hash, key, data, signatureOrLabel, saltLength)`: bytes, or whether
/// a signature verifies. The JS API validates and normalizes its arguments.
pub fn native_webcrypto(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let name = args.get(0).to_rust_string_lossy(scope);
    let hash = args.get(1).to_rust_string_lossy(scope);
    let [key, data, extra] =
        [2, 3, 4].map(|i| crate::node_compat::bytes(args.get(i)).unwrap_or_default());
    let request = Request {
        hash: &hash,
        key: &key,
        data: &data,
        extra: &extra,
        salt: args.get(5).uint32_value(scope).unwrap_or(0) as usize,
    };
    match operation(&name, &request) {
        Ok(Output::Bytes(out)) => crate::node_compat::return_bytes(scope, &mut rv, out),
        Ok(Output::Verified(valid)) => rv.set_bool(valid),
        Err(message) => crate::node_compat::throw_error(scope, &message),
    }
}

#[cfg(test)]
#[path = "webcrypto_compat_tests.rs"]
mod tests;
