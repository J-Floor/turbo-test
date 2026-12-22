// Streaming zlib (turbo-test#404), Brotli and Zstd (Node 22.15) over the native stateful handles
// of src/zlib_stream.rs / src/brotli_stream.rs / src/zstd_stream.rs. Node's shape: function constructors (callable
// without new) whose prototypes chain through ZlibBase to Transform, so subclasses such as
// crc32-stream's `class extends zlib.DeflateRaw` (archiver / zip-stream) override push and
// _transform and call super._transform. Every chunk is compressed as it is written; flush()
// and end() flush the compressor like Node's.
const __zlibModes = { Deflate: 1, Inflate: 2, Gzip: 3, Gunzip: 4, DeflateRaw: 5, InflateRaw: 6, Unzip: 7, BrotliDecompress: 8, BrotliCompress: 9, ZstdCompress: 10, ZstdDecompress: 11 };
const __zlibError = (Type, code, message) => Object.assign(new Type(message), { code });
// Node's Brotli params check: keys 0-8 (BROTLI_PARAM_* / BROTLI_DECODER_PARAM_*), number or
// boolean values. The encoder's NPOSTFIX / NDIRECT (7, 8) have no setting in the Rust port.
const __brotliParamKey = (key) => Number.isInteger(key) && key >= 0 && key <= 8;
function __brotliParam(params, origKey, encode) {
  const key = +origKey;
  if (!__brotliParamKey(key)) throw __zlibError(RangeError, 'ERR_BROTLI_INVALID_PARAM', `${origKey} is not a valid Brotli parameter`);
  const value = params[origKey];
  if (typeof value !== 'number' && typeof value !== 'boolean') throw __zlibError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.params[key]" property must be of type number. Received ${__bufferReceived(value)}`);
  if (encode && key > 6) throw __zlibError(Error, 'ERR_TURBO_UNSUPPORTED_ZLIB_OPTION', `turbo-test: Brotli parameter ${key} is unsupported`);
  return [key, Number(value)];
}
// Node's validateFiniteNumber: false leaves the default (undefined, NaN).
function __zlibFinite(value, name) {
  if (value === undefined || Number.isNaN(value)) return false;
  if (typeof value !== 'number') throw __zlibError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" property must be of type number. Received ${__bufferReceived(value)}`);
  if (!Number.isFinite(value)) throw __zlibOutOfRange(name, 'a finite number', value);
  return true;
}
function __zlibOutOfRange(name, range, value) {
  return __zlibError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be ${range}. Received ${value}`);
}
// Node checks chunkSize (at least Z_MIN_CHUNK) and takes maxOutputLength up to buffer.kMaxLength,
// its default; the one-shot helpers enforce the latter.
function __zlibSizes(options) {
  const { chunkSize, maxOutputLength } = options;
  if (__zlibFinite(chunkSize, 'options.chunkSize') && chunkSize < 64) throw __zlibOutOfRange('options.chunkSize', '>= 64', chunkSize);
  const max = __bufferEngineLimits.MAX_LENGTH;
  if (!__zlibFinite(maxOutputLength, 'options.maxOutputLength')) return max;
  if (maxOutputLength >= 1 && maxOutputLength <= max) return maxOutputLength;
  throw __zlibOutOfRange('options.maxOutputLength', `>= 1 and <= ${max}`, maxOutputLength);
}
function __zlibWriteError(stream, error) {
  if (error.code !== 'ERR_BUFFER_TOO_LARGE') return error;
  return __zlibError(RangeError, error.code, `Cannot create a Buffer larger than ${stream._maxOutputLength} bytes`);
}
function __zlibLimit(stream) {
  globalThis.__ttZlibLimit(stream._handle, stream._maxOutputLength);
}
// Node's checkRangesOrGetDefault; the native side takes whole numbers.
function __zlibRange(value, name, min, max, fallback) {
  if (!__zlibFinite(value, name)) return fallback;
  if (value < min || value > max) throw __zlibOutOfRange(name, `>= ${min} and <= ${max}`, value);
  return Math.trunc(value);
}
function __zlibLevel(options) {
  const level = __zlibRange(options.level, 'options.level', -1, 9, -1);
  return level === -1 ? 6 : level;
}
// 0 is the default window: 15 bits, or for the decoders of a header the size it names. Only those
// decoders take 0 (or null) from the caller, and gzip has no window of 8 bits.
const __zlibHeaderDecoders = [2, 4, 7];
function __zlibWindowBits(options, mode) {
  const value = options.windowBits;
  if (__zlibHeaderDecoders.includes(mode) && (value === null || value === 0)) return 0;
  return __zlibRange(value, 'options.windowBits', mode === 3 ? 9 : 8, 15, 0);
}
// The native init's (key, value) pairs of src/zlib_stream.rs.
const __zlibKeys = { rejectGarbageAfterEnd: 1 << 16, windowBits: (1 << 16) + 1, memLevel: (1 << 16) + 2, strategy: (1 << 16) + 3 };
function __zlibParams(options, mode) {
  const windowBits = __zlibWindowBits(options, mode);
  const memLevel = __zlibRange(options.memLevel, 'options.memLevel', 1, 9, 8);
  const strategy = __zlibRange(options.strategy, 'options.strategy', 0, 4, 0);
  return new Uint32Array([
    __zlibKeys.windowBits, windowBits, __zlibKeys.memLevel, memLevel, __zlibKeys.strategy, strategy,
    __zlibKeys.rejectGarbageAfterEnd, __zlibRejectsGarbage(options, mode),
  ]);
}
// Inflate and Gunzip take Node's rejectGarbageAfterEnd as an init param: bytes after the end of
// the stream are an ERR_TRAILING_JUNK_AFTER_STREAM_END error (a zero byte after a gzip member, any
// other byte after a deflate stream; another gzip member is read as usual).
function __zlibRejectsGarbage(options, mode) {
  const value = options.rejectGarbageAfterEnd;
  if (value !== undefined && typeof value !== 'boolean') throw __zlibError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.rejectGarbageAfterEnd" property must be of type boolean. Received ${__bufferReceived(value)}`);
  return Number(Boolean(value) && (mode === 2 || mode === 4));
}
// Node's Zstd params check: keys up to the mode's highest ZSTD_c_* / ZSTD_d_* constant, number or
// boolean values. A value of -1 leaves the parameter unset, as in Node.
const __zstdMaxParam = { 10: 402, 11: 100 };
function __zstdParam(params, origKey, mode) {
  const key = +origKey;
  if (!(key >= 0 && key <= __zstdMaxParam[mode])) throw __zlibError(RangeError, 'ERR_ZSTD_INVALID_PARAM', `${origKey} is not a valid zstd parameter`);
  const value = params[origKey];
  if (typeof value !== 'number' && typeof value !== 'boolean') throw __zlibError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.params[key]" property must be of type number. Received ${__bufferReceived(value)}`);
  return value >>> 0 === 0xffffffff ? [] : [key, value >>> 0];
}
function __zstdPledgedSize(size) {
  if (size === undefined || size === null) return undefined;
  if (!Number.isInteger(size)) throw __zlibError(TypeError, 'ERR_INVALID_ARG_VALUE', 'pledgedSrcSize should be an integer');
  if (size < 0) throw __zlibError(TypeError, 'ERR_INVALID_ARG_VALUE', 'pledgedSrcSize may not be negative');
  return size;
}
// Node 22 takes a view and ignores anything else; Node 24 also takes an ArrayBuffer and refuses
// the rest.
function __zstdDictionary(value) {
  if (ArrayBuffer.isView(value)) return value;
  if (value === undefined || !(globalThis.__ttNodeFeatures >= 24)) return undefined;
  return __zlibDictionary(value);
}
const __zlibIsArrayBuffer = (value) => value instanceof ArrayBuffer || (typeof SharedArrayBuffer === 'function' && value instanceof SharedArrayBuffer);
function __zlibDictionary(value) {
  if (value === undefined) return undefined;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (__zlibIsArrayBuffer(value)) return new Uint8Array(value);
  throw __zlibError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.dictionary" property must be an instance of Buffer, TypedArray, DataView, or ArrayBuffer. Received ${__bufferReceived(value)}`);
}
// [each write's flush, the last one's]: zlib modes take any, the others Z_NO_FLUSH and Z_FINISH's
// equivalents.
function __zlibFlushOptions(options, mode) {
  if (mode > 7) return [0, 4];
  return [__zlibRange(options.flush, 'options.flush', 0, 5, 0), __zlibRange(options.finishFlush, 'options.finishFlush', 0, 5, 4)];
}
// Node's order of the flushes, weakest first.
const __zlibFlushOrder = [0, 5, 1, 2, 3, 4];
const __zlibMaxFlush = (a, b) => (__zlibFlushOrder.indexOf(a) > __zlibFlushOrder.indexOf(b) ? a : b);
function __zlibRejectFlushOptions(options) {
  for (const name of ['flush', 'finishFlush']) {
    if (options[name] !== undefined) throw __zlibError(Error, 'ERR_TURBO_UNSUPPORTED_ZLIB_OPTION', `turbo-test: zlib option ${name} is unsupported`);
  }
}
function __zstdConfig(options, mode) {
  __zlibRejectFlushOptions(options);
  const params = options.params || {};
  const dictionary = __zstdDictionary(options.dictionary);
  const pledged = __zstdPledgedSize(options.pledgedSrcSize);
  return [undefined, new Uint32Array(Object.keys(params).flatMap((key) => __zstdParam(params, key, mode))), { pledged, dictionary }];
}
// [level, params, zstd, dictionary]: zlib modes take a level and all modes (key, value) pairs for
// the native init.
function __zlibConfig(options, mode) {
  if (mode < 8) return [__zlibLevel(options), __zlibParams(options, mode), undefined, __zlibDictionary(options.dictionary)];
  if (mode > 9) return __zstdConfig(options, mode);
  __zlibRejectFlushOptions(options);
  const params = options.params || {};
  return [6, new Uint32Array(Object.keys(params).flatMap((key) => __brotliParam(params, key, mode === 9)))];
}
const __zlibEmpty = Buffer.alloc(0);
// flush() writes one of these distinct empty buffers (Node's kFlushBuffers), so the flush runs
// in order with the writes before it whether the write runs at once or is buffered.
const __zlibFlushBuffers = new Map([0, 1, 2, 3, 4, 5].map((kind) => [kind, Buffer.alloc(0)]));
const __zlibFlushKindOf = (chunk) => { for (const [kind, buf] of __zlibFlushBuffers) if (buf === chunk) return kind; return undefined; };
function __zlibCloseHandle(stream) {
  if (stream._handle) globalThis.__ttZlibClose(stream._handle);
  stream._handle = null;
}
// Node 24 decodes every Zstd frame and fails on input ending inside one; Node 22 stops after the
// first frame and takes what a cut one gives.
function __zlibOpen(stream) {
  const zstd = stream._zstd;
  stream._handle = zstd
    ? globalThis.__ttZstdOpen(stream._zlibMode, stream._params, zstd.pledged, zstd.dictionary, globalThis.__ttNodeFeatures >= 24)
    : globalThis.__ttZlibOpen(stream._zlibMode, stream._level, stream._params, stream._dictionary);
}
function __zlibProcess(stream, chunk, flush, callback) {
  // Native bytes are ready now; Node delivers zlib completion after current promise jobs.
  const result = __zlibProcessNow(stream, chunk, flush);
  __realTimers.setImmediate(() => __zlibDeliver(stream, chunk.length, result, callback));
}
function __zlibProcessNow(stream, chunk, flush) {
  if (!stream._handle) return { error: __zlibError(Error, 'ERR_ZLIB_BINDING_CLOSED', 'zlib binding closed') };
  try {
    const output = globalThis.__ttZlibWrite(stream._handle, chunk, flush);
    if (flush === 4) stream._handle = null;
    return { output };
  } catch (error) { stream._handle = null; return { error: __zlibWriteError(stream, error) }; }
}
function __zlibDeliver(stream, size, result, callback) {
  if (stream.destroyed) { if (!result.error) callback(); return; }
  if (result.error) { callback(result.error); return; }
  stream.bytesWritten += size;
  const out = result.output;
  if (out.length) stream.push(Buffer.from(out.buffer, out.byteOffset, out.length));
  callback();
}
const __zlibFlushKind = (kind) => __zlibRange(kind, 'kind', 0, 5, 3);
// Node: after end() a flush callback waits for 'end', or runs at once when already finished.
function __zlibFlushEnded(stream, callback) {
  if (!callback) return;
  if (stream.writableFinished) __streamDefer(callback);
  else stream.once('end', callback);
}
function __ZlibBase(options, mode) {
  options = options || {};
  const maxOutputLength = __zlibSizes(options);
  const [level, params, zstd, dictionary] = __zlibConfig(options, mode);
  const [flush, finishFlush] = __zlibFlushOptions(options, mode);
  __Transform.call(this, options);
  this._zlibMode = mode;
  this._level = level;
  this._params = params;
  this._zstd = zstd;
  this._dictionary = dictionary;
  this._writeFlush = flush;
  this._finishFlush = __zlibMaxFlush(flush, finishFlush);
  this._maxOutputLength = maxOutputLength;
  this.bytesWritten = 0;
  __zlibOpen(this);
}
Object.setPrototypeOf(__ZlibBase, __Transform);
Object.setPrototypeOf(__ZlibBase.prototype, __Transform.prototype);
Object.assign(__ZlibBase.prototype, {
  _transform(chunk, encoding, callback) { __zlibProcess(this, chunk, __zlibFlushKindOf(chunk) ?? this._writeFlush, callback); },
  _flush(callback) { __zlibProcess(this, __zlibEmpty, this._finishFlush, callback); },
  _destroy(error, callback) { __zlibCloseHandle(this); callback(error); },
  flush(kind, callback) {
    if (typeof kind === 'function') { callback = kind; kind = undefined; }
    const flush = this._nativeFlush(kind ?? this._defaultFlush);
    if (this.writableEnded) return __zlibFlushEnded(this, callback);
    this.write(__zlibFlushBuffers.get(flush), callback);
  },
  close(callback) { if (callback) __streamDefer(callback); this.destroy(); },
  reset() { __zlibCloseHandle(this); __zlibOpen(this); },
  _defaultFlush: 3,
  _nativeFlush: __zlibFlushKind,
});
// Brotli streams flush with BROTLI_OPERATION_FLUSH by default; BROTLI_OPERATION_FINISH ends the
// stream and the other operations flush. Zstd's ZSTD_e_flush and ZSTD_e_end have the same values.
const __BrotliBase = Object.create(__ZlibBase.prototype, {
  _defaultFlush: { value: 1, writable: true },
  _nativeFlush: { value: (kind) => (kind === 2 ? 4 : 2), writable: true },
});
function __zlibClass(name) {
  const mode = __zlibModes[name];
  const ctor = { [name]: function(options) {
    if (!(this instanceof ctor)) return new ctor(options);
    __ZlibBase.call(this, options, mode);
  } }[name];
  Object.setPrototypeOf(ctor, __ZlibBase);
  Object.setPrototypeOf(ctor.prototype, mode < 8 ? __ZlibBase.prototype : __BrotliBase);
  return ctor;
}
// One-shot helpers run the buffer through a stream, as Node's zlibBuffer / zlibBufferSync.
function __zlibAsync(ctor) {
  return function(input, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    if (typeof callback !== 'function') throw new TypeError('The "callback" argument must be of type function');
    const bytes = __gzipBytes(input);
    const stream = new ctor(options);
    __zlibLimit(stream);
    const chunks = [];
    stream.on('data', (chunk) => chunks.push(chunk));
    stream.on('error', (error) => callback(error));
    stream.on('end', () => callback(null, Buffer.concat(chunks)));
    stream.end(bytes);
  };
}
function __zlibSync(ctor) {
  return function(input, options) {
    const bytes = __gzipBytes(input);
    const stream = new ctor(options);
    __zlibLimit(stream);
    const { output, error } = __zlibProcessNow(stream, bytes, stream._finishFlush);
    __zlibCloseHandle(stream);
    if (error) throw error;
    return Buffer.from(output);
  };
}
const __nodeZlib = {};
for (const name of Object.keys(__zlibModes)) {
  const ctor = __zlibClass(name);
  const call = name[0].toLowerCase() + name.slice(1);
  Object.assign(__nodeZlib, { [name]: ctor, ['create' + name]: (options) => new ctor(options), [call]: __zlibAsync(ctor) });
  __nodeZlib[call + 'Sync'] = __zlibSync(ctor);
}
