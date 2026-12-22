//! Zstd codecs behind zlib's ZstdCompress / ZstdDecompress streams (Node 22.15), on the
//! reference C library.
//!
//! `src/zlib_stream.rs` holds them as handles like its zlib codecs (modes ZSTD_COMPRESS = 10 and
//! ZSTD_DECOMPRESS = 11, as Node's). The compressor takes Node's `ZSTD_c_*` params and the
//! decompressor `ZSTD_d_windowLogMax`; both take a dictionary. The multi-threading parameters
//! are accepted and have no effect: compression runs on one thread. A parameter zstd does not
//! take fails like Node's init. A `strict` decompressor follows
//! Node 24: it decodes every frame, ignores other bytes after one, and input that ends inside a
//! frame is Z_BUF_ERROR "unexpected end of file". Otherwise it follows Node 22: the first frame
//! only, and no check that it is complete. A `strict` compressor also checks the pledged size
//! itself, as Node 24 does: zstd ignores it for input given whole.

use crate::zlib_stream::{grow, space, LibraryCodec, ZlibError, FINISH, NO_FLUSH};
use zstd_safe::zstd_sys::{ZSTD_EndDirective, ZSTD_getErrorCode};
use zstd_safe::{CCtx, CParameter, DCtx, DParameter, InBuffer, OutBuffer, Strategy};

pub const ZSTD_COMPRESS: u32 = 10;
pub const ZSTD_DECOMPRESS: u32 = 11;

/// What a Zstd stream is opened with besides its params.
#[derive(Default)]
pub struct ZstdOptions {
    /// The input size the frame header is to announce.
    pub pledged: Option<u64>,
    pub dictionary: Vec<u8>,
    /// Node 24's checks.
    pub strict: bool,
}

/// Node's error for a failed step of the library.
fn zstd_error(code: usize) -> ZlibError {
    // Safety: a pure function of the returned code.
    let kind = unsafe { ZSTD_getErrorCode(code) };
    ZlibError::Library {
        message: zstd_safe::get_error_name(code),
        code: format!("{kind:?}"),
        errno: Some(kind as i32),
    }
}

fn init_error(message: &'static str, code: &str) -> ZlibError {
    ZlibError::Library {
        message,
        code: code.into(),
        errno: None,
    }
}

fn param_error() -> ZlibError {
    init_error("Setting parameter failed", "ERR_ZLIB_INITIALIZATION_FAILED")
}

fn dictionary_error(_: usize) -> ZlibError {
    init_error(
        "Failed to load zstd dictionary",
        "ERR_ZLIB_DICTIONARY_LOAD_FAILED",
    )
}

type FromNumber = fn(u32) -> CParameter;
type FromSwitch = fn(bool) -> CParameter;

/// The library's parameters by Node's `ZSTD_c_*` key, for those with an unsigned value.
const SIZED: [(u32, FromNumber); 10] = [
    (101, CParameter::WindowLog),
    (102, CParameter::HashLog),
    (103, CParameter::ChainLog),
    (104, CParameter::SearchLog),
    (105, CParameter::MinMatch),
    (106, CParameter::TargetLength),
    (161, CParameter::LdmHashLog),
    (162, CParameter::LdmMinMatch),
    (163, CParameter::LdmBucketSizeLog),
    (164, CParameter::LdmHashRateLog),
];

/// The on / off parameters.
const SWITCHES: [(u32, FromSwitch); 4] = [
    (160, CParameter::EnableLongDistanceMatching),
    (200, CParameter::ContentSizeFlag),
    (201, CParameter::ChecksumFlag),
    (202, CParameter::DictIdFlag),
];

const STRATEGIES: [Strategy; 9] = [
    Strategy::ZSTD_fast,
    Strategy::ZSTD_dfast,
    Strategy::ZSTD_greedy,
    Strategy::ZSTD_lazy,
    Strategy::ZSTD_lazy2,
    Strategy::ZSTD_btlazy2,
    Strategy::ZSTD_btopt,
    Strategy::ZSTD_btultra,
    Strategy::ZSTD_btultra2,
];

fn sized_or_switch(key: u32, value: u32) -> Option<CParameter> {
    let sized = SIZED.iter().find(|(k, _)| *k == key);
    let switch = SWITCHES.iter().find(|(k, _)| *k == key);
    sized
        .map(|(_, make)| make(value))
        .or_else(|| switch.map(|(_, make)| make(value != 0)))
}

