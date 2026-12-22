// CryptoKey, the registry behind KeyObject, and the WebCrypto operations every key shares. The
// Ed25519 / X25519 operations are the backend's (src/node_webcrypto_okp.js), reached on first use.
const __cryptoKeyToken = {};
const __cryptoKeys = new WeakSet();
// KeyObject -> { type, der, algorithm }; a secret key's `der` is its bytes
const __keyRecords = new WeakMap();
class CryptoKey {
  constructor(token, fields) {
    if (token !== __cryptoKeyToken) throw Object.assign(new TypeError('Illegal constructor'), { code: 'ERR_ILLEGAL_CONSTRUCTOR' });
    __cryptoKeys.add(this);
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
// an HMAC key's default length: the hash's block size
const __subtleHashBlock = (hash) => (hash === 'sha384' || hash === 'sha512' ? 1024 : 512);
function __subtleSecretImport(name, bytes, algorithm, extractable, usages) {
  if (name === 'HMAC') return __subtleHmacKey(bytes, __subtleHmacHash(algorithm), extractable, usages);
  if (name === 'AES-GCM') return __subtleAesKey(bytes, extractable, usages);
  if (name === 'PBKDF2') return __subtlePbkdf2Key(bytes, extractable, usages);
  throw new DOMException(`Unsupported import algorithm: ${name}`, 'NotSupportedError');
}
function __subtleKeyBits(algorithm, key, length, usage) {
  const name = __subtleAlgoName(algorithm);
  if (name === 'X25519') return __subtleOkp().bits(algorithm, key, length, usage);
  return __subtlePbkdf2Bits(algorithm, key, length, usage);
}
// the length deriveKey asks of the derivation, by the key it is to make (Node's getKeyLength)
function __subtleDerivedLength(algorithm) {
  const name = __subtleAlgoName(algorithm);
  if (name === 'PBKDF2') return null;
  if (name === 'HMAC') return algorithm.length ?? __subtleHashBlock(__subtleHmacHash(algorithm));
  if (name === 'AES-GCM' && [128, 192, 256].includes(algorithm.length)) return algorithm.length;
  throw new DOMException('Invalid key length', 'OperationError');
}
async function __subtleDeriveKey(algorithm, baseKey, derived, extractable, usages) {
  const bits = __subtleKeyBits(algorithm, baseKey, __subtleDerivedLength(derived), 'deriveKey');
  return __subtleSecretImport(__subtleAlgoName(derived), new Uint8Array(bits), derived, extractable, usages);
}
function __subtleExportSecret(format, material) {
  if (format !== 'raw') throw new DOMException(`Unsupported key format: ${format}`, 'NotSupportedError');
  return __subtleCryptoBufferOf(material.bytes);
}
async function __subtleExportKey(format, key) {
  const material = __subtleKeyMaterial.get(key);
  if (!material) throw new TypeError('key must be a CryptoKey');
  if (!key.extractable) throw new DOMException('key is not extractable', 'InvalidAccessError');
  return material.okp ? __subtleOkp().exportKey(format, material, key) : __subtleExportSecret(format, material);
}
