// CompressionStream / DecompressionStream (Compression spec; Node 18, stable 21) on the streaming
// zlib classes of node_zlib.js: formats 'gzip', 'deflate' and 'deflate-raw'. Backend-only, as zlib
// is: node_web_streams.js defines the shared globals, which delegate to these classes.
const __csFormats = {
  compress: { gzip: 'Gzip', deflate: 'Deflate', 'deflate-raw': 'DeflateRaw' },
  decompress: { gzip: 'Gunzip', deflate: 'Inflate', 'deflate-raw': 'InflateRaw' },
};
const __csTypeError = (className, detail, code) => Object.assign(new TypeError(`Failed to construct '${className}': 1st argument ${detail}`), { code });
// Node's webidl enum conversion of the format argument.
function __csFormat(className, direction, format) {
  if (typeof format === 'symbol') throw __csTypeError(className, 'is a Symbol and cannot be converted to a string.', 'ERR_INVALID_ARG_TYPE');
  const name = `${format}`;
  if (!Object.hasOwn(__csFormats[direction], name)) {
    throw __csTypeError(className, `'${name}' is not a valid enum value of type CompressionFormat.`, 'ERR_INVALID_ARG_VALUE');
  }
  return __csFormats[direction][name];
}
const __csIsShared = (value) => typeof SharedArrayBuffer === 'function' && value instanceof SharedArrayBuffer;
function __csCheckChunk(chunk) {
  if (ArrayBuffer.isView(chunk) || chunk instanceof ArrayBuffer || __csIsShared(chunk)) return;
  throw Object.assign(new TypeError('The "chunk" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.'), { code: 'ERR_INVALID_ARG_TYPE' });
}
function __csClass(name, direction) {
  // Node's decompression streams reject bytes after the end of the stream.
  const options = direction === 'decompress' ? { rejectGarbageAfterEnd: true } : undefined;
  const stream = { [name]: class {
    #transform;
    constructor(format) {
      const codec = new __nodeZlib[__csFormat(name, direction, format)](options);
      this.#transform = __duplexToWebWith(codec, undefined, { validate: __csCheckChunk });
    }
    get readable() { return this.#transform.readable; }
    get writable() { return this.#transform.writable; }
  } }[name];
  Object.defineProperty(stream.prototype, Symbol.toStringTag, { value: name, configurable: true });
  for (const key of ['readable', 'writable']) {
    Object.defineProperty(stream.prototype, key, { ...Object.getOwnPropertyDescriptor(stream.prototype, key), enumerable: true });
  }
  return stream;
}
Object.defineProperty(globalThis, '__ttCompressionStreams', {
  value: { CompressionStream: __csClass('CompressionStream', 'compress'), DecompressionStream: __csClass('DecompressionStream', 'decompress') },
  configurable: true,
});
