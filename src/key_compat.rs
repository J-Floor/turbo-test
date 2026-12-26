//! NIST-curve keys, ECDSA (DER or IEEE P1363 signatures) and ECDH over `src/ec_curves.rs`,
//! and raw Ed25519 seed/public-key operations. P-256 keys are generated from OS entropy here.
//! Key bytes live with the JS KeyObject; there is no persistent host key registry.
use crate::ec_curves::{Public, Secret};
use crate::ed25519_context;
use p256::elliptic_curve::zeroize::Zeroizing;
use p256::pkcs8::{EncodePrivateKey, EncodePublicKey};
use p256::{PublicKey, SecretKey};
use ring::signature::{Ed25519KeyPair, KeyPair, UnparsedPublicKey, ED25519};
use x25519_dalek::{PublicKey as XPublicKey, StaticSecret};

/// What an operation gets, private keys among them: cleared when it is done.
type Inputs = [Zeroizing<Vec<u8>>; 3];

enum Output {
    Bytes(Vec<u8>),
    Pair(Vec<u8>, Vec<u8>),
    Verified(bool),
}

fn private_der(key: &SecretKey) -> Result<Vec<u8>, String> {
    key.to_pkcs8_der()
        .map(|document| document.as_bytes().to_vec())
        .map_err(|error| error.to_string())
}

fn public_der(key: &PublicKey) -> Result<Vec<u8>, String> {
    key.to_public_key_der()
        .map(|document| document.as_bytes().to_vec())
        .map_err(|error| error.to_string())
}

fn generate() -> Result<Output, String> {
    generate_with_entropy(|bytes| {
        getrandom::getrandom(bytes).map_err(|error| format!("OS entropy failed: {error}"))
    })
}

fn generate_with_entropy(
    mut fill: impl FnMut(&mut [u8]) -> Result<(), String>,
) -> Result<Output, String> {
    let mut scalar = Zeroizing::new([0u8; 32]);
    // Keep rejection sampling separate from serialization: only a validated scalar leaves
    // this loop, and a later OS entropy error still aborts rather than fabricating a key.
    let key = loop {
        fill(scalar.as_mut())?;
        if let Ok(key) = SecretKey::from_slice(scalar.as_ref()) {
            break key;
        }
    };
    Ok(Output::Pair(
        private_der(&key)?,
        public_der(&key.public_key())?,
    ))
}

fn import_private(bytes: &[u8]) -> Result<Output, String> {
    Ok(Output::Bytes(Secret::from_pkcs8(bytes)?.der()?))
}

fn import_public(bytes: &[u8]) -> Result<Output, String> {
    Ok(Output::Bytes(Public::from_spki(bytes)?.der()?))
}

fn derive_public(bytes: &[u8]) -> Result<Output, String> {
    Ok(Output::Bytes(Secret::from_pkcs8(bytes)?.public().der()?))
}

fn sign_hashed(hash: &str, data: &[u8], key: &[u8]) -> Result<Output, String> {
    let secret = Secret::from_pkcs8(key)?;
    let signature = secret.sign(hash, data)?;
    Ok(Output::Bytes(secret.der_signature(&signature)?))
}

fn verify_hashed(hash: &str, data: &[u8], key: &[u8], signature: &[u8]) -> Result<Output, String> {
    let public = Public::from_spki(key)?;
    let Some(fixed) = public.fixed_signature(signature) else {
        return Ok(Output::Verified(false));
    };
    Ok(Output::Verified(public.verify(hash, data, &fixed)?))
}

fn sign_p1363_hashed(hash: &str, data: &[u8], key: &[u8]) -> Result<Output, String> {
    Ok(Output::Bytes(Secret::from_pkcs8(key)?.sign(hash, data)?))
}

fn verify_p1363_hashed(
    hash: &str,
    data: &[u8],
    key: &[u8],
    signature: &[u8],
) -> Result<Output, String> {
    let valid = Public::from_spki(key)?.verify(hash, data, signature)?;
    Ok(Output::Verified(valid))
}

fn ecdh(private: &[u8], public: &[u8]) -> Result<Output, String> {
    let secret = Secret::from_pkcs8(private)?;
    let public = Public::from_spki(public)?;
    Ok(Output::Bytes(secret.agree(&public)?))
}

/// A new key on the curve `name` calls for; no name is P-256.
fn generate_on(name: &[u8]) -> Result<Output, String> {
    let name = String::from_utf8_lossy(name);
    if name.is_empty() || name == "P-256" {
        return generate();
    }
    let secret = Secret::generate(&name)?;
    Ok(Output::Pair(secret.der()?, secret.public().der()?))
}

fn from_name(
    name: &[u8],
    value: &[u8],
    build: fn(&str, &[u8]) -> Result<Vec<u8>, String>,
) -> Result<Output, String> {
    Ok(Output::Bytes(build(&String::from_utf8_lossy(name), value)?))
}

/// The operations that build a key from parts: a point or a scalar of a named curve, or SEC1.
fn key_from_parts(name: &str, inputs: &Inputs) -> Result<Output, String> {
    match name {
        "point" => from_name(&inputs[0], &inputs[1], |curve, point| {
            Public::from_point(curve, point)?.der()
        }),
        "scalar" => from_name(&inputs[0], &inputs[1], |curve, scalar| {
            Secret::from_scalar(curve, scalar)?.der()
        }),
        "sec1" => Ok(Output::Bytes(Secret::from_sec1_der(&inputs[0])?.der()?)),
        _ => Err("Unsupported EC key operation".into()),
    }
}

