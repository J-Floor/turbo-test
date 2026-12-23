//! Text to bytes and back for Buffer, TextEncoder and TextDecoder: V8 copies whole strings here,
//! where the loops of the JS runtime handle one character at a time.
//!
//! The natives are bound after the snapshot is restored. runtime.js keeps its loops for the time
//! before that.
use v8::WriteFlags;

#[derive(Clone, Copy)]
enum Encoding {
    Utf8,
    Latin1,
    Ascii,
    Utf16,
    /// UTF-8 that refuses malformed bytes: a `fatal` TextDecoder.
    StrictUtf8,
    /// Hex as Node reads it: up to the first pair that is none.
    Hex,
    /// Base64 as Node reads it: both alphabets, other characters skipped, up to the padding.
    Base64,
}

/// The numbers of `__textEncodings` in runtime.js.
fn encoding(scope: &mut v8::PinScope, value: v8::Local<v8::Value>) -> Encoding {
    match value.uint32_value(scope) {
        Some(1) => Encoding::Latin1,
        Some(2) => Encoding::Ascii,
        Some(3) => Encoding::Utf16,
        Some(4) => Encoding::StrictUtf8,
        Some(5) => Encoding::Hex,
        Some(6) => Encoding::Base64,
        _ => Encoding::Utf8,
    }
}

/// A count or a position: not a number is 0, Infinity is the largest one.
fn index(scope: &mut v8::PinScope, value: v8::Local<v8::Value>) -> usize {
    value.number_value(scope).unwrap_or(0.0) as usize
}

fn is_shared(view: v8::Local<v8::ArrayBufferView>) -> bool {
    view.has_buffer()
        && view
            .get_backing_store()
            .is_some_and(|store| store.is_shared())
}

/// The bytes of a view. Another thread may write to shared memory, so that is copied first.
fn with_bytes<R>(view: v8::Local<v8::ArrayBufferView>, body: impl FnOnce(&[u8]) -> R) -> R {
    if is_shared(view) {
        let mut copy = vec![0; view.byte_length()];
        view.copy_contents(&mut copy);
        return body(&copy);
    }
    let mut storage = [0; v8::TYPED_ARRAY_MAX_SIZE_IN_HEAP];
    body(view.get_contents(&mut storage))
}

/// Lets `body` fill at most `limit` bytes of a view from `at` on.
fn with_room<R>(
    scope: &mut v8::PinScope,
    view: v8::Local<v8::ArrayBufferView>,
    at: usize,
    limit: usize,
    body: impl FnOnce(&mut v8::PinScope, &mut [u8]) -> R,
) -> Option<R> {
    // A small array lives in V8's heap, where it can move, until its buffer is asked for.
    view.buffer(scope)?;
    let at = at.min(view.byte_length());
    let room = limit.min(view.byte_length() - at);
    if room == 0 {
        return Some(body(scope, &mut []));
    }
    let start = view.data().cast::<u8>().wrapping_add(at);
    if !is_shared(view) {
        // The memory is outside V8's heap, belongs to `view` and no script runs in `body`.
        return Some(body(scope, unsafe {
            std::slice::from_raw_parts_mut(start, room)
        }));
    }
    let mut copy = vec![0; room];
    unsafe { std::ptr::copy_nonoverlapping(start, copy.as_mut_ptr(), room) };
    let result = body(scope, &mut copy);
    unsafe { std::ptr::copy_nonoverlapping(copy.as_ptr(), start, room) };
    Some(result)
}

fn one_byte<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    bytes: &[u8],
) -> Option<v8::Local<'s, v8::String>> {
    v8::String::new_from_one_byte(scope, bytes, v8::NewStringType::Normal)
}

fn ascii<'s>(scope: &mut v8::PinScope<'s, '_>, bytes: &[u8]) -> Option<v8::Local<'s, v8::String>> {
    if bytes.is_ascii() {
        return one_byte(scope, bytes);
    }
    let low: Vec<u8> = bytes.iter().map(|byte| byte & 0x7f).collect();
    one_byte(scope, &low)
}