/// `None` for a number that names no strategy. 0 leaves zstd's choice, as `Some(None)`.
fn strategy(value: u32) -> Option<Option<CParameter>> {
    let Some(index) = value.checked_sub(1) else {
        return Some(None);
    };
    let strategy = STRATEGIES.get(index as usize)?;
    Some(Some(CParameter::Strategy(*strategy)))
}

/// The parameter to set for Node's `key`, `Some(None)` when zstd's default stands.
fn compression_parameter(key: u32, value: u32) -> Option<Option<CParameter>> {
    match key {
        // the level is signed: negative ones are zstd's fast levels
        100 => Some(Some(CParameter::CompressionLevel(value as i32))),
        107 => strategy(value),
        // nbWorkers, jobSize, overlapLog
        400..=402 => Some(None),
        _ => sized_or_switch(key, value).map(Some),
    }
}

fn set_parameters(context: &mut CCtx<'static>, params: &[(u32, u32)]) -> Result<(), ZlibError> {
    for &(key, value) in params {
        if let Some(param) = compression_parameter(key, value).ok_or_else(param_error)? {
            context.set_parameter(param).map_err(|_| param_error())?;
        }
    }
    Ok(())
}

struct Compressor {
    context: CCtx<'static>,
    /// The size still to be matched at the end of the frame.
    pledged: Option<u64>,
    taken: u64,
}

impl Compressor {
    fn write(
        &mut self,
        input: &mut &[u8],
        flush: u32,
        out: &mut Vec<u8>,
    ) -> Result<bool, ZlibError> {
        let before = input.len();
        let done = compress(&mut self.context, input, flush, out)?;
        self.taken += (before - input.len()) as u64;
        match self.pledged {
            Some(pledged) if done && flush == FINISH && pledged != self.taken => Err(wrong_size()),
            _ => Ok(done),
        }
    }
}

fn wrong_size() -> ZlibError {
    ZlibError::Library {
        message: "Src size is incorrect",
        code: "ZSTD_error_srcSize_wrong".into(),
        errno: Some(72),
    }
}

fn compressor(params: &[(u32, u32)], options: &ZstdOptions) -> Result<Compressor, ZlibError> {
    let mut context = CCtx::try_create().ok_or(ZlibError::Init)?;
    set_parameters(&mut context, params)?;
    context
        .load_dictionary(&options.dictionary)
        .map_err(dictionary_error)?;
    context
        .set_pledged_src_size(options.pledged)
        .map_err(zstd_error)?;
    Ok(Compressor {
        context,
        pledged: options.pledged.filter(|_| options.strict),
        taken: 0,
    })
}

struct Decoder {
    context: DCtx<'static>,
    strict: bool,
    /// A frame has just ended.
    ended: bool,
    /// Nothing more is decoded.
    done: bool,
}

/// Whether `byte` starts a Zstd frame or a skippable one.
fn starts_frame(byte: u8) -> bool {
    byte == 0x28 || (0x50..=0x5f).contains(&byte)
}

fn decompressor(params: &[(u32, u32)], options: &ZstdOptions) -> Result<Decoder, ZlibError> {
    let mut context = DCtx::try_create().ok_or(ZlibError::Init)?;
    for &(key, value) in params {
        let param = (key == 100).then_some(DParameter::WindowLogMax(value));
        context
            .set_parameter(param.ok_or_else(param_error)?)
            .map_err(|_| param_error())?;
    }
    context
        .load_dictionary(&options.dictionary)
        .map_err(dictionary_error)?;
    Ok(Decoder {
        context,
        strict: options.strict,
        ended: false,
        done: false,
    })
}

impl Decoder {
    /// Whether the bytes following a finished frame are to be decoded.
    fn goes_on(&mut self, next: u8) -> bool {
        self.done = !(self.strict && starts_frame(next));
        !self.done
    }

    fn step(&mut self, input: &mut InBuffer<'_>, out: &mut Vec<u8>) -> Result<(), ZlibError> {
        grow(out)?;
        let start = out.len();
        let hint = self
            .context
            .decompress_stream(&mut OutBuffer::around_pos(out, start), input)
            .map_err(zstd_error)?;
        self.ended = hint == 0;
        Ok(())
    }

