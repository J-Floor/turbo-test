const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const util = require('node:util');
// written by make-certificates.sh; every expectation is what Node 24 says of them
const PEM = require('./certificates.json');

const { X509Certificate } = crypto;
const load = (name) => new X509Certificate(PEM[name]);
const privateKey = (name) => crypto.createPrivateKey(PEM[name + 'Key']);
const publicKey = (name) => crypto.createPublicKey(PEM[name + 'Key']);
const NAMES = Object.keys(PEM).filter((name) => !name.endsWith('Key'));

test('names keep their order, repeats and RFC 2253 escapes', () => {
  assert.equal(load('names').subject, [
    'O=Example\\, Org \\+ \\<x\\>\\; \\\\\\\\ y', 'O=Second', 'OU=\\#hash', 'L=Bücher', 'street=1 Example St', 'serialNumber=42',
    'emailAddress=root@example.com', 'DC=example', 'UID=u1', 'GN=Ann', 'SN=Lee', 'title=Dr', 'businessCategory=Private', 'jurisdictionC=GB',
    '2.3.4.5=custom', 'CN=mail.example.com',
  ].join('\n'));
  assert.equal(load('multi').subject, 'OU=multi + CN=example.com');
  assert.equal(load('leaf').issuer, 'C=GB\nST=Example County\nO=Example Org\nCN=Example Root');
});

test('subjectAltName and infoAccess quote what could be read as another name', () => {
  assert.equal(load('leaf').subjectAltName, 'DNS:www.example.com, DNS:*.example.org, DNS:f*.example.net, DNS:xn--bcher-kva.example, email:ops@example.com, URI:urn:example:service, IP Address:192.0.2.1, IP Address:2001:DB8:0:0:0:0:0:1, Registered ID:1.2.3.4');
  assert.equal(load('quoted').subjectAltName, [
    'DNS:plain.example.com', String.raw`DNS:"a.example.com\u002c DNS:b.example.com"`, 'URI:urn:example:its', String.raw`URI:"urn:example:q\\uote"`,
    String.raw`URI:"urn:example:back\\\\slash"`, 'email:a b@example.com', String.raw`DirName:"CN=Example Directory\u002cO=Example\\\u002c Org\u002cC=GB"`,
    'othername:UPN:user@example.com', 'othername:UPN:zoë@example.com', 'othername:SRVName:_ldap.example.com', 'othername:<unsupported>',
    String.raw`othername:"SmtpUTF8Mailbox:bücher\u002c x@example.com"`, 'othername:XmppAddr:me@example.com', 'othername:NAIRealm:example.com',
  ].join(', '));
  assert.equal(load('odd').subjectAltName, [
    String.raw`DNS:"a\u0000b.example"`, String.raw`DNS:"caf\u00c3\u00a9.example"`, String.raw`email:"x\u0001\u007f\"@example.com"`, 'IP Address:<invalid length=3>',
    'DirName:', 'DNS:', `URI:"urn:example:it's"`, 'X400Name:<unsupported>', 'EdiPartyName:<unsupported>', String.raw`othername:"UPN:a\u0001\"é"`, 'othername:<unsupported>',
    'Registered ID:1.2.840.113549', 'IP Address:1:203:405:607:809:A0B:C0D:E0F', 'URI:urn:example:a;b=<c>+d#e~',
  ].join(', '));
  assert.equal(load('leaf').infoAccess, 'OCSP - URI:http://ocsp.example.com/\nCA Issuers - URI:http://ca.example.com/ca.crt');
  assert.equal(load('quoted').infoAccess, [
    String.raw`CA Issuers - URI:"http://ca.example.com/a\u002cb"`, 'OCSP - URI:http://ocsp.example.com/', '1.2.3.4 - DNS:x.example.com',
    String.raw`CA Issuers - DirName:"CN=Example Directory\u002cO=Example\\\u002c Org\u002cC=GB"`,
  ].join('\n'));
  assert.deepEqual([load('root').subjectAltName, load('root').infoAccess], [undefined, undefined]);
});

