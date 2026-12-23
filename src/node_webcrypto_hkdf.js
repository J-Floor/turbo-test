// WebCrypto HKDF (RFC 5869) over the native HMAC, and AES-CBC / AES-CTR over the native blocks.
function __subtleHkdfUsages(usages) {
  const keys = Array.from(new Set(Array.from(usages, __subtlePbkdf2Usage)));
  if (keys.some((usage) => usage !== 'deriveKey' && usage !== 'deriveBits')) throw new DOMException('Unsupported key usage for a HKDF key', 'SyntaxError');
  if (keys.length === 0) throw new DOMException('Usages cannot be empty when importing a secret key.', 'SyntaxError');
  return keys;
}
function __subtleHkdfKey(bytes, extractable, usages) {
  if (extractable) throw new DOMException('HKDF keys are not extractable', 'SyntaxError');
  return __subtleSecret({ name: 'HKDF' }, false, __subtleHkdfUsages(usages), { bytes, hkdf: true });
}
// A required dictionary member of an algorithm, as Node's WebIDL conversion names a missing one.
// (a name alone has no members, though a string has a length)
function __subtleMember(algorithm, name, dictionary) {
  if (typeof algorithm === 'object' && algorithm[name] !== undefined) return algorithm[name];
  throw Object.assign(new TypeError(`Failed to normalize algorithm: passed algorithm cannot be converted to '${dictionary}' because '${name}' is required in '${dictionary}'.`), { code: 'ERR_MISSING_OPTION' });
}
function __subtleMemberBytes(algorithm, name, dictionary) {
  const value = __subtleMember(algorithm, name, dictionary);
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return __subtleBytes(value);
  throw Object.assign(new TypeError(`Failed to normalize algorithm: ${name} in passed algorithm is not instance of ArrayBuffer, Buffer, TypedArray, or DataView.`), { code: 'ERR_INVALID_ARG_TYPE' });
}
function __subtleHkdfParams(algorithm) {
  const digest = __subtleMember(algorithm, 'hash', 'HkdfParams');
  const hash = __subtleHmacHashes[String(digest?.name ?? digest).toUpperCase()];
  if (!hash) throw new DOMException('Only SHA hashes are supported in HkdfParams', 'NotSupportedError');
  const info = __subtleMemberBytes(algorithm, 'info', 'HkdfParams');
  const salt = __subtleMemberBytes(algorithm, 'salt', 'HkdfParams');
  if (info.length > 1024) throw new DOMException('algorithm.info must be at most 1024 bytes', 'OperationError');
  return { hash, info, salt };
}
function __subtleHkdfMaterial(key, usage) {
  const material = __subtleKeyMaterial.get(key);
  if (!material) throw Object.assign(new TypeError(`Failed to execute '${usage}' on 'SubtleCrypto': 2nd argument is not of type CryptoKey.`), { code: 'ERR_INVALID_ARG_TYPE' });
  if (!material.hkdf) throw new DOMException('Key algorithm mismatch', 'InvalidAccessError');
  if (!material.usages.has(usage)) throw new DOMException(`baseKey does not have ${usage} usage`, 'InvalidAccessError');
  return material;
}
function __subtleHkdfLength(length, usage) {
  if (length == null) return null;
  const bits = Math.trunc(Number(length)) || 0;
  if (bits >= 0 && bits <= 0xffffffff) return bits;
  throw Object.assign(new TypeError(`Failed to execute '${usage}' on 'SubtleCrypto': 3rd argument is outside the expected range of 0 to 4294967295.`), { code: 'ERR_OUT_OF_RANGE' });
}
function __subtleHkdfBytes(bits, hash) {
  if (bits === null) throw new DOMException('length cannot be null', 'OperationError');
  if (bits % 8) throw new DOMException('length must be a multiple of 8', 'OperationError');
  if (bits / 8 > 255 * __cryptoHkdfHashLengths[hash]) throw new DOMException('length exceeds the maximum derived bit length', 'OperationError');
  return bits / 8;
}
const __cryptoHkdfHashLengths = { md5: 16, sha1: 20, sha256: 32, sha384: 48, sha512: 64 };
// Extract and expand, for this and for crypto.hkdf.
function __cryptoHkdfDerive(hash, ikm, salt, info, length) {
  const mac = (key, data) => new Uint8Array(globalThis.__ttCryptoHashes('hmac-' + hash, key, data, 0, 0));
  const prk = mac(salt.length ? salt : new Uint8Array(__cryptoHkdfHashLengths[hash]), ikm);
  const out = new Uint8Array(length);
  let block = new Uint8Array(0);
  for (let offset = 0, counter = 1; offset < length; counter++) {
    const input = new Uint8Array(block.length + info.length + 1);
    input.set(block);
    input.set(info, block.length);
    input[input.length - 1] = counter;
    block = mac(prk, input);
    out.set(block.subarray(0, length - offset), offset);
    offset += block.length;
  }
  return out.buffer;
}
function __subtleHkdfBits(algorithm, key, length, usage) {
  const { hash, info, salt } = __subtleHkdfParams(algorithm);
  const bits = __subtleHkdfLength(length, usage);
  const material = __subtleHkdfMaterial(key, usage);
  return __cryptoHkdfDerive(hash, material.bytes, salt, info, __subtleHkdfBytes(bits, hash));
}

