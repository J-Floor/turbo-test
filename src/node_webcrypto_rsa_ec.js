// WebCrypto ECDSA and ECDH (P-256, P-384, P-521) and RSA (RSASSA-PKCS1-v1_5, RSA-PSS, RSA-OAEP), following
// Node 22's usage, format and error rules. Keys are held as PKCS#8 / SPKI. The usage and JWK
// checks are those of node_webcrypto_okp.js, the curves those of node_keys_ec.js.
const __webSignUsages = { use: 'sig', private: ['sign'], public: ['verify'] };
const __webJwkAlgs = (prefix) => ({ 'SHA-1': prefix + '1', 'SHA-256': prefix + '256', 'SHA-384': prefix + '384', 'SHA-512': prefix + '512' });
const __WEB_RSA_EC = {
  ECDSA: { name: 'ECDSA', family: 'ec', jwk: { 'P-256': 'ES256', 'P-384': 'ES384', 'P-521': 'ES512' }, ...__webSignUsages },
  ECDH: { name: 'ECDH', family: 'ec', use: 'enc', private: ['deriveKey', 'deriveBits'], public: [] },
  'RSASSA-PKCS1-V1_5': { name: 'RSASSA-PKCS1-v1_5', family: 'rsa', jwk: __webJwkAlgs('RS'), ...__webSignUsages },
  'RSA-PSS': { name: 'RSA-PSS', family: 'rsa', jwk: __webJwkAlgs('PS'), ...__webSignUsages },
  'RSA-OAEP': {
    name: 'RSA-OAEP', family: 'rsa', use: 'enc', private: ['decrypt', 'unwrapKey'], public: ['encrypt', 'wrapKey'],
    jwk: { 'SHA-1': 'RSA-OAEP', 'SHA-256': 'RSA-OAEP-256', 'SHA-384': 'RSA-OAEP-384', 'SHA-512': 'RSA-OAEP-512' },
  },
};
const __webHashes = { 'SHA-1': 'sha1', 'SHA-256': 'sha256', 'SHA-384': 'sha384', 'SHA-512': 'sha512' };
function __webRequired(value, name) {
  if (value === undefined) throw Object.assign(new TypeError(`Failed to normalize algorithm: '${name}' is required`), { code: 'ERR_MISSING_OPTION' });
}
function __webHash(hash) {
  __webRequired(hash, 'hash');
  const name = String(typeof hash === 'string' ? hash : hash?.name).toUpperCase();
  if (!Object.hasOwn(__webHashes, name)) __webOkpFail('Unrecognized hash: ' + __shownText(name), 'NotSupportedError');
  return name;
}
function __webCurve(name) {
  __webRequired(name, 'namedCurve');
  if (!Object.hasOwn(__EC_CURVES, name)) __webOkpFail(`Unsupported named curve: ${__shownText(name)}`, 'NotSupportedError');
  return __EC_CURVES[name];
}
// runs a native step, whose failure WebCrypto reports under `name`
function __webNative(name, message, step) {
  try { return step(); } catch (error) {
    // a limit of ours keeps its own words
    if (String(error.message).includes('over 4096 bits')) throw new DOMException(error.message, 'NotSupportedError');
    throw new DOMException(message || error.message, name);
  }
}
// what the key's family adds to it: the curve of an EC key, the hash of an RSA key
function __webKeyKind(spec, algorithm) {
  if (spec.family === 'rsa') return { hash: __webHash(algorithm?.hash) };
  __webCurve(algorithm?.namedCurve);
  return { curve: algorithm.namedCurve };
}
function __webRsaAlgorithm(spec, type, der, hash) {
  const [modulusLength, exponent] = globalThis.__ttRsa('details-' + type, der);
  let digits = BigInt(exponent).toString(16);
  if (digits.length % 2) digits = '0' + digits;
  return { name: spec.name, modulusLength, publicExponent: new Uint8Array(Buffer.from(digits, 'hex')), hash: { name: hash } };
}
function __webRsaEcKey(spec, kind, type, der, extractable, usages) {
  const algorithm = spec.family === 'rsa' ? __webRsaAlgorithm(spec, type, der, kind.hash) : { name: spec.name, namedCurve: kind.curve };
  return __subtleMakeKey(type, algorithm, extractable, new Set(usages), { family: spec.family, name: spec.name, der, ...kind });
}
function __webRsaGenerate(algorithm) {
  __webRequired(algorithm.modulusLength, 'modulusLength');
  __webRequired(algorithm.publicExponent, 'publicExponent');
  const exponent = BigInt('0x0' + Buffer.from(algorithm.publicExponent).toString('hex'));
  // the native call would keep only the low 32 bits
  if (exponent > 0xffffffffn) __webOkpFail('The publicExponent must be equivalent to an unsigned 32-bit value', 'OperationError');
  if (algorithm.modulusLength > 4096) __webOkpFail('turbo-test: RSA keys over 4096 bits are not supported', 'NotSupportedError');
  return __webNative('OperationError', undefined, () => globalThis.__ttRsa('generate', undefined, undefined, undefined, algorithm.modulusLength, Number(exponent)));
}
function __webEcGenerate(name) {
  const curve = __webCurve(name);
  const privateDer = globalThis.__ttWebCrypto('ec-generate', '', Buffer.from(name));
  return [privateDer, __ecDer(curve, __ecPoint(curve, privateDer))];
}
function __webRsaEcGenerate(name, extractable, usages, algorithm) {
  const spec = __WEB_RSA_EC[name];
  const kind = __webKeyKind(spec, algorithm);
  const asked = Array.from(usages);
  __webOkpCheckUsages(spec, spec.private.concat(spec.public), asked);
  const mine = spec.private.filter((usage) => asked.includes(usage));
  if (mine.length === 0) __webOkpFail('Usages cannot be empty when creating a key.', 'SyntaxError');
  const [privateDer, publicDer] = spec.family === 'rsa' ? __webRsaGenerate(algorithm) : __webEcGenerate(kind.curve);
  return {
    publicKey: __webRsaEcKey(spec, kind, 'public', publicDer, true, spec.public.filter((usage) => asked.includes(usage))),
    privateKey: __webRsaEcKey(spec, kind, 'private', privateDer, extractable, mine),
  };
}
// the canonical DER of an encoded key, which must be of the algorithm's family and curve
function __webEncodedDer(spec, kind, type, bytes) {
  if (spec.family === 'rsa') return __webNative('DataError', 'Invalid keyData', () => globalThis.__ttRsa(type, bytes));
  const curve = __webCurve(kind.curve);
  // parsing checks that a point is on the curve
  const der = __webNative('DataError', 'Invalid keyData', () => globalThis.__ttWebCrypto('ec-' + type, '', bytes));
  const prefix = Buffer.from(type === 'private' ? curve.pkcs8 : curve.spki, 'hex');
  if (!prefix.equals(Buffer.from(der).subarray(0, prefix.length))) __webOkpFail('Invalid keyData');
  return der;
}
// a point as OpenSSL takes it: compressed, uncompressed, or hybrid with y's parity in the tag
function __webRawPoint(curve, bytes) {
  const point = Buffer.from(bytes);
  if ([6, 7].includes(point[0]) && (point[0] & 1) === (point[point.length - 1] & 1)) point[0] = 4;
  const lengths = { 2: curve.size + 1, 3: curve.size + 1, 4: 2 * curve.size + 1 };
  if (lengths[point[0]] !== point.length) __webOkpFail('Invalid keyData');
  return point;
}
function __webRawDer(spec, kind, bytes) {
  if (spec.family !== 'ec') __webOkpFail(`Unable to import ${spec.name} public key using raw format`, 'NotSupportedError');
  const point = __webRawPoint(__webCurve(kind.curve), bytes);
  return __webNative('DataError', 'Invalid keyData', () => globalThis.__ttWebCrypto('ec-point', '', Buffer.from(kind.curve), point));
}
function __webEcJwkBytes(curve, value) {
  const bytes = Buffer.from(typeof value === 'string' ? value : '', 'base64url');
  if (bytes.length !== curve.size) __webOkpFail('Invalid keyData');
  return bytes;
}
function __webEcJwkDer(spec, kind, jwk, type) {
  if (spec.jwk && jwk.alg !== undefined && jwk.alg !== spec.jwk[kind.curve]) __webOkpFail('JWK "alg" does not match the requested algorithm');
  if (jwk.crv !== kind.curve) __webOkpFail('JWK "crv" does not match the requested algorithm');
  const curve = __webCurve(kind.curve);
  const point = Buffer.concat([Buffer.from([4]), __webEcJwkBytes(curve, jwk.x), __webEcJwkBytes(curve, jwk.y)]);
  const d = type === 'private' ? __webEcJwkBytes(curve, jwk.d) : undefined;
  const der = __webEncodedDer(spec, kind, type, __ecDer(curve, point, d));
  // the canonical key carries the point of `d`, which x and y must name
  if (!__ecPoint(curve, der).equals(point)) __webOkpFail('Invalid keyData');
  return der;
}
function __webRsaJwkDer(spec, kind, jwk, type) {
  if (jwk.alg !== undefined && jwk.alg !== spec.jwk[kind.hash]) __webOkpFail('JWK "alg" does not match the requested algorithm');
  return __webNative('DataError', 'Invalid keyData', () => globalThis.__ttRsa('import-jwk-' + type, Buffer.from(JSON.stringify(jwk))));
}
function __webRsaEcJwk(spec, kind, jwk, extractable, usages) {
  if (jwk?.kty !== spec.family.toUpperCase()) __webOkpFail('Invalid JWK "kty" Parameter');
  __webOkpJwkLimits(spec, jwk, extractable, usages);
  const type = jwk.d === undefined ? 'public' : 'private';
  return [type, (spec.family === 'rsa' ? __webRsaJwkDer : __webEcJwkDer)(spec, kind, jwk, type)];
}
const __WEB_RSA_EC_FORMATS = {
  raw: (spec, kind, data) => ['public', __webRawDer(spec, kind, __subtleBytes(data))],
  spki: (spec, kind, data) => ['public', __webEncodedDer(spec, kind, 'public', __subtleBytes(data))],
  pkcs8: (spec, kind, data) => ['private', __webEncodedDer(spec, kind, 'private', __subtleBytes(data))],
  jwk: __webRsaEcJwk,
};
function __webRsaEcImport(format, keyData, name, extractable, usages, algorithm) {
  const spec = __WEB_RSA_EC[name];
  const kind = __webKeyKind(spec, algorithm);
  if (!Object.hasOwn(__WEB_RSA_EC_FORMATS, format)) __webOkpFail(`Unsupported key format: ${__shownText(format)}`, 'NotSupportedError');
  const given = Array.from(usages);
  const [type, der] = __WEB_RSA_EC_FORMATS[format](spec, kind, keyData, extractable, given);
  __webOkpCheckUsages(spec, spec[type], given);
  if (type === 'private' && given.length === 0) __webOkpFail('Usages cannot be empty when importing a private key.', 'SyntaxError');
  return __webRsaEcKey(spec, kind, type, der, extractable, given);
}
function __webEcJwkOf(material, key) {
  const curve = __webCurve(material.curve);
  const point = __ecPoint(curve, material.der);
  const half = (from) => point.subarray(from, from + curve.size).toString('base64url');
  const jwk = { kty: 'EC', crv: material.curve, x: half(1), y: half(1 + curve.size) };
  if (key.type === 'private') jwk.d = __ecScalar(curve, material.der).toString('base64url');
  return jwk;
}
function __webRsaJwkOf(material, key) {
  const json = globalThis.__ttRsa('export-jwk-' + key.type, material.der);
  const spec = __WEB_RSA_EC[material.name.toUpperCase()];
  return { alg: spec.jwk[material.hash], ...JSON.parse(Buffer.from(json).toString()) };
}
function __webRsaEcExportJwk(material, key) {
  const fields = material.family === 'ec' ? __webEcJwkOf(material, key) : __webRsaJwkOf(material, key);
  return { key_ops: key.usages, ext: key.extractable, ...fields };
}
function __webRsaEcExport(format, material, key) {
  if (format === 'jwk') return __webRsaEcExportJwk(material, key);
  __webExportType(format, key);
  const offered = format !== 'raw' || (material.family === 'ec' && key.type === 'public');
  if (!offered || !Object.hasOwn(__WEB_RSA_EC_FORMATS, format)) __webOkpFail(`Unable to export ${material.name} ${key.type} key using ${format} format`, 'NotSupportedError');
  return __subtleCryptoBufferOf(format === 'raw' ? __ecPoint(__webCurve(material.curve), material.der) : material.der);
}
// the material of a key that may do `usage` under the algorithm the call names
function __webRsaEcMaterial(algorithm, key, usage) {
  const material = __subtleKeyMaterial.get(key);
  const fits = material?.usages.has(usage) && material.name?.toUpperCase() === __subtleAlgoName(algorithm);
  if (!fits) __webOkpFail(`Unable to use this key to ${usage}`, 'InvalidAccessError');
  return material;
}
// WebIDL's unsigned long
function __webSaltLength(algorithm) {
  const length = Math.trunc(+algorithm.saltLength);
  if (!(length >= 0 && length <= 0xffffffff)) throw new TypeError('saltLength is outside the unsigned 32-bit range');
  return length;
}
const __webHashSizes = { 'SHA-1': 20, 'SHA-256': 32, 'SHA-384': 48, 'SHA-512': 64 };
// whether the key leaves room for the salt beside the digest (RFC 8017 9.1.1)
function __webSaltFits(salt, material, modulusLength) {
  return salt <= Math.ceil((modulusLength - 1) / 8) - __webHashSizes[material.hash] - 2;
}
// one signer and verifier per algorithm; `signature` is absent when signing
const __WEB_SIGNERS = {
  ECDSA: (material, algorithm, data, signature) => {
    const operation = signature ? 'ec-verify' : 'ec-sign';
    return globalThis.__ttWebCrypto(operation, __webHashes[__webHash(algorithm.hash)], material.der, data, signature);
  },
  'RSA-PSS': (material, algorithm, data, signature, key) => {
    const operation = signature ? 'pss-verify' : 'pss-sign';
    const salt = __webSaltLength(algorithm);
    if (!__webSaltFits(salt, material, key.algorithm.modulusLength)) {
      // no signature has such a salt, so none verifies
      if (signature) return false;
      __webOkpFail('The operation failed for an operation-specific reason', 'OperationError');
    }
    return globalThis.__ttWebCrypto(operation, __webHashes[material.hash], material.der, data, signature, salt);
  },
  'RSASSA-PKCS1-v1_5': (material, _, data, signature) => {
    const operation = signature ? 'pkcs1-verify' : 'pkcs1-sign';
    return globalThis.__ttWebCrypto(operation, __webHashes[material.hash], material.der, data, signature);
  },
};
function __webRsaEcSign(algorithm, key, data) {
  const material = __webRsaEcMaterial(algorithm, key, 'sign');
  return __subtleCryptoBufferOf(__WEB_SIGNERS[material.name](material, algorithm, __subtleBytes(data), undefined, key));
}
function __webRsaEcVerify(algorithm, key, signature, data) {
  const material = __webRsaEcMaterial(algorithm, key, 'verify');
  return __WEB_SIGNERS[material.name](material, algorithm, __subtleBytes(data), __subtleBytes(signature), key);
}
// the `rsa` crate takes a label only as text
function __webOaepLabel(value) {
  if (value === undefined) return new Uint8Array();
  const label = __subtleBytes(value);
  if (!Buffer.from(Buffer.from(label).toString('utf8')).equals(Buffer.from(label))) __webOkpFail('turbo-test: RSA-OAEP labels that are not UTF-8 are not supported', 'NotSupportedError');
  return label;
}
function __webOaep(operation, usage, algorithm, key, data) {
  const material = __webRsaEcMaterial(algorithm, key, usage);
  const label = __webOaepLabel(algorithm.label);
  const input = __subtleBytes(data);
  const message = 'The operation failed for an operation-specific reason';
  return __subtleCryptoBufferOf(__webNative('OperationError', message, () => globalThis.__ttWebCrypto(operation, __webHashes[material.hash], material.der, input, label)));
}
function __webEcdhBits(algorithm, key, length, usage) {
  const mine = __webAgreementBase(key, usage, (material) => material.name, 'ECDH');
  const theirs = __webAgreementPublic(algorithm, (material) => material.name, 'ECDH');
  if (mine.curve !== theirs.curve) __webOkpFail('Named curve mismatch', 'InvalidAccessError');
  return __webOkpTruncate(new Uint8Array(globalThis.__ttEc('ecdh', mine.der, theirs.der)), length);
}
__subtleRsaEcBackend = {
  generate: __webRsaEcGenerate, importKey: __webRsaEcImport, exportKey: __webRsaEcExport,
  sign: __webRsaEcSign, verify: __webRsaEcVerify, bits: __webEcdhBits,
  encrypt: (algorithm, key, data) => __webOaep('oaep-encrypt', 'encrypt', algorithm, key, data),
  decrypt: (algorithm, key, data) => __webOaep('oaep-decrypt', 'decrypt', algorithm, key, data),
};
