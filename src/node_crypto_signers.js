// Sign and Verify, adapted from Node's lib/internal/crypto/sig.js, over the native signatures of
// src/node_keys.js; and the names of crypto whose code is in src/node_crypto_more.js.
const __signPaddings = { 3: 'error:1C8000A8:Provider routines::invalid padding mode', 4: 'error:1C8000A5:Provider routines::illegal or unsupported padding mode' };
function __signInteger(input, name) {
  const value = input?.[name];
  if (value !== undefined && value !== value >> 0) throw __cryptoInvalid(`options.${name}`, value);
  return value;
}
// PSS's padding and salt, or undefined for PKCS#1 v1.5, and for a key that is not an RSA one
function __signPss(input, record) {
  const padding = __signInteger(input, 'padding'), saltLength = __signInteger(input, 'saltLength');
  if (record.algorithm !== 'rsa' || padding === undefined || padding === 1) return undefined;
  if (padding === 6) return { saltLength: saltLength ?? -2 };
  if (__signPaddings[padding]) throw __osslError(__signPaddings[padding]);
  return __keyUnsupported('RSA signature padding ' + padding);
}
// The digest by name. The native signatures do SHA-1 and SHA-2, RSA here the others too.
function __signDigest(algorithm, invalid = 'Invalid digest') {
  if (algorithm === undefined || algorithm === null) return 'sha256';
  __cryptoText('algorithm', algorithm);
  const name = __keyHashName(algorithm) ?? __cryptoHashFind(algorithm);
  if (name !== undefined) return name;
  if (/sha3|shake|blake|ripemd|rmd|sm3|md4|whirlpool/i.test(algorithm)) __keyUnsupported('Signing digest ' + __shownText(algorithm));
  throw __codecError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', invalid);
}
const __keyInputTypes = 'string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, KeyObject, CryptoKey, or URL';
// What a key argument is made of: a CryptoKey as its KeyObject. `types` names what it may be.
function __keyArgument(input, name = 'key', types = __keyInputTypes) {
  if (__cryptoKeys.has(input)) return __keyFromCryptoKey(input);
  if (typeof input === 'string' || (input !== null && typeof input === 'object')) return input;
  throw __usageTypeError(name, 'argument', types, input);
}
function __signKey(input, name) {
  if (!input) throw __codecError(Error, 'ERR_CRYPTO_SIGN_KEY_REQUIRED', 'No key provided to sign');
  return __privateRecord(__keyArgument(input, name));
}
function __signNatively({ record, digest, der }) {
  return !['sha1', 'sha224', 'sha256', 'sha384', 'sha512'].includes(digest) ? __keyUnsupported('Signing digest ' + digest + ' with an ' + record.algorithm + ' key') : digest + ':' + der;
}
// how a key signs: by the RSA code of the part, or by the native operation `name`
function __signPlan(input, record, algorithm) {
  const encoding = __keyDsaEncoding(input) === 'ieee-p1363' && record.algorithm === 'ec' ? '-p1363' : '';
  if (__okpIs(record.algorithm)) { __okpCheckSigning(record.algorithm, algorithm); return { operation: (name) => name }; }
  const pss = __signPss(input, record), digest = __signDigest(algorithm, `Invalid digest: ${__shownText(algorithm)}`);
  if (record.algorithm === 'rsa' && (pss || !__keyHashName(digest))) return { rsa: true, digest, pss };
  return { operation: (name) => __signNatively({ record, digest, der: name + encoding }) };
}
function __signBytes(input, record, algorithm, data, context) {
  const { rsa, digest, pss, operation } = __signPlan(input, record, context ? undefined : algorithm);
  if (rsa) return __part('crypto').rsaSign(record, digest, data, pss);
  return Buffer.from(__keyBackend(record.algorithm)(operation('sign'), data, record.der, context));
}
function __verifyBytes(input, record, algorithm, data, signature, context) {
  const { rsa, digest, pss, operation } = __signPlan(input, record, context ? undefined : algorithm);
  if (rsa) return __part('crypto').rsaVerify(record, digest, data, signature, pss);
  return __keyBackend(record.algorithm)(operation('verify'), data, record.der, signature, context);
}
// the result of `compute`, or with a callback its outcome from the event loop
function __cryptoResult(callback, compute) {
  if (callback === undefined) return compute();
  let outcome;
  try { outcome = [null, compute()]; } catch (error) { outcome = [error]; }
  __cryptoComplete(callback, outcome);
}
function __cryptoOptionalCallback(callback) {
  if (callback !== undefined && typeof callback !== 'function') throw __usageTypeError('callback', 'argument', 'function', callback);
}
// The `context` of a key argument, which Node has from version 24 on; one of no bytes is none.
function __signContext(input) {
  const context = __keysOfNode24() ? input?.context : undefined;
  if (context === undefined) return undefined;
  if (!ArrayBuffer.isView(context)) throw __keyArgType('options.context', 'an instance of Buffer, TypedArray, or DataView', context);
  if (context.byteLength > 255) throw __codecError(RangeError, 'ERR_OUT_OF_RANGE', 'context string must be at most 255 bytes');
  return context.byteLength ? new Uint8Array(__keyData(context)) : undefined;
}
// What sign and verify check in Node's order, before the key is read. An error of the signature itself
// comes later: with a callback, to the callback.
function __signStart(algorithm, callback, data) {
  if (algorithm != null) __cryptoText('algorithm', algorithm);
  __cryptoOptionalCallback(callback);
  return new Uint8Array(__cryptoBytes('data', data));
}
function __signOptions(key) {
  __keyDsaEncoding(key);
  for (const name of ['padding', 'saltLength']) __signInteger(key, name);
  return __signContext(key);
}
function __signCheckDigest(algorithm) {
  if (algorithm != null) __signDigest(algorithm, `Invalid digest: ${__shownText(algorithm)}`);
}
function __signCheckContext(record, context) {
  if (context && record.algorithm !== 'ed25519') throw __codecError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'Context parameter is unsupported');
}
const __signOneShot = function signOneShot(algorithm, data, key, callback) {
  const bytes = __signStart(algorithm, callback, data), context = __signOptions(key);
  const record = __signKey(key, 'key');
  __signCheckDigest(algorithm);
  return __cryptoResult(callback, () => {
    __signCheckContext(record, context);
    return __signBytes(key, record, algorithm, bytes, context);
  });
};
const __verifyOneShot = function verifyOneShot(algorithm, data, key, signature, callback) {
  const bytes = __signStart(algorithm, callback, data), context = __signOptions(key);
  const given = new Uint8Array(__cryptoBytes('signature', signature)), record = __publicRecord(__keyArgument(key));
  __signCheckDigest(algorithm);
  return __cryptoResult(callback, () => {
    __signCheckContext(record, context);
    return __verifyBytes(key, record, algorithm, bytes, given, context);
  });
};

