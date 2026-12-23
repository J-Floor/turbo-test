//! Authenticated AES-GCM for the owned Node cipher API and OS-backed entropy.
use aes_gcm::aead::{consts, Aead, KeyInit, Payload};
use aes_gcm::aes::cipher::{Block, BlockCipher, BlockDecrypt, BlockEncrypt};
use aes_gcm::aes::{Aes128, Aes192, Aes256};
use aes_gcm::{AesGcm, Nonce, TagSize};
use zeroize::Zeroizing;

struct Request {
    decrypt: bool,
    key: Zeroizing<Vec<u8>>,
    iv: Vec<u8>,
    data: Vec<u8>,
    aad: Vec<u8>,
}

fn bytes(value: v8::Local<v8::Value>) -> Result<Vec<u8>, String> {
    let view = v8::Local::<v8::ArrayBufferView>::try_from(value)
        .map_err(|_| "AES inputs must be byte views".to_owned())?;
    let mut bytes = vec![0; view.byte_length()];
    view.copy_contents(&mut bytes);
    Ok(bytes)
}

fn request(args: &v8::FunctionCallbackArguments) -> Result<Request, String> {
    let request = Request {
        decrypt: args.get(0).is_true(),
        key: Zeroizing::new(bytes(args.get(1))?),
        iv: bytes(args.get(2))?,
        data: bytes(args.get(3))?,
        aad: bytes(args.get(4))?,
    };
    if request.iv.len() != 12 {
        return Err("AES-GCM requires a 12-byte IV".into());
    }
    Ok(request)
}

fn crypt<Tag: TagSize>(request: &Request) -> Result<Vec<u8>, String> {
    match request.key.len() {
        16 => crypt_with::<AesGcm<Aes128, consts::U12, Tag>>(request),
        24 => crypt_with::<AesGcm<Aes192, consts::U12, Tag>>(request),
        32 => crypt_with::<AesGcm<Aes256, consts::U12, Tag>>(request),
        _ => Err("AES-GCM requires a 16-, 24-, or 32-byte key".into()),
    }
}

fn crypt_with<C: Aead<NonceSize = consts::U12> + KeyInit>(
    request: &Request,
) -> Result<Vec<u8>, String> {
    let cipher =
        C::new_from_slice(&request.key).map_err(|_| "Invalid AES key length".to_owned())?;
    let nonce = Nonce::from_slice(&request.iv);
    let payload = Payload {
        msg: &request.data,
        aad: &request.aad,
    };
    let output = if request.decrypt {
        cipher.decrypt(nonce, payload)
    } else {
        cipher.encrypt(nonce, payload)
    };
    output.map_err(|_| "Unsupported state or unable to authenticate data".into())
}

fn operation(request: &Request, tag_length: u32) -> Result<Vec<u8>, String> {
    match tag_length {
        12 => crypt::<consts::U12>(request),
        13 => crypt::<consts::U13>(request),
        14 => crypt::<consts::U14>(request),
        15 => crypt::<consts::U15>(request),
        16 => crypt::<consts::U16>(request),
        _ => Err("AES-GCM supports authentication tags of 12 through 16 bytes".into()),
    }
}

fn throw_error(scope: &mut v8::PinScope, message: &str) {
    let text = v8::String::new(scope, message).unwrap();
    let error = v8::Exception::error(scope, text);
    scope.throw_exception(error);
}

fn return_bytes(scope: &mut v8::PinScope, data: Vec<u8>, rv: &mut v8::ReturnValue) {
    let length = data.len();
    let store = v8::ArrayBuffer::new_backing_store_from_vec(data).make_shared();
    let buffer = v8::ArrayBuffer::with_backing_store(scope, &store);
    rv.set(
        v8::Uint8Array::new(scope, buffer, 0, length)
            .unwrap()
            .into(),
    );
}

// Both entropy and AEAD failures use the same native error-to-exception boundary.
fn finish_bytes(
    scope: &mut v8::PinScope,
    result: Result<Vec<u8>, String>,
    rv: &mut v8::ReturnValue,
) {
    match result {
        Ok(data) => return_bytes(scope, data, rv),
        Err(message) => throw_error(scope, &message),
    }
}

/// `__ttAesGcm(decrypt, key, iv, data, aad, tagLength)`; encrypted input/output includes its tag.
pub fn native_aes_gcm(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let result = request(&args)
        .and_then(|input| operation(&input, args.get(5).uint32_value(scope).unwrap_or(0)));
    finish_bytes(scope, result, &mut rv);
}

