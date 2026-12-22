// Real keyed hashes and key derivation over the native digest implementation.
// The digests of src/crypto_compat.rs under the names OpenSSL knows them by (any case).
const __cryptoHashAliases = new Map(Object.entries({
  md5: 'rsa-md5 md5withrsaencryption ssl3-md5',
  sha1: 'sha-1 rsa-sha1 rsa-sha1-2 sha1withrsaencryption ssl3-sha1',
  sha224: 'sha-224 sha2-224 rsa-sha224 sha224withrsaencryption',
  sha256: 'sha-256 sha2-256 rsa-sha256 sha256withrsaencryption',
  sha384: 'sha-384 sha2-384 rsa-sha384 sha384withrsaencryption',
  sha512: 'sha-512 sha2-512 rsa-sha512 sha512withrsaencryption',
  'sha512-224': 'sha-512/224 sha2-512/224 rsa-sha512/224 sha512-224withrsaencryption',
  'sha512-256': 'sha-512/256 sha2-512/256 rsa-sha512/256 sha512-256withrsaencryption',
  'md5-sha1': '',
}).flatMap(([name, aliases]) => [name, ...aliases.split(' ').filter(Boolean)].map((alias) => [alias, name])));
// The canonical digest name, or undefined for one that is not offered.
const __cryptoHashFind = (algorithm) => __cryptoHashAliases.get(algorithm.toLowerCase());
function __cryptoHashNames() {
  // Node lists the signature spellings in their OpenSSL case.
  const spelled = (name) => name.replace(/^rsa-(.*)$/, (_, hash) => 'RSA-' + hash.toUpperCase()).replace('withrsaencryption', 'WithRSAEncryption');
  return Array.from(__cryptoHashAliases.keys(), spelled).sort();
}
function __cryptoHashBytes(value, encoding) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  return __hashBytes(value, encoding);
}
function __cryptoHashAlgorithm(algorithm) {
  if (typeof algorithm !== 'string') throw new TypeError('algorithm must be a string');
  const name = __cryptoHashFind(algorithm);
  if (!name) throw Object.assign(new TypeError('Invalid digest: ' + algorithm), { code: 'ERR_CRYPTO_INVALID_DIGEST' });
  return name;
}
function __cryptoCreateHmac(algorithm, key, options) {
  const name = __cryptoHashAlgorithm(algorithm);
  const secret = __cryptoHashBytes(__cryptoKeyInput(key), options && options.encoding);
  const chunks = [];
  let finalized = false;
  const api = {
    update(data, encoding) {
      if (finalized) throw Object.assign(new Error('Digest already called'), { code: 'ERR_CRYPTO_HASH_FINALIZED' });
      chunks.push(__hashBytes(data, encoding)); return api;
    },
    digest(encoding) {
      if (finalized) return __hashOutput(new Uint8Array(), encoding);
      const bytes = globalThis.__ttCryptoHashes('hmac-' + name, secret, Buffer.concat(chunks), 0, 0);
      finalized = true; chunks.length = 0; secret.fill(0);
      return __hashOutput(new Uint8Array(bytes), encoding);
    },
  };
  return api;
}
// crypto.hash(algorithm, data[, outputEncoding]), Node 21.7: createHash in one call.
function __cryptoOneShotEncoding(value) {
  if (value === undefined) return 'hex';
  if (typeof value !== 'string') throw Object.assign(new TypeError('The "outputEncoding" argument must be of type string'), { code: 'ERR_INVALID_ARG_TYPE' });
  if (value.toLowerCase() === 'buffer' || __hashEncoding(value)) return value;
  throw Object.assign(new TypeError("The argument 'outputEncoding' is invalid. Received '" + value + "'"), { code: 'ERR_INVALID_ARG_VALUE' });
}
function __cryptoHash(algorithm, data, outputEncoding) {
  return __createHash(algorithm).update(data).digest(__cryptoOneShotEncoding(outputEncoding));
}
const __nodeCryptoHashes = { createHmac: __cryptoCreateHmac, hash: __cryptoHash };

Object.assign(__nodeCryptoHashes, {
  getCiphers: () => ['cbc', 'ctr', 'ecb', 'gcm'].flatMap((mode) => ['128', '192', '256'].map((bits) => `aes-${bits}-${mode}`)).sort(),
  getHashes: __cryptoHashNames,
  getCurves: () => ['prime256v1', 'secp384r1', 'secp521r1'],
});
