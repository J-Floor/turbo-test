// The Buffer constructor and what it allocates and fills, as Node's lib/buffer.js: the size
// checks, Buffer#fill's overloads and Buffer.copyBytesFrom.
function __bufferSize(size) {
  __bufferNumberArg(size, 'size');
  if (size >= 0 && size <= __bufferMaxLength) return size;
  throw __bufferError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "size" is out of range. It must be >= 0 && <= ${__bufferMaxLength}. Received ${__bufferRangeReceived(size)}`);
}

// fill(value), (value, encoding), (value, offset[, encoding]), (value, offset, end[, encoding]):
// only a string value has an encoding.
function __bufferFillTextArgs(offset, end, encoding) {
  if (offset === undefined || typeof offset === 'string') return [undefined, undefined, offset];
  return typeof end === 'string' ? [offset, undefined, end] : [offset, end, encoding];
}
function __bufferFillEncoder(encoding) {
  if (encoding && typeof encoding !== 'string') throw __bufferError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "encoding" argument must be of type string. Received ${__bufferReceived(encoding)}`);
  return __bufferWriteEncoder(encoding);
}
// The bytes that repeat: a string without characters is a zero, any other value without bytes
// (an empty view, text that its encoding cannot decode) is refused.
function __bufferFillText(value, encode) {
  return value === '' ? [0] : encode(value, Infinity);
}
function __bufferFillPattern(value, encode) {
  if (encode) return __bufferFillText(value, encode);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return [+value & 255];
}
function __bufferFillRange(buffer, offset, end) {
  if (offset === undefined) return [0, buffer.length];
  __bufferOffset(offset, 'offset', __bufferMaxLength);
  const last = end === undefined ? buffer.length : __bufferOffset(end, 'end', buffer.length);
  return offset >= last ? null : [offset, last];
}
function __bufferRepeat(bytes, pattern) {
  if (pattern.length === 1) return void bytes.fill(pattern[0]);
  bytes.set(pattern.slice(0, bytes.length));
  for (let filled = pattern.length; filled < bytes.length; filled *= 2) bytes.copyWithin(filled, 0, filled);
}
function __bufferFill(buffer, value, offset, end, encoding) {
  const text = typeof value === 'string';
  if (text) [offset, end, encoding] = __bufferFillTextArgs(offset, end, encoding);
  const encode = text ? __bufferFillEncoder(encoding) : null;
  const range = __bufferFillRange(buffer, offset, end);
  if (!range) return buffer;
  const pattern = __bufferFillPattern(value, encode);
  if (pattern.length === 0) throw __bufferError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'value' is invalid. Received ${__util.inspect(value)}`);
  // a plain view: subarray of a Buffer makes another Buffer
  __bufferRepeat(new Uint8Array(buffer.buffer, buffer.byteOffset + range[0], range[1] - range[0]), pattern);
  return buffer;
}
function __bufferAlloc(FastBuffer, size, fill, encoding) {
  const buffer = new FastBuffer(__bufferSize(size));
  return fill === undefined || fill === 0 || buffer.length === 0 ? buffer : __bufferFill(buffer, fill, 0, buffer.length, encoding);
}

function __bufferCopyBytesFrom(FastBuffer, view, offset, length) {
  if (!ArrayBuffer.isView(view) || view instanceof DataView) throw __bufferError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "view" argument must be an instance of TypedArray. Received ${__bufferReceived(view)}`);
  if (view.length === 0) return new FastBuffer(0);
  const start = __bufferOptionalOffset(offset, 'offset', 0, __bufferMaxLength);
  if (start >= view.length) return new FastBuffer(0);
  const items = view.subarray(start, start + __bufferOptionalOffset(length, 'length', view.length, __bufferMaxLength));
  return new FastBuffer(new Uint8Array(items.buffer, items.byteOffset, items.byteLength));
}

function __bufferUint8Arg(value, name) {
  if (ArrayBuffer.isView(value) && __bufferByteTag.call(value) === 'Uint8Array') return value;
  throw __bufferError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" argument must be an instance of Buffer or Uint8Array. Received ${__bufferReceived(value)}`);
}
function __bufferCompareWhole(left, right) {
  return left === right ? 0 : __bufferCompareBytes(left, 0, left.length, right, 0, right.length);
}

// `Buffer` is a plain function over a hidden subclass of Uint8Array, as in Node: old packages call
// it without `new`, and `new Buffer('text')` is Buffer.from. Its species is the subclass, so that
// subarray, map and filter do not come through here.
function __bufferClass(FastBuffer) {
  function Buffer(arg, encodingOrOffset, length) {
    if (typeof arg !== 'number') return Buffer.from(arg, encodingOrOffset, length);
    if (typeof encodingOrOffset === 'string') throw __bufferError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "string" argument must be of type string. Received ${__bufferReceived(arg)}`);
    return Buffer.alloc(arg);
  }
  Object.setPrototypeOf(Buffer, Uint8Array);
  Object.defineProperty(Buffer, Symbol.species, { configurable: true, get: () => FastBuffer });
  // Node's public static methods are enumerable; safer-buffer copies them with for-in.
  Object.assign(Buffer, {
    poolSize: 65536,
    from(value, encodingOrOffset, length) { return __bufferFrom(FastBuffer, value, encodingOrOffset, length); },
    copyBytesFrom(view, offset, length) { return __bufferCopyBytesFrom(FastBuffer, view, offset, length); },
    of(...items) { return new FastBuffer(items); },
    alloc(size, fill, encoding) { return __bufferAlloc(FastBuffer, size, fill, encoding); },
    allocUnsafe(size) { return new FastBuffer(__bufferSize(size)); },
    allocUnsafeSlow(size) { return new FastBuffer(__bufferSize(size)); },
    isBuffer(value) { return value instanceof Buffer; },
    compare(buf1, buf2) { return __bufferCompareWhole(__bufferUint8Arg(buf1, 'buf1'), __bufferUint8Arg(buf2, 'buf2')); },
    isEncoding(encoding) { return __bufferIsEncoding(encoding); },
    concat(list, length) { return __bufferConcat(FastBuffer, list, length); },
    byteLength(string, encoding) { return __bufferByteLength(string, encoding); },
  });
  Buffer.prototype = FastBuffer.prototype;
  return Buffer;
}
// The instance methods, enumerable as Node assigns them.
function __bufferInstallMethods(Buffer, proto) {
  for (const name of Object.getOwnPropertyNames(proto)) Object.defineProperty(proto, name, { enumerable: true });
  Object.defineProperty(proto, 'constructor', { value: Buffer, enumerable: false });
  proto.toLocaleString = proto.toString;
  Object.defineProperty(proto, 'parent', { enumerable: true, get() { return this instanceof Buffer ? this.buffer : undefined; } });
  Object.defineProperty(proto, 'offset', { enumerable: true, get() { return this instanceof Buffer ? this.byteOffset : undefined; } });
}
