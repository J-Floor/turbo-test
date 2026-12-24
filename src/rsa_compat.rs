//! Real RSA PKCS#1 v1.5 / SHA-2 signatures, keys and JWKs.
//! Key generation and private-operation blinding use a fresh OS-seeded CSPRNG.
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use p256::elliptic_curve::zeroize::Zeroizing;
use rand_chacha::ChaCha20Rng;
use rsa::pkcs1;
use rsa::pkcs1v15::{Signature, SigningKey, VerifyingKey};
use rsa::pkcs8::spki::SubjectPublicKeyInfoRef;
use rsa::pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey, EncodePublicKey};
use rsa::pkcs8::{ObjectIdentifier, PrivateKeyInfo};
use rsa::rand_core::SeedableRng;
use rsa::signature::{RandomizedSigner, SignatureEncoding, Verifier};
use rsa::traits::{PrivateKeyParts, PublicKeyParts};
use rsa::{BigUint, RsaPrivateKey, RsaPublicKey};
use sha1_legacy::Sha1;
use sha2::digest::{const_oid::AssociatedOid, FixedOutputReset};
use sha2::{Digest, Sha224, Sha256, Sha384, Sha512};

enum Output {
    Bytes(Vec<u8>),
    Pair(Vec<u8>, Vec<u8>),
    Verified(bool),
    Details(usize, String),
}

