//! Native digest and keyed hashes for the owned crypto compatibility APIs.
use sha2::{Digest, Sha224, Sha256, Sha384, Sha512, Sha512_224, Sha512_256};

/// `__ttSha256(view)`: hash precisely the bytes of the supplied view, returning a fresh buffer.
/// Input normalization and algorithm validation belong to the public JS APIs.
pub fn native_sha256<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    args: v8::FunctionCallbackArguments<'s>,
    mut rv: v8::ReturnValue,
) {
    let Ok(view) = v8::Local::<v8::ArrayBufferView>::try_from(args.get(0)) else {
        let message = v8::String::new(scope, "SHA-256 input must be an ArrayBufferView").unwrap();
        let error = v8::Exception::type_error(scope, message);
        scope.throw_exception(error);
        return;
    };
    let mut bytes = vec![0; view.byte_length()];
    view.copy_contents(&mut bytes);
    let digest = Sha256::digest(&bytes).to_vec().into_boxed_slice();
    let store = v8::ArrayBuffer::new_backing_store_from_boxed_slice(digest).make_shared();
    rv.set(v8::ArrayBuffer::with_backing_store(scope, &store).into());
}

/// Native SHA-1 for Node createHash consumers such as HTTP etags.
pub fn native_sha1<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    args: v8::FunctionCallbackArguments<'s>,
    mut rv: v8::ReturnValue,
) {
    let Ok(view) = v8::Local::<v8::ArrayBufferView>::try_from(args.get(0)) else {
        let message = v8::String::new(scope, "SHA-1 input must be an ArrayBufferView").unwrap();
        let error = v8::Exception::type_error(scope, message);
        scope.throw_exception(error);
        return;
    };
    let mut bytes = vec![0; view.byte_length()];
    view.copy_contents(&mut bytes);
    let digest = <sha1::Sha1 as sha1::Digest>::digest(&bytes)
        .to_vec()
        .into_boxed_slice();
    let store = v8::ArrayBuffer::new_backing_store_from_boxed_slice(digest).make_shared();
    rv.set(v8::ArrayBuffer::with_backing_store(scope, &store).into());
}

/// A digest of Node's `getHashes()`: its HMAC block length and function.
struct Algorithm {
    name: &'static str,
    block: usize,
    digest: fn(&[u8]) -> Vec<u8>,
}

fn md5_digest(data: &[u8]) -> Vec<u8> {
    md5::Md5::digest(data).to_vec()
}

fn sha1_digest(data: &[u8]) -> Vec<u8> {
    <sha1::Sha1 as sha1::Digest>::digest(data).to_vec()
}

fn sha2_digest<D: Digest>(data: &[u8]) -> Vec<u8> {
    D::digest(data).to_vec()
}

/// OpenSSL's MD5-SHA1: both digests, one after the other.
fn md5_sha1_digest(data: &[u8]) -> Vec<u8> {
    [md5_digest(data), sha1_digest(data)].concat()
}

const ALGORITHMS: [Algorithm; 9] = [
    Algorithm {
        name: "md5",
        block: 64,
        digest: md5_digest,
    },
    Algorithm {
        name: "sha1",
        block: 64,
        digest: sha1_digest,
    },
    Algorithm {
        name: "sha224",
        block: 64,
        digest: sha2_digest::<Sha224>,
    },
    Algorithm {
        name: "sha256",
        block: 64,
        digest: sha2_digest::<Sha256>,
    },
    Algorithm {
        name: "sha384",
        block: 128,
        digest: sha2_digest::<Sha384>,
    },
    Algorithm {
        name: "sha512",
        block: 128,
        digest: sha2_digest::<Sha512>,
    },
    Algorithm {
        name: "sha512-224",
        block: 128,
        digest: sha2_digest::<Sha512_224>,
    },
    Algorithm {
        name: "sha512-256",
        block: 128,
        digest: sha2_digest::<Sha512_256>,
    },
    Algorithm {
        name: "md5-sha1",
        block: 64,
        digest: md5_sha1_digest,
    },
];

fn find_algorithm(name: &str) -> Result<&'static Algorithm, String> {
    ALGORITHMS
        .iter()
        .find(|algorithm| algorithm.name == name)
        .ok_or_else(|| "Unsupported keyed hash algorithm".into())
}

fn keyed_digest(algorithm: &str, data: &[u8]) -> Result<Vec<u8>, String> {
    Ok((find_algorithm(algorithm)?.digest)(data))
}

fn normalized_hmac_key(algorithm: &str, key: &[u8]) -> Result<Vec<u8>, String> {
    if key.len() > find_algorithm(algorithm)?.block {
        keyed_digest(algorithm, key)
    } else {
        Ok(key.to_vec())
    }
}

