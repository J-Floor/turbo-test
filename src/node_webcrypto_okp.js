// WebCrypto Ed25519 and X25519 over the raw key operations of node_keys_okp.js, following
// Node 22's usage, format and error rules.
const __WEB_OKP = {
  ED25519: { name: 'Ed25519', curve: 'ed25519', use: 'sig', private: ['sign'], public: ['verify'] },
  X25519: { name: 'X25519', curve: 'x25519', use: 'enc', private: ['deriveKey', 'deriveBits'], public: [] },
};
function __webOkpFail(message, name = 'DataError') { throw new DOMException(message, name); }
function __webOkpCheckUsages(spec, allowed, usages) {
  if (usages.some((usage) => !allowed.includes(usage))) __webOkpFail(`Unsupported key usage for a ${spec.name} key`, 'SyntaxError');
}
function __webOkpKey(spec, type, der, extractable, usages) {
  return __subtleMakeKey(type, { name: spec.name }, extractable, new Set(usages), { okp: spec.name, der });
}
// a key made from given material: its usages fit its type, and a private key has some
function __webOkpImported(spec, type, der, extractable, usages) {
  const given = Array.from(usages);
  __webOkpCheckUsages(spec, spec[type], given);
  if (type === 'private' && given.length === 0) __webOkpFail('Usages cannot be empty when importing a private key.', 'SyntaxError');
  return __webOkpKey(spec, type, der, extractable, given);
}
function __webOkpGenerate(name, extractable, usages) {
  const spec = __WEB_OKP[name];
  const asked = Array.from(usages);
  __webOkpCheckUsages(spec, spec.private.concat(spec.public), asked);
  const mine = spec.private.filter((usage) => asked.includes(usage));
  if (mine.length === 0) __webOkpFail('Usages cannot be empty when creating a key.', 'SyntaxError');
  const privateDer = __okpWrap(spec.curve, 'private', globalThis.__ttRandomBytes(32));
  return {
    publicKey: __webOkpKey(spec, 'public', __okpDerive(spec.curve, privateDer), true, spec.public.filter((usage) => asked.includes(usage))),
    privateKey: __webOkpKey(spec, 'private', privateDer, extractable, mine),
  };
}
function __webOkpRawDer(spec, type, bytes) {
  if (bytes.length !== 32) __webOkpFail(`${spec.name} raw keys must be exactly 32-bytes`);
  return __okpWrap(spec.curve, type, bytes);
}
function __webOkpEncodedDer(spec, type, bytes) {
  const found = __okpRead(bytes, type);
  if (!found) __webOkpFail('Invalid keyData');
  if (found.algorithm !== spec.curve) __webOkpFail('Invalid key type');
  return __okpWrap(found.algorithm, type, found.raw);
}
const __WEB_OKP_FORMATS = {
  raw: ['public', __webOkpRawDer],
  spki: ['public', __webOkpEncodedDer],
  pkcs8: ['private', __webOkpEncodedDer],
};
function __webOkpJwkKind(spec, jwk) {
  if (!jwk?.kty) __webOkpFail('Invalid keyData');
  if (jwk.kty !== 'OKP') __webOkpFail('Invalid JWK "kty" Parameter');
  if (jwk.crv !== spec.name) __webOkpFail('JWK "crv" Parameter and algorithm name mismatch');
}
function __webOkpJwkOps(ops, usages) {
  if (ops === undefined) return;
  const fits = Array.isArray(ops) && new Set(ops).size === ops.length && usages.every((usage) => ops.includes(usage));
  if (!fits) __webOkpFail('Key operations and usage mismatch');
}
function __webOkpJwkLimits(spec, jwk, extractable, usages) {
  if (usages.length && jwk.use !== undefined && jwk.use !== spec.use) __webOkpFail('Invalid JWK "use" Parameter');
  __webOkpJwkOps(jwk.key_ops, usages);
  if (jwk.ext === false && extractable) __webOkpFail('JWK "ext" Parameter and extractable mismatch');
}
function __webOkpJwkAlg(spec, alg) {
  if (spec.curve !== 'ed25519' || alg === undefined) return;
  if (alg !== spec.name && alg !== 'EdDSA') __webOkpFail('JWK "alg" does not match the requested algorithm');
}
function __webOkpJwkBytes(spec, type, value) {
  if (typeof value !== 'string') __webOkpFail('Invalid keyData');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length !== 32) __webOkpFail('Invalid keyData');
  return __okpWrap(spec.curve, type, bytes);
}
function __webOkpFromJwk(spec, jwk, extractable, usages) {
  __webOkpJwkKind(spec, jwk);
  __webOkpJwkLimits(spec, jwk, extractable, Array.from(usages));
  __webOkpJwkAlg(spec, jwk.alg);
  const publicDer = __webOkpJwkBytes(spec, 'public', jwk.x);
  if (jwk.d === undefined) return __webOkpImported(spec, 'public', publicDer, extractable, usages);
  const privateDer = __webOkpJwkBytes(spec, 'private', jwk.d);
  if (!__okpDerive(spec.curve, privateDer).equals(publicDer)) __webOkpFail('Invalid keyData');
  return __webOkpImported(spec, 'private', privateDer, extractable, usages);
}
function __webOkpImport(format, keyData, name, extractable, usages) {
  const spec = __WEB_OKP[name];
  if (format === 'jwk') return __webOkpFromJwk(spec, keyData, extractable, usages);
  if (!Object.hasOwn(__WEB_OKP_FORMATS, format)) __webOkpFail(`Unsupported key format: ${__shownText(format)}`, 'NotSupportedError');
  const [type, decode] = __WEB_OKP_FORMATS[format];
  return __webOkpImported(spec, type, decode(spec, type, __subtleBytes(keyData)), extractable, usages);
}
function __webOkpJwkOf(material, key) {
  const curve = __WEB_OKP[material.okp.toUpperCase()].curve;
  const alg = curve === 'ed25519' ? { alg: material.okp } : {};
  return { key_ops: key.usages, ext: key.extractable, ...alg, ...__okpJwk({ algorithm: curve, type: key.type, der: material.der }) };
}
// spki and pkcs8 each write one type of key; what `raw` writes depends on the algorithm
function __webExportType(format, key) {
  const type = { spki: 'public', pkcs8: 'private' }[format];
  if (type && key.type !== type) __webOkpFail(`Key must be a ${type} key`, 'InvalidAccessError');
}
function __webOkpExport(format, material, key) {
  if (format === 'jwk') return __webOkpJwkOf(material, key);
  if (!Object.hasOwn(__WEB_OKP_FORMATS, format)) __webOkpFail(`Unsupported key format: ${__shownText(format)}`, 'NotSupportedError');
  __webExportType(format, key);
  if (format === 'raw' && key.type !== 'public') __webOkpFail(`Unable to export ${material.okp} ${key.type} key using ${format} format`, 'NotSupportedError');
  return __subtleCryptoBufferOf(format === 'raw' ? __okpRaw(material.der) : material.der);
}
function __webOkpSigningMaterial(key, usage) {
  const material = __subtleKeyMaterial.get(key);
  if (!material?.usages.has(usage)) __webOkpFail(`Unable to use this key to ${usage}`, 'InvalidAccessError');
  if (material.okp !== 'Ed25519') __webOkpFail('Key algorithm mismatch', 'InvalidAccessError');
  return material;
}
function __webOkpSign(_, key, data) {
  const material = __webOkpSigningMaterial(key, 'sign');
  return __subtleCryptoBufferOf(__okpSign('ed25519', __subtleBytes(data), material.der));
}
function __webOkpVerify(_, key, signature, data) {
  const material = __webOkpSigningMaterial(key, 'verify');
  return __okpVerify('ed25519', __subtleBytes(data), material.der, __subtleBytes(signature));
}
// both keys of an agreement are of its algorithm; `name` reads one from a key's material
function __webAgreementPublic(algorithm, name, expected) {
  if (algorithm.public === undefined) throw Object.assign(new TypeError("'public' is required in 'EcdhKeyDeriveParams'"), { code: 'ERR_MISSING_OPTION' });
  const material = __subtleKeyMaterial.get(algorithm.public);
  if (!material) throw new TypeError('algorithm.public must be a CryptoKey');
  if (name(material) !== expected) __webOkpFail('key algorithm mismatch', 'InvalidAccessError');
  if (algorithm.public.type !== 'public') __webOkpFail('algorithm.public must be a public key', 'InvalidAccessError');
  return material;
}
function __webAgreementBase(key, usage, name, expected) {
  const material = __subtleKeyMaterial.get(key);
  if (!material?.usages.has(usage)) __webOkpFail(`baseKey does not have ${usage} usage`, 'InvalidAccessError');
  if (name(material) !== expected) __webOkpFail('Key algorithm mismatch', 'InvalidAccessError');
  return material;
}
// a length as WebIDL reads an unsigned long with EnforceRange
function __webOkpLength(length) {
  const fail = (code, text) => { throw Object.assign(new TypeError(`Failed to execute 'deriveBits' on 'SubtleCrypto': 3rd argument is ${text}.`), { code }); };
  const whole = Math.trunc(Number(length));
  if (!Number.isFinite(whole)) fail('ERR_INVALID_ARG_TYPE', 'not a finite number');
  if (whole < 0 || whole > 4294967295) fail('ERR_OUT_OF_RANGE', 'outside the expected range of 0 to 4294967295');
  return whole;
}
// the first `length` bits of the shared secret, or all of it
function __webOkpTruncate(shared, length) {
  if (length === null || length === undefined) return __subtleCryptoBufferOf(shared);
  length = __webOkpLength(length);
  const bytes = Math.ceil(length / 8);
  if (bytes > shared.length) __webOkpFail('derived bit length is too small', 'OperationError');
  const out = new Uint8Array(shared.subarray(0, bytes));
  if (length % 8) out[bytes - 1] &= 0xff << (8 - length % 8);
  return out.buffer;
}
function __webOkpBits(algorithm, key, length, usage) {
  const mine = __webAgreementBase(key, usage, (material) => material.okp, 'X25519');
  const theirs = __webAgreementPublic(algorithm, (material) => material.okp, 'X25519');
  const shared = new Uint8Array(globalThis.__ttEc('x-agree', __okpRaw(mine.der), __okpRaw(theirs.der)));
  // a low-order point gives all zeroes, which OpenSSL refuses
  if (shared.every((byte) => byte === 0)) __webOkpFail('The operation failed for an operation-specific reason', 'OperationError');
  return __webOkpTruncate(shared, length);
}
__subtleOkpBackend = {
  generate: __webOkpGenerate, importKey: __webOkpImport, sign: __webOkpSign, verify: __webOkpVerify, bits: __webOkpBits,
  exportKey: __webOkpExport,
};