test('facts: usage, ca, dates, fingerprints, serial number and algorithm', () => {
  const facts = NAMES.map((name) => { const { serialNumber, ca, signatureAlgorithm } = load(name); return [name, serialNumber, ca, signatureAlgorithm]; });
  assert.deepEqual(facts, [
    ['root', '01', true, 'sha256WithRSAEncryption'], ['leaf', 'ABCDEF0123456789ABCDEF', false, 'sha384WithRSAEncryption'], ['quoted', '80', false, 'ecdsa-with-SHA256'],
    ['names', '0', false, 'ecdsa-with-SHA512'], ['multi', '05', false, 'ecdsa-with-SHA256'], ['ed', '07', false, 'ED25519'], ['pss', '08', false, 'rsassaPss'],
    ['sha1', '09', false, 'sha1WithRSAEncryption'], ['nosign', '0A', true, 'sha224WithRSAEncryption'], ['empty', '0B', false, 'sha512WithRSAEncryption'], ['odd', '0C', false, 'sha256WithRSAEncryption'],
  ]);
  const leaf = load('leaf');
  assert.deepEqual(leaf.keyUsage, ['1.3.6.1.5.5.7.3.1', '1.3.6.1.5.5.7.3.2', '1.3.6.1.4.1.99999.1']);
  assert.deepEqual([load('root').keyUsage, leaf.issuerCertificate, leaf.signatureAlgorithmOid], [undefined, undefined, '1.2.840.113549.1.1.12']);
  for (const [text, date] of [[leaf.validFrom, leaf.validFromDate], [leaf.validTo, leaf.validToDate]]) {
    assert.match(text, /^[A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4} GMT$/);
    assert.equal(date.getTime(), Date.parse(text));
  }
  for (const [property, hash] of [['fingerprint', 'sha1'], ['fingerprint256', 'sha256'], ['fingerprint512', 'sha512']]) {
    assert.equal(leaf[property], crypto.createHash(hash).update(leaf.raw).digest('hex').toUpperCase().match(/../g).join(':'));
  }
});

test('checkHost follows wildcards and the subject rules', () => {
  const leaf = load('leaf');
  for (const [name, found, options] of [
    ['www.example.com', 'www.example.com'], ['WWW.Example.COM', 'www.example.com'], ['example.com', undefined], ['a.example.org', '*.example.org'], ['a.b.example.org', undefined],
    ['a.b.example.org', '*.example.org', { multiLabelWildcards: true }], ['a.example.org', undefined, { wildcards: false }], ['foo.example.net', 'f*.example.net'],
    ['foo.example.net', undefined, { partialWildcards: false }], ['.example.com', 'www.example.com'], ['xn--bcher-kva.example', 'xn--bcher-kva.example'], ['', undefined],
  ]) assert.equal(leaf.checkHost(name, options), found, name + JSON.stringify(options));
  // the subject's common name counts without DNS alternatives, or when asked for
  assert.equal(load('names').checkHost('mail.example.com'), 'mail.example.com');
  assert.equal(load('names').checkHost('mail.example.com', { subject: 'never' }), undefined);
  assert.equal(load('quoted').checkHost('example.com'), undefined);
  assert.equal(load('quoted').checkHost('example.com', { subject: 'always' }), 'example.com');
  assert.equal(load('quoted').checkHost('b.example.com'), undefined);
  assert.equal(load('odd').checkHost('a'), undefined);
});

test('checkEmail and checkIP', () => {
  const leaf = load('leaf');
  assert.deepEqual(['ops@example.com', 'ops@EXAMPLE.com', 'OPS@example.com', 'example.com'].map((email) => leaf.checkEmail(email)), ['ops@example.com', 'ops@EXAMPLE.com', undefined, undefined]);
  assert.equal(load('names').checkEmail('root@example.com'), 'root@example.com');
  assert.equal(load('names').checkEmail('root@example.com', { subject: 'never' }), undefined);
  assert.equal(load('quoted').checkEmail('bücher, x@example.com'), 'bücher, x@example.com');
  assert.deepEqual(['192.0.2.1', '2001:db8::1', '2001:DB8:0:0::1', '192.0.2.2', '::'].map((ip) => leaf.checkIP(ip)), ['192.0.2.1', '2001:db8::1', '2001:DB8:0:0::1', undefined, undefined]);
  assert.equal(load('odd').checkIP('1:203:405:607:809:a0b:12.13.14.15'), '1:203:405:607:809:a0b:12.13.14.15');
});