const __subtleAesNames = ['AES-GCM', 'AES-CBC', 'AES-CTR'];
function __subtleAesUsages(name, usages) {
  const keys = Array.from(new Set(Array.from(usages, __subtlePbkdf2Usage)));
  if (keys.some((usage) => !['encrypt', 'decrypt', 'wrapKey', 'unwrapKey'].includes(usage))) throw new DOMException(`Unsupported key usage for ${name} key`, 'SyntaxError');
  if (keys.length === 0) throw new DOMException('Usages cannot be empty when importing a secret key.', 'SyntaxError');
  return keys;
}
function __subtleAesBlocks(mode, material, iv, data) {
  if (typeof globalThis.__ttAesBlocks !== 'function') __runtimeEnsureBackend();
  return globalThis.__ttAesBlocks(mode, material.bytes, iv, data);
}
const __subtleOperationFailed = () => new DOMException('The operation failed for an operation-specific reason', 'OperationError');
function __subtleCbcEncrypt(material, iv, data) {
  const count = 16 - data.length % 16;
  const padded = new Uint8Array(data.length + count).fill(count);
  padded.set(data);
  return __subtleAesBlocks('cbc-encrypt', material, iv, padded);
}
function __subtleCbcDecrypt(material, iv, data) {
  if (data.length === 0 || data.length % 16) throw __subtleOperationFailed();
  const padded = __subtleAesBlocks('cbc-decrypt', material, iv, data);
  const count = padded[padded.length - 1];
  if (count < 1 || count > 16 || !padded.subarray(-count).every((byte) => byte === count)) throw __subtleOperationFailed();
  return padded.subarray(0, padded.length - count);
}
function __subtleCbc(decrypt, material, algorithm, data) {
  const iv = __subtleMemberBytes(algorithm, 'iv', 'AesCbcParams');
  if (iv.length !== 16) throw new DOMException('algorithm.iv must contain exactly 16 bytes', 'OperationError');
  return (decrypt ? __subtleCbcDecrypt : __subtleCbcEncrypt)(material, iv, data);
}
function __subtleCtrParams(algorithm) {
  const counter = __subtleMemberBytes(algorithm, 'counter', 'AesCtrParams');
  const length = Number(__subtleMember(algorithm, 'length', 'AesCtrParams'));
  if (counter.length !== 16) throw new DOMException('algorithm.counter must contain exactly 16 bytes', 'OperationError');
  if (!(length >= 1 && length <= 128)) throw new DOMException('AES-CTR algorithm.length must be between 1 and 128', 'OperationError');
  return { counter, length };
}
// Only the counter's last `length` bits count: past their end they start again at zero, and the
// other bits stay. More blocks than they can number would repeat the key stream.
function __subtleCtr(decrypt, material, algorithm, data) {
  const { counter, length } = __subtleCtrParams(algorithm);
  const span = 1n << BigInt(length);
  const value = counter.reduce((sum, byte) => sum * 256n + BigInt(byte), 0n);
  const blocks = BigInt(Math.ceil(data.length / 16));
  if (blocks > span) throw __subtleOperationFailed();
  const left = span - value % span;
  if (blocks <= left) return __subtleAesBlocks('ctr', material, counter, data);
  const first = Number(left) * 16;
  const restart = (value - value % span).toString(16).padStart(32, '0');
  const output = new Uint8Array(data.length);
  output.set(__subtleAesBlocks('ctr', material, counter, data.subarray(0, first)));
  output.set(__subtleAesBlocks('ctr', material, Uint8Array.from(restart.match(/../g), (pair) => parseInt(pair, 16)), data.subarray(first)), first);
  return output;
}
const __subtleAesCiphers = { 'AES-GCM': __subtleAesCrypt, 'AES-CBC': __subtleCbc, 'AES-CTR': __subtleCtr };
function __subtleAesOperation(decrypt, algorithm, key, data) {
  const cipher = __subtleAesCiphers[__subtleAlgoName(algorithm)];
  const usage = decrypt ? 'decrypt' : 'encrypt';
  if (!cipher) throw new DOMException(`Unsupported ${usage} algorithm`, 'NotSupportedError');
  const material = __subtleKeyMaterial.get(key);
  if (material && material.aes !== __subtleAlgoName(algorithm)) throw new DOMException('Key algorithm mismatch', 'InvalidAccessError');
  __subtleUsage(material, usage);
  return __subtleCryptoBufferOf(cipher(decrypt, material, algorithm, __subtleBytes(data)));
}
