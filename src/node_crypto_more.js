// The parts of crypto that few files use, adapted from Node's lib/internal/crypto/cipher.js,
// diffiehellman.js, keygen.js, random.js, kem.js and certificate.js. What OpenSSL computes there
// is computed here on BigInt: RSA's paddings and primitive, primes, and Diffie-Hellman groups.
(() => {
const toNumber = (bytes) => BigInt('0x0' + Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex'));
const bitsOf = (number) => (number === 0n ? 0 : number.toString(2).length);
function toBytes(number, length) {
  const hex = number.toString(16);
  return Buffer.from(hex.padStart(length === undefined ? hex.length + hex.length % 2 : length * 2, '0'), 'hex');
}
// base ** exponent % modulus; the native one is quicker, and takes odd moduli
function power(base, exponent, modulus) {
  if (modulus < 1n << 128n || modulus % 2n === 0n) return slowPower(base, exponent, modulus);
  return toNumber(globalThis.__ttRsa('power', toBytes(base % modulus), toBytes(exponent), toBytes(modulus)));
}
// four bits of the exponent at a time
function slowPower(base, exponent, modulus) {
  const table = [1n % modulus];
  for (let index = 1; index < 16; index++) table.push(table[index - 1] * base % modulus);
  let result = table[0];
  for (const digit of exponent.toString(16)) {
    for (let square = 0; square < 4; square++) result = result * result % modulus;
    if (digit !== '0') result = result * table[parseInt(digit, 16)] % modulus;
  }
  return result;
}
const randomBits = (bits) => toNumber(__secureRandomBytes(Math.ceil(bits / 8))) >> BigInt((8 - bits % 8) % 8);
function randomBelow(limit) {
  for (;;) {
    const number = randomBits(bitsOf(limit));
    if (number < limit) return number;
  }
}

// ---- primes ----
const smallPrimes = [];
function sieve() {
  for (let number = 3; smallPrimes.length < 2000; number += 2) if (smallPrimes.every((prime) => number % prime)) smallPrimes.push(number);
  return smallPrimes;
}
// whether a small prime divides it, by the remainder of a product of three, which a Number still holds exactly
function dividesSmall(number) {
  const primes = smallPrimes.length ? smallPrimes : sieve();
  for (let start = 0; start < primes.length; start += 3) {
    const some = primes.slice(start, start + 3), rest = Number(number % BigInt(some.reduce((all, prime) => all * prime)));
    for (const prime of some) if (rest % prime === 0) return number !== BigInt(prime);
  }
  return false;
}
// one round of Miller and Rabin's test of `number`, which is `odd * 2 ** twos + 1`
function witnessed(number, odd, twos, base) {
  let value = power(base, odd, number);
  if (value === 1n || value === number - 1n) return false;
  for (let round = 1; round < twos; round++) {
    value = value * value % number;
    if (value === number - 1n) return false;
  }
  return true;
}
function isPrime(number, rounds = 0) {
  if (number < 4n) return number > 1n;
  if (number % 2n === 0n || dividesSmall(number)) return false;
  return survives(number, Math.max(rounds, enoughRounds(number)));
}
const enoughRounds = (number) => (bitsOf(number) > 1024 ? 16 : 32);
// the first round finds nearly every number that is no prime
function survives(number, rounds) {
  let odd = number - 1n, twos = 0;
  while (odd % 2n === 0n) { odd /= 2n; twos++; }
  for (let round = 0; round < rounds; round++) if (witnessed(number, odd, twos, 2n + randomBelow(number - 3n))) return false;
  return true;
}
const isWanted = (number, safe) => (!safe || isPrime(number >> 1n)) && isPrime(number);
// One round for each of both numbers first: most that pass it for the half fail it for the whole.
// (the sieve has done the small divisors)
function isSievedPrime(number, safe) {
  const both = safe ? [number >> 1n, number] : [number];
  return both.every((one) => survives(one, 1)) && both.every((one) => survives(one, enoughRounds(one)));
}
// the number that times `value` leaves 1 on division by the prime
function inverseOf(value, prime) {
  let [rest, next, factor, following] = [prime, value, 0, 1];
  while (next !== 0) {
    const times = Math.floor(rest / next);
    [rest, next, factor, following] = [next, rest - times * next, following, factor - times * following];
  }
  return (factor + prime) % prime;
}
const tried = 4096;
// Marks which of `number + n * step` a small prime divides, or with `safe` divides the half of. Far
// quicker than a division for each of them.
function sieveSteps(number, step, safe) {
  const marks = new Uint8Array(tried);
  for (const prime of smallPrimes.length ? smallPrimes : sieve()) {
    const start = Number(number % BigInt(prime)), stride = Number(step % BigInt(prime));
    for (const unwanted of safe ? [0, 1] : [0]) markSteps(marks, prime, (unwanted - start + prime) % prime, stride);
  }
  return marks;
}
// the steps after which the remainder has grown by `distance`
function markSteps(marks, prime, distance, stride) {
  if (stride === 0) { if (distance === 0) marks.fill(1); return; }
  for (let at = distance * inverseOf(stride, prime) % prime; at < tried; at += prime) marks[at] = 1;
}
// a random number of `bits` bits, the two highest set, from which every `step`-th is tried
function primeFrom(bits, step, rest, safe, top) {
  let number = randomBits(bits) | top;
  number += (rest - number % step + step) % step;
  // (a small number can be one of the primes of the sieve)
  const [marks, fits] = bits > 64 ? [sieveSteps(number, step, safe), isSievedPrime] : [[], isWanted];
  for (let tries = 0; tries < tried && bitsOf(number) <= bits; tries++, number += step) if (!marks[tries] && fits(number, safe)) return number;
  return undefined;
}
function findPrime(bits, { safe, add, rem }) {
  const [most, least] = safe ? [4n, 3n] : [2n, 1n], step = add ?? most, rest = rem ?? least, top = (add === undefined ? 3n : 2n) << BigInt(bits - 2);
  // conditions that no number fulfils would never end
  for (let tries = 0; tries < 100000; tries++) {
    const prime = primeFrom(bits, step, rest, safe, top);
    if (prime !== undefined) return prime;
  }
  throw new Error('turbo-test: no prime fulfils these options');
}
function givenNumber(name, value) {
  if (typeof value === 'bigint') {
    if (value < 0n) throw __outOfRange(name, '>= 0', value);
    return value;
  }
  if (value instanceof ArrayBuffer || value instanceof SharedArrayBuffer) return toNumber(new Uint8Array(value));
  if (ArrayBuffer.isView(value)) return toNumber(value);
  throw __usageTypeError(name, name.includes('.') ? 'property' : 'argument', 'bigint or an instance of ArrayBuffer, TypedArray, Buffer, or DataView', value);
}
const checkOptions = (options) => { if (options === null || typeof options !== 'object' || Array.isArray(options)) throw __usageTypeError('options', 'argument', 'object', options); };
const checkFunction = (callback) => { if (typeof callback !== 'function') throw __usageTypeError('callback', 'argument', 'function', callback); };
const optionalNumber = (name, value) => (value === undefined ? undefined : givenNumber(name, value));
// Node's own words for an `add` or `rem` that cannot be
function checkSteps(size, add, rem) {
  const wrong = (name) => __codecError(RangeError, 'ERR_OUT_OF_RANGE', `invalid options.${name}`);
  if (add === undefined) return;
  if (bitsOf(add) > size) throw wrong('add');
  if (rem !== undefined && add <= rem) throw wrong('rem');
}
function primeOptions(size, options) {
  __integerWithin('size', size, 1, 2147483647);
  checkOptions(options);
  const { safe = false, bigint = false } = options;
  __checkBoolean('options.safe', safe);
  __checkBoolean('options.bigint', bigint);
  const add = optionalNumber('options.add', options.add), rem = optionalNumber('options.rem', options.rem);
  checkSteps(size, add, rem);
  return { size, bigint, safe, add: add || undefined, rem: add ? rem : undefined };
}
function makePrime({ size, bigint, ...options }) {
  if (size < 2 || (options.safe && size < 6 && size !== 3)) throw new Error('error:01800076:bignum routines::bits too small');
  const prime = findPrime(size, options), bytes = toBytes(prime, Math.ceil(size / 8));
  return bigint ? prime : new Uint8Array(bytes).buffer;
}
function generatePrimeSync(size, options = {}) { return makePrime(primeOptions(size, options)); }
function generatePrime(size, options, callback) {
  __integerWithin('size', size, 1, 2147483647);
  if (typeof options === 'function') [options, callback] = [{}, options];
  checkFunction(callback);
  const wanted = primeOptions(size, options);
  __cryptoResult((error, prime) => (error ? callback(error) : callback(undefined, prime)), () => makePrime(wanted));
}
function checksOf(options) {
  checkOptions(options);
  return __integerWithin('options.checks', options.checks ?? 0, 0, 2147483647);
}
function checkPrimeSync(candidate, options = {}) { return isPrime(givenNumber('candidate', candidate), checksOf(options)); }
function checkPrime(candidate, options, callback) {
  const number = givenNumber('candidate', candidate);
  if (typeof options === 'function') [options, callback] = [{}, options];
  checkFunction(callback);
  const checks = checksOf(options ?? {});
  __cryptoResult((error, prime) => (error ? callback(error) : callback(undefined, prime)), () => isPrime(number, checks));
}

// ---- RSA ----
const digest = (name, ...parts) => new Uint8Array(__hashDigest(name, Buffer.concat(parts)));
const hmac = (name, key, ...parts) => Buffer.from(globalThis.__ttCryptoHashes('hmac-' + name, key, Buffer.concat(parts), 0, 0));
const xored = (bytes, mask) => Buffer.from(bytes.map((byte, at) => byte ^ mask[at]));
const uint16 = (number) => Buffer.of(number >> 8, number & 255);
const rsaNumbers = new WeakMap();
// a key's numbers, from its JWK
function numbersOf(record) {
  let numbers = rsaNumbers.get(record);
  if (!numbers) {
    const jwk = JSON.parse(Buffer.from(globalThis.__ttRsa('export-jwk-' + record.type, record.der)).toString());
    numbers = Object.fromEntries(Object.entries(jwk).filter(([name]) => name !== 'kty').map(([name, text]) => [name, toNumber(Buffer.from(text, 'base64url'))]));
    numbers.size = Math.ceil(bitsOf(numbers.n) / 8);
    rsaNumbers.set(record, numbers);
  }
  return numbers;
}
const rsaError = (code, reason, ...stack) => __osslError(`error:${code}:rsa routines::${reason}`, ...stack);
const tooLarge = (...stack) => rsaError('0200006E', 'data too large for key size', ...stack);
const libraryError = 'error:1C880004:Provider routines::RSA lib', signError = 'error:030000EA:digital envelope routines::provider signature failure', openError = 'error:1C8000A2:Provider routines::failed to decrypt';
const badPadding = (code) => __osslError(`error:${code}`);
const publicPower = ({ n, e }, message) => power(message, e, n);
function privatePower({ p, q, dp, dq, qi }, message) {
  const first = power(message % p, dp, p), second = power(message % q, dq, q);
  return second + q * ((first - second % p + p) * qi % p);
}
function rsaRaw(numbers, run, bytes, ...stack) {
  const message = toNumber(bytes);
  if (message >= numbers.n) throw rsaError('02000084', 'data too large for modulus', ...stack);
  return toBytes(run(numbers, message), numbers.size);
}
function maskOf(name, seed, length) {
  const parts = [];
  for (let count = 0, made = 0; made < length; count++) {
    parts.push(digest(name, seed, Buffer.of(count >>> 24, count >>> 16, count >>> 8, count)));
    made += parts[count].length;
  }
  return Buffer.concat(parts).subarray(0, length);
}
const encryptPaddings = {
  // PKCS#1 v1.5: bytes that are not zero up to the first zero
  1(message, size) {
    if (message.length > size - 11) throw tooLarge();
    const fill = Buffer.from(__secureRandomBytes(size - 3 - message.length)).map((byte) => byte || 1);
    return Buffer.concat([Buffer.of(0, 2), fill, Buffer.of(0), message]);
  },
  3(message, size) { return wholeMessage(message, size); },
  4(message, size, { hash, mgf, label }) {
    const labelHash = digest(hash, label), room = size - 2 * labelHash.length - 2;
    if (message.length > room) throw tooLarge();
    const seed = __secureRandomBytes(labelHash.length), block = Buffer.concat([labelHash, Buffer.alloc(room - message.length), Buffer.of(1), message]);
    const masked = xored(block, maskOf(mgf, seed, block.length));
    return Buffer.concat([Buffer.of(0), xored(seed, maskOf(mgf, masked, seed.length)), masked]);
  },
};
function wholeMessage(message, size, ...stack) {
  if (message.length > size) throw tooLarge(...stack);
  if (message.length < size) throw rsaError('0200007A', 'data too small for key size', ...stack);
  return message;
}
// What a padding that is wrong gives instead of an error, so that nobody can tell: bytes that
// follow from the key and the message (draft-irtf-cfrg-rsa-guidance, as OpenSSL has it).
function implicitMessage({ d, size }, sealed) {
  const key = hmac('sha256', digest('sha256', toBytes(d, size)), Buffer.concat([Buffer.alloc(size - sealed.length), sealed]));
  const stream = (label, length) => {
    const parts = [];
    for (let count = 0; count * 32 < length; count++) parts.push(hmac('sha256', key, uint16(count), Buffer.from(label), uint16(length * 8 & 65535)));
    return Buffer.concat(parts).subarray(0, length);
  };
  const longest = size - 10, mask = 2 ** (32 - Math.clz32(longest)) - 1, lengths = stream('length', 256);
  let length = 0;
  for (let at = 0; at < 256; at += 2) {
    const candidate = lengths.readUInt16BE(at) & mask;
    if (candidate < longest) length = candidate;
  }
  return stream('message', size).subarray(size - length);
}
const decryptPaddings = {
  1(opened, numbers, sealed) {
    const end = opened.indexOf(0, 2), valid = opened[0] === 0 && opened[1] === 2 && end >= 10;
    return valid ? opened.subarray(end + 1) : implicitMessage(numbers, sealed);
  },
  3: (opened) => opened,
  4(opened, { size }, sealed, { hash, mgf, label }) {
    const labelHash = digest(hash, label), width = labelHash.length, masked = opened.subarray(1 + width);
    const wrong = rsaError('02000079', 'oaep decoding error');
    if (size < 2 * width + 2) throw wrong;
    const seed = xored(opened.subarray(1, 1 + width), maskOf(mgf, masked, width)), block = xored(masked, maskOf(mgf, seed, masked.length));
    const start = block.findIndex((byte, at) => at >= width && byte !== 0);
    if (opened[0] !== 0 || !block.subarray(0, width).equals(labelHash) || block[start] !== 1) throw wrong;
    return block.subarray(start + 1);
  },
};
// the first bytes of a signature's block: ones up to the first zero
function signedBlock(message, size, ...stack) {
  if (message.length > size - 11) throw tooLarge(...stack);
  return Buffer.concat([Buffer.of(0, 1), Buffer.alloc(size - 3 - message.length, 255), Buffer.of(0), message]);
}
function blockFault(block) {
  if (block[0] !== 0) return ['0200008A', 'invalid padding'];
  if (block[1] !== 1) return ['0200006A', 'block type is not 01'];
  const end = block.findIndex((byte, at) => at > 1 && byte !== 255);
  if (end < 0) return ['02000071', 'null before block missing'];
  if (block[end] !== 0) return ['02000066', 'bad fixed header decrypt'];
  return end < 10 ? ['02000067', 'bad pad byte count'] : undefined;
}
function rsaPaddings(allowed, others) {
  return (given, fallback) => {
    const padding = given || fallback;
    if (!allowed.includes(padding)) throw badPadding(others[padding] ?? others.any);
    return padding;
  };
}
const cipherPaddings = rsaPaddings([1, 3, 4], { any: '02000076:rsa routines::unknown padding type' });
const signaturePaddings = rsaPaddings([1, 3], { 5: '1C8000AA:Provider routines::invalid x931 digest', 6: '1C8000A6:Provider routines::invalid digest length', any: '1C8000A5:Provider routines::illegal or unsupported padding mode' });
function oaepHash(input, name, fallback) {
  if (input[name] === undefined) return fallback;
  __cryptoText('key.' + name, input[name]);
  const hash = __cryptoHashFind(input[name]);
  if (!hash) throw __codecError(Error, 'ERR_OSSL_EVP_INVALID_DIGEST', 'Invalid digest used');
  return hash;
}
function oaepOf(input) {
  const hash = oaepHash(input, 'oaepHash', 'sha1'), mgf = oaepHash(input, 'mgf1Hash', hash);
  return { hash, mgf, label: input.oaepLabel === undefined ? Buffer.alloc(0) : Buffer.from(__cryptoBytes('key.oaepLabel', input.oaepLabel, input.encoding)) };
}
// What an RSA function works on. An option's error comes before the key's kind is looked at.
function rsaCall(input, buffer, record) {
  const options = __keyRecords.has(input) || typeof input === 'string' || ArrayBuffer.isView(input) ? {} : input, oaep = oaepOf(options);
  const bytes = Buffer.from(__cryptoBytes('buffer', buffer, options.encoding));
  if (record.algorithm !== 'rsa') throw __osslError('error:03000096:digital envelope routines::operation not supported for this keytype');
  return { numbers: numbersOf(record), padding: options.padding, oaep, bytes };
}
const publicKeyTypes = 'string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, KeyObject, or CryptoKey';
const publicOf = (key) => __publicRecord(__keyArgument(key, 'key', publicKeyTypes));
const privateOf = (key) => __privateRecord(__keyArgument(key, 'privateKey', publicKeyTypes));
function publicEncrypt(key, buffer) {
  const { numbers, padding, oaep, bytes } = rsaCall(key, buffer, publicOf(key));
  return rsaRaw(numbers, publicPower, encryptPaddings[cipherPaddings(padding, 4)](bytes, numbers.size, oaep));
}
function privateDecrypt(key, buffer) {
  const { numbers, padding, oaep, bytes } = rsaCall(key, buffer, privateOf(key)), kind = cipherPaddings(padding, 4);
  const refused = kind === 4 ? [openError] : [];
  if (bytes.length === 0) throw rsaError('0200006F', 'data too small', ...refused);
  if (bytes.length > numbers.size) throw rsaError('0200006C', 'data greater than mod len', ...refused);
  return Buffer.from(decryptPaddings[kind](rsaRaw(numbers, privatePower, bytes, openError), numbers, bytes, oaep));
}
function privateEncrypt(key, buffer) {
  const { numbers, padding, bytes } = rsaCall(key, buffer, privateOf(key));
  const block = (signaturePaddings(padding, 1) === 1 ? signedBlock : wholeMessage)(bytes, numbers.size, signError, libraryError);
  return rsaRaw(numbers, privatePower, block, signError, libraryError);
}
function publicDecrypt(key, buffer) {
  const { numbers, padding, bytes } = rsaCall(key, buffer, publicOf(key)), kind = signaturePaddings(padding, 1);
  if (bytes.length > numbers.size) throw rsaError('0200006C', 'data greater than mod len', signError, libraryError);
  const block = rsaRaw(numbers, publicPower, bytes, signError, libraryError);
  if (kind === 3) return block;
  const fault = blockFault(block);
  if (fault) throw rsaError(...fault, signError, libraryError, 'error:02000072:rsa routines::padding check failed');
  return Buffer.from(block.subarray(block.indexOf(0, 2) + 1));
}

// ---- RSA signatures that the native code does not make: PSS and the other digests ----
const digestIds = { md5: '2a864886f70d0205', sha1: '2b0e03021a', sha224: '608648016503040204', sha256: '608648016503040201', sha384: '608648016503040202', sha512: '608648016503040203',
  'sha512-224': '608648016503040205', 'sha512-256': '608648016503040206' };
const tagged = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.of(tag, body.length), body]); };
function digestInfo(name, hash) {
  if (!digestIds[name]) return Buffer.from(hash); // MD5 and SHA-1 together have no name of their own
  return tagged(0x30, tagged(0x30, tagged(6, Buffer.from(digestIds[name], 'hex')), Buffer.of(5, 0)), tagged(4, Buffer.from(hash)));
}
// the length of the salt: as it is given, or -1 the digest's, -2 and -3 the longest, -4 the shorter of both
function pssSalt(given, width, room) {
  const longest = room - width - 2, length = { '-1': width, '-2': longest, '-3': longest, '-4': Math.min(width, longest) }[given] ?? given;
  if (length < 0 || length + width + 2 > room) throw tooLarge(signError, libraryError, 'error:0200006E:rsa routines::data too large for key size', libraryError);
  return length;
}
function checkSaltLength(length) { if (length < -4) throw __osslError('error:1C800070:Provider routines::invalid salt length'); }
const pssHash = (name, hash, salt) => Buffer.from(digest(name, Buffer.alloc(8), hash, salt));
function pssBlock(name, hash, bits, { saltLength }) {
  const room = Math.ceil(bits / 8), salt = __secureRandomBytes(pssSalt(saltLength, hash.length, room)), seal = pssHash(name, hash, salt);
  const block = Buffer.concat([Buffer.alloc(room - salt.length - hash.length - 2), Buffer.of(1), salt]);
  const masked = xored(block, maskOf(name, seal, block.length));
  masked[0] &= 255 >> (8 * room - bits);
  return Buffer.concat([masked, seal, Buffer.of(0xbc)]);
}
const pssLengthFits = (given, width, found, room) => ({ '-1': found === width, '-2': true, '-3': found === room - width - 2, '-4': true }[given] ?? found === given);
function pssMatches(name, hash, bits, { saltLength }, block) {
  const room = Math.ceil(bits / 8), width = hash.length, end = room - width - 1, spare = 255 >> (8 * room - bits);
  if (end < 1 || block.at(-1) !== 0xbc || (block[0] & ~spare) !== 0) return false;
  const seal = block.subarray(end, -1), open = xored(block.subarray(0, end), maskOf(name, seal, end));
  open[0] &= spare;
  const start = open.findIndex((byte) => byte !== 0), salt = open.subarray(start + 1);
  return open[start] === 1 && pssLengthFits(saltLength, width, salt.length, room) && pssHash(name, hash, salt).equals(seal);
}
function rsaSign(record, name, data, pss) {
  checkSaltLength(pss?.saltLength);
  const numbers = numbersOf(record), hash = digest(name, data);
  const block = pss ? pssBlock(name, hash, bitsOf(numbers.n) - 1, pss) : signedBlock(digestInfo(name, hash), numbers.size, signError, libraryError);
  return rsaRaw(numbers, privatePower, block);
}
function rsaVerify(record, name, data, signature, pss) {
  checkSaltLength(pss?.saltLength);
  const numbers = numbersOf(record), hash = digest(name, data), message = toNumber(signature);
  if (signature.length !== numbers.size || message >= numbers.n) return false;
  const opened = publicPower(numbers, message), bits = bitsOf(numbers.n) - 1;
  if (pss) return bitsOf(opened) <= 8 * Math.ceil(bits / 8) && pssMatches(name, hash, bits, pss, toBytes(opened, Math.ceil(bits / 8)));
  const block = toBytes(opened, numbers.size);
  return !blockFault(block) && block.subarray(block.indexOf(0, 2) + 1).equals(digestInfo(name, hash));
}

