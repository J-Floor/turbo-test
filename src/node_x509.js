// Real certificate facts are parsed natively; public keys use the owned crypto registry.
const __x509Records = new WeakMap();
function __x509Input(input) {
  if (typeof input === 'string') return Buffer.from(input, 'utf8');
  if (!ArrayBuffer.isView(input)) throw __keyArgType('buffer', 'of type string or an instance of Buffer, TypedArray, or DataView', input);
  return Buffer.from(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
}
function __x509Der(input) {
  const bytes = __x509Input(input);
  if (bytes[0] === 0x30) return bytes;
  const match = /-----BEGIN ((?:X509 |TRUSTED )?CERTIFICATE)-----\s+([A-Za-z0-9+/=\s]+)-----END \1-----/.exec(new TextDecoder().decode(bytes));
  return match ? Buffer.from(match[2].replace(/\s/g, ''), 'base64') : bytes;
}
// Node reports a certificate it cannot read as text without a PEM header
function __x509Facts(der) {
  try { return globalThis.__ttX509(der); }
  catch (error) { throw Object.assign(new Error('error:0480006C:PEM routines::no start line', { cause: error }), { code: 'ERR_OSSL_PEM_NO_START_LINE' }); }
}
function __x509Pem(der) {
  const body = Buffer.from(der).toString('base64').match(/.{1,64}/g).join('\n');
  return '-----BEGIN CERTIFICATE-----\n' + body + '\n-----END CERTIFICATE-----\n';
}
function __x509Record(certificate) {
  const record = __x509Records.get(certificate);
  if (!record) throw Object.assign(new TypeError('Value of "this" must be of type X509Certificate'), { code: 'ERR_INVALID_THIS' });
  return record;
}
// a fact that is worked out once
function __x509Once(certificate, name, read) {
  const { known, parts, facts } = __x509Record(certificate);
  if (!known.has(name)) known.set(name, read(parts, facts));
  return known.get(name);
}
function __x509Fingerprint(certificate, hash) {
  return __x509Once(certificate, hash, (_, { raw }) => __crypto.createHash(hash).update(raw).digest('hex').toUpperCase().match(/../g).join(':'));
}
const __X509_FLAGS = ['wildcards', 'partialWildcards', 'multiLabelWildcards', 'singleLabelSubdomains'];
function __x509CheckOptions(options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw __keyArgType('options', 'of type object', options);
  const wrong = __X509_FLAGS.find((name) => !['undefined', 'boolean'].includes(typeof options[name]));
  if (wrong) throw __keyArgType('options.' + wrong, 'of type boolean', options[wrong]);
  __x509CheckSubject(options.subject);
  return options;
}
function __x509CheckSubject(subject = 'default') {
  if (typeof subject !== 'string') throw __keyArgType('options.subject', 'of type string', subject);
  if (!['default', 'always', 'never'].includes(subject)) throw __keyInvalidOption('subject', subject, 'is invalid');
}
function __x509InvalidName() { throw Object.assign(new TypeError('Invalid name'), { code: 'ERR_INVALID_ARG_VALUE' }); }
// OpenSSL takes one NUL at the end for a C string's, and no other
function __x509CheckName(certificate, kind, label, value, options) {
  if (typeof value !== 'string') throw __keyArgType(label, 'of type string', value);
  const checked = __x509CheckOptions(options);
  const name = value.length > 1 ? value.replace(/\0$/, '') : value;
  if (name.includes('\0')) __x509InvalidName();
  return __x509Match(__x509Record(certificate).parts, kind, name, checked);
}
function __x509Key(value, type) {
  if (!__keyRecords.has(value)) throw __keyArgType('pkey', 'an instance of KeyObject', value);
  if (value.type !== type) throw Object.assign(new TypeError("The argument 'pkey' is invalid. Received " + __util.inspect(value)), { code: 'ERR_INVALID_ARG_VALUE' });
  return value;
}
// the attributes of a name as an object: a repeated one is a list
function __x509Object(entries) {
  const object = Object.create(null);
  for (const [name, value] of entries) object[name] = name in object ? [object[name], value].flat() : value;
  return object;
}
function __x509LegacyAccess(text) {
  if (text === undefined) return undefined;
  const info = Object.create(null);
  for (const [, name, value] of text.matchAll(/([^\n:]*):([^\n]*)(?:\n|$)/g)) (info[name] ||= []).push(value[0] === '"' ? JSON.parse(value) : value);
  return info;
}
// what the legacy object says of the key, by its type
const __X509_LEGACY_KEYS = {
  rsa(key, spki) {
    const { n, e } = key.export({ format: 'jwk' });
    const exponent = BigInt('0x' + Buffer.from(e, 'base64url').toString('hex'));
    return { modulus: Buffer.from(n, 'base64url').toString('hex').toUpperCase(), bits: key.asymmetricKeyDetails.modulusLength, exponent: '0x' + exponent.toString(16), pubkey: spki };
  },
  ec(key, spki) {
    const { namedCurve } = key.asymmetricKeyDetails;
    const nistCurve = __EC_NODE_NAMES[namedCurve];
    return { bits: Number(nistCurve.slice(2)), pubkey: __ecPoint(__EC_CURVES[nistCurve], spki), asn1Curve: namedCurve, nistCurve };
  },
};
class __X509Certificate {
  constructor(buffer) {
    const facts = __x509Facts(__x509Der(buffer));
    const raw = Buffer.from(facts.raw);
    // `raw` is the caller's to change; the parts keep their own bytes
    __x509Records.set(this, { facts, parts: __x509Parts(Buffer.from(facts.raw)), raw, pem: __x509Pem(facts.raw), known: new Map() });
  }
  get raw() { return __x509Record(this).raw; }
  get serialNumber() { return __x509Record(this).facts.serialNumber; }
  get validFrom() { return __x509Record(this).facts.validFrom; }
  get validTo() { return __x509Record(this).facts.validTo; }
  get validFromDate() { return __x509Once(this, 'validFromDate', (_, facts) => new Date(facts.validFrom)); }
  get validToDate() { return __x509Once(this, 'validToDate', (_, facts) => new Date(facts.validTo)); }
  get subject() { return __x509NameLines(__x509Record(this).parts.subject, ' + ').join('\n') || undefined; }
  get issuer() { return __x509NameLines(__x509Record(this).parts.issuer, ' + ').join('\n') || undefined; }
  get subjectAltName() {
    return __x509Once(this, 'subjectAltName', ({ extensions }) => __x509AltNames(extensions)?.map(__x509GeneralName).join(', '));
  }
  get infoAccess() {
    return __x509Once(this, 'infoAccess', ({ extensions }) => __x509Access(extensions.get('1.3.6.1.5.5.7.1.1')));
  }
  // the extended key usage, in spite of the name
  get keyUsage() {
    return __x509Once(this, 'keyUsage', ({ extensions }) => __x509Items(extensions.get('2.5.29.37'), (usage) => __x509Oid(usage.body)));
  }
  get ca() { return __x509IsCa(__x509Record(this).parts.extensions); }
  get fingerprint() { return __x509Fingerprint(this, 'sha1'); }
  get fingerprint256() { return __x509Fingerprint(this, 'sha256'); }
  get fingerprint512() { return __x509Fingerprint(this, 'sha512'); }
  get signatureAlgorithm() { return __X509_SIGNATURES[__x509Record(this).parts.signatureOid]; }
  get signatureAlgorithmOid() { return __x509Record(this).parts.signatureOid; }
  // known only for the certificate of a TLS peer
  get issuerCertificate() { __x509Record(this); return undefined; }
  get publicKey() { return __x509Once(this, 'publicKey', (_, facts) => __createPublicKey({ key: facts.spki, format: 'der', type: 'spki' })); }
  checkHost(name, options = {}) { return __x509CheckName(this, __X509_HOST, 'name', name, options); }
  checkEmail(email, options = {}) { return __x509CheckName(this, __X509_EMAIL, 'email', email, options) === undefined ? undefined : email; }
  checkIP(ip) {
    if (typeof ip !== 'string') throw __keyArgType('ip', 'of type string', ip);
    const address = __x509Address(ip) || __x509InvalidName();
    const names = __x509AltNames(__x509Record(this).parts.extensions) || [];
    return names.some(({ tag, body }) => tag === 0x87 && body.equals(Buffer.from(address))) ? ip : undefined;
  }
  checkIssued(otherCert) {
    if (!__x509Records.has(otherCert)) throw __keyArgType('otherCert', 'an instance of X509Certificate', otherCert);
    return __x509Issued(__x509Record(this).parts, __x509Records.get(otherCert), otherCert.publicKey);
  }
  checkPrivateKey(pkey) { return __createPublicKey(__x509Key(pkey, 'private')).equals(this.publicKey); }
  verify(pkey) { return __x509Verified(__x509Record(this).parts, __x509Key(pkey, 'public')); }
  toString() { return __x509Record(this).pem; }
  toJSON() { return this.toString(); }
  toLegacyObject() {
    const { parts, facts, raw } = __x509Record(this);
    const named = (rdns) => __x509Object(rdns.flat().map(({ name, value }) => [name, value]));
    const key = this.publicKey;
    const about = __X509_LEGACY_KEYS[key.asymmetricKeyType]?.(key, Buffer.from(facts.spki)) || {};
    return {
      subject: named(parts.subject), issuer: named(parts.issuer), subjectaltname: this.subjectAltName, infoAccess: __x509LegacyAccess(this.infoAccess), ca: this.ca,
      modulus: about.modulus, exponent: about.exponent, pubkey: about.pubkey, bits: about.bits, valid_from: this.validFrom, valid_to: this.validTo,
      fingerprint: this.fingerprint, fingerprint256: this.fingerprint256, fingerprint512: this.fingerprint512, ext_key_usage: this.keyUsage,
      serialNumber: this.serialNumber, raw, asn1Curve: about.asn1Curve, nistCurve: about.nistCurve,
    };
  }
  [Symbol.for('nodejs.util.inspect.custom')](depth, options) {
    if (depth < 0) return this;
    const shown = {};
    for (const name of __X509_SHOWN) shown[name] = this[name];
    return 'X509Certificate ' + __util.inspect(shown, { ...options, depth: options.depth == null ? null : options.depth - 1 });
  }
}
const __X509_SHOWN = [
  'subject', 'subjectAltName', 'issuer', 'infoAccess', 'validFrom', 'validTo', 'validFromDate', 'validToDate', 'fingerprint', 'fingerprint256',
  'fingerprint512', 'keyUsage', 'serialNumber', 'signatureAlgorithm', 'signatureAlgorithmOid',
];
Object.defineProperty(__X509Certificate, 'name', { value: 'X509Certificate' });
const __nodeX509 = { X509Certificate: __X509Certificate };
