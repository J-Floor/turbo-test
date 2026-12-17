function __cryptoPositiveInteger(value, maximum, name) {
  if (typeof value !== 'number') throw Object.assign(new TypeError(name + ' must be a number'), { code: 'ERR_INVALID_ARG_TYPE' });
  if (!Number.isInteger(value) || value < 1 || value > maximum) throw Object.assign(new RangeError(name + ' must be 1 through ' + maximum), { code: 'ERR_OUT_OF_RANGE' });
}
function __cryptoPbkdf2Options(iterations, keyLength, digest) {
  __cryptoPositiveInteger(iterations, 2147483647, 'iterations');
  __cryptoPositiveInteger(keyLength, 1048576, 'PBKDF2 keyLength');
  return __cryptoHashAlgorithm(digest);
}
function __cryptoPbkdf2(password, salt, iterations, keyLength, digest) {
  const algorithm = __cryptoPbkdf2Options(iterations, keyLength, digest);
  return Buffer.from(globalThis.__ttCryptoHashes('pbkdf2-' + algorithm, __cryptoHashBytes(password), __cryptoHashBytes(salt), iterations, keyLength));
}

const __cryptoPbkdf2Async = function pbkdf2(password, salt, iterations, keyLength, digest, callback) {
  __cryptoPbkdf2Options(iterations, keyLength, digest);
  __cryptoCheckCallback(callback);
  const derived = __cryptoPbkdf2(password, salt, iterations, keyLength, digest);
  __cryptoComplete(callback, [null, derived]);
};

function __cryptoHkdfSync(digest, ikm, salt, info, keylen) {
  const algorithm = __cryptoHashAlgorithm(digest);
  if (typeof keylen !== 'number' || !Number.isInteger(keylen) || keylen < 0) {
    throw Object.assign(new RangeError('keylen must be a non-negative integer'), { code: 'ERR_OUT_OF_RANGE' });
  }
  const ikmBytes = __cryptoHashBytes(ikm && typeof ikm.export === 'function' ? ikm.export() : ikm);
  const saltRaw = __cryptoHashBytes(salt);
  const infoBytes = __cryptoHashBytes(info);
  const hashLen = __crypto.createHash(algorithm).digest().length;
  if (keylen > 255 * hashLen) {
    throw Object.assign(new RangeError('keylen exceeds maximum for digest'), { code: 'ERR_OUT_OF_RANGE' });
  }
  const prk = __crypto.createHmac(algorithm, saltRaw.length ? saltRaw : Buffer.alloc(hashLen)).update(ikmBytes).digest();
  const out = new Uint8Array(keylen);
  let prev = Buffer.alloc(0);
  let offset = 0;
  for (let i = 1; offset < keylen; i++) {
    prev = __crypto.createHmac(algorithm, prk).update(prev).update(infoBytes).update(Buffer.from([i])).digest();
    const take = Math.min(prev.length, keylen - offset);
    out.set(prev.subarray(0, take), offset);
    offset += take;
  }
  return out.buffer;
}

const __cryptoHkdfAsync = function hkdf(digest, ikm, salt, info, keylen, callback) {
  __cryptoCheckCallback(callback);
  const derived = __cryptoHkdfSync(digest, ikm, salt, info, keylen);
  __cryptoComplete(callback, [null, derived]);
};

function __cryptoScryptParams(keylen, options) {
  if (typeof keylen !== 'number' || !Number.isInteger(keylen) || keylen < 0) {
    throw Object.assign(new RangeError('keylen must be a non-negative integer'), { code: 'ERR_OUT_OF_RANGE' });
  }
  const opts = options && typeof options === 'object' ? options : {};
  const N = opts.cost ?? opts.N ?? 16384;
  const r = opts.blockSize ?? opts.r ?? 8;
  const p = opts.parallelization ?? opts.p ?? 1;
  const maxmem = opts.maxmem ?? 32 * 1024 * 1024;
  return { N, r, p, maxmem };
}

function __cryptoScryptSync(password, salt, keylen, options) {
  const { N, r, p, maxmem } = __cryptoScryptParams(keylen, options);
  const buf = globalThis.__ttCryptoHashes('scrypt', __cryptoHashBytes(password), __cryptoHashBytes(salt), keylen, N, r, p, maxmem);
  return Buffer.from(buf);
}

const __cryptoScryptAsync = function scrypt(password, salt, keylen, options, callback) {
  if (typeof options === 'function') {
    callback = options;
    options = undefined;
  }
  __cryptoCheckCallback(callback);
  try {
    const derived = __cryptoScryptSync(password, salt, keylen, options);
    __cryptoComplete(callback, [null, derived]);
  } catch (err) {
    __cryptoComplete(callback, [err]);
  }
};