fn utf16<'s>(scope: &mut v8::PinScope<'s, '_>, bytes: &[u8]) -> Option<v8::Local<'s, v8::String>> {
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| u16::from_le_bytes(*pair))
        .collect();
    v8::String::new_from_two_byte(scope, &units, v8::NewStringType::Normal)
}

/// The text of some bytes, or None when it is longer than a string can be.
fn decode<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    bytes: &[u8],
    encoding: Encoding,
) -> Option<v8::Local<'s, v8::String>> {
    match encoding {
        Encoding::Latin1 => one_byte(scope, bytes),
        Encoding::Ascii => ascii(scope, bytes),
        Encoding::Utf16 => utf16(scope, bytes),
        // V8 writes one U+FFFD for each maximal part of a broken sequence, as the standard asks.
        _ => v8::String::new_from_utf8(scope, bytes, v8::NewStringType::Normal),
    }
}

/// `__ttBytesToText(view, encoding)`: the text, null for malformed strict UTF-8, undefined for a
/// text that is longer than a string can be.
fn bytes_to_text(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let Ok(view) = v8::Local::<v8::ArrayBufferView>::try_from(args.get(0)) else {
        return;
    };
    let encoding = encoding(scope, args.get(1));
    with_bytes(view, |bytes| {
        if matches!(encoding, Encoding::StrictUtf8) && !v8::simdutf::validate_utf8(bytes) {
            return rv.set_null();
        }
        if let Some(text) = decode(scope, bytes, encoding) {
            rv.set(text.into());
        }
    });
}

/// The characters of hex or base64 text, with 0 for one that takes more than a byte: it is no digit
/// (up to version 24, Node takes its low byte for one).
fn digits(scope: &mut v8::PinScope, text: v8::Local<v8::String>) -> Vec<u8> {
    let mut units = vec![0u16; text.length()];
    text.write_v2(scope, 0, &mut units, WriteFlags::empty());
    units
        .iter()
        .map(|unit| u8::try_from(*unit).unwrap_or(0))
        .collect()
}

fn write_hex(text: &[u8], out: &mut [u8]) -> usize {
    let digit = |byte: u8| (byte as char).to_digit(16);
    let mut written = 0;
    for (pair, to) in text.as_chunks::<2>().0.iter().zip(out) {
        let (Some(high), Some(low)) = (digit(pair[0]), digit(pair[1])) else {
            break;
        };
        *to = (high * 16 + low) as u8;
        written += 1;
    }
    written
}

fn sextet(byte: u8) -> Option<u32> {
    let value = match byte {
        b'A'..=b'Z' => byte - b'A',
        b'a'..=b'z' => byte - b'a' + 26,
        b'0'..=b'9' => byte - b'0' + 52,
        b'+' | b'-' => 62,
        b'/' | b'_' => 63,
        _ => return None,
    };
    Some(value.into())
}

fn write_base64(text: &[u8], out: &mut [u8]) -> usize {
    let sextets = text
        .iter()
        .take_while(|byte| **byte != b'=')
        .filter_map(|byte| sextet(*byte));
    let mut room = out.iter_mut();
    let (mut pending, mut bits, mut written) = (0, 0, 0);
    for value in sextets {
        pending = (pending << 6 | value) & 0xffff;
        bits += 6;
        if bits < 8 {
            continue;
        }
        bits -= 8;
        let Some(to) = room.next() else { break };
        *to = (pending >> bits) as u8;
        written += 1;
    }
    written
}

fn write_utf16(scope: &mut v8::PinScope, text: v8::Local<v8::String>, out: &mut [u8]) -> usize {
    // A Buffer can start at an odd address, so V8 cannot write its units there itself.
    let mut units = vec![0u16; text.length().min(out.len() / 2)];
    text.write_v2(scope, 0, &mut units, WriteFlags::empty());
    for (unit, to) in units.iter().zip(out.as_chunks_mut::<2>().0) {
        to.copy_from_slice(&unit.to_le_bytes());
    }
    units.len() * 2
}