// what a Sign or Verify has got so far
class __SignedParts {
  #algorithm;
  #parts = [];
  constructor(algorithm) { __signDigest(algorithm); this.#algorithm = algorithm; }
  #open() { if (!this.#parts) throw __codecError(Error, 'ERR_CRYPTO_INVALID_STATE', 'Not initialised'); }
  update(data, encoding) { this.#open(); this.#parts.push(__hashBytes(data, encoding)); }
  end() {
    this.#open();
    const data = Buffer.concat(this.#parts);
    this.#parts = null;
    return [this.#algorithm, data];
  }
}
const __signerHandles = { Sign: class Sign extends __SignedParts {}, Verify: class Verify extends __SignedParts {} };
function __signerOpen(signer, name, algorithm, options) {
  __cryptoText('algorithm', algorithm);
  signer[__cryptoHandle] = new __signerHandles[name](algorithm);
  __Writable.call(signer, options);
}
const __signerMethods = {
  _write: function _write(chunk, encoding, callback) { this.update(chunk, encoding); callback(); },
  update: function update(data, encoding) { this[__cryptoHandle].update(data, encoding); return this; },
};
const __Sign = function Sign(algorithm, options) {
  if (!(this instanceof __Sign)) return new __Sign(algorithm, options);
  __signerOpen(this, 'Sign', algorithm, options);
};
__inheritsStream(__Sign, __Writable, {
  ...__signerMethods,
  sign: function sign(privateKey, encoding) {
    const record = __signKey(privateKey, 'privateKey');
    __okpRejectAccumulated(record);
    const [algorithm, data] = this[__cryptoHandle].end();
    return __hashOutput(__signBytes(privateKey, record, algorithm, data), encoding);
  },
});
const __Verify = function Verify(algorithm, options) {
  if (!(this instanceof __Verify)) return new __Verify(algorithm, options);
  __signerOpen(this, 'Verify', algorithm, options);
};
__inheritsStream(__Verify, __Writable, {
  ...__signerMethods,
  verify: function verify(key, signature, sigEncoding) {
    const record = __publicRecord(__keyArgument(key));
    __okpRejectAccumulated(record);
    const given = new Uint8Array(__cryptoBytes('signature', signature, sigEncoding)), [algorithm, data] = this[__cryptoHandle].end();
    return __verifyBytes(key, record, algorithm, data, given);
  },
});
for (const { prototype } of [__Cipheriv, __Decipheriv, __Sign, __Verify]) Object.defineProperty(prototype, 'constructor', { enumerable: false });
Object.assign(__crypto, {
  Sign: __Sign,
  Verify: __Verify,
  createSign: function createSign(algorithm, options) { return new __Sign(algorithm, options); },
  createVerify: function createVerify(algorithm, options) { return new __Verify(algorithm, options); },
  sign: __signOneShot,
  verify: __verifyOneShot,
});

// ---- the names whose code loads when they are used ----
__lazyNames(__crypto, 'crypto', 'Certificate DiffieHellman DiffieHellmanGroup');
__lazyCalls(__crypto, 'crypto', {
  publicEncrypt: 2, publicDecrypt: 2, privateEncrypt: 2, privateDecrypt: 2, generateKey: 3, generateKeySync: 2, generatePrime: 3, generatePrimeSync: 1, checkPrime: 1, checkPrimeSync: 1,
  createDiffieHellman: 4, createDiffieHellmanGroup: 1, encapsulate: 2, decapsulate: 3, getCipherInfo: 2, parsePKCS12: 1, randomUUIDv7: 1,
});
__crypto.getDiffieHellman = __crypto.createDiffieHellmanGroup;
// There is no FIPS mode and no secure heap here: what Node says that was started without them.
Object.assign(__crypto, {
  getFips: function getFips() { return 0; },
  setFips: function setFips(val) { if (val) __keyUnsupported('The FIPS mode'); },
  secureHeapUsed: function secureHeapUsed() { return { total: 0, used: 0, utilization: NaN, min: 2 }; },
  setEngine: function setEngine(id, flags) {
    __cryptoText('id', id);
    if (flags) __integerWithin('flags', flags, 0, 4294967295);
    throw __codecError(Error, 'ERR_CRYPTO_ENGINE_UNKNOWN', `Engine "${__shownText(id)}" was not found`);
  },
});
Object.defineProperty(__crypto, 'fips', { get: () => 0, set: (value) => __crypto.setFips(value) });
for (const name of ['prng', 'pseudoRandomBytes', 'rng']) Object.defineProperty(__crypto, name, __hiddenValue(__crypto.randomBytes));