/// One of the block modes over whole input: CBC and ECB take whole blocks and leave the padding
/// to the caller, CTR takes any length and counts in all 128 bits of the vector.
fn block_mode<C>(mode: &str, key: &[u8], iv: &[u8; 16], data: &mut [u8]) -> Result<(), String>
where
    C: BlockEncrypt + BlockDecrypt + BlockCipher<BlockSize = consts::U16> + KeyInit,
{
    let cipher = C::new_from_slice(key).map_err(|_| "Invalid AES key length".to_owned())?;
    if mode != "ctr" && !data.len().is_multiple_of(16) {
        return Err("AES needs whole blocks".into());
    }
    match mode {
        "ctr" => counter(&cipher, iv, data),
        "cbc-encrypt" => chain_encrypt(&cipher, iv, data),
        "cbc-decrypt" => chain_decrypt(&cipher, iv, data),
        "ecb-encrypt" => blocks_of::<C>(data).for_each(|block| cipher.encrypt_block(block)),
        "ecb-decrypt" => blocks_of::<C>(data).for_each(|block| cipher.decrypt_block(block)),
        _ => return Err(format!("Unknown AES mode {mode}")),
    }
    Ok(())
}

fn blocks_of<C: BlockCipher<BlockSize = consts::U16>>(
    data: &mut [u8],
) -> impl Iterator<Item = &mut Block<C>> {
    let blocks = data.as_chunks_mut::<16>().0.iter_mut();
    blocks.map(|block| Block::<C>::from_mut_slice(block))
}

fn xor(data: &mut [u8], mask: &[u8]) {
    data.iter_mut().zip(mask).for_each(|(byte, m)| *byte ^= m);
}

fn counter<C>(cipher: &C, iv: &[u8; 16], data: &mut [u8])
where
    C: BlockEncrypt + BlockCipher<BlockSize = consts::U16>,
{
    let mut count = u128::from_be_bytes(*iv);
    for chunk in data.chunks_mut(16) {
        let mut stream = Block::<C>::from(count.to_be_bytes());
        cipher.encrypt_block(&mut stream);
        xor(chunk, &stream);
        count = count.wrapping_add(1);
    }
}

fn chain_encrypt<C>(cipher: &C, iv: &[u8; 16], data: &mut [u8])
where
    C: BlockEncrypt + BlockCipher<BlockSize = consts::U16>,
{
    let mut previous = Block::<C>::from(*iv);
    for block in blocks_of::<C>(data) {
        xor(block, &previous);
        cipher.encrypt_block(block);
        previous = *block;
    }
}

fn chain_decrypt<C>(cipher: &C, iv: &[u8; 16], data: &mut [u8])
where
    C: BlockDecrypt + BlockCipher<BlockSize = consts::U16>,
{
    let mut previous = Block::<C>::from(*iv);
    for block in blocks_of::<C>(data) {
        let encrypted = *block;
        cipher.decrypt_block(block);
        xor(block, &previous);
        previous = encrypted;
    }
}

fn blocks(mode: &str, key: &[u8], iv: &[u8], mut data: Vec<u8>) -> Result<Vec<u8>, String> {
    let iv: &[u8; 16] = iv
        .try_into()
        .map_err(|_| "AES needs a 16-byte vector".to_owned())?;
    match key.len() {
        16 => block_mode::<Aes128>(mode, key, iv, &mut data)?,
        24 => block_mode::<Aes192>(mode, key, iv, &mut data)?,
        _ => block_mode::<Aes256>(mode, key, iv, &mut data)?,
    }
    Ok(data)
}

/// `__ttAesBlocks(mode, key, iv, data)`: AES-CBC, AES-CTR and AES-ECB, see [`block_mode`].
pub fn native_aes_blocks(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let mode = args.get(0).to_rust_string_lossy(scope);
    let result = bytes(args.get(1)).and_then(|key| {
        let key = Zeroizing::new(key);
        blocks(&mode, &key, &bytes(args.get(2))?, bytes(args.get(3))?)
    });
    finish_bytes(scope, result, &mut rv);
}

fn random_with(
    size: usize,
    fill: impl FnOnce(&mut [u8]) -> Result<(), String>,
) -> Result<Vec<u8>, String> {
    let mut bytes = Zeroizing::new(vec![0; size]);
    fill(&mut bytes)?;
    Ok(bytes.to_vec())
}

/// OS entropy is independent of test clocks and the runtime's deterministic PRNG.
pub fn native_random_bytes(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let size = args.get(0).uint32_value(scope).unwrap_or(u32::MAX);
    if size > i32::MAX as u32 {
        return throw_error(scope, "Invalid random byte size");
    }
    let result = random_with(size as usize, |bytes| {
        getrandom::getrandom(bytes).map_err(|error| format!("OS entropy failed: {error}"))
    });
    finish_bytes(scope, result, &mut rv);
}

#[cfg(test)]
#[path = "aes_compat_tests.rs"]
mod tests;
