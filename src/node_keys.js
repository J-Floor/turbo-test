// Owned EC/RSA KeyObjects with real native signing and standard PKCS#8/SPKI encodings.
const __keyToken = {};
function __keyUnsupported(message) { throw new Error('turbo-test: ' + message + ' is not supported'); }
// what `--node-features` 24 or later changes about keys
const __keysOfNode24 = () => globalThis.__ttNodeFeatures >= 24;
function __keyOptions(options) {
  if (options === null || typeof options !== 'object') throw __keyArgType('options', 'of type object', options);
  return options;
}
// Node's ERR_INVALID_ARG_VALUE for an export option
function __keyInvalidOption(name, value, reason = 'is invalid') {
  return __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.${name}' ${reason}. Received ${__shownValue(value)}`);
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
  if (/^(aes|aria|bf|blowfish|camellia|cast|chacha20|des|idea|rc2|rc4|seed|sm4)/.test(name)) __keyUnsupported('Encrypted key export with cipher ' + __shownText(cipher));
  throw Object.assign(new Error('Unknown cipher'), { code: 'ERR_CRYPTO_UNKNOWN_CIPHER' });
}
const __keyIsData = (value) => typeof value === 'string' || ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof SharedArrayBuffer;
// The bytes of a text. An error shows the start of an unknown encoding only, where Buffer.from shows it all.
function __keyText(text, encoding) {
  const known = typeof encoding !== 'string' || ['', 'buffer'].includes(encoding) || Buffer.isEncoding(encoding);
  if (!known) throw __codecError(TypeError, 'ERR_UNKNOWN_ENCODING', `Unknown encoding: ${__shownText(encoding)}`);
  return Buffer.from(text, encoding === 'buffer' ? 'utf8' : encoding);
}
// the bytes of a key or a passphrase
function __keyData(value, encoding) {
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return typeof value === 'string' ? __keyText(value, encoding) : new Uint8Array(value);
}
function __keyIncompatible(encoding, reason) {
  return __codecError(Error, 'ERR_CRYPTO_INCOMPATIBLE_KEY_OPTIONS', `The selected key encoding ${encoding} ${reason}.`);
}
// A private key export's encryption (Node's parseKeyEncoding): none, or the cipher and the
// passphrase bytes (in `encoding`, utf8 by default). `at` is where the options are, for an error.
function __keyExportEncryption(options, at) {
  const { cipher, passphrase } = options;
  if (cipher == null) {
    if (passphrase !== undefined) throw __keyInvalidOption(at + 'cipher', cipher, 'is required when a passphrase is specified');
    return null;
  }
  if (typeof cipher !== 'string') throw __keyInvalidOption(at + 'cipher', cipher);
  if (options.type === 'sec1') __keyNoSec1Encryption(options);
  if (!__keyIsData(passphrase)) throw __keyInvalidOption(at + 'passphrase', passphrase);
  return options.format === 'jwk' ? null : { cipher: __keyExportCipher(cipher), passphrase: __keyData(passphrase, options.encoding) };
}
function __keyNoSec1Encryption({ format }) {
  if (format === 'der') throw __keyIncompatible('sec1', 'does not support encryption');
  __keyUnsupported('Encrypted key export');
}
// the raw formats of Node 24 are not offered here
function __keyWrongFormat(name, format) {
  if (__keysOfNode24() && ['raw-public', 'raw-private', 'raw-seed'].includes(format)) __keyUnsupported('Key format ' + format);
  throw __keyInvalidOption(name, format);
}
const __KEY_EXPORT_TYPES = { private: ['pkcs8', 'sec1', 'pkcs1'], public: ['spki', 'pkcs1'] };
const __KEY_TYPE_OWNERS = { pkcs1: 'rsa', sec1: 'ec' };
function __keyExportType(type, encoding, algorithm, at) {
  if (!__KEY_EXPORT_TYPES[type].includes(encoding)) throw __keyInvalidOption(at + 'type', encoding);
  const owner = __KEY_TYPE_OWNERS[encoding];
  if (owner && owner !== algorithm) throw __keyIncompatible(encoding, `can only be used for ${owner.toUpperCase()} keys`);
  if (encoding === 'pkcs1') __keyUnsupported('Key ' + type + ' export type pkcs1');
}
// the encryption of an export (null for a plain one), after checking its options
function __keyExportOptions(type, options, algorithm, at = '') {
  __keyOptions(options);
  if (!['pem', 'der', 'jwk'].includes(options.format)) __keyWrongFormat(at + 'format', options.format);
  if (options.format !== 'jwk' || options.type !== undefined) __keyExportType(type, options.type, algorithm, at);
  return type === 'private' ? __keyExportEncryption(options, at) : null;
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
function __keyCopy(key) {
  const { type, der, algorithm } = __keyRecords.get(key);
  return __keyObject(type, der, algorithm);
}
const __KeyObject = class KeyObject {
  constructor(token, type, der, algorithm) {
    if (token !== __keyToken) throw new TypeError('KeyObject cannot be constructed directly');
    __keyRecords.set(this, { type, der: Buffer.from(der), algorithm });
    __copiesItself(__KeyObject, __keyCopy);
  }
  get type() { return __keyRecords.get(this).type; }
  get [Symbol.toStringTag]() { return 'KeyObject'; }
  static from(key) { return __keyFromCryptoKey(key); }
  toCryptoKey(algorithm, extractable, usages) { return __keyToCryptoKey(__keyRecords.get(this), algorithm, extractable, usages); }
  equals(other) { return __keyEquals(this, other); }
};
class SecretKeyObject extends __KeyObject {
  get symmetricKeySize() { return __keyRecords.get(this).der.length; }
  export(options) { return __keyExportSecret(__keyRecords.get(this).der, options); }
}
class AsymmetricKeyObject extends __KeyObject {
  get asymmetricKeyType() { return __keyRecords.get(this).algorithm; }
  get asymmetricKeyDetails() {
    const record = __keyRecords.get(this);
    if (__okpIs(record.algorithm)) return {};
    if (record.algorithm === 'ec') return { namedCurve: __ecCurve(record.der).node };
    const [modulusLength, exponent] = globalThis.__ttRsa('details-' + record.type, record.der);
    return { modulusLength, publicExponent: BigInt(exponent) };
  }
}
function __keyExport(key, options) {
  const record = __keyRecords.get(key);
  if (options && options.format === 'jwk') return __keyExportJwk(record, options);
  const encryption = __keyExportOptions(record.type, options, record.algorithm);
  const [der, label] = __keyExportBody(record, options, encryption);
  return options.format === 'der' ? Buffer.from(der) : __keyPem(der, label);
}
class PublicKeyObject extends AsymmetricKeyObject { export(options) { return __keyExport(this, options); } }
class PrivateKeyObject extends AsymmetricKeyObject { export(options) { return __keyExport(this, options); } }
const __keyClasses = { secret: SecretKeyObject, public: PublicKeyObject, private: PrivateKeyObject };
function __keyObject(type, der, algorithm) { return new __keyClasses[type](__keyToken, type, der, algorithm); }
function __keyExportSecret(bytes, options) {
  const format = options?.format;
  if (format === 'jwk') return { kty: 'oct', k: bytes.toString('base64url') };
  if (format === undefined || format === 'buffer') return Buffer.from(bytes);
  throw __keyInvalidOption('format', format, "must be one of: undefined, 'buffer', 'jwk'");
}
function __keySecretBytes(key, encoding) {
  if (typeof key === 'string') return __keyText(key, encoding);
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
  if (!backend) throw new DOMException('Unsupported key conversion: ' + __shownText(name), 'NotSupportedError');
  return backend.importKey(record.type === 'private' ? 'pkcs8' : 'spki', record.der, name, extractable, usages, algorithm);
}
// The first PEM block with one of the labels, with any text around it (the file may begin with a byte
// order mark). A public key is looked for before a private one, which holds it too.
const __keyPemBlock = (labels) => new RegExp(`(?:^(?:\\xEF\\xBB\\xBF)?|\\n)[ \\t]*-----BEGIN (${labels})-----(\\s[A-Za-z0-9+/=\\s]+)-----END \\1-----`);
const __KEY_PEM_PRIVATE = __keyPemBlock('ENCRYPTED PRIVATE KEY|PRIVATE KEY|EC PRIVATE KEY');
const __KEY_PEM_BLOCKS = { private: [__KEY_PEM_PRIVATE], public: [__keyPemBlock('PUBLIC KEY'), __KEY_PEM_PRIVATE] };
function __keyNotPem(text) {
  const known = /-----BEGIN ((?:RSA|DSA) (?:PRIVATE|PUBLIC) KEY|CERTIFICATE)-----/.exec(text);
  if (known) __keyUnsupported('A PEM ' + known[1]);
  throw __osslError('error:1E08010C:DECODER routines::unsupported');
}
function __keyDecodePem(bytes, context) {
  const text = Buffer.from(bytes).toString('latin1');
  const match = __KEY_PEM_BLOCKS[context].map((block) => block.exec(text)).find(Boolean) ?? __keyNotPem(text);
  const [, label, body] = match;
  return { type: label === 'PUBLIC KEY' ? 'public' : 'private', encrypted: label === 'ENCRYPTED PRIVATE KEY', sec1: label === 'EC PRIVATE KEY', der: Buffer.from(body, 'base64') };
}
const __KEY_DER_TYPES = { private: ['pkcs8', 'sec1', 'pkcs1'], public: ['spki', 'pkcs8', 'sec1', 'pkcs1'] };
function __keyDecodeDer(der, type, context) {
  if (!__KEY_DER_TYPES[context].includes(type)) throw __keyInvalidOption('type', type);
  if (type === 'pkcs1') __keyUnsupported('Key encoding type pkcs1');
  return { type: type === 'spki' ? 'public' : 'private', sec1: type === 'sec1', der };
}
function __keyDecodeFormat(descriptor, context) {
  const { key, format = 'pem', type, encoding } = descriptor;
  if (format === 'jwk') return __keyDecodeJwk(key, context);
  if (format !== 'pem' && format !== 'der') __keyWrongFormat('format', format);
  return format === 'pem' ? __keyDecodePem(__keyData(key, encoding), context) : __keyDecodeDer(__keyData(key, encoding), type, context);
}
// a JWK's key type. Node 24 reads it natively, with errors of its own.
function __jwkType(jwk) {
  const known = ['RSA', 'EC', 'OKP'];
  if (!__keysOfNode24()) __jwkOneOf(jwk.kty, 'key.kty', known);
  if (typeof jwk.kty !== 'string') throw __jwkInvalid('Invalid JWK format');
  if (!known.includes(jwk.kty)) throw __jwkInvalid(__shownText(jwk.kty) + ' is not a supported JWK key type');
  return jwk.kty;
}
function __jwkInvalid(message) { return __codecError(TypeError, 'ERR_CRYPTO_INVALID_JWK', message); }
function __keyDecodeJwk(jwk, context) {
  if (jwk === null || typeof jwk !== 'object' || Array.isArray(jwk)) throw __keyArgType('key.key', 'of type object', jwk);
  const type = __jwkType(jwk);
  if (type === 'RSA') return __rsaDecodeJwk(jwk, context);
  return type === 'EC' ? __ecDecodeJwk(jwk, context) : __okpDecodeJwk(jwk, context);
}
function __rsaDecodeJwk(jwk, context) {
  if (context === 'private' && jwk.d === undefined) throw __jwkInvalid('JWK does not contain private key material');
  try { return { type: context, der: globalThis.__ttRsa('import-jwk-' + context, Buffer.from(JSON.stringify(jwk))) }; }
  catch (error) { throw __jwkInvalid(String(error.message).includes('over 4096 bits') ? error.message : 'Invalid JWK RSA key'); }
}
// a private key's PKCS#8, from SEC1 or from an encrypted form
function __keyPkcs8(decoded, passphrase) {
  if (decoded.sec1) return __ecFromSec1(decoded.der);
  if (passphrase === undefined || decoded.type !== 'private') return decoded.der;
  return new Uint8Array(globalThis.__ttDecryptPkcs8(decoded.der, passphrase));
}
function __keyDecode(input, context, names) {
  const descriptor = __keyDescriptor(input, names), { passphrase } = descriptor;
  if (passphrase !== undefined && !__keyIsData(passphrase)) throw __keyInvalidOption('passphrase', passphrase);
  const decoded = __keyDecodeFormat(descriptor, context);
  if (decoded.encrypted && passphrase === undefined) throw new Error('Encrypted PKCS8 key requires a passphrase');
  decoded.der = __keyPkcs8(decoded, passphrase === undefined ? undefined : __keyData(passphrase, descriptor.encoding));
  return decoded;
}
// what a key argument is called, and what it may be
const __keyBytesTypes = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, ';
const __KEY_CREATED = { name: 'key', types: __keyBytesTypes + 'or DataView' };
const __KEY_CONSUMED = { name: 'key', types: __keyBytesTypes + 'DataView, KeyObject, or CryptoKey' };
function __keyDescriptor(input, { name, types }) {
  if (__keyIsData(input)) return { key: input };
  if (input === null || typeof input !== 'object' || __keyRecords.has(input)) throw __keyArgType(name, types, input);
  if (input.format === 'jwk' || __keyIsData(input.key)) return input;
  throw __keyArgType(name + '.key', types, input.key);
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
function __privateKeyOf(input, names) { return __keyImport('private', __keyDecode(input, 'private', names).der, 'private'); }
function __createPrivateKey(input) { return __privateKeyOf(input, __KEY_CREATED); }
function __keyObjectRecord(input) {
  return __keyRecords.get(input) || (input && __keyRecords.get(input.key));
}
function __publicFromRecord(record) {
  if (record.type !== 'private') throw Object.assign(new TypeError('Invalid key object type ' + record.type + ', expected private.'), { code: 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE' });
  return __keyObject('public', __keyBackend(record.algorithm)('derive', record.der), record.algorithm);
}
function __publicKeyOf(input, names) {
  const own = __keyObjectRecord(input);
  if (own) return __publicFromRecord(own);
  const record = __keyDecode(input, 'public', names);
  return __keyImport('public', record.der, record.type === 'private' ? 'derive' : 'public');
}
function __createPublicKey(input) { return __publicKeyOf(input, __KEY_CONSUMED); }
function __keyEncoded(key, encoding) {
  if (encoding == null) return key;
  return key.export(encoding.format === 'jwk' ? { format: 'jwk' } : encoding);
}
function __keyGenerationEncoding(options, name, type, algorithm) {
  const encoding = options[name];
  if (encoding == null) return;
  if (typeof encoding !== 'object') throw __keyInvalidOption(name, encoding);
  __keyExportOptions(type, encoding, algorithm, name + '.');
}
function __keyGenerated([privateDer, publicDer], algorithm, options) {
  return {
    publicKey: __keyEncoded(__keyObject('public', publicDer, algorithm), options.publicKeyEncoding),
    privateKey: __keyEncoded(__keyObject('private', privateDer, algorithm), options.privateKeyEncoding),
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
  return __keyGenerated(globalThis.__ttRsa('generate', undefined, undefined, undefined, bits, exponent), 'rsa', options);
}
function __generateEcKeyPair(options) {
  __keyOptions(options);
  if (typeof options.namedCurve !== 'string') throw __keyArgType('options.namedCurve', 'of type string', options.namedCurve);
  const curve = __ecName(options.namedCurve, true);
  if (options.paramEncoding !== undefined && options.paramEncoding !== 'named') __keyUnsupported('Explicit EC parameters');
  return __keyGenerated(globalThis.__ttEc('generate', Buffer.from(curve)), 'ec', options);
}
const __KEY_GENERATORS = {
  rsa: __generateRsaKeyPair, ec: __generateEcKeyPair,
  ed25519: (options) => __okpGenerateKeyPair('ed25519', options), x25519: (options) => __okpGenerateKeyPair('x25519', options),
};
function __keyGenerator(type) {
  if (Object.hasOwn(__KEY_GENERATORS, type)) return __KEY_GENERATORS[type];
  if (/^(dsa|dh|rsa-pss|ed448|x448|ml-(dsa-(44|65|87)|kem-(512|768|1024))|slh-dsa-.{1,12})$/.test(type)) __keyUnsupported('Key generation algorithm ' + type);
  throw __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'type' must be a supported key type. Received ${__shownValue(type)}`);
}
function __generateKeyPairSync(type, options) {
  if (typeof type !== 'string') throw __keyArgType('type', 'of type string', type);
  const given = options === undefined ? {} : __keyOptions(options);
  if (Array.isArray(given)) throw __keyArgType('options', 'of type object', given);
  __keyGenerationEncoding(given, 'publicKeyEncoding', 'public', type);
  __keyGenerationEncoding(given, 'privateKeyEncoding', 'private', type);
  return __keyGenerator(type)(options);
}
// Computation retains the bounded native sync backend; successful callbacks use real jobs.
const __generateKeyPair = function generateKeyPair(type, options, callback) {
  if (typeof options === 'function') [options, callback] = [undefined, options];
  __cryptoCheckCallback(callback);
  const pair = __generateKeyPairSync(type, options);
  __cryptoComplete(callback, [null, pair.publicKey, pair.privateKey]);
};
// the digest a signature algorithm name asks for, if it is a SHA one
function __keyHashName(algorithm) {
  const name = typeof algorithm === 'string' ? algorithm.toLowerCase().replace(/-/g, '').replace(/^(rsa|ecdsawith)/, '') : '';
  return ['sha1', 'sha224', 'sha256', 'sha384', 'sha512'].includes(name) ? name : undefined;
}
// the `dsaEncoding` of a key argument, which is DER by default
function __keyDsaEncoding(input) {
  const encoding = input?.dsaEncoding;
  if (![undefined, 'der', 'ieee-p1363'].includes(encoding)) throw __keyInvalidOption('dsaEncoding', encoding);
  return encoding;
}
function __privateRecord(input, names = __KEY_CONSUMED) {
  if (__keyRecords.has(input)) {
    const record = __keyRecords.get(input);
    if (record.type !== 'private') throw __codecError(TypeError, 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE', `Invalid key object type ${record.type}, expected private.`);
    return record;
  }
  if (input && __keyRecords.has(input.key)) return __privateRecord(input.key);
  return __keyRecords.get(__privateKeyOf(input, names));
}
function __publicRecord(input, names = __KEY_CONSUMED) {
  const record = __keyObjectRecord(input);
  if (record && record.type === 'public') return record;
  return __keyRecords.get(__publicKeyOf(input, names));
}
function __keyBufferSource(data) { return data instanceof ArrayBuffer ? new Uint8Array(data) : __hashBytes(data); }
const __nodeKeys = {
  KeyObject: __KeyObject, createSecretKey: __createSecretKey, createECDH: __createECDH, ECDH, generateKeyPairSync: __generateKeyPairSync, generateKeyPair: __generateKeyPair,
  createPrivateKey: __createPrivateKey, createPublicKey: __createPublicKey,
  diffieHellman: __diffieHellman, // sign, verify and their classes: src/node_crypto_signers.js
};