fn hmac_digest(algorithm: &str, key: &[u8], data: &[u8]) -> Result<Vec<u8>, String> {
    let block = find_algorithm(algorithm)?.block;
    let key = normalized_hmac_key(algorithm, key)?;
    let mut inner = vec![0x36; block];
    let mut outer = vec![0x5c; block];
    for (index, byte) in key.iter().enumerate() {
        inner[index] ^= byte;
        outer[index] ^= byte;
    }
    inner.extend_from_slice(data);
    outer.extend_from_slice(&keyed_digest(algorithm, &inner)?);
    keyed_digest(algorithm, &outer)
}

fn validate_pbkdf2(iterations: u32, length: usize, block_length: usize) -> Result<(), String> {
    if iterations == 0 || length == 0 || length > 1_048_576 || block_length == 0 {
        return Err(
            "PBKDF2 requires positive iterations and output length of 1 through 1048576 bytes"
                .into(),
        );
    }
    // Each digest output block requires `iterations` HMACs. Division avoids
    // multiplying attacker-controlled counts before the synchronous native loop.
    let blocks = length.div_ceil(block_length);
    if u64::from(iterations) > 1_000_000 / blocks as u64 {
        return Err("PBKDF2 work limit exceeded (maximum 1000000 digest block-rounds)".into());
    }
    Ok(())
}

fn pbkdf2_digest(
    algorithm: &str,
    password: &[u8],
    salt: &[u8],
    iterations: u32,
    length: usize,
) -> Result<Vec<u8>, String> {
    let block_length = keyed_digest(algorithm, &[])?.len();
    validate_pbkdf2(iterations, length, block_length)?;
    // Normalize a long HMAC key once, not once per block-round.
    let key = normalized_hmac_key(algorithm, password)?;
    let mut output = Vec::with_capacity(length);
    for block in 1..=length.div_ceil(block_length) {
        output.extend_from_slice(&pbkdf2_block(
            algorithm,
            &key,
            salt,
            iterations,
            block as u32,
        )?);
    }
    output.truncate(length);
    Ok(output)
}

fn pbkdf2_block(
    algorithm: &str,
    key: &[u8],
    salt: &[u8],
    iterations: u32,
    block: u32,
) -> Result<Vec<u8>, String> {
    let mut input = salt.to_vec();
    input.extend_from_slice(&block.to_be_bytes());
    let mut current = hmac_digest(algorithm, key, &input)?;
    let mut accumulated = current.clone();
    for _ in 1..iterations {
        current = hmac_digest(algorithm, key, &current)?;
        for (target, value) in accumulated.iter_mut().zip(&current) {
            *target ^= value;
        }
    }
    Ok(accumulated)
}

fn keyed_input(args: &v8::FunctionCallbackArguments, index: i32) -> Result<Vec<u8>, String> {
    let view = v8::Local::<v8::ArrayBufferView>::try_from(args.get(index))
        .map_err(|_| "Keyed hash inputs must be byte views".to_owned())?;
    let mut bytes = vec![0; view.byte_length()];
    view.copy_contents(&mut bytes);
    Ok(bytes)
}

fn keyed_operation(
    scope: &mut v8::PinScope,
    args: &v8::FunctionCallbackArguments,
) -> Result<Vec<u8>, String> {
    let name = args.get(0).to_rust_string_lossy(scope);
    let key = keyed_input(args, 1)?;
    let data = keyed_input(args, 2)?;
    // an operation on a digest is `<operation>-<digest>`; a name without a dash is its own kind
    let (kind, algorithm) = name.split_once('-').unwrap_or((&name, ""));
    match kind {
        "hash" => keyed_digest(algorithm, &data),
        "hmac" => hmac_digest(algorithm, &key, &data),
        "pbkdf2" => pbkdf2_digest(
            algorithm,
            &key,
            &data,
            args.get(3).uint32_value(scope).unwrap_or(0),
            args.get(4).uint32_value(scope).unwrap_or(0) as usize,
        ),
        _ => Err("Unsupported keyed hash operation".into()),
    }
}

/// Native keyed hashes; public JS normalizes and copies supplied byte views.
pub fn native_crypto_hashes(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    match keyed_operation(scope, &args) {
        Ok(bytes) => {
            let store = v8::ArrayBuffer::new_backing_store_from_vec(bytes).make_shared();
            rv.set(v8::ArrayBuffer::with_backing_store(scope, &store).into());
        }
        Err(message) => {
            let message = v8::String::new(scope, &message).unwrap();
            let error = v8::Exception::error(scope, message);
            scope.throw_exception(error);
        }
    }
}

#[cfg(test)]
#[path = "crypto_compat_tests.rs"]
mod tests;
