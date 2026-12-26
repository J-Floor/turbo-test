// CryptoKey, the registry behind KeyObject, and the WebCrypto operations every key shares. The
// Ed25519 / X25519, ECDSA, ECDH and RSA operations are the backend's (src/node_webcrypto_okp.js,
// src/node_webcrypto_rsa_ec.js), reached on first use.
const __cryptoKeyToken = {};
const __cryptoKeys = new WeakSet();
// KeyObject -> { type, der, algorithm }; a secret key's `der` is its bytes
const __keyRecords = new WeakMap();
class CryptoKey {
  constructor(token, fields) {
    if (token !== __cryptoKeyToken) throw Object.assign(new TypeError('Illegal constructor'), { code: 'ERR_ILLEGAL_CONSTRUCTOR' });
    __cryptoKeys.add(this);
    __copiesItself(CryptoKey, __cryptoKeyCopy);
    // own properties, so that a key inside a structured clone keeps them
    for (const [name, value] of Object.entries(fields)) Object.defineProperty(this, name, { value, enumerable: true });
  }
  get [Symbol.toStringTag]() { return 'CryptoKey'; }
}
globalThis.CryptoKey = CryptoKey;
function __subtleMakeKey(type, algorithm, extractable, usages, material) {
  const key = new CryptoKey(__cryptoKeyToken, { type, extractable: !!extractable, algorithm, usages: Array.from(usages || []) });
  __subtleKeyMaterial.set(key, { ...material, usages: new Set(key.usages) });
  return key;
}
// structuredClone of a CryptoKey is another key over the same material
function __cryptoKeyCopy(key) {
  const algorithm = globalThis.__ttStructuredClone(key.algorithm, []);
  return __subtleMakeKey(key.type, algorithm, key.extractable, key.usages, __subtleKeyMaterial.get(key));
}
// the bytes of a secret KeyObject or CryptoKey given where Node takes key material
function __cryptoKeyInput(key) {
  const record = __keyRecords.get(key);
  const material = record || __subtleKeyMaterial.get(key);
  if (!material) return key;
  const secret = record ? record.type === 'secret' && record.der : material.bytes;
  if (secret) return new Uint8Array(secret);
  const type = record ? record.type : key.type;
  throw Object.assign(new TypeError('Invalid key object type ' + type + ', expected secret.'), { code: 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE' });
}
const __subtleOkpNames = ['ED25519', 'X25519'];
let __subtleOkpBackend;
function __subtleOkp() {
  if (!__subtleOkpBackend) __runtimeEnsureBackend();
  if (!__subtleOkpBackend) throw new DOMException('Ed25519/X25519 backend unavailable', 'NotSupportedError');
  return __subtleOkpBackend;
}
const __subtleRsaEcNames = ['ECDSA', 'ECDH', 'RSASSA-PKCS1-V1_5', 'RSA-PSS', 'RSA-OAEP'];
let __subtleRsaEcBackend;
function __subtleRsaEc() {
  if (!__subtleRsaEcBackend) __runtimeEnsureBackend();
  if (!__subtleRsaEcBackend) throw new DOMException('ECDSA/RSA backend unavailable', 'NotSupportedError');
  return __subtleRsaEcBackend;
}
// the backend of an asymmetric algorithm, if `name` is one
function __subtleBackendOf(name) {
  if (__subtleOkpNames.includes(name)) return __subtleOkp();
  return __subtleRsaEcNames.includes(name) ? __subtleRsaEc() : undefined;
}
// the backend that signs under `name`: not every asymmetric algorithm is a signature algorithm
function __subtleSignerOf(name) {
  if (['X25519', 'ECDH', 'RSA-OAEP'].includes(name)) throw new DOMException('Unrecognized algorithm name', 'NotSupportedError');
  return __subtleBackendOf(name);
}
function __subtleHmacMaterial(algorithm, key, usage) {
  const material = __subtleKeyMaterial.get(key) || {};
  if (__subtleAlgoName(algorithm) !== 'HMAC') throw new DOMException(`Unsupported ${usage} algorithm`, 'NotSupportedError');
  // an RSA, EC, OKP or AES key cannot key an HMAC
  if (material.family || !material.hash) throw new DOMException(`Unable to use this key to ${usage}`, 'InvalidAccessError');
  __subtleUsage(material, usage);
  return material;
}
function __subtleSecretImport(name, bytes, algorithm, extractable, usages) {
  if (name === 'HMAC') return __subtleHmacKey(bytes, __subtleHmacHash(algorithm), extractable, usages);
  if (__subtleAesNames.includes(name)) return __subtleAesKey(name, bytes, extractable, usages);
  if (name === 'HKDF') return __subtleHkdfKey(bytes, extractable, usages);
  if (name === 'PBKDF2') return __subtlePbkdf2Key(bytes, extractable, usages);
  throw new DOMException(`Unsupported import algorithm: ${__shownText(name)}`, 'NotSupportedError');
}
function __subtleKeyBits(algorithm, key, length, usage) {
  const name = __subtleAlgoName(algorithm);
  if (name === 'X25519') return __subtleOkp().bits(algorithm, key, length, usage);
  if (name === 'ECDH') return __subtleRsaEc().bits(algorithm, key, length, usage);
  if (name === 'HKDF') return __subtleHkdfBits(algorithm, key, length, usage);
  return __subtlePbkdf2Bits(algorithm, key, length, usage);
}
// the length deriveKey asks of the derivation, by the key it is to make (Node's getKeyLength)
function __subtleDerivedLength(algorithm) {
  const name = __subtleAlgoName(algorithm);
  if (name === 'PBKDF2' || name === 'HKDF') return null;
  if (name === 'HMAC') return algorithm.length ?? __subtleHmacBlockBits[__subtleHmacHash(algorithm)];
  if (!__subtleAesNames.includes(name)) throw new DOMException('Unrecognized algorithm name', 'NotSupportedError');
  const length = Number(__subtleMember(algorithm, 'length', 'AesDerivedKeyParams'));
  if ([128, 192, 256].includes(length)) return length;
  throw new DOMException('AES key length must be 128, 192, or 256 bits', 'OperationError');
}
async function __subtleDeriveKey(algorithm, baseKey, derived, extractable, usages) {
  const bits = __subtleKeyBits(algorithm, baseKey, __subtleDerivedLength(derived), 'deriveKey');
  return __subtleSecretImport(__subtleAlgoName(derived), new Uint8Array(bits), derived, extractable, usages);
}
function __subtleExportSecret(format, material) {
  if (format !== 'raw') throw new DOMException(`Unsupported key format: ${__shownText(format)}`, 'NotSupportedError');
  return __subtleCryptoBufferOf(material.bytes);
}
async function __subtleExportKey(format, key) {
  const material = __subtleKeyMaterial.get(key);
  if (!material) throw new TypeError('key must be a CryptoKey');
  if (!key.extractable) throw new DOMException('key is not extractable', 'InvalidAccessError');
  if (material.okp) return __subtleOkp().exportKey(format, material, key);
  return material.family ? __subtleRsaEc().exportKey(format, material, key) : __subtleExportSecret(format, material);
}