    /// Whether there is nothing more to decode in `input` for now.
    fn rests(&mut self, input: &[u8]) -> bool {
        let next = input.first().copied();
        self.done || (self.ended && !next.is_some_and(|byte| self.goes_on(byte)))
    }

    /// False when `out` is full before the input is used up.
    fn run(&mut self, input: &mut &[u8], out: &mut Vec<u8>) -> Result<bool, ZlibError> {
        while !self.rests(input) {
            if space(out) == 0 {
                return Ok(false);
            }
            let mut buffer = InBuffer::around(input);
            self.step(&mut buffer, out)?;
            *input = &input[buffer.pos..];
            if input.is_empty() && out.len() < out.capacity() {
                break;
            }
        }
        Ok(true)
    }

    fn write(
        &mut self,
        input: &mut &[u8],
        finish: bool,
        out: &mut Vec<u8>,
    ) -> Result<bool, ZlibError> {
        if !self.run(input, out)? {
            return Ok(false);
        }
        if finish && self.strict && !self.ended {
            return Err(ZlibError::Truncated);
        }
        Ok(true)
    }
}

fn directive(flush: u32) -> ZSTD_EndDirective {
    match flush {
        NO_FLUSH => ZSTD_EndDirective::ZSTD_e_continue,
        FINISH => ZSTD_EndDirective::ZSTD_e_end,
        _ => ZSTD_EndDirective::ZSTD_e_flush,
    }
}

/// Compresses all of `input`; a flush or the end also drains what zstd holds. False when `out` is
/// full first.
fn compress(
    context: &mut CCtx<'static>,
    input: &mut &[u8],
    flush: u32,
    out: &mut Vec<u8>,
) -> Result<bool, ZlibError> {
    while space(out) > 0 {
        grow(out)?;
        let start = out.len();
        let mut buffer = InBuffer::around(input);
        let mut output = OutBuffer::around_pos(out, start);
        let left = context
            .compress_stream2(&mut output, &mut buffer, directive(flush))
            .map_err(zstd_error)?;
        *input = &input[buffer.pos..];
        if input.is_empty() && (flush == NO_FLUSH || left == 0) {
            return Ok(true);
        }
    }
    Ok(false)
}

enum ZstdCodec {
    Encode(Compressor),
    Decode(Decoder),
}

impl LibraryCodec for ZstdCodec {
    fn write(
        &mut self,
        input: &mut &[u8],
        flush: u32,
        out: &mut Vec<u8>,
    ) -> Result<bool, ZlibError> {
        match self {
            ZstdCodec::Encode(compressor) => compressor.write(input, flush, out),
            ZstdCodec::Decode(decoder) => decoder.write(input, flush == FINISH, out),
        }
    }
}

/// Opens a handle of `src/zlib_stream.rs` for Node's Zstd `mode`, configured by `params`.
pub fn open(mode: u32, params: &[(u32, u32)], options: &ZstdOptions) -> Result<u64, ZlibError> {
    let codec = match mode {
        ZSTD_COMPRESS => ZstdCodec::Encode(compressor(params, options)?),
        ZSTD_DECOMPRESS => ZstdCodec::Decode(decompressor(params, options)?),
        _ => return Err(ZlibError::Mode),
    };
    Ok(crate::zlib_stream::open_library(Box::new(codec)))
}

/// `__ttZstdOpen(mode, params, pledgedSrcSize, dictionary, strict)`: a handle id for
/// `__ttZlibWrite` / `__ttZlibClose`, or a thrown Error with Node's code.
pub fn native_zstd_open(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let mode = args.get(0).uint32_value(scope).unwrap_or(0);
    let params = crate::zlib_stream::param_pairs(args.get(1));
    let size = args.get(2);
    let options = ZstdOptions {
        pledged: size
            .is_number()
            .then(|| size.integer_value(scope).unwrap_or(0).max(0) as u64),
        dictionary: crate::node_compat::bytes(args.get(3)).unwrap_or_default(),
        strict: args.get(4).boolean_value(scope),
    };
    match open(mode, &params, &options) {
        Ok(id) => rv.set_double(id as f64),
        Err(error) => crate::zlib_stream::throw_zlib_error(scope, error),
    }
}

#[cfg(test)]
#[path = "zstd_stream_tests.rs"]
mod tests;