pub(crate) fn rng() -> Result<ChaCha20Rng, String> {
    rng_with_entropy(|seed| {
        getrandom::getrandom(seed).map_err(|error| format!("OS entropy failed: {error}"))
    })
}
fn rng_with_entropy(
    mut fill: impl FnMut(&mut [u8]) -> Result<(), String>,
) -> Result<ChaCha20Rng, String> {
    let mut seed = Zeroizing::new([0; 32]);
    fill(seed.as_mut())?;
    Ok(ChaCha20Rng::from_seed(*seed))
}
fn private_der(key: &RsaPrivateKey) -> Result<Vec<u8>, String> {
    key.to_pkcs8_der()
        .map(|value| value.as_bytes().to_vec())
        .map_err(|error| error.to_string())
}
fn public_der(key: &RsaPublicKey) -> Result<Vec<u8>, String> {
    key.to_public_key_der()
        .map(|value| value.as_bytes().to_vec())
        .map_err(|error| error.to_string())
}
/// The `rsa` crate's largest public modulus.
const TOO_LARGE: &str = "turbo-test: RSA keys over 4096 bits are not supported";
/// The algorithm of a key that is for PSS alone. (The crate's own error names the one that it wants.)
const PSS: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.2.840.113549.1.1.10");
const PSS_KEY: &str = "turbo-test: rsa-pss keys are not supported";
/// The modulus bytes of an RSA SPKI.
fn modulus_length(spki: &[u8]) -> Option<usize> {
    let info = SubjectPublicKeyInfoRef::try_from(spki).ok()?;
    let key = pkcs1::RsaPublicKey::try_from(info.subject_public_key.raw_bytes()).ok()?;
    Some(key.modulus.as_bytes().len())
}
/// Why a public key was refused: its size, if that is past the limit.
fn refusal(spki: &[u8], error: impl std::fmt::Display) -> String {
    if SubjectPublicKeyInfoRef::try_from(spki).is_ok_and(|info| info.algorithm.oid == PSS) {
        return PSS_KEY.into();
    }
    if modulus_length(spki).is_some_and(|length| length > 512) {
        return TOO_LARGE.into();
    }
    error.to_string()
}
pub(crate) fn private(bytes: &[u8]) -> Result<RsaPrivateKey, String> {
    if PrivateKeyInfo::try_from(bytes).is_ok_and(|info| info.algorithm.oid == PSS) {
        return Err(PSS_KEY.into());
    }
    let key = RsaPrivateKey::from_pkcs8_der(bytes).map_err(|error| error.to_string())?;
    key.validate().map_err(|error| error.to_string())?;
    Ok(key)
}
pub(crate) fn public(bytes: &[u8]) -> Result<RsaPublicKey, String> {
    RsaPublicKey::from_public_key_der(bytes).map_err(|error| refusal(bytes, error))
}
fn valid_parameters(bits: usize, exponent: u32) -> bool {
    (512..=4096).contains(&bits) && exponent >= 3 && !exponent.is_multiple_of(2)
}
fn key_pair(key: &RsaPrivateKey) -> Result<Output, String> {
    Ok(Output::Pair(
        private_der(key)?,
        public_der(&RsaPublicKey::from(key))?,
    ))
}
fn generate(bits: usize, exponent: u32) -> Result<Output, String> {
    if !valid_parameters(bits, exponent) {
        return Err("Unsupported RSA modulus length or public exponent".into());
    }
    let key = RsaPrivateKey::new_with_exp(&mut rng()?, bits, &BigUint::from(exponent))
        .map_err(|error| error.to_string())?;
    key_pair(&key)
}
fn sign_with<D: Digest + AssociatedOid>(data: &[u8], key: &[u8]) -> Result<Output, String> {
    let signer = SigningKey::<D>::new(private(key)?);
    let signature: Signature = signer
        .try_sign_with_rng(&mut rng()?, data)
        .map_err(|error| error.to_string())?;
    Ok(Output::Bytes(signature.to_vec()))
}
fn verify_with<D: Digest + AssociatedOid>(
    data: &[u8],
    key: &[u8],
    signature: &[u8],
) -> Result<Output, String> {
    let verifier = VerifyingKey::<D>::new(public(key)?);
    // rsa 0.9's byte conversion is infallible; verification still rejects bad lengths/data.
    Ok(Output::Verified(Signature::try_from(signature).is_ok_and(
        |signature| verifier.verify(data, &signature).is_ok(),
    )))
}
/// Calls the generic `$operation` with the digest `$hash` names.
macro_rules! with_hash {
    ($hash:expr, $operation:ident($($input:expr),*)) => {
        match $hash {
            "sha1" => $operation::<Sha1>($($input),*),
            "sha224" => $operation::<Sha224>($($input),*),
            "sha256" => $operation::<Sha256>($($input),*),
            "sha384" => $operation::<Sha384>($($input),*),
            "sha512" => $operation::<Sha512>($($input),*),
            _ => Err("Unsupported digest".into()),
        }
    };
}
/// PKCS#1 v1.5 over the digest `hash` names.
fn sign(hash: &str, data: &[u8], key: &[u8]) -> Result<Output, String> {
    with_hash!(hash, sign_with(data, key))
}
fn verify(hash: &str, data: &[u8], key: &[u8], signature: &[u8]) -> Result<Output, String> {
    with_hash!(hash, verify_with(data, key, signature))
}
/// Whether `signature` is `key`'s (SPKI) over `data`: PKCS#1 v1.5, and false for a digest or key
/// that is not supported.
pub(crate) fn is_signed(hash: &str, data: &[u8], key: &[u8], signature: &[u8]) -> bool {
    matches!(
        verify(hash, data, key, signature),
        Ok(Output::Verified(true))
    )
}
/// The same with PSS, where the salt is as long as the digest (as in TLS).
pub(crate) fn is_pss_signed(hash: &str, data: &[u8], key: &[u8], signature: &[u8]) -> bool {
    let verdict = with_hash!(hash, verify_pss_with(data, key, signature));
    matches!(verdict, Ok(Output::Verified(true)))
}
fn verify_pss_with<D: Digest + FixedOutputReset>(
    data: &[u8],
    key: &[u8],
    signature: &[u8],
) -> Result<Output, String> {
    let verifier = rsa::pss::VerifyingKey::<D>::new(public(key)?);
    let signature = rsa::pss::Signature::try_from(signature);
    let verdict = signature.is_ok_and(|signature| verifier.verify(data, &signature).is_ok());
    Ok(Output::Verified(verdict))
}
fn b64u(n: &BigUint) -> String {
    URL_SAFE_NO_PAD.encode(n.to_bytes_be())
}
fn from_b64u(jwk: &serde_json::Value, field: &str) -> Result<BigUint, String> {
    let s = jwk[field]
        .as_str()
        .ok_or_else(|| format!("Missing JWK RSA field: {field}"))?;
    let bytes = URL_SAFE_NO_PAD
        .decode(s)
        .map_err(|e| format!("Invalid base64url in JWK field {field}: {e}"))?;
    let number = BigUint::from_bytes_be(&bytes);
    if field == "n" && number.bits() > 4096 {
        return Err(TOO_LARGE.into());
    }
    Ok(number)
}
fn export_jwk_public(bytes: &[u8]) -> Result<Output, String> {
    let key = public(bytes)?;
    let jwk = serde_json::json!({
        "kty": "RSA",
        "n": b64u(key.n()),
        "e": b64u(key.e()),
    });
    Ok(Output::Bytes(jwk.to_string().into_bytes()))
}
fn export_jwk_private(bytes: &[u8]) -> Result<Output, String> {
    let mut key = private(bytes)?;
    key.precompute().map_err(|e| e.to_string())?;
    let primes = key.primes();
    if primes.len() < 2 {
        return Err("RSA private key missing primes".into());
    }
    let dp = key.dp().ok_or("RSA private key missing dp")?;
    let dq = key.dq().ok_or("RSA private key missing dq")?;
    let qi = key.crt_coefficient().ok_or("RSA private key missing qi")?;
    let jwk = serde_json::json!({
        "kty": "RSA",
        "n": b64u(key.n()),
        "e": b64u(key.e()),
        "d": b64u(key.d()),
        "p": b64u(&primes[0]),
        "q": b64u(&primes[1]),
        "dp": b64u(dp),
        "dq": b64u(dq),
        "qi": b64u(&qi),
    });
    Ok(Output::Bytes(jwk.to_string().into_bytes()))
}
fn import_jwk_public(bytes: &[u8]) -> Result<Output, String> {
    let jwk: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|e| format!("Invalid JWK JSON: {e}"))?;
    let key = RsaPublicKey::new(from_b64u(&jwk, "n")?, from_b64u(&jwk, "e")?)
        .map_err(|e| e.to_string())?;
    Ok(Output::Bytes(public_der(&key)?))
}
fn private_from_jwk(jwk: &serde_json::Value) -> Result<RsaPrivateKey, String> {
    let primes = vec![from_b64u(jwk, "p")?, from_b64u(jwk, "q")?];
    let (n, e) = (from_b64u(jwk, "n")?, from_b64u(jwk, "e")?);
    let key = RsaPrivateKey::from_components(n, e, from_b64u(jwk, "d")?, primes);
    key.map_err(|e| e.to_string())
}
fn import_jwk_private(bytes: &[u8]) -> Result<Output, String> {
    let jwk: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|e| format!("Invalid JWK JSON: {e}"))?;
    let key = private_from_jwk(&jwk)?;
    key.validate().map_err(|e| e.to_string())?;
    Ok(Output::Bytes(private_der(&key)?))
}
fn details(key: &RsaPublicKey) -> Output {
    Output::Details(key.n().bits(), key.e().to_string())
}
fn import_private(bytes: &[u8]) -> Result<Output, String> {
    private(bytes)
        .and_then(|key| private_der(&key))
        .map(Output::Bytes)
}
fn import_public(bytes: &[u8]) -> Result<Output, String> {
    public(bytes)
        .and_then(|key| public_der(&key))
        .map(Output::Bytes)
}
fn derive_public(bytes: &[u8]) -> Result<Output, String> {
    private(bytes)
        .and_then(|key| public_der(&RsaPublicKey::from(&key)))
        .map(Output::Bytes)
}
fn key_details(name: &str, bytes: &[u8]) -> Result<Output, String> {
    match name {
        "details-private" => private(bytes).map(|key| details(&RsaPublicKey::from(&key))),
        "details-public" => public(bytes).map(|key| details(&key)),
        _ => Err("Unsupported RSA key operation".into()),
    }
}
fn key_operation(name: &str, bytes: &[u8]) -> Result<Output, String> {
    match name {
        "private" => import_private(bytes),
        "public" => import_public(bytes),
        "derive" => derive_public(bytes),
        _ => key_details(name, bytes),
    }
}
/// `base ^ exponent mod modulus`, for the arithmetic of node_crypto_more.js; the modulus is not zero.
fn power(inputs: &[Vec<u8>; 3]) -> Vec<u8> {
    let [base, exponent, modulus] = inputs.each_ref().map(|bytes| BigUint::from_bytes_be(bytes));
    base.modpow(&exponent, &modulus).to_bytes_be()
}
/// `name` is an operation, after `<digest>:` for a signature over another digest than SHA-256.
fn operation(
    name: &str,
    inputs: &[Vec<u8>; 3],
    bits: usize,
    exponent: u32,
) -> Result<Output, String> {
    let (hash, name) = name.split_once(':').unwrap_or(("sha256", name));
    match name {
        "generate" => generate(bits, exponent),
        "power" => Ok(Output::Bytes(power(inputs))),
        "sign" => sign(hash, &inputs[0], &inputs[1]),
        "verify" => verify(hash, &inputs[0], &inputs[1], &inputs[2]),
        "export-jwk-public" => export_jwk_public(&inputs[0]),
        "export-jwk-private" => export_jwk_private(&inputs[0]),
        "import-jwk-public" => import_jwk_public(&inputs[0]),
        "import-jwk-private" => import_jwk_private(&inputs[0]),
        _ => key_operation(name, &inputs[0]),
    }
}
fn bytes(value: v8::Local<v8::Value>) -> Vec<u8> {
    let Ok(view) = v8::Local::<v8::ArrayBufferView>::try_from(value) else {
        return Vec::new();
    };
    let mut bytes = vec![0; view.byte_length()];
    view.copy_contents(&mut bytes);
    bytes
}
fn view<'s>(scope: &mut v8::PinScope<'s, '_>, data: Vec<u8>) -> v8::Local<'s, v8::Uint8Array> {
    let length = data.len();
    let store = v8::ArrayBuffer::new_backing_store_from_vec(data).make_shared();
    let buffer = v8::ArrayBuffer::with_backing_store(scope, &store);
    v8::Uint8Array::new(scope, buffer, 0, length).unwrap()
}
fn return_output(scope: &mut v8::PinScope, output: Output, rv: &mut v8::ReturnValue) {
    match output {
        Output::Bytes(data) => rv.set(view(scope, data).into()),
        Output::Pair(private, public) => {
            let private = view(scope, private);
            let public = view(scope, public);
            rv.set(v8::Array::new_with_elements(scope, &[private.into(), public.into()]).into());
        }
        Output::Verified(value) => rv.set_bool(value),
        Output::Details(bits, exponent) => {
            let bits = v8::Integer::new_from_unsigned(scope, bits as u32);
            let exponent = v8::String::new(scope, &exponent).unwrap();
            rv.set(v8::Array::new_with_elements(scope, &[bits.into(), exponent.into()]).into());
        }
    }
}
/// Internal byte-oriented RSA backend; the owned JS API validates public options.
pub fn native_rsa(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let name = args.get(0).to_rust_string_lossy(scope);
    let inputs = [bytes(args.get(1)), bytes(args.get(2)), bytes(args.get(3))];
    let bits = args.get(4).uint32_value(scope).unwrap_or(0) as usize;
    let exponent = args.get(5).uint32_value(scope).unwrap_or(0);
    match operation(&name, &inputs, bits, exponent) {
        Ok(output) => return_output(scope, output, &mut rv),
        Err(message) => {
            let message = v8::String::new(scope, &message).unwrap();
            let error = v8::Exception::error(scope, message);
            scope.throw_exception(error);
        }
    }
}

#[cfg(test)]
#[path = "rsa_compat_tests.rs"]
mod tests;