/// Writes what fits of a text, never a part of a character. Returns the number of bytes.
fn encode(
    scope: &mut v8::PinScope,
    text: v8::Local<v8::String>,
    encoding: Encoding,
    out: &mut [u8],
) -> usize {
    match encoding {
        Encoding::Latin1 | Encoding::Ascii => {
            let length = text.length().min(out.len());
            text.write_one_byte_v2(scope, 0, &mut out[..length], WriteFlags::empty());
            length
        }
        Encoding::Utf16 => write_utf16(scope, text, out),
        Encoding::Hex => write_hex(&digits(scope, text), out),
        Encoding::Base64 => write_base64(&digits(scope, text), out),
        _ => text.write_utf8_v2(scope, out, WriteFlags::kReplaceInvalidUtf8, None),
    }
}

/// The most bytes that a text can give.
fn size(scope: &mut v8::PinScope, text: v8::Local<v8::String>, encoding: Encoding) -> usize {
    match encoding {
        Encoding::Latin1 | Encoding::Ascii => text.length(),
        Encoding::Utf16 => text.length() * 2,
        Encoding::Hex => text.length() / 2,
        Encoding::Base64 => text.length() / 4 * 3 + 3,
        _ => text.utf8_length(scope),
    }
}

/// `__ttTextToBytes(text, encoding, limit)`: a new Uint8Array of at most `limit` bytes.
fn text_to_bytes(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let Ok(text) = v8::Local::<v8::String>::try_from(args.get(0)) else {
        return;
    };
    let encoding = encoding(scope, args.get(1));
    let limit = index(scope, args.get(2));
    let mut bytes = vec![0; size(scope, text, encoding).min(limit)];
    let length = encode(scope, text, encoding, &mut bytes);
    bytes.truncate(length);
    let store = v8::ArrayBuffer::new_backing_store_from_vec(bytes).make_shared();
    let buffer = v8::ArrayBuffer::with_backing_store(scope, &store);
    if let Some(view) = v8::Uint8Array::new(scope, buffer, 0, length) {
        rv.set(view.into());
    }
}

/// `__ttWriteText(text, view, encoding, at, limit)`: the number of bytes written.
fn write_text(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let (Ok(text), Ok(view)) = (
        v8::Local::<v8::String>::try_from(args.get(0)),
        v8::Local::<v8::ArrayBufferView>::try_from(args.get(1)),
    ) else {
        return;
    };
    let encoding = encoding(scope, args.get(2));
    let at = index(scope, args.get(3));
    let limit = index(scope, args.get(4));
    let written = with_room(scope, view, at, limit, |scope, out| {
        encode(scope, text, encoding, out)
    });
    rv.set_double(written.unwrap_or(0) as f64);
}

/// `__ttEncodeInto(text, view)`: `[UTF-16 units read, UTF-8 bytes written]`.
fn encode_into(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let (Ok(text), Ok(view)) = (
        v8::Local::<v8::String>::try_from(args.get(0)),
        v8::Local::<v8::ArrayBufferView>::try_from(args.get(1)),
    ) else {
        return;
    };
    let mut read = 0;
    let written = with_room(scope, view, 0, usize::MAX, |scope, out| {
        text.write_utf8_v2(scope, out, WriteFlags::kReplaceInvalidUtf8, Some(&mut read))
    });
    let counts = [read, written.unwrap_or(0)].map(|n| v8::Number::new(scope, n as f64).into());
    rv.set(v8::Array::new_with_elements(scope, &counts).into());
}

/// `__ttUtf8Length(text)`: the bytes of a text in UTF-8, three for half a surrogate pair.
fn utf8_length(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    if let Ok(text) = v8::Local::<v8::String>::try_from(args.get(0)) {
        rv.set_double(text.utf8_length(scope) as f64);
    }
}

pub(crate) fn install(scope: &mut v8::PinScope, global: v8::Local<v8::Object>) {
    use crate::runner::bind_fn;
    bind_fn(scope, global, "__ttBytesToText", bytes_to_text);
    bind_fn(scope, global, "__ttTextToBytes", text_to_bytes);
    bind_fn(scope, global, "__ttWriteText", write_text);
    bind_fn(scope, global, "__ttEncodeInto", encode_into);
    bind_fn(scope, global, "__ttUtf8Length", utf8_length);
}
