// The TLS options that need work before rustls can take them: keys behind a passphrase, PKCS#12
// bundles, and OpenSSL's cipher lists.
const __tlsPemOf = (label, der) => `-----BEGIN ${label}-----\n${Buffer.from(der).toString('base64').replace(/.{1,64}/g, '$&\n')}-----END ${label}-----\n`;
const __tlsBadDecrypt = () => Object.assign(new Error('error:1C800064:Provider routines::bad decrypt'), { library: 'Provider routines', reason: 'bad decrypt', code: 'ERR_OSSL_BAD_DECRYPT' });
// A key as PEM: text or bytes, and in a list also { pem, passphrase }.
function __tlsKeyPem(key, passphrase) {
  if (ArrayBuffer.isView(key) || key?.pem === undefined) return __tlsOpenPem(__httpsPem(key, 'key'), passphrase);
  return __tlsOpenPem(__httpsPem(key.pem, 'key'), key.passphrase ?? passphrase);
}
const __tlsKeys = (key, passphrase) => (Array.isArray(key) ? key.map((one) => __tlsKeyPem(one, passphrase)) : [__tlsOpenPem(__httpsPem(key, 'key'), passphrase)]);
function __tlsOpenPem(pem, passphrase = '') {
  const [, body] = /-----BEGIN ENCRYPTED PRIVATE KEY-----([^-]+)-----END/.exec(pem) || [];
  if (body) return __tlsPemOf('PRIVATE KEY', __tlsDecrypt(Buffer.from(body, 'base64'), passphrase, __tlsBadDecrypt));
  if (pem.includes('Proc-Type: 4,ENCRYPTED')) throw __streamError('ERR_TLS_UNSUPPORTED_OPTION', 'TLS option key is not supported in the encrypted PKCS#1 form: use PKCS#8');
  return pem;
}
// The certificates and keys of `options`, as lists of PEM strings.
function __tlsIdentity(options) {
  const { key, pfx, passphrase } = options, result = {};
  for (const name of ['ca', 'cert', 'crl']) {
    if (__httpsGiven(options[name], name)) result[name] = [options[name]].flat().map((one) => __httpsPem(one, name));
  }
  if (key) result.key = __tlsKeys(key, passphrase);
  for (const one of pfx ? [pfx].flat() : []) __tlsTakePfx(result, one, passphrase);
  return result;
}
// what an encrypted key says it is encrypted with
function __tlsCipherOf(der) {
  try { return __tlsOid(__tlsDer(__tlsDer(__tlsDer(der).content).content)); } catch { return __TLS_PBES2; }
}
function __tlsDecrypt(der, passphrase, failure) {
  try { return Buffer.from(globalThis.__ttDecryptPkcs8(der, __hashBytes(passphrase))); }
  catch { throw failure(__tlsCipherOf(der)); }
}

// ---- PKCS#12 ----
// One DER element at `at`: its tag, its content and where the next one starts.
function __tlsDer(bytes, at = 0) {
  let size = bytes[at + 1], start = at + 2;
  if (size > 128) { start += size - 128; size = bytes.readUIntBE(at + 2, size - 128); }
  if (!(start + size <= bytes.length)) throw new Error('not enough data');
  return { tag: bytes[at], content: bytes.subarray(start, start + size), next: start + size };
}
function __tlsDerList(bytes) {
  const list = [];
  for (let at = 0; at < bytes.length; at = list.at(-1).next) list.push(__tlsDer(bytes, at));
  return list;
}
// The shortest form of a length, the only one that DER allows.
function __tlsDerHead(tag, size) {
  if (size < 128) return Buffer.from([tag, size]);
  const digits = size.toString(16), bytes = Buffer.from(digits.padStart(digits.length + (digits.length % 2), '0'), 'hex');
  return Buffer.from([tag, 128 + bytes.length, ...bytes]);
}
const __tlsDerMake = (tag, ...parts) => { const content = Buffer.concat(parts); return Buffer.concat([__tlsDerHead(tag, content.length), content]); };
const __tlsInner = (element) => __tlsDer(element.content).content;
const __tlsOid = (element) => element.content.toString('hex');
const __TLS_PKCS7_ENCRYPTED = '2a864886f70d010706', __TLS_BAGS = { '2a864886f70d010c0a0101': 'key', '2a864886f70d010c0a0102': 'encryptedKey', '2a864886f70d010c0a0103': 'certificate' };
// PBES2; the ciphers of older bundles (RC2, triple DES) are not here, as in Node
const __TLS_PBES2 = '2a864886f70d01050d';
const __tlsWrongPassphrase = (cipher) => (cipher === __TLS_PBES2 ? new Error('mac verify failure') : __codecError(Error, 'ERR_CRYPTO_UNSUPPORTED_OPERATION', 'Unsupported PKCS12 PFX data'));
// The bags of one part of the bundle, which can be encrypted as a whole.
function __tlsPfxPart(part, passphrase) {
  const [type, body] = __tlsDerList(part.content);
  if (__tlsOid(type) !== __TLS_PKCS7_ENCRYPTED) return __tlsDerList(__tlsInner({ content: __tlsInner(body) }));
  const [, info] = __tlsDerList(__tlsInner(body)), [, algorithm, sealed] = __tlsDerList(info.content);
  const envelope = __tlsDerMake(0x30, __tlsDerMake(0x30, algorithm.content), __tlsDerMake(0x04, sealed.content));
  return __tlsDerList(__tlsInner({ content: __tlsDecrypt(envelope, passphrase, __tlsWrongPassphrase) }));
}
function __tlsPfxBag(found, bag, passphrase) {
  const [type, value] = __tlsDerList(bag.content), kind = __TLS_BAGS[__tlsOid(type)];
  if (kind === 'key') found.key.push(__tlsPemOf('PRIVATE KEY', value.content));
  if (kind === 'encryptedKey') found.key.push(__tlsPemOf('PRIVATE KEY', __tlsDecrypt(value.content, passphrase, __tlsWrongPassphrase)));
  if (kind === 'certificate') found.cert.push(__tlsPemOf('CERTIFICATE', __tlsInner({ content: __tlsDerList(__tlsInner(value))[1].content })));
}
function __tlsPfxBytes(bundle) {
  if (typeof bundle === 'string') return Buffer.from(bundle, 'latin1');
  if (!ArrayBuffer.isView(bundle)) throw __tlsType('pfx', 'of type string or an instance of Buffer, TypedArray, or DataView', bundle);
  return Buffer.from(bundle.buffer, bundle.byteOffset, bundle.byteLength);
}
function __tlsPfx(bundle, passphrase = '') {
  const bytes = __tlsPfxBytes(bundle);
  const found = { key: [], cert: [] };
  const [, safe] = __tlsDerList(__tlsDer(bytes).content);
  const parts = __tlsInner({ content: __tlsInner(__tlsDerList(safe.content)[1]) });
  for (const part of __tlsDerList(parts)) for (const bag of __tlsPfxPart(part, passphrase)) __tlsPfxBag(found, bag, passphrase);
  return found;
}
function __tlsOwnCertificate(key, certificates) {
  const secret = key && __crypto.createPrivateKey(key);
  return certificates.findIndex((pem) => secret && new __X509Certificate(pem).checkPrivateKey(secret));
}
// The bundle's key, its certificate and that one's chain, which is trusted as well.
function __tlsTakePfx(result, bundle, passphrase) {
  if (bundle.buf) { __tlsTakePfx(result, bundle.buf, bundle.passphrase ?? passphrase); return; }
  const { key, cert } = __tlsPfx(bundle, passphrase);
  const own = __tlsOwnCertificate(key[0], cert);
  const chain = cert.filter((pem, at) => at !== own);
  if (own >= 0) Object.assign(result, { key, cert: [cert[own], ...chain] });
  if (result.ca) result.ca = [...result.ca, ...chain];
}