test('checkIssued, checkPrivateKey and verify', () => {
  const root = load('root');
  assert.deepEqual(NAMES.filter((name) => load(name).checkIssued(root)), ['root', 'leaf', 'nosign', 'empty', 'odd']);
  // an issuer whose key usage does not cover certificates, and a certificate that is no issuer
  assert.deepEqual([load('sha1').checkIssued(load('sha1')), load('leaf').checkIssued(load('leaf'))], [false, false]);
  for (const [name, key] of [['root', 'rsa'], ['leaf', 'ec'], ['names', 'ec384'], ['multi', 'ec521'], ['ed', 'ed'], ['pss', 'rsa']]) {
    assert.equal(load(name).checkPrivateKey(privateKey(key)), true, name);
    assert.equal(load(name).checkPrivateKey(privateKey(key === 'ed' ? 'ec' : 'ed')), false, name);
  }
  for (const [name, key] of [['root', 'rsa'], ['leaf', 'rsa'], ['quoted', 'ec'], ['names', 'ec384'], ['multi', 'ec521'], ['ed', 'ed'], ['pss', 'rsa'], ['sha1', 'rsa'], ['nosign', 'rsa'], ['empty', 'rsa']]) {
    assert.equal(load(name).verify(publicKey(key)), true, name);
    assert.equal(load(name).verify(crypto.generateKeyPairSync(key === 'rsa' ? 'rsa' : 'ec', { modulusLength: 2048, namedCurve: 'P-256' }).publicKey), false, name);
  }
  const changed = load('leaf').raw;
  changed[changed.indexOf('www.example.com') + 1] = 0x78;
  assert.equal(new X509Certificate(changed).verify(publicKey('rsa')), false);
});

test('toLegacyObject is what getPeerCertificate gives', () => {
  const leaf = load('leaf');
  const legacy = leaf.toLegacyObject();
  assert.deepEqual({ ...legacy.subject }, { CN: 'www.example.com' });
  assert.deepEqual({ ...legacy.issuer }, { C: 'GB', ST: 'Example County', O: 'Example Org', CN: 'Example Root' });
  assert.deepEqual({ ...legacy.infoAccess }, { 'OCSP - URI': ['http://ocsp.example.com/'], 'CA Issuers - URI': ['http://ca.example.com/ca.crt'] });
  assert.deepEqual([legacy.subjectaltname, legacy.ca, legacy.bits, legacy.asn1Curve, legacy.nistCurve, legacy.modulus], [leaf.subjectAltName, false, 256, 'prime256v1', 'P-256', undefined]);
  assert.deepEqual([legacy.valid_from, legacy.valid_to, legacy.ext_key_usage, legacy.serialNumber, legacy.fingerprint256], [leaf.validFrom, leaf.validTo, leaf.keyUsage, leaf.serialNumber, leaf.fingerprint256]);
  assert.deepEqual([legacy.pubkey.length, legacy.pubkey[0], legacy.raw.equals(leaf.raw)], [65, 4, true]);
  const rsa = load('root').toLegacyObject();
  assert.deepEqual([rsa.bits, rsa.exponent, rsa.modulus.length, rsa.pubkey.equals(publicKey('rsa').export({ format: 'der', type: 'spki' })), rsa.nistCurve], [2048, '0x10001', 512, true, undefined]);
  const names = load('names').toLegacyObject().subject;
  assert.deepEqual([names.O, names.L, names['2.3.4.5']], [['Example, Org + <x>; \\\\ y', 'Second'], 'Bücher', 'custom']);
  assert.deepEqual(load('quoted').toLegacyObject().infoAccess['CA Issuers - URI'], ['http://ca.example.com/a,b']);
});

test('arguments are checked, and PEM may have text around it', () => {
  const leaf = load('leaf');
  const type = { code: 'ERR_INVALID_ARG_TYPE' };
  const value = { code: 'ERR_INVALID_ARG_VALUE' };
  for (const method of ['checkHost', 'checkEmail', 'checkIP', 'checkIssued', 'checkPrivateKey', 'verify']) for (const wrong of [undefined, null, 5, {}]) assert.throws(() => leaf[method](wrong), type, method);
  for (const options of [null, 5, [], { subject: 5 }, { wildcards: 'x' }]) assert.throws(() => leaf.checkHost('a', options), type);
  assert.throws(() => leaf.checkHost('a', { subject: 'x' }), value);
  assert.throws(() => leaf.checkHost('a\0b'), value);
  assert.throws(() => leaf.checkIP('192.0.2'), value);
  assert.throws(() => leaf.verify(privateKey('rsa')), value);
  assert.throws(() => leaf.checkPrivateKey(publicKey('ec')), value);
  assert.throws(() => new X509Certificate(Buffer.alloc(4)), { code: 'ERR_OSSL_PEM_NO_START_LINE' });
  assert.equal(new X509Certificate('text\n' + PEM.leaf + 'more').fingerprint, leaf.fingerprint);
  assert.match(util.inspect(leaf), /^X509Certificate \{\n {2}subject: 'CN=www\.example\.com',\n {2}subjectAltName: 'DNS:www/);
});
