// The classes Hash and Hmac, adapted from Node's lib/internal/crypto/hash.js and
// lib/internal/streams/lazy_transform.js: streams that have no stream state until one is used.
const __cryptoHandle = Symbol('kHandle');
const __cryptoState = Symbol('kState');
const __cryptoFinalized = Symbol('kFinalized');
const __LazyTransform = function LazyTransform(options) { this._options = options; };
function __inheritsStream(type, parent, methods) {
  Object.setPrototypeOf(type.prototype, parent.prototype);
  Object.setPrototypeOf(type, parent);
  Object.assign(type.prototype, methods);
}
__inheritsStream(__LazyTransform, __Transform);
const __lazyStreamFields = ['_life', '_rs', '_ws'];
for (const field of __lazyStreamFields) {
  Object.defineProperty(__LazyTransform.prototype, field, {
    get() {
      const own = (value) => ({ value, writable: true, configurable: true });
      for (const name of __lazyStreamFields) Object.defineProperty(this, name, own(undefined));
      __Transform.call(this, this._options || {});
      this._ws.decodeStrings = false;
      return this[field];
    },
    configurable: true,
  });
}

// OpenSSL's error `text`, e.g. `error:030000B2:digital envelope routines::not XOF or invalid length`,
// and those before it
function __osslError(text, ...stack) {
  const [, , library, , reason] = text.split(':');
  // the libraries that Node names in the code
  const of = { 'rsa routines': 'RSA_', 'digital envelope routines': 'EVP_', 'bignum routines': 'BN_', 'Diffie-Hellman routines': 'DH_' }[library] ?? '';
  const code = `ERR_OSSL_${of}${reason.toUpperCase().replace(/[ -]/g, '_')}`;
  return Object.assign(new Error(text), stack.length ? { opensslErrorStack: stack } : {}, { library, reason, code });
}
const __cryptoBytesType = 'string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView';
// the bytes of a text or a buffer that is an argument (or, with a dot, an option)
function __cryptoBytes(name, value, encoding) {
  if (typeof value === 'string') return encoding === 'buffer' ? Buffer.from(value) : __hashStringBytes(value, encoding);
  if (value instanceof ArrayBuffer || value instanceof SharedArrayBuffer) return new Uint8Array(value);
  if (!ArrayBuffer.isView(value)) throw __usageTypeError(name, name.includes('.') ? 'property' : 'argument', __cryptoBytesType, value);
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}
const __cryptoInvalid = (name, value) => __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${name.includes('.') ? 'property' : 'argument'} '${name}' is invalid. Received ${__shownValue(value)}`);
const __cryptoText = (name, value) => { if (typeof value !== 'string') throw __usageTypeError(name, name.includes('.') ? 'property' : 'argument', 'string', value); };
function __cryptoSecretBytes(key, encoding) {
  const bytes = __cryptoKeyInput(key);
  if (typeof bytes === 'string' || bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes)) return new Uint8Array(__cryptoBytes('key', bytes, encoding));
  throw __usageTypeError('key', 'argument', 'string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, KeyObject, or CryptoKey', key);
}
function __cryptoFinalizedError() { return __codecError(Error, 'ERR_CRYPTO_HASH_FINALIZED', 'Digest already called'); }

// What the native digest takes at once: the parts so far. A digest that was made stays.
class __DigestParts {
  #parts;
  #compute;
  #digest;
  constructor(compute, parts = []) { this.#compute = compute; this.#parts = parts; }
  copy(name) { return __digestHandle(name, this.#compute, this.#parts.slice()); }
  update(data, encoding) {
    if (this.#digest) return false;
    this.#parts.push(__hashBytes(data, encoding));
    return true;
  }
  digest(encoding) {
    if (!this.#digest) {
      this.#digest = new Uint8Array(this.#compute(globalThis.Buffer.concat(this.#parts)));
      this.#parts = [];
    }
    return __hashOutput(this.#digest, encoding);
  }
}
const __digestHandles = { Hash: class Hash extends __DigestParts {}, Hmac: class Hmac extends __DigestParts {} };
const __digestHandle = (name, compute, parts) => new __digestHandles[name](compute, parts);

const __digestSizes = { md5: 16, sha1: 20, sha224: 28, sha256: 32, sha384: 48, sha512: 64, 'sha512-224': 28, 'sha512-256': 32, 'md5-sha1': 36 };
// `outputLength` is for the hashes of any length, which are not among these
function __hashLength(name, options, fail) {
  const length = options !== null && typeof options === 'object' ? options.outputLength : undefined;
  if (length === undefined || __integerWithin('options.outputLength', length, 0, 4294967295) === __digestSizes[name]) return;
  throw fail(length);
}
function __hashHandle(algorithm, options) {
  __cryptoText('algorithm', algorithm);
  const name = __cryptoHashFind(algorithm);
  __hashLength(name, options, () => __osslError('error:030000B2:digital envelope routines::not XOF or invalid length'));
  if (!name) throw new Error('Digest method not supported');
  return __digestHandle('Hash', (bytes) => __hashDigest(name, bytes));
}
const __Hash = function Hash(algorithm, options) {
  if (!new.target) return new __Hash(algorithm, options);
  this[__cryptoHandle] = algorithm instanceof __DigestParts ? algorithm.copy('Hash') : __hashHandle(algorithm, options);
  this[__cryptoState] = { [__cryptoFinalized]: false };
  __LazyTransform.call(this, options);
};
function __hashUpdate(data, encoding) {
  if (this[__cryptoState][__cryptoFinalized]) throw __cryptoFinalizedError();
  if (!this[__cryptoHandle].update(data, encoding)) throw __codecError(Error, 'ERR_CRYPTO_HASH_UPDATE_FAILED', 'Hash update failed');
  return this;
}
function __hashTransform(chunk, encoding, callback) {
  if (!this[__cryptoHandle].update(chunk, encoding)) return callback(__codecError(Error, 'ERR_CRYPTO_HASH_UPDATE_FAILED', 'Hash update failed'));
  callback();
}
__inheritsStream(__Hash, __LazyTransform, {
  copy: function copy(options) {
    if (this[__cryptoState][__cryptoFinalized]) throw __cryptoFinalizedError();
    return new __Hash(this[__cryptoHandle], options);
  },
  _transform: __hashTransform,
  _flush: function _flush(callback) { this.push(this[__cryptoHandle].digest()); callback(); },
  update: __hashUpdate,
  digest: function digest(outputEncoding) {
    if (this[__cryptoState][__cryptoFinalized]) throw __cryptoFinalizedError();
    const result = this[__cryptoHandle].digest(outputEncoding && `${outputEncoding}`);
    this[__cryptoState][__cryptoFinalized] = true;
    return result;
  },
});
const __Hmac = function Hmac(hmac, key, options) {
  if (!(this instanceof __Hmac)) return new __Hmac(hmac, key, options);
  __cryptoText('hmac', hmac);
  const secret = __cryptoSecretBytes(key, options?.encoding);
  const name = __cryptoHashAlgorithm(hmac);
  this[__cryptoHandle] = __digestHandle('Hmac', (bytes) => globalThis.__ttCryptoHashes('hmac-' + name, secret, bytes, 0, 0));
  this[__cryptoState] = { [__cryptoFinalized]: false };
  __LazyTransform.call(this, options);
};
__inheritsStream(__Hmac, __LazyTransform, {
  update: __hashUpdate,
  digest: function digest(outputEncoding) {
    if (this[__cryptoState][__cryptoFinalized]) return __hashOutput(new Uint8Array(), outputEncoding);
    const result = this[__cryptoHandle].digest(outputEncoding && `${outputEncoding}`);
    this[__cryptoState][__cryptoFinalized] = true;
    return result;
  },
  // unlike a Hash, which can still be asked after its stream ended
  _flush: function _flush(callback) {
    this.push(this[__cryptoHandle].digest());
    this[__cryptoState][__cryptoFinalized] = true;
    callback();
  },
  _transform: __hashTransform,
});
for (const { prototype } of [__Hash, __Hmac]) Object.defineProperty(prototype, 'constructor', { enumerable: false });

function __hashOneShotOptions(options) {
  if (options === undefined || typeof options === 'string') return { outputEncoding: options };
  if (options === null || typeof options !== 'object') throw __usageTypeError('options', 'argument', 'object', options);
  return options;
}
Object.assign(__crypto, {
  Hash: __Hash,
  Hmac: __Hmac,
  createHash: function createHash(algorithm, options) { return new __Hash(algorithm, options); },
  createHmac: function createHmac(hmac, key, options) { return new __Hmac(hmac, key, options); },
  // in one call, as of Node 21.7
  hash: function hash(algorithm, input, options) {
    __cryptoText('algorithm', algorithm);
    if (typeof input !== 'string' && !ArrayBuffer.isView(input)) throw __usageTypeError('input', 'argument', 'string or an instance of Buffer, TypedArray, or DataView', input);
    const given = __hashOneShotOptions(options), encoding = __cryptoOneShotEncoding(given.outputEncoding);
    const name = __cryptoHashFind(algorithm);
    if (!name) throw new Error(`Digest method ${__shownText(algorithm)} is not supported`);
    __hashLength(name, given, (length) => new Error(`Output length ${length} is invalid for ${__shownText(algorithm)}, which does not support XOF`));
    return __hashOutput(__hashDigest(name, __hashBytes(input)), encoding);
  },
});