fn ed_pair(seed: &[u8]) -> Result<Ed25519KeyPair, String> {
    Ed25519KeyPair::from_seed_unchecked(seed).map_err(|error| error.to_string())
}

fn ed_public(seed: &[u8]) -> Result<Output, String> {
    Ok(Output::Bytes(ed_pair(seed)?.public_key().as_ref().to_vec()))
}

fn ed_sign(data: &[u8], seed: &[u8]) -> Result<Output, String> {
    Ok(Output::Bytes(ed_pair(seed)?.sign(data).as_ref().to_vec()))
}

fn ed_verify(data: &[u8], public: &[u8], signature: &[u8]) -> Result<Output, String> {
    let key = UnparsedPublicKey::new(&ED25519, public);
    Ok(Output::Verified(key.verify(data, signature).is_ok()))
}

fn ed_sign_context(input: &[u8], seed: &[u8]) -> Result<Output, String> {
    let input = ed25519_context::Input::read(input)?;
    Ok(Output::Bytes(ed25519_context::sign(&input, seed)?))
}

fn ed_verify_context(input: &[u8], public: &[u8], signature: &[u8]) -> Result<Output, String> {
    let input = ed25519_context::Input::read(input)?;
    let valid = ed25519_context::verify(&input, public, signature);
    Ok(Output::Verified(valid))
}

fn x_bytes(bytes: &[u8]) -> Result<Zeroizing<[u8; 32]>, String> {
    let mut out = Zeroizing::new([0; 32]);
    if bytes.len() != out.len() {
        return Err("X25519 values must be 32 bytes".into());
    }
    out.copy_from_slice(bytes);
    Ok(out)
}

fn x_public(seed: &[u8]) -> Result<Output, String> {
    let secret = StaticSecret::from(*x_bytes(seed)?);
    Ok(Output::Bytes(XPublicKey::from(&secret).as_bytes().to_vec()))
}

/// X25519 agreement; the caller rejects an all-zero (low-order) result like OpenSSL does.
fn x_agree(seed: &[u8], point: &[u8]) -> Result<Output, String> {
    let secret = StaticSecret::from(*x_bytes(seed)?);
    let shared = secret.diffie_hellman(&XPublicKey::from(*x_bytes(point)?));
    Ok(Output::Bytes(shared.as_bytes().to_vec()))
}

/// `name` is an operation, after `<digest>:` for a signature over another digest than SHA-256.
fn operation(name: &str, inputs: &Inputs) -> Result<Output, String> {
    let (hash, name) = name.split_once(':').unwrap_or(("sha256", name));
    match name {
        "generate" => generate_on(&inputs[0]),
        "private" => import_private(&inputs[0]),
        "public" => import_public(&inputs[0]),
        "derive" => derive_public(&inputs[0]),
        "sign" => sign_hashed(hash, &inputs[0], &inputs[1]),
        "verify" => verify_hashed(hash, &inputs[0], &inputs[1], &inputs[2]),
        "sign-p1363" => sign_p1363_hashed(hash, &inputs[0], &inputs[1]),
        "verify-p1363" => verify_p1363_hashed(hash, &inputs[0], &inputs[1], &inputs[2]),
        "ecdh" => ecdh(&inputs[0], &inputs[1]),
        "x-public" => x_public(&inputs[0]),
        "x-agree" => x_agree(&inputs[0], &inputs[1]),
        "ed-public" => ed_public(&inputs[0]),
        "ed-sign" => ed_sign(&inputs[0], &inputs[1]),
        "ed-verify" => ed_verify(&inputs[0], &inputs[1], &inputs[2]),
        "ed-sign-context" => ed_sign_context(&inputs[0], &inputs[1]),
        "ed-verify-context" => ed_verify_context(&inputs[0], &inputs[1], &inputs[2]),
        _ => key_from_parts(name, inputs),
    }
}

fn bytes(value: v8::Local<v8::Value>) -> Zeroizing<Vec<u8>> {
    let Ok(view) = v8::Local::<v8::ArrayBufferView>::try_from(value) else {
        return Zeroizing::default();
    };
    let mut bytes = Zeroizing::new(vec![0; view.byte_length()]);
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
    }
}

/// `__ttEc(operation, firstBytes, secondBytes, thirdBytes)`: the owned EC and OKP backend.
/// JS validates public API options and normalizes all byte views before entering this callback.
pub fn native_ec(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let name = args.get(0).to_rust_string_lossy(scope);
    let inputs = [bytes(args.get(1)), bytes(args.get(2)), bytes(args.get(3))];
    match operation(&name, &inputs) {
        Ok(output) => return_output(scope, output, &mut rv),
        Err(message) => {
            let message = v8::String::new(scope, &message).unwrap();
            let error = v8::Exception::error(scope, message);
            scope.throw_exception(error);
        }
    }
}

#[cfg(test)]
#[path = "key_compat_tests.rs"]
mod tests;