// ---- ciphers ----
const __TLS_SUITES = ['TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384', 'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256', 'TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256', 'TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384',
  'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256', 'TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256'];
const __TLS_SUITES_13 = ['TLS_AES_256_GCM_SHA384', 'TLS_CHACHA20_POLY1305_SHA256', 'TLS_AES_128_GCM_SHA256'];
// OpenSSL's names for groups of ciphers, as far as the suites here belong to them
const __TLS_CIPHER_GROUPS = {
  __proto__: null, ALL: /./, DEFAULT: /./, HIGH: /./, 'TLSv1.2': /./, ECDHE: /./, EECDH: /./, kECDHE: /./, kEECDH: /./, RSA: /_RSA_/, aRSA: /_RSA_/, ECDSA: /_ECDSA_/, aECDSA: /_ECDSA_/,
  AES: /_AES_/, AESGCM: /_GCM_/, AES128: /_AES_128_/, AES256: /_AES_256_/, CHACHA20: /_CHACHA20_/, SHA256: /_SHA256$/, SHA384: /_SHA384$/,
};
// `A+B`: the ciphers in both
function __tlsCipherMatches(suite, name) {
  if (__tlsCipher(suite).name === name) return true;
  return name.split('+').every((group) => __TLS_CIPHER_GROUPS[group]?.test(suite));
}
function __tlsCipherList(names) {
  const banned = new Set(), chosen = new Set();
  const steps = { '!': (suite) => banned.add(suite), '-': (suite) => chosen.delete(suite), '+': __streamNoop };
  for (const text of names) {
    const step = steps[text[0]] ?? ((suite) => chosen.add(suite)), name = text.replace(/^[!+-]/, '');
    for (const suite of __TLS_SUITES) if (__tlsCipherMatches(suite, name)) step(suite);
  }
  return [...chosen].filter((suite) => !banned.has(suite));
}
const __tlsNoCipher = () => Object.assign(new Error('error:0A0000B9:SSL routines::no cipher match'), { library: 'SSL routines', reason: 'no cipher match', code: 'ERR_SSL_NO_CIPHER_MATCH' });
// The names of TLS 1.3 suites stand in the same list. Without one of them all of them count, and
// with nothing else only TLS 1.3 does.
function __tlsTakeCiphers(result, ciphers) {
  if (ciphers === undefined || ciphers === null) return result;
  if (typeof ciphers !== 'string') throw __tlsType('options.ciphers', 'of type string', ciphers);
  const names = ciphers.split(/[:, ]+/).filter((name) => name && name[0] !== '@');
  return names.length ? __tlsUseCiphers(result, names) : result;
}
function __tlsUseCiphers(result, names) {
  const newer = names.filter((name) => name.startsWith('TLS_')), older = names.filter((name) => !name.startsWith('TLS_'));
  const chosen = __tlsCipherList(older);
  if (!newer.every((name) => __TLS_SUITES_13.includes(name)) || (older.length && !chosen.length)) throw __tlsNoCipher();
  const suites = (newer.length ? newer : __TLS_SUITES_13).map((name) => name.replace('TLS_', 'TLS13_'));
  return { ...result, ciphers: [...suites, ...chosen], minVersion: older.length ? result.minVersion : 'TLSv1.3' };
}
