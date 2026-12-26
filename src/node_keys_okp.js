// Ed25519 and X25519 KeyObjects (Node 22 baseline: crypto.generateKeyPair, sign, verify,
// diffieHellman, JWK). Keys are kept as the fixed 48-byte PKCS#8 and 44-byte SPKI layouts around a
// 32-byte value, whatever they came as; Ed25519 (ring) and X25519 (x25519-dalek) run natively.
const __OKP_PREFIX = {
  ed25519: { private: '302e020100300506032b657004220420', public: '302a300506032b6570032100' },
  x25519: { private: '302e020100300506032b656e04220420', public: '302a300506032b656e032100' },
};
const __OKP_CRV = { ed25519: 'Ed25519', x25519: 'X25519' };
const __JWK_CRVS = ['Ed25519', 'Ed448', 'X25519', 'X448'];
function __okpIs(algorithm) { return Object.hasOwn(__OKP_PREFIX, algorithm); }
function __okpWrap(algorithm, type, raw) {
  return Buffer.concat([Buffer.from(__OKP_PREFIX[algorithm][type], 'hex'), Buffer.from(raw)]);
}
function __okpRaw(der) { return Buffer.from(der).subarray(Buffer.from(der).length - 32); }
const __OKP_OIDS = { '2b6570': 'ed25519', '2b656e': 'x25519' };
// the items of a DER sequence, or none when they do not fill it
function __okpItems(item) {
  const items = item?.tag === 0x30 ? __derChildren(item.body) : [];
  return items.at(-1)?.end === item?.body.length ? items : [];
}
// the 32 bytes in a PKCS#8 key's octet string
function __okpSeed(key) {
  const seed = key?.tag === 4 ? __derRead(key.body, 0) : undefined;
  return seed?.tag === 4 && seed.body.length === 32 ? seed.body : undefined;
}
const __OKP_READERS = {
  public([algorithm, key, ...rest]) {
    const fits = key?.tag === 3 && key.body.length === 33 && key.body[0] === 0 && rest.length === 0;
    return fits ? [algorithm, key.body.subarray(1)] : [];
  },
  // PKCS#8 (RFC 5958): attributes may follow the key, and in version 2 its public key, which OpenSSL does not look at
  private([version, algorithm, key, ...rest]) {
    const shape = Buffer.from(version?.body ?? []).toString('hex') + ':' + rest.map((item) => item.tag.toString(16));
    const seed = __okpSeed(key);
    return seed && /^0[01]:(a0)?$|^01:(a0,)?[8a]1$/.test(shape) ? [algorithm, seed] : [];
  },
};
// the algorithm and the 32 bytes of a `type` ('private' or 'public') encoding, if it is one of these keys
function __okpRead(der, type) {
  const bytes = Buffer.from(der), outer = __derRead(bytes, 0);
  if (!(outer.end <= bytes.length)) return undefined;
  const [algorithm, raw] = __OKP_READERS[type](__okpItems(outer));
  const [oid, ...parameters] = __okpItems(algorithm);
  const name = parameters.length ? undefined : __OKP_OIDS[__derHex(oid)];
  return name && { algorithm: name, raw };
}
function __okpUnsupportedKeyType() {
  throw Object.assign(new Error('error:03000096:digital envelope routines::operation not supported for this keytype'), { code: 'ERR_OSSL_EVP_OPERATION_NOT_SUPPORTED_FOR_THIS_KEYTYPE' });
}
function __okpDerive(algorithm, der) {
  const seed = __okpRaw(der);
  const raw = globalThis.__ttEc(algorithm === 'ed25519' ? 'ed-public' : 'x-public', seed);
  return __okpWrap(algorithm, 'public', raw);
}
function __okpSign(algorithm, data, der, context) {
  return context ? globalThis.__ttEc('ed-sign-context', __okpWithContext(context, data), __okpRaw(der)) : globalThis.__ttEc('ed-sign', data, __okpRaw(der));
}
// The points of small order, as they and their other encodings are written, without the sign bit.
const __OKP_SMALL_ORDER = [
  '00'.repeat(32), '01' + '00'.repeat(31),
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05', 'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  ...['ec', 'ed', 'ee'].map((first) => first + 'ff'.repeat(30) + '7f'),
];
function __okpSmallOrder(point) {
  const bytes = Buffer.from(point);
  bytes[31] &= 127;
  return __OKP_SMALL_ORDER.includes(bytes.toString('hex'));
}
// Node 24 accepts no signature with such a point, in the key or in the signature
function __okpVerify(algorithm, data, der, signature, context) {
  const key = __okpRaw(der), given = Buffer.from(signature);
  if (given.length !== 64 || (__keysOfNode24() && [key, given.subarray(0, 32)].some(__okpSmallOrder))) return false;
  return context ? globalThis.__ttEc('ed-verify-context', __okpWithContext(context, data), key, given) : globalThis.__ttEc('ed-verify', data, key, given);
}
// what the native operations read: the length of the context, the context and the message
function __okpWithContext(context, data) { return Buffer.concat([Buffer.from([context.length]), context, data]); }
const __OKP_OPERATIONS = {
  derive: __okpDerive, sign: __okpSign, verify: __okpVerify,
};
function __okpBackend(algorithm) {
  return (operation, ...inputs) => __OKP_OPERATIONS[operation](algorithm, ...inputs);
}
function __okpImport(type, der, operation) {
  const found = __okpRead(der, operation === 'derive' ? 'private' : type);
  if (!found) return undefined;
  const own = __okpWrap(found.algorithm, operation === 'derive' ? 'private' : type, found.raw);
  return __keyObject(type, operation === 'derive' ? __okpDerive(found.algorithm, own) : own, found.algorithm);
}
function __okpGenerateKeyPair(type, options = {}) {
  const privateDer = __okpWrap(type, 'private', globalThis.__ttRandomBytes(32));
  return __keyGenerated([privateDer, __okpDerive(type, privateDer)], type, options);
}
// Node's order: a digest that it does not know, a key that does not sign, and any digest with Ed25519, which
// hashes by itself (Node 24 does not look at the digest when there is a context)
function __okpCheckSigning(algorithm, digest) {
  if (algorithm !== 'ed25519') __okpUnsupportedKeyType();
  if (digest === null || digest === undefined) return;
  throw Object.assign(new Error('error:1C80007A:Provider routines::invalid digest'), { code: 'ERR_OSSL_INVALID_DIGEST' });
}
function __okpJwk(record) {
  const crv = __OKP_CRV[record.algorithm];
  const encode = (der) => __okpRaw(der).toString('base64url');
  if (record.type === 'public') return { kty: 'OKP', crv, x: encode(record.der) };
  return { kty: 'OKP', crv, x: encode(__okpDerive(record.algorithm, record.der)), d: encode(record.der) };
}
function __keyExportJwk(record, options) {
  if (record.type === 'private' && options.passphrase !== undefined) throw __keyIncompatible('jwk', 'does not support encryption');
  if (record.algorithm === 'ec') return __ecJwk(record);
  if (record.algorithm === 'rsa') return JSON.parse(Buffer.from(globalThis.__ttRsa('export-jwk-' + record.type, record.der)).toString());
  return __okpJwk(record);
}
function __keyArgType(name, expected, value) {
  return Object.assign(new TypeError('The "' + name + '" ' + (name.includes('.') ? 'property' : 'argument') + ' must be ' + expected + '. Received ' + __bufferReceived(value)), { code: 'ERR_INVALID_ARG_TYPE' });
}
function __jwkString(value, name) {
  if (typeof value !== 'string') throw __keyArgType(name, 'of type string', value);
}
function __jwkOneOf(value, name, allowed) {
  if (allowed.includes(value)) return;
  const list = allowed.map((entry) => "'" + entry + "'").join(', ');
  throw Object.assign(new TypeError("The property '" + name + "' must be one of: " + list + '. Received ' + __shownValue(value)), { code: 'ERR_INVALID_ARG_VALUE' });
}
function __okpUnsupported(what) {
  return Object.assign(new Error('turbo-test: ' + what + ' is not supported'), { code: 'ERR_CRYPTO_UNSUPPORTED_OPERATION' });
}
function __okpValidateJwk(jwk, context) {
  __jwkString(jwk.crv, 'key.crv');
  __jwkOneOf(jwk.crv, 'key.crv', __JWK_CRVS);
  __jwkString(jwk.x, 'key.x');
  if (context !== 'public') __jwkString(jwk.d, 'key.d');
}
function __okpJwkAlgorithm({ crv }) {
  if (crv === 'Ed448' || crv === 'X448') throw __okpUnsupported('JWK curve ' + crv);
  return Object.keys(__OKP_CRV).find((name) => __OKP_CRV[name] === crv);
}
function __okpJwkBytes(value) {
  const bytes = Buffer.from(typeof value === 'string' ? value : '', 'base64');
  return bytes.length === 32 ? bytes : undefined;
}
// Node 24's: a private key is one with a `d`, and `x` has to be its public key
function __okpJwkOfNode24(jwk) {
  const algorithm = __okpJwkAlgorithm(jwk), x = __okpJwkBytes(jwk.x);
  if (!algorithm || !x) throw __jwkInvalid('Invalid JWK OKP key');
  if (jwk.d === undefined) return { algorithm, x };
  const d = __okpJwkBytes(jwk.d);
  if (!d || !__okpRaw(__okpDerive(algorithm, d)).equals(x)) throw __jwkInvalid('Invalid JWK OKP key');
  return { algorithm, x, d };
}
// Node 22's getKeyObjectHandleFromJwk: createPublicKey reads x, createPrivateKey reads d
function __okpJwkOfNode22(jwk, context) {
  __okpValidateJwk(jwk, context);
  const algorithm = __okpJwkAlgorithm(jwk), raw = __okpJwkBytes(context === 'public' ? jwk.x : jwk.d);
  if (!raw) throw __jwkInvalid('Invalid JWK data');
  return { algorithm, x: raw, d: raw };
}
function __okpDecodeJwk(jwk, context) {
  const newer = __keysOfNode24();
  if (newer && context === 'private' && jwk.d === undefined) throw __jwkInvalid('JWK does not contain private key material');
  const { algorithm, x, d } = newer ? __okpJwkOfNode24(jwk) : __okpJwkOfNode22(jwk, context);
  return { type: context, der: __okpWrap(algorithm, context, context === 'public' ? x : d) };
}
// createSign/createVerify with an OKP key (Node: Ed25519 has no streaming signature, others no signing)
function __okpRejectAccumulated(record) {
  if (record.algorithm === 'ed25519') throw Object.assign(new Error('Unsupported crypto operation'), { code: 'ERR_CRYPTO_UNSUPPORTED_OPERATION' });
  if (__okpIs(record.algorithm)) __okpUnsupportedKeyType();
}
// Node 22 takes KeyObjects only; Node 24 (and 23.11) also what the other functions take as a key
function __dhKey(value, name) {
  const own = __keyRecords.get(value);
  if (own) return own;
  if (!__keysOfNode24()) throw __keyInvalidOption(name, value);
  const input = __cryptoKeys.has(value) ? __keyFromCryptoKey(value) : value, names = { ...__KEY_CONSUMED, name: 'options.' + name };
  return name === 'privateKey' ? __privateRecord(input, names) : __publicRecord(input, names);
}
function __dhKeys({ privateKey, publicKey }) {
  if (!__keysOfNode24()) return [__dhKey(privateKey, 'privateKey'), __dhKey(publicKey, 'publicKey')];
  for (const [name, key] of Object.entries({ privateKey, publicKey })) if (key === undefined) throw __keyInvalidOption(name, key);
  const theirs = __dhKey(publicKey, 'publicKey');
  return [__dhKey(privateKey, 'privateKey'), theirs];
}
function __dhOptions(options) {
  if (options !== null && typeof options === 'object' && !Array.isArray(options)) return options;
  throw __keyArgType('options', 'of type object', options);
}
// Node 22 ignores a callback, so that whoever waits for it waits for ever: here that is an error
function __dhCallback(callback) {
  if (__keysOfNode24()) { __cryptoOptionalCallback(callback); return callback; }
  if (typeof callback === 'function') throw __codecError(Error, 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM', 'turbo-test: the callback of crypto.diffieHellman, which Node 22 does not have, needs --node-features 24');
  return undefined;
}
function __dhShared(mine, publicDer) {
  if (mine.algorithm === 'ec') return globalThis.__ttEc('ecdh', mine.der, publicDer);
  const shared = Buffer.from(globalThis.__ttEc('x-agree', __okpRaw(mine.der), __okpRaw(publicDer)));
  if (shared.some((byte) => byte !== 0)) return shared;
  throw Object.assign(new Error('error:1C8000A4:Provider routines::failed during derivation'), { code: 'ERR_OSSL_FAILED_DURING_DERIVATION' });
}
// two EC keys on different curves, which OpenSSL reports itself
function __dhCheckCurves(mine, theirs) {
  if (mine.algorithm !== 'ec' || __ecCurve(mine.der) === __ecCurve(theirs.der)) return;
  throw Object.assign(new Error('error:1C8000CB:Provider routines::mismatching domain parameters'), { code: 'ERR_OSSL_MISMATCHING_DOMAIN_PARAMETERS' });
}
function __dhCheckKeys(mine, theirs) {
  if (mine.type !== 'private') throw __codecError(TypeError, 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE', `Invalid key object type ${mine.type}, expected private.`);
  const compatible = mine.algorithm === theirs.algorithm && (mine.algorithm === 'ec' || mine.algorithm === 'x25519');
  if (!compatible) throw __codecError(Error, 'ERR_CRYPTO_INCOMPATIBLE_KEY', `Incompatible key types for Diffie-Hellman: ${mine.algorithm} and ${theirs.algorithm}`);
}
// a private key may stand in for the public one
function __diffieHellman(options, callback) {
  const keys = __dhOptions(options), done = __dhCallback(callback);
  const [mine, theirs] = __dhKeys(keys);
  __dhCheckKeys(mine, theirs);
  return __cryptoResult(done, () => {
    __dhCheckCurves(mine, theirs);
    const publicDer = theirs.type === 'private' ? __keyBackend(theirs.algorithm)('derive', theirs.der) : theirs.der;
    return Buffer.from(__dhShared(mine, publicDer));
  });
}
function __keyEquals(self, other) {
  const mine = __keyRecords.get(self); const theirs = __keyRecords.get(other);
  if (!theirs) throw __keyArgType('otherKeyObject', 'an instance of KeyObject', other);
  if (mine.type !== theirs.type || mine.algorithm !== theirs.algorithm) return false;
  // secret bytes compare without an early exit
  if (mine.type === 'secret') return mine.der.length === theirs.der.length && __crypto.timingSafeEqual(mine.der, theirs.der);
  return Buffer.from(mine.der).equals(Buffer.from(theirs.der));
}