// ---- Diffie-Hellman ----
// The groups of RFC 2409 and RFC 3526: 2^n - 2^(n-64) - 1 + 2^64 * (floor(2^(n-130) * pi) + c),
// [n, c, the bits of a private key]
const groups = { modp1: [768, 149686], modp2: [1024, 129093], modp5: [1536, 741804, 200], modp14: [2048, 124476, 225], modp15: [3072, 1690314, 275], modp16: [4096, 240904, 325],
  modp17: [6144, 929484, 375], modp18: [8192, 4743158, 400] };
// arctan(1 / divisor) * one
function arctan(divisor, one) {
  let term = one / divisor, sum = term;
  for (let odd = 3n, sign = -1n; term; odd += 2n, sign = -sign) { term /= divisor * divisor; sum += sign * term / odd; }
  return sum;
}
const groupPrimes = {};
function groupPrime(name) {
  const [bits, correction] = groups[name].map(BigInt), one = 1n << (bits + 64n);
  // Machin's formula, with 64 bits to spare
  const pi = 4n * (4n * arctan(5n, one) - arctan(239n, one));
  return groupPrimes[name] ??= (1n << bits) - (1n << (bits - 64n)) - 1n + ((pi >> 194n) + correction << 64n);
}
// the group that a prime is of, whose safety is known
const groupOf = (prime) => Object.keys(groups).find((name) => groups[name][0] === bitsOf(prime) && groupPrime(name) === prime);
// what DH_check() of OpenSSL finds: 1 no prime, 2 no safe prime, 8 a generator that is none, 128 too small
function groupFaults(prime, generator) {
  if (groupOf(prime)) return 0;
  const faults = (generator >= prime - 1n ? 8 : 0) | (bitsOf(prime) < 512 ? 128 : 0);
  if (!isPrime(prime)) return faults | 1;
  return faults | (isPrime(prime >> 1n) ? 0 : 2);
}
const dhError = (code, reason) => __osslError(`error:${code}:Diffie-Hellman routines::${reason}`);
function safePrime(bits, generator) {
  if (bits < 512) throw __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', 'Invalid DH parameters');
  const [add, rem] = { 2: [24n, 23n], 5: [60n, 59n] }[generator] ?? [12n, 11n];
  return findPrime(bits, { safe: true, add, rem });
}
function generatorOf(generator) {
  const number = typeof generator === 'number' ? BigInt(generator) : toNumber(generator);
  if (number < 2n) throw dhError('02800065', 'bad generator');
  return number;
}
const missingKey = (kind) => __codecError(Error, 'ERR_CRYPTO_INVALID_STATE', `No ${kind} key - did you forget to generate one?`);
const operationFailed = (message) => __codecError(Error, 'ERR_CRYPTO_OPERATION_FAILED', message);
const keyLength = (size) => __codecError(RangeError, 'ERR_CRYPTO_INVALID_KEYLEN', `Supplied key is too ${size}`);
class DiffieHellmanHandle {
  #prime;
  #generator;
  #private;
  #public;
  constructor(prime, generator) { this.#prime = prime; this.#generator = generator; }
  get verifyError() { return groupFaults(this.#prime, this.#generator); }
  getPrime() {
    if (this.#prime === 0n) throw __codecError(Error, 'ERR_CRYPTO_INVALID_STATE', 'p is null');
    return toBytes(this.#prime);
  }
  getGenerator() { return toBytes(this.#generator); }
  getPublicKey() { return this.#key(this.#public, 'public'); }
  getPrivateKey() { return this.#key(this.#private, 'private'); }
  setPublicKey(bytes) { this.#public = toNumber(bytes); }
  setPrivateKey(bytes) { this.#private = toNumber(bytes); }
  #key(key, kind) {
    if (key === undefined) throw missingKey(kind);
    return toBytes(key);
  }
  // OpenSSL refuses to make a key or a secret on such a prime
  get #isTiny() { return bitsOf(this.#prime) < 512; }
  #makePrivate() {
    const bits = groups[groupOf(this.#prime)]?.[2];
    return bits ? randomBits(bits) | 1n << BigInt(bits - 1) : 1n + randomBelow(this.#prime - 2n);
  }
  generateKeys() {
    if ((this.#private === undefined && this.#isTiny) || this.#prime % 2n === 0n || this.#generator % this.#prime === 0n) throw operationFailed('Key generation failed');
    this.#private ??= this.#makePrivate();
    this.#public = power(this.#generator, this.#private, this.#prime);
    return this.getPublicKey();
  }
  computeSecret(bytes) {
    const theirs = toNumber(bytes);
    if (theirs < 2n) throw keyLength('small');
    if (theirs >= this.#prime - 1n) throw keyLength('large');
    if (this.#private === undefined || this.#isTiny) throw operationFailed('Failed to compute shared secret');
    return toBytes(power(theirs, this.#private, this.#prime), Math.ceil(bitsOf(this.#prime) / 8));
  }
}
Object.defineProperty(DiffieHellmanHandle, 'name', { value: 'DiffieHellman' });
const encoded = (bytes, encoding) => (encoding && encoding !== 'buffer' ? bytes.toString(encoding) : bytes);
const sizeTypes = 'one of type number or string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView';
const isBytes = (value) => ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof SharedArrayBuffer;
const mustBe = (name, value) => Object.assign(new TypeError(`The "${name}" argument must be ${sizeTypes}.${__usageReceived(value)}`), { code: 'ERR_INVALID_ARG_TYPE' });
// a number as it is, else its bytes
function sizeOrBytes(name, value, encoding) {
  if (typeof value === 'number') return __integerWithin(name, value, -2147483648, 2147483647) + 0;
  if (typeof value !== 'string' && !isBytes(value)) throw mustBe(name, value);
  return __cryptoBytes(name, value, encoding || undefined);
}
function openGroup(target, handle) {
  target[__cryptoHandle] = handle;
  Object.defineProperty(target, 'verifyError', { value: handle.verifyError, enumerable: true });
}
function DiffieHellman(sizeOrKey, keyEncoding, generator, genEncoding) {
  if (!(this instanceof DiffieHellman)) return new DiffieHellman(sizeOrKey, keyEncoding, generator, genEncoding);
  // the encoding of the prime may be left out
  const given = !keyEncoding || keyEncoding === 'buffer' || Buffer.isEncoding(keyEncoding) ? [keyEncoding, generator, genEncoding] : [undefined, keyEncoding, generator];
  openGroup(this, new DiffieHellmanHandle(...groupNumbers(sizeOrKey, ...given)));
}
function groupNumbers(sizeOrKey, encoding, generator, generatorEncoding) {
  const size = sizeOrBytes('sizeOrKey', sizeOrKey, encoding), base = sizeOrBytes('generator', generator || 2, generatorEncoding);
  if (typeof size !== 'number') return [toNumber(size), generatorOf(base)];
  if (typeof base !== 'number') throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Second argument must be an int32');
  if (size < 2) throw dhError('0280007E', 'modulus too small');
  const number = generatorOf(base);
  return [safePrime(size, number), number];
}
function DiffieHellmanGroup(name) {
  if (!(this instanceof DiffieHellmanGroup)) return new DiffieHellmanGroup(name);
  if (typeof name !== 'string') throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Group name must be a string');
  if (!Object.hasOwn(groups, name.toLowerCase())) throw __codecError(Error, 'ERR_CRYPTO_UNKNOWN_DH_GROUP', 'Unknown DH group');
  openGroup(this, new DiffieHellmanHandle(groupPrime(name.toLowerCase()), 2n));
}
Object.assign(DiffieHellman.prototype, {
  generateKeys: function dhGenerateKeys(encoding) { return encoded(this[__cryptoHandle].generateKeys(), encoding); },
  computeSecret: function dhComputeSecret(key, inEnc, outEnc) { return encoded(this[__cryptoHandle].computeSecret(__cryptoBytes('key', key, inEnc)), outEnc); },
  getPrime: function dhGetPrime(encoding) { return encoded(this[__cryptoHandle].getPrime(), encoding); },
  getGenerator: function dhGetGenerator(encoding) { return encoded(this[__cryptoHandle].getGenerator(), encoding); },
  getPublicKey: function dhGetPublicKey(encoding) { return encoded(this[__cryptoHandle].getPublicKey(), encoding); },
  getPrivateKey: function dhGetPrivateKey(encoding) { return encoded(this[__cryptoHandle].getPrivateKey(), encoding); },
});
Object.assign(DiffieHellmanGroup.prototype, DiffieHellman.prototype);
Object.assign(DiffieHellman.prototype, {
  setPublicKey: function setPublicKey(key, encoding) { this[__cryptoHandle].setPublicKey(__cryptoBytes('key', key, encoding)); return this; },
  setPrivateKey: function setPrivateKey(key, encoding) { this[__cryptoHandle].setPrivateKey(__cryptoBytes('key', key, encoding)); return this; },
});
const createDiffieHellman = (...args) => new DiffieHellman(...args);
const createDiffieHellmanGroup = (name) => new DiffieHellmanGroup(name);

// ---- secret keys ----
function secretBytes(type, options) {
  __cryptoText('type', type);
  checkOptions(options);
  const { length } = options;
  if (type === 'hmac') return __integerWithin('options.length', length, 8, 2147483647) >> 3;
  if (type !== 'aes') throw __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'type' must be a supported key type. Received ${__util.inspect(type)}`);
  if (![128, 192, 256].includes(length)) throw __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.length' must be one of: 128, 192, 256. Received ${__util.inspect(length)}`);
  return length / 8;
}
const generateKeySync = (type, options) => __createSecretKey(__secureRandomBytes(secretBytes(type, options)));
function generateKey(type, options, callback) {
  if (typeof options === 'function') [options, callback] = [undefined, options];
  checkFunction(callback);
  const size = secretBytes(type, options);
  __cryptoResult(callback, () => __createSecretKey(__secureRandomBytes(size)));
}

// ---- getCipherInfo: the ciphers of createCipheriv() ----
const cipherNumbers = { 128: { ecb: 418, cbc: 419, ctr: 904, gcm: 895 }, 192: { ecb: 422, cbc: 423, ctr: 905, gcm: 898 }, 256: { ecb: 426, cbc: 427, ctr: 906, gcm: 901 } };
const cipherOf = (bits, mode) => ({ mode, name: mode === 'gcm' ? `id-aes${bits}-gcm` : `aes-${bits}-${mode}`, nid: cipherNumbers[bits][mode], blockSize: mode === 'gcm' || mode === 'ctr' ? 1 : 16,
  ivLength: { gcm: 12, ecb: 0 }[mode] ?? 16, keyLength: bits / 8 });
function findCipher(nameOrNid) {
  if (typeof nameOrNid === 'number') {
    const all = Object.keys(cipherNumbers).flatMap((bits) => Object.keys(cipherNumbers[bits]).map((mode) => cipherOf(Number(bits), mode)));
    return all.find(({ nid }) => nid === nameOrNid);
  }
  const [, bits, mode = 'cbc'] = __aesBlockName.exec(nameOrNid) ?? /^(?:aes-|id-aes)(\d+)-(gcm)$/i.exec(nameOrNid) ?? [];
  return cipherNumbers[bits] && cipherOf(Number(bits), mode.toLowerCase());
}
const cipherNumber = (options, name) => (options[name] === undefined ? undefined : __integerWithin('options.' + name, options[name], -2147483648, 2147483647) + 0);
function getCipherInfo(nameOrNid, options) {
  if (typeof nameOrNid !== 'string' && typeof nameOrNid !== 'number') throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "nameOrNid" argument must be one of type string or number.${__usageReceived(nameOrNid)}`);
  if (typeof nameOrNid === 'number') __integerWithin('nameOrNid', nameOrNid, -2147483648, 2147483647);
  if (options !== undefined) checkOptions(options);
  const wanted = options ?? {}, keySize = cipherNumber(wanted, 'keyLength'), ivSize = cipherNumber(wanted, 'ivLength'), info = findCipher(nameOrNid);
  return info && fittingCipher(info, keySize, ivSize);
}
function fittingCipher(info, keySize = info.keyLength, ivSize = info.ivLength) {
  // GCM takes an IV of any length
  if (keySize !== info.keyLength || (ivSize !== info.ivLength && info.mode !== 'gcm')) return undefined;
  const { ivLength, keyLength: size, ...rest } = info;
  return ivSize ? { ...rest, ivLength: ivSize, keyLength: size } : { ...rest, keyLength: size };
}

// ---- a secret for the holder of a key: RSA (SP 800-56B) and DHKEM (RFC 9180) ----
const rsaKem = {
  seal(record) {
    const numbers = numbersOf(record), secret = 2n + randomBelow(numbers.n - 3n);
    return [toBytes(secret, numbers.size), toBytes(publicPower(numbers, secret), numbers.size)];
  },
  open(record, sealed) {
    const numbers = numbersOf(record), message = toNumber(sealed);
    if (sealed.length !== numbers.size || message < 2n || message >= numbers.n - 1n) throw new Error('not a sealed secret');
    return toBytes(privatePower(numbers, message), numbers.size);
  },
};
const label = Buffer.from('HPKE-v1');
// by the length of a point: the id of the KEM, the hash and the length of the secret
const curveKems = { 32: [0x20, 'sha256', 32], 65: [0x10, 'sha256', 32], 97: [0x11, 'sha384', 48], 133: [0x12, 'sha512', 64] };
function kemSecret(shared, sealed, mine) {
  const [id, hash, length] = curveKems[mine.length], suite = Buffer.concat([label, Buffer.from('KEM'), uint16(id)]);
  const key = hmac(hash, Buffer.alloc(0), suite, Buffer.from('eae_prk'), shared);
  return hmac(hash, key, uint16(length), suite, Buffer.from('shared_secret'), sealed, mine, Buffer.of(1)).subarray(0, length);
}
const pointSizes = [133, 97, 65];
// a public key's point, and the bytes of its SPKI before that
function pointOf({ der, algorithm }) {
  const size = algorithm === 'x25519' ? 32 : pointSizes.find((length) => der.length > length && der.at(-length) === 4 && der.at(-length - 1) === 0);
  return { point: Buffer.from(der.subarray(-size)), before: Buffer.from(der.subarray(0, -size)) };
}
const publicPart = (record) => __keyRecords.get(__publicFromRecord(record));
const curveKem = {
  seal(record) {
    const { point, before } = pointOf(record);
    const pair = record.algorithm === 'x25519' ? __generateKeyPairSync('x25519') : __generateKeyPairSync('ec', { namedCurve: __ecCurve(record.der).node });
    const sealed = pointOf(__keyRecords.get(pair.publicKey)).point;
    const theirs = Buffer.concat([before, point]);
    return [kemSecret(__dhShared(__keyRecords.get(pair.privateKey), theirs), sealed, point), sealed];
  },
  open(record, sealed) {
    const { point, before } = pointOf(publicPart(record));
    if (sealed.length !== point.length) throw new Error('not a sealed secret');
    return kemSecret(__dhShared(record, Buffer.concat([before, sealed])), sealed, point);
  },
};
const kems = { rsa: rsaKem, ec: curveKem, x25519: curveKem };
function withKem(name, record, run) {
  const failed = () => __codecError(Error, 'ERR_CRYPTO_OPERATION_FAILED', `Failed to perform ${name}`), kem = kems[record.algorithm];
  if (!kem) throw failed();
  try { return run(kem); } catch { throw failed(); }
}
function encapsulate(key, callback) {
  __cryptoOptionalCallback(callback);
  const record = __publicRecord(__keyArgument(key));
  return __cryptoResult(callback, () => {
    const [sharedKey, ciphertext] = withKem('encapsulation', record, (kem) => kem.seal(record));
    return { sharedKey, ciphertext };
  });
}
function decapsulate(key, ciphertext, callback) {
  __cryptoOptionalCallback(callback);
  const record = __privateRecord(__keyArgument(key)), sealed = Buffer.from(__cryptoBytes('ciphertext', ciphertext));
  return __cryptoResult(callback, () => withKem('decapsulation', record, (kem) => kem.open(record, sealed)));
}

// ---- Certificate: a public key and a text, signed (SPKAC) ----
// the DER element at `at`: its content, and the whole of it
function element(bytes, at) {
  const first = bytes[at + 1], more = first < 128 ? 0 : first & 127, length = more ? bytes.readUIntBE(at + 2, more) : first, start = at + 2 + more;
  if (more > 4 || start + length > bytes.length) throw new Error('not DER');
  return { tag: bytes[at], content: bytes.subarray(start, start + length), whole: bytes.subarray(at, start + length), end: start + length };
}
function elements(bytes) {
  const list = [];
  for (let at = 0; at < bytes.length;) { list.push(element(bytes, at)); at = list.at(-1).end; }
  return list;
}
const signatureHashes = { '2a864886f70d010104': 'md5', '2a864886f70d010105': 'sha1', '2a864886f70d01010b': 'sha256', '2a864886f70d01010c': 'sha384', '2a864886f70d01010d': 'sha512',
  '2a8648ce3d0401': 'sha1', '2a8648ce3d040302': 'sha256', '2a8648ce3d040303': 'sha384', '2a8648ce3d040304': 'sha512' };
function readSpkac(spkac, encoding) {
  const text = Buffer.from(__cryptoBytes('spkac', spkac, encoding)).toString('latin1').replace(/\s+$/, '');
  try {
    const [signed, algorithm, signature] = elements(element(Buffer.from(text, 'base64'), 0).content), [key, challenge] = elements(signed.content);
    return { signed: signed.whole, hash: signatureHashes[elements(algorithm.content)[0].content.toString('hex')], signature: signature.content.subarray(1), key: key.whole, challenge: challenge.content };
  } catch { return undefined; }
}
const publicKeyOf = ({ key }) => __createPublicKey({ key, format: 'der', type: 'spki' });
function verifySpkac(spkac, encoding) {
  const parts = readSpkac(spkac, encoding);
  try { return Boolean(parts) && __verifyOneShot(parts.hash, parts.signed, publicKeyOf(parts), parts.signature); } catch { return false; }
}
function exportPublicKey(spkac, encoding) {
  const parts = readSpkac(spkac, encoding);
  try { return parts ? Buffer.from(publicKeyOf(parts).export({ type: 'spki', format: 'pem' })) : ''; } catch { return ''; }
}
function exportChallenge(spkac, encoding) {
  const parts = readSpkac(spkac, encoding);
  return parts ? Buffer.from(parts.challenge) : '';
}
function Certificate() { if (!(this instanceof Certificate)) return new Certificate(); }
Object.assign(Certificate.prototype, { verifySpkac, exportPublicKey, exportChallenge });
Object.assign(Certificate, { exportChallenge, exportPublicKey, verifySpkac });

// ---- PKCS#12: over the reader of node:tls (src/node_tls_secrets.js) ----
const repeated = (bytes, block) => Buffer.alloc(Math.ceil(bytes.length / block) * block, bytes);
// the key of the bundle's MAC (RFC 7292, appendix B)
function bundleKey(hash, password, salt, rounds, length) {
  const block = __digestSizes[hash] > 32 ? 128 : 64, one = 1n, limit = one << BigInt(block * 8);
  let input = Buffer.concat([repeated(salt, block), repeated(password, block)]);
  const parts = [];
  for (let made = 0; made < length; made += parts.at(-1).length) {
    let part = digest(hash, Buffer.alloc(block, 3), input);
    for (let round = 1; round < rounds; round++) part = digest(hash, part);
    parts.push(part);
    const step = toNumber(repeated(Buffer.from(part), block).subarray(0, block)) + one;
    const next = [];
    for (let at = 0; at < input.length; at += block) next.push(toBytes((toNumber(input.subarray(at, at + block)) + step) % limit, block));
    input = Buffer.concat(next);
  }
  return Buffer.concat(parts).subarray(0, length);
}
// a password there is UTF-16 in big-endian order, with a zero at its end
const bundlePassword = (text) => Buffer.from(text + '\0', 'utf16le').swap16();
function checkBundle(bytes, passphrase) {
  const [, safe, mac] = elements(element(bytes, 0).content);
  if (!mac) return;
  const [info, salt, rounds] = elements(mac.content), [algorithm, wanted] = elements(info.content), oid = elements(algorithm.content)[0].content.toString('hex');
  const hash = Object.keys(digestIds).find((name) => digestIds[name] === oid) ?? __keyUnsupported('The MAC ' + oid + ' of a PKCS#12 bundle');
  const data = element(element(elements(safe.content)[1].content, 0).whole, 0).content, times = rounds ? Number(toNumber(rounds.content)) : 1;
  const passwords = [bundlePassword(passphrase), ...(passphrase === '' ? [Buffer.alloc(0)] : [])];
  if (passwords.some((password) => hmac(hash, bundleKey(hash, password, salt.content, times, wanted.content.length), data).equals(wanted.content))) return;
  throw Object.assign(new Error('error:11800071:PKCS12 routines::mac verify failure'), { library: 'PKCS12 routines', reason: 'mac verify failure', code: 'ERR_OSSL_PKCS12_MAC_VERIFY_FAILURE' });
}
function bundlePassphrase({ passphrase }) {
  if (passphrase === undefined) return '';
  const text = Buffer.from(__cryptoBytes('options.passphrase', passphrase, 'utf8')).toString();
  if (text.includes('\0')) throw __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.passphrase' must not contain null bytes. Received ${__util.inspect(passphrase)}`);
  return text;
}
function openBundle(bytes, passphrase) {
  try { elements(element(bytes, 0).content)[1].content.at(0); } catch { throw __codecError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'Input is not a valid PKCS#12 structure'); }
  checkBundle(bytes, passphrase);
  // (the passphrase is the bundle's, or the bundle has no MAC that says so)
  try { return __tlsPfx(bytes, passphrase); } catch (error) {
    if (error.code !== 'ERR_CRYPTO_UNSUPPORTED_OPERATION') throw __tlsBadDecrypt();
    throw __codecError(Error, error.code, 'PKCS#12 bundle uses an unsupported algorithm; it may require the OpenSSL legacy provider');
  }
}
function parsePKCS12(bundle, options = {}) {
  if (!isBytes(bundle)) throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "bundle" argument must be an instance of ArrayBuffer, TypedArray, DataView, or Buffer.${__usageReceived(bundle)}`);
  checkOptions(options);
  const { key, cert } = openBundle(Buffer.from(__cryptoBytes('bundle', bundle)), bundlePassphrase(options)), own = __tlsOwnCertificate(key[0], cert);
  const certificates = cert.map((pem) => new __crypto.X509Certificate(pem));
  return { privateKey: key[0] ? __crypto.createPrivateKey(key[0]) : null, certificate: certificates[own] ?? null, additionalCertificates: certificates.filter((_, at) => at !== own) };
}

// ---- UUIDs in the order of time (RFC 9562) ----
function randomUUIDv7(options) {
  if (options !== undefined) checkOptions(options);
  __checkBoolean('options.disableEntropyCache', options?.disableEntropyCache ?? false);
  const bytes = __secureRandomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = bytes[6] & 15 | 0x70;
  bytes[8] = bytes[8] & 63 | 0x80;
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}

for (const type of [DiffieHellman, DiffieHellmanGroup, Certificate]) Object.defineProperty(type.prototype, 'constructor', { enumerable: false });
return { publicEncrypt, publicDecrypt, privateEncrypt, privateDecrypt, rsaSign, rsaVerify, generatePrime, generatePrimeSync, checkPrime, checkPrimeSync, DiffieHellman, DiffieHellmanGroup,
  createDiffieHellman, createDiffieHellmanGroup, generateKey, generateKeySync, getCipherInfo, encapsulate, decapsulate, Certificate, parsePKCS12, randomUUIDv7 };
})()
