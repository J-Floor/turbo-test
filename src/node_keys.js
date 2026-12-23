// Owned EC/RSA KeyObjects with real native signing and standard PKCS#8/SPKI encodings.
const __keyToken = {};
function __keyUnsupported(message) { throw new Error('turbo-test: ' + message + ' is not supported'); }
function __keyOptions(options) {
  if (!options || typeof options !== 'object') throw new TypeError('Key options must be an object');
  return options;
}
// Node's ERR_INVALID_ARG_VALUE for an export option
function __keyInvalidOption(name, value, reason) {
  const shown = typeof value === 'string' ? "'" + value + "'" : String(value);
  return Object.assign(new TypeError("The property 'options." + name + "' " + reason + '. Received ' + shown), { code: 'ERR_INVALID_ARG_VALUE' });
}
// the ciphers an encrypted PKCS#8 export takes (OpenSSL names and aliases, any case), as the
// canonical name __ttEncryptPkcs8 knows
const __KEY_EXPORT_CIPHERS = {
  'aes-128-cbc': 'aes-128-cbc', aes128: 'aes-128-cbc',
  'aes-192-cbc': 'aes-192-cbc', aes192: 'aes-192-cbc',
  'aes-256-cbc': 'aes-256-cbc', aes256: 'aes-256-cbc',
  'des-ede3-cbc': 'des-ede3-cbc', des3: 'des-ede3-cbc',
};
function __keyExportCipher(cipher) {
  const name = cipher.toLowerCase();
  if (Object.hasOwn(__KEY_EXPORT_CIPHERS, name)) return __KEY_EXPORT_CIPHERS[name];
  // another OpenSSL cipher family: real in Node, not offered here
  if (/^(aes|aria|bf|blowfish|camellia|cast|chacha20|des|idea|rc2|rc4|seed|sm4)/.test(name)) __keyUnsupported('Encrypted key export with cipher ' + cipher);
  throw Object.assign(new Error('Unknown cipher'), { code: 'ERR_CRYPTO_UNKNOWN_CIPHER' });
}
// a private key export's encryption (Node's parseKeyEncoding): none, or the cipher and the
// passphrase bytes (in `encoding`, utf8 by default)
function __keyExportEncryption(options) {
  const { cipher, passphrase } = options;
  if (cipher == null) {
    if (passphrase !== undefined) throw __keyInvalidOption('cipher', cipher, 'is required when a passphrase is specified');
    return null;
  }
  if (typeof cipher !== 'string') throw __keyInvalidOption('cipher', cipher, 'is invalid');
  if (typeof passphrase !== 'string' && !ArrayBuffer.isView(passphrase)) throw __keyInvalidOption('passphrase', passphrase, 'is invalid');
  return { cipher: __keyExportCipher(cipher), passphrase: __hashBytes(passphrase, options.encoding) };
}
// whether a private export is the EC keys' SEC1 one
function __keyIsSec1(type, options, algorithm) {
  const sec1 = type === 'private' && algorithm === 'ec' && options.type === 'sec1';
  const expected = type === 'private' ? 'pkcs8' : 'spki';
  if (!sec1 && options.type !== expected) __keyUnsupported('Key ' + type + ' export type ' + options.type);
  return sec1;
}
// the encryption of an export (null for a plain one), after checking its options
function __keyExportOptions(type, options, algorithm) {
  __keyOptions(options);
  const sec1 = __keyIsSec1(type, options, algorithm);
  if (options.format !== 'pem' && options.format !== 'der') __keyUnsupported('Key format ' + options.format);
  if (type === 'private' && !sec1) return __keyExportEncryption(options);
  return __keyExportPlain(options);
}
function __keyExportPlain(options) {
  if (options.cipher !== undefined || options.passphrase !== undefined) __keyUnsupported('Encrypted key export');
  return null;
}
function __keyPem(bytes, label) {
  const body = Buffer.from(bytes).toString('base64').match(/.{1,64}/g).join('\n');
  return '-----BEGIN ' + label + '-----\n' + body + '\n-----END ' + label + '-----\n';
}
// the DER an export writes, and its PEM label
function __keyExportBody(record, options, encryption) {
  if (options.type === 'sec1') return [__ecSec1(record.der), 'EC PRIVATE KEY'];
  if (encryption) return [globalThis.__ttEncryptPkcs8(record.der, encryption.passphrase, encryption.cipher), 'ENCRYPTED PRIVATE KEY'];
  return [record.der, record.type === 'private' ? 'PRIVATE KEY' : 'PUBLIC KEY'];
}
const __KeyObject = class KeyObject {
  constructor(token, type, der, algorithm) {
    if (token !== __keyToken) throw new TypeError('KeyObject cannot be constructed directly');
    __keyRecords.set(this, { type, der: Buffer.from(der), algorithm });
    Object.defineProperties(this, {
      type: { value: type, enumerable: true },
      asymmetricKeyType: { value: algorithm, enumerable: type !== 'secret' },
    });
  }
  get [Symbol.toStringTag]() { return 'KeyObject'; }
  static from(key) { return __keyFromCryptoKey(key); }
  toCryptoKey(algorithm, extractable, usages) { return __keyToCryptoKey(__keyRecords.get(this), algorithm, extractable, usages); }
  get asymmetricKeyDetails() {
    const record = __keyRecords.get(this);
    if (__okpIs(record.algorithm)) return {};
    if (record.algorithm === 'ec') return { namedCurve: __ecCurve(record.der).node };
    const [modulusLength, exponent] = globalThis.__ttRsa('details-' + record.type, record.der);
    return { modulusLength, publicExponent: BigInt(exponent) };
  }
  equals(other) { return __keyEquals(this, other); }
  export(options) {
    const record = __keyRecords.get(this);
    if (options && options.format === 'jwk') return __keyExportJwk(record, options);
    const encryption = __keyExportOptions(record.type, options, record.algorithm);
    const [der, label] = __keyExportBody(record, options, encryption);
    return options.format === 'der' ? Buffer.from(der) : __keyPem(der, label);
  }
};
class SecretKeyObject extends __KeyObject {
  get asymmetricKeyDetails() { return undefined; }
  get symmetricKeySize() { return __keyRecords.get(this).der.length; }
  export(options) { return __keyExportSecret(__keyRecords.get(this).der, options); }
}
class PublicKeyObject extends __KeyObject {}
class PrivateKeyObject extends __KeyObject {}
const __keyClasses = { secret: SecretKeyObject, public: PublicKeyObject, private: PrivateKeyObject };
function __keyObject(type, der, algorithm) { return new __keyClasses[type](__keyToken, type, der, algorithm); }
function __keyExportSecret(bytes, options) {
  const format = options?.format;
  if (format === 'jwk') return { kty: 'oct', k: bytes.toString('base64url') };
  if (format === undefined || format === 'buffer') return Buffer.from(bytes);
  throw __keyInvalidOption('format', format, "must be one of: undefined, 'buffer', 'jwk'");
}
function __keySecretBytes(key, encoding) {
  if (typeof key === 'string') return Buffer.from(key, encoding);
  if (ArrayBuffer.isView(key)) return Buffer.from(__hashBytes(key));
  if (key instanceof ArrayBuffer) return Buffer.from(new Uint8Array(key));
  throw __keyArgType('key', 'an instance of ArrayBuffer, Buffer, TypedArray, or DataView', key);
}
function __createSecretKey(key, encoding) { return __keyObject('secret', __keySecretBytes(key, encoding)); }
function __keyFromCryptoKey(key) {
  if (!__cryptoKeys.has(key)) throw __keyArgType('key', 'an instance of CryptoKey', key);
  const material = __subtleKeyMaterial.get(key);
  if (material.okp) return __keyObject(key.type, material.der, material.okp.toLowerCase());
  if (!material.family) return __createSecretKey(material.bytes);
  return __keyObject(key.type, material.der, material.family);
}
function __keyToCryptoKey(record, algorithm, extractable, usages) {
  const name = __subtleAlgoName(algorithm);
  if (record.type === 'secret') return __subtleSecretImport(name, new Uint8Array(record.der), algorithm, extractable, usages);
  const backend = __subtleBackendOf(name);
  if (!backend) throw new DOMException('Unsupported key conversion: ' + name, 'NotSupportedError');
  return backend.importKey(record.type === 'private' ? 'pkcs8' : 'spki', record.der, name, extractable, usages, algorithm);
}
function __keyDecodePem(input) {
  const text = typeof input === 'string' ? input : new TextDecoder().decode(input);
  // `openssl ecparam -genkey` writes the curve's parameters before the key
  const key = text.replace(/-----BEGIN EC PARAMETERS-----[A-Za-z0-9+/=\s]+-----END EC PARAMETERS-----/, '');
  const match = /^\s*-----BEGIN (ENCRYPTED PRIVATE KEY|PRIVATE KEY|PUBLIC KEY|EC PRIVATE KEY)-----\s+([A-Za-z0-9+/=\s]+)-----END \1-----\s*$/.exec(key);
  if (!match) throw new Error('Invalid or unsupported PEM key');
  return { type: match[1] === 'PUBLIC KEY' ? 'public' : 'private', encrypted: match[1] === 'ENCRYPTED PRIVATE KEY', sec1: match[1] === 'EC PRIVATE KEY', der: Buffer.from(match[2].replace(/\s/g, ''), 'base64') };
}
function __keyDecodeDer(descriptor) {
  if (descriptor.format !== 'der') __keyUnsupported('Key format ' + descriptor.format);
  if (!['spki', 'pkcs8', 'sec1'].includes(descriptor.type)) __keyUnsupported('Key encoding type ' + descriptor.type);
  if (!ArrayBuffer.isView(descriptor.key)) throw new TypeError('DER key must be a Buffer or TypedArray');
  const der = new Uint8Array(descriptor.key.buffer, descriptor.key.byteOffset, descriptor.key.byteLength);
  return { type: descriptor.type === 'spki' ? 'public' : 'private', sec1: descriptor.type === 'sec1', der };
}
function __keyDecodeFormat(descriptor, context) {
  if (descriptor.format === undefined || descriptor.format === 'pem') return __keyDecodePem(descriptor.key);
  return descriptor.format === 'jwk' ? __keyDecodeJwk(descriptor.key, context) : __keyDecodeDer(descriptor);
}
function __keyDecodeJwk(jwk, context) {
  if (jwk?.kty === 'RSA') return __rsaDecodeJwk(jwk, context);
  return jwk?.kty === 'EC' ? __ecDecodeJwk(jwk, context) : __okpDecodeJwk(jwk, context);
}
function __rsaDecodeJwk(jwk, context) {
  const fail = (message) => Object.assign(new TypeError(message), { code: 'ERR_CRYPTO_INVALID_JWK' });
  if (context === 'private' && jwk.d === undefined) throw fail('JWK does not contain private key material');
  try { return { type: context, der: globalThis.__ttRsa('import-jwk-' + context, Buffer.from(JSON.stringify(jwk))) }; }
  catch (error) { throw fail(String(error.message).includes('over 4096 bits') ? error.message : 'Invalid JWK RSA key'); }
}
// a private key's PKCS#8, from SEC1 or from an encrypted form
function __keyPkcs8(decoded, passphrase) {
  if (decoded.sec1) return __ecFromSec1(decoded.der);
  if (passphrase === undefined || decoded.type !== 'private') return decoded.der;
  return new Uint8Array(globalThis.__ttDecryptPkcs8(decoded.der, __hashBytes(passphrase)));
}
function __keyDecode(input, context) {
  const descriptor = __keyDescriptor(input);
  const decoded = __keyDecodeFormat(descriptor, context);
  if (decoded.encrypted && descriptor.passphrase === undefined) throw new Error('Encrypted PKCS8 key requires a passphrase');
  decoded.der = __keyPkcs8(decoded, descriptor.passphrase);
  return decoded;
}
function __keyDescriptor(input) {
  return input && typeof input === 'object' && !ArrayBuffer.isView(input) ? input : { key: input };
}
function __keyBackend(algorithm) {
  if (algorithm === 'rsa') return globalThis.__ttRsa;
  return __okpIs(algorithm) ? __okpBackend(algorithm) : globalThis.__ttEc;
}
function __keyImport(type, der, operation) {
  const okp = __okpImport(type, der, operation);
  if (okp) return okp;
  const oid = __ecOid(der);
  __ecCheckOid(oid);
  if (oid !== undefined) return __keyObject(type, globalThis.__ttEc(operation, der), 'ec');
  try { return __keyObject(type, globalThis.__ttEc(operation, der), 'ec'); }
  catch { return __keyObject(type, globalThis.__ttRsa(operation, der), 'rsa'); }
}
function __createPrivateKey(input) {
  if (__keyRecords.has(input)) throw new TypeError('createPrivateKey requires encoded key material');
  const decoded = __keyDecode(input, 'private');
  if (decoded.type !== 'private') throw new TypeError('A private key is required');
  return __keyImport('private', decoded.der, 'private');
}
function __keyObjectRecord(input) {
  return __keyRecords.get(input) || (input && __keyRecords.get(input.key));
}
function __publicFromRecord(record) {
  if (record.type !== 'private') throw Object.assign(new TypeError('Invalid key object type ' + record.type + ', expected private'), { code: 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE' });
  return __keyObject('public', __keyBackend(record.algorithm)('derive', record.der), record.algorithm);
}
function __createPublicKey(input) {
  const own = __keyObjectRecord(input);
  if (own) return __publicFromRecord(own);
  const record = __keyDecode(input, 'public');
  return __keyImport('public', record.der, record.type === 'private' ? 'derive' : 'public');
}
function __keyEncoded(key, options) { return options === undefined ? key : key.export(options); }
function __keyGenerationEncodings(options, algorithm) {
  if (options.publicKeyEncoding !== undefined) __keyExportOptions('public', options.publicKeyEncoding, algorithm);
  if (options.privateKeyEncoding !== undefined) __keyExportOptions('private', options.privateKeyEncoding, algorithm);
}
function __keyGenerated(pair, algorithm, options) {
  const [privateDer, publicDer] = pair;
  return {
    privateKey: __keyEncoded(__keyObject('private', privateDer, algorithm), options.privateKeyEncoding),
    publicKey: __keyEncoded(__keyObject('public', publicDer, algorithm), options.publicKeyEncoding),
  };
}
function __rsaInteger(value, name, minimum, maximum) {
  if (typeof value !== 'number') throw new TypeError(name + ' must be a number');
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw new RangeError(name + ' must be an integer between ' + minimum + ' and ' + maximum);
  return value;
}
function __generateRsaKeyPair(options) {
  __keyOptions(options);
  const bits = __rsaInteger(options.modulusLength, 'modulusLength', 512, 4096);
  const exponent = __rsaInteger(options.publicExponent === undefined ? 65537 : options.publicExponent, 'publicExponent', 3, 4294967295);
  if (exponent % 2 === 0) throw new RangeError('publicExponent must be odd');
  __keyGenerationEncodings(options, 'rsa');
  return __keyGenerated(globalThis.__ttRsa('generate', undefined, undefined, undefined, bits, exponent), 'rsa', options);
}
function __generateEcKeyPair(options) {
  __keyOptions(options);
  const curve = __ecName(options.namedCurve, true);
  if (options.paramEncoding !== undefined && options.paramEncoding !== 'named') __keyUnsupported('Explicit EC parameters');
  __keyGenerationEncodings(options, 'ec');
  return __keyGenerated(globalThis.__ttEc('generate', Buffer.from(curve)), 'ec', options);
}
function __generateKeyPairSync(type, options) {
  if (type === 'rsa') return __generateRsaKeyPair(options);
  if (__okpIs(type)) return __okpGenerateKeyPair(type, options);
  if (type !== 'ec') __keyUnsupported('Key generation algorithm ' + type);
  return __generateEcKeyPair(options);
}
// Computation retains the bounded native sync backend; successful callbacks use real jobs.
const __generateKeyPair = function generateKeyPair(type, options, callback) {
  if (typeof options === 'function' && callback === undefined) [options, callback] = [undefined, options];
  __cryptoCheckCallback(callback);
  const pair = __generateKeyPairSync(type, options);
  __cryptoComplete(callback, [null, pair.publicKey, pair.privateKey]);
};
// the digest a signature algorithm name asks for, if it is a SHA one
function __keyHashName(algorithm) {
  const name = typeof algorithm === 'string' ? algorithm.toLowerCase().replace(/-/g, '').replace(/^(rsa|ecdsawith)/, '') : '';
  return ['sha1', 'sha224', 'sha256', 'sha384', 'sha512'].includes(name) ? name : undefined;
}
function __keyAlgorithm(algorithm) {
  const name = __keyHashName(algorithm);
  if (!name) __keyUnsupported('Signing digest ' + String(algorithm));
  return name;
}
// the suffix of the native operation name for an ECDSA key's `dsaEncoding`: '' is DER
function __keyDsaEncoding(input, record) {
  const encoding = input !== null && typeof input === 'object' ? input.dsaEncoding : undefined;
  if (encoding === undefined || encoding === 'der') return '';
  if (encoding === 'ieee-p1363') return record.algorithm === 'ec' ? '-p1363' : '';
  throw __keyInvalidOption('dsaEncoding', encoding, 'is invalid');
}
// Node: an Ed25519 key signs without a digest; the others default to SHA-256. The SHA
// digest is named before the native operation.
function __keyDigestFor(record, algorithm) {
  if (__okpIs(record.algorithm)) { __okpCheckDigest(algorithm); return ''; }
  return (algorithm === null || algorithm === undefined ? 'sha256' : __keyAlgorithm(algorithm)) + ':';
}
// The padding counts for an RSA key only, as in Node: PKCS#1 v1.5 (1) is what is done here.
function __keyCheckPadding(input, record) {
  if (record.algorithm !== 'rsa' || __keyRecords.has(input) || input?.padding === undefined || input.padding === 1) return;
  if (typeof input.padding !== 'number') throw __keyInvalidOption('padding', input.padding, 'is invalid');
  __keyUnsupported('RSA signature padding ' + input.padding);
}
function __privateRecord(input) {
  if (__keyRecords.has(input)) {
    const record = __keyRecords.get(input);
    if (record.type !== 'private') throw new TypeError('A private key is required');
    return record;
  }
  if (input && __keyRecords.has(input.key)) return __privateRecord(input.key);
  return __keyRecords.get(__createPrivateKey(input));
}
function __publicRecord(input) {
  const record = __keyObjectRecord(input);
  if (record && record.type === 'public') return record;
  return __keyRecords.get(__createPublicKey(input));
}
function __keyBufferSource(data) { return data instanceof ArrayBuffer ? new Uint8Array(data) : __hashBytes(data); }
function __sign(algorithm, data, key, callback) {
  if (callback !== undefined) __keyUnsupported('Asynchronous signing');
  const record = __privateRecord(key);
  __keyCheckPadding(key, record);
  const operation = __keyDigestFor(record, algorithm) + 'sign' + __keyDsaEncoding(key, record);
  return Buffer.from(__keyBackend(record.algorithm)(operation, __keyBufferSource(data), record.der));
}
function __verify(algorithm, data, key, signature, callback) {
  if (callback !== undefined) __keyUnsupported('Asynchronous verification');
  const record = __publicRecord(key);
  __keyCheckPadding(key, record);
  const operation = __keyDigestFor(record, algorithm) + 'verify' + __keyDsaEncoding(key, record);
  return __keyBackend(record.algorithm)(operation, __keyBufferSource(data), record.der, __keyBufferSource(signature));
}
function __keyEnd(accumulator, data, encoding) {
  if (typeof data === 'function' || typeof encoding === 'function') __keyUnsupported('Asynchronous signer completion');
  if (data !== undefined && data !== null) accumulator.update(data, encoding);
  return accumulator;
}
function __keyAccumulator(algorithm, verifying) {
  __keyAlgorithm(algorithm);
  const chunks = [];
  let finalized = false;
  const check = () => { if (finalized) throw new Error('Sign or verify already called'); };
  const accumulator = {
    update(data, encoding) { check(); chunks.push(__hashBytes(data, encoding)); return this; },
    end(data, encoding) { return __keyEnd(this, data, encoding); },
  };
  const consume = () => { check(); finalized = true; const data = Buffer.concat(chunks); chunks.length = 0; return data; };
  if (verifying) accumulator.verify = (key, signature, encoding) => {
    __okpRejectAccumulated(__publicRecord(key));
    return __verify(algorithm, consume(), key, __hashBytes(signature, encoding));
  };
  else accumulator.sign = (key, encoding) => {
    __okpRejectAccumulated(__privateRecord(key));
    return __hashOutput(__sign(algorithm, consume(), key), encoding);
  };
  return accumulator;
}
const __nodeKeys = {
  KeyObject: __KeyObject, createSecretKey: __createSecretKey, createECDH: __createECDH, ECDH, generateKeyPairSync: __generateKeyPairSync, generateKeyPair: __generateKeyPair,
  createPrivateKey: __createPrivateKey, createPublicKey: __createPublicKey,
  sign: __sign, verify: __verify, diffieHellman: __diffieHellman,
  createSign: (algorithm) => __keyAccumulator(algorithm, false),
  createVerify: (algorithm) => __keyAccumulator(algorithm, true),
};
