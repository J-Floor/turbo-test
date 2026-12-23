// Certificates and revocation lists that openssl does not write, built byte by byte in the folder of
// make-certificates.sh: with the keys and the issuers that are there, and a row for each.
const fs = require('node:fs');
const { createPublicKey, sign, constants } = require('node:crypto');

const size = (length) => (length < 128 ? [length] : length < 256 ? [129, length] : [130, length >> 8, length & 255]);
const der = (tag, ...parts) => { const body = Buffer.concat(parts.map((part) => Buffer.from(part))); return Buffer.concat([Buffer.from([tag, ...size(body.length)]), body]); };
const sequence = (...parts) => der(0x30, ...parts);
const oid = (text) => {
  const [first, second, ...rest] = text.split('.').map(Number);
  const digits = (number) => (number < 128 ? [number] : [...digits(number >> 7).map((one) => one | 128), number & 127]);
  return der(6, [first * 40 + second, ...rest.flatMap(digits)]);
};
const TRUE = der(1, [255]), NULL = der(5);
const wide = (text, bytes) => Buffer.concat([...text].map((letter) => { const one = Buffer.alloc(4); one.writeUInt32BE(letter.codePointAt(0)); return one.subarray(4 - bytes); }));
const attribute = (type, value, tag = 12) => der(0x31, sequence(oid(type), der(tag, value)));
const common = (value, tag) => attribute('2.5.4.3', value, tag), organization = (value, tag) => attribute('2.5.4.10', value, tag);
const mail = (value, tag) => attribute('1.2.840.113549.1.9.1', value, tag);
const extension = (type, value, critical) => sequence(oid(type), ...(critical ? [TRUE] : []), der(4, value));
const DNS = (text) => der(0x82, text), MAIL = (text) => der(0x81, text), PLACE = (text) => der(0x86, text), NAME = (...parts) => der(0xa4, sequence(...parts)), ADDRESS = (...bytes) => der(0x87, bytes);
const names = (...all) => extension('2.5.29.17', sequence(...all));
const HOST = names(DNS('localhost')), CA = extension('2.5.29.19', sequence(TRUE), true), SIGNS = extension('2.5.29.15', [3, 2, 1, 6], true);

const algorithm = (type, ...parameters) => sequence(oid(type), ...parameters);
const SHA256 = algorithm('1.2.840.10045.4.3.2'), SHA384 = algorithm('1.2.840.10045.4.3.3');
const digest = algorithm('2.16.840.1.101.3.4.2.1', NULL);
const pss = (salt) => algorithm('1.2.840.113549.1.1.10', sequence(der(0xa0, digest), der(0xa1, algorithm('1.2.840.113549.1.1.8', digest)), der(0xa2, der(2, [salt]))));
const key = (name) => fs.readFileSync(name + '.key');
function signed(contents, { by = 'authority', inner = SHA256, outer = inner, unused = 0, ...how }) {
  let signature;
  // (each signature is another one; unused bits have to be zero)
  do signature = sign('sha256', contents, { key: key(by), ...how }); while (unused && signature.at(-1) & 1);
  return sequence(contents, outer, der(3, [unused], signature));
}
const write = (file, label, bytes) => fs.writeFileSync(file, `-----BEGIN ${label}-----\n${bytes.toString('base64').replace(/.{1,64}/g, '$&\n')}-----END ${label}-----\n`);
let serial = 0;
function certificate(name, subject, issuer, holder, extensions, how = {}) {
  const contents = sequence(der(0xa0, der(2, [2])), der(2, how.serial ?? [1, ++serial >> 8, serial & 255]), how.inner ?? SHA256, sequence(...issuer), sequence(...(how.dates ?? [der(0x17, '240101000000Z'), der(0x18, '21240101000000Z')])), sequence(...subject),
    createPublicKey(key(holder)).export({ type: 'spki', format: 'der' }), der(0xa3, sequence(...extensions)));
  write(name + '.pem', 'CERTIFICATE', signed(contents, how));
  fs.copyFileSync(holder + '.key', name + '.key');
}
const row = (name, chain, ca, list = '') => fs.appendFileSync('rows', `${name}|${chain}|${ca}|${list}|\n`);
const LOCAL = [common('localhost')], ODD = [common('Odd root')];
certificate('odd', ODD, ODD, 'authority', [CA, SIGNS]);
// a peer below the plain root, with one thing that is odd
function peer(name, extensions, { subject = LOCAL, ca = 'odd', issuer = ODD, ...how } = {}) { certificate(name, subject, issuer, 'peer', extensions, how); row(name, name, ca); }

// what the constraints of a root make of the names of a peer
const tree = (base, ...range) => sequence(base, ...range);
const limits = (permitted, excluded) => extension('2.5.29.30', sequence(...(permitted ? [der(0xa0, ...permitted)] : []), ...(excluded ? [der(0xa1, ...excluded)] : [])), true);
function constrained(name, limit, extensions, subject) {
  const own = [common('R ' + name)];
  certificate('r' + name, own, own, 'authority', [CA, SIGNS, limit]);
  peer(name, extensions, { subject, issuer: own, ca: 'r' + name });
}
const text = 'a.evil.test', evil = limits(null, [tree(DNS('evil.test'))]), good = limits([tree(DNS('good.test'))]);
for (const [type, value, tag] of [['Utf8', text, 12], ['Bmp', wide(text, 2), 30], ['T61', text, 20], ['Universal', wide(text, 4), 28], ['Printable', text, 19], ['Numeric', text, 18],
  ['NulAtEnd', text + '\0', 12], ['NulInside', text + '\0.good.test', 12]]) {
  constrained('commonExcluded' + type, evil, [extension('2.5.29.14', der(4, 'id'))], [common(value, tag)]);
  constrained('commonPermitted' + type, good, [names(MAIL('a@b.test'))], [common(value, tag)]);
  constrained('commonUnused' + type, evil, [HOST], [common(value, tag)]);
}
const only = [organization('Org')], bmp = [organization(wide('ORG', 2), 30)];
constrained('directoryExcludedBmp', limits(null, [tree(NAME(...bmp))]), [HOST], [...only, ...LOCAL]);
constrained('directoryPermittedBmp', limits([tree(NAME(...bmp))]), [HOST], [...only, ...LOCAL]);
constrained('directoryPermittedNumeric', limits([tree(NAME(organization('1', 18)))]), [HOST], [organization('1', 19), ...LOCAL]);
constrained('directoryPermittedTab', limits([tree(NAME(organization('a\vb')))]), [HOST], [organization('a  b'), ...LOCAL]);
// one part of a name with two attributes, in either order
const both = (...parts) => [der(0x31, ...parts.map(([type, value]) => sequence(oid(type), der(12, value))))], A = ['2.5.4.10', 'A'], B = ['2.5.4.11', 'B'];
for (const [name, base, subject] of [['Same', both(A, B), both(A, B)], ['Turned', both(A, B), both(B, A)], ['TurnedBack', both(B, A), both(A, B)], ['Part', both(A), both(A, B)]]) {
  constrained('setExcluded' + name, limits(null, [tree(NAME(...base))]), [HOST], subject);
  constrained('setPermitted' + name, limits([tree(NAME(...base))]), [HOST], subject);
}
certificate('setRoot', both(A, B), both(A, B), 'authority', [CA, SIGNS]);
peer('setIssuerTurned', [HOST], { issuer: both(B, A), ca: 'setRoot' });
constrained('directoryUnreadable', limits(null, [tree(NAME(organization([79, 255])))]), [HOST], [...only, ...LOCAL]);
for (const [type, tag] of [['Visible', 26], ['General', 27], ['Octets', 4], ['Bits', 3]]) constrained('directoryType' + type, limits(null, [tree(NAME(organization([0, 79], tag)))]), [HOST], [...only, ...LOCAL]);
const uris = ['https://good.test/a:b', 'https://u:p@good.test:80?x', 'a:b://good.test/', 'ht tp://good.test', '://good.test', 'https://a@b@good.test/', 'https://good.test:x/', 'https://evil.test/@good.test', 'https://[::1]/', 'https:///good.test'];
uris.forEach((uri, index) => {
  constrained('uriPermitted' + index, limits([tree(PLACE('good.test'))]), [names(DNS('localhost'), PLACE(uri))]);
  constrained('uriExcluded' + index, limits(null, [tree(PLACE('good.test'))]), [names(DNS('localhost'), PLACE(uri))]);
});
const depth = (tag, value) => der(tag, [value]);
constrained('depthNone', limits([tree(DNS('localhost'), depth(0x80, 0))]), [HOST]);
constrained('depthLeast', limits([tree(DNS('localhost'), depth(0x80, 1))]), [HOST]);
constrained('depthMost', limits([tree(DNS('localhost'), depth(0x81, 5))]), [HOST]);
constrained('depthExcluded', limits(null, [tree(DNS('evil.test'), depth(0x80, 1))]), [HOST]);
constrained('depthOtherKind', limits([tree(MAIL('b.test'), depth(0x80, 1))]), [HOST]);
const mailbox = names(DNS('localhost'), der(0xa0, oid('1.3.6.1.5.5.7.8.9'), der(0xa0, der(12, 'a@b.test'))));
constrained('mailboxExcluded', limits(null, [tree(MAIL('b.test'))]), [mailbox]);
constrained('mailboxPermitted', limits([tree(MAIL('c.test'))]), [mailbox]);
constrained('mailboxAlone', limits([tree(DNS('localhost'))]), [mailbox]);
const written = (address) => [names(DNS('localhost'), MAIL(address))];
constrained('mailPermittedNothing', limits([tree(MAIL(''))]), written('a@b.test'));
constrained('mailExcludedNoHost', limits(null, [tree(MAIL('b.test'))]), written('b.test'));
constrained('mailExcludedEmpty', limits(null, [tree(MAIL('.b.test'))]), written(''));
constrained('mailSubjectType', limits(null, [tree(MAIL('c.test'))]), [HOST], [...LOCAL, mail('a@b.test', 12)]);
constrained('mailSubject', limits(null, [tree(MAIL('c.test'))]), [HOST], [...LOCAL, mail('a@b.test', 22)]);
const at = (...bytes) => [names(DNS('localhost'), ADDRESS(...bytes))];
constrained('addressExcludedShort', limits(null, [tree(ADDRESS(10, 0, 0, 0, 255, 0, 0, 0))]), at(1, 2, 3));
constrained('addressExcludedBase', limits(null, [tree(ADDRESS(10, 0, 0, 0))]), at(127, 0, 0, 1));
constrained('addressExcludedOther', limits(null, [tree(ADDRESS(10, 0, 0, 0, 255, 0, 0, 0))]), at(127, 0, 0, 1));
constrained('limitsUnreadable', extension('2.5.29.30', sequence(TRUE), true), [HOST]);

// critical identifiers, and structures with something in them that has no place there
peer('criticalSubjectKey', [HOST, extension('2.5.29.14', der(4, 'id'), true)]);
peer('criticalAuthorityKey', [HOST, extension('2.5.29.35', sequence(), true)]);
peer('authoritySerialEmpty', [HOST, extension('2.5.29.35', sequence(der(0x82)))]);
peer('authorityUnreadable', [HOST, extension('2.5.29.35', sequence(TRUE))]);
peer('namesUnreadable', [names(DNS('localhost'), der(0x80, 'x'))]);

// dates in another form than seconds and Z
const FROM = der(0x17, '240101000000Z'), TO = der(0x18, '21240101000000Z');
for (const [name, dates] of [['Offset', [FROM, der(0x17, '490101000000+0100')]], ['Fraction', [FROM, der(0x18, '21240101000000.5Z')]], ['OffsetFirst', [der(0x17, '240101000000+0100'), TO]]]) {
  peer('date' + name, [HOST], { dates });
  const own = [common('R date' + name)];
  certificate('rdate' + name, own, own, 'authority', [CA, SIGNS], { dates });
  certificate('ldate' + name, LOCAL, own, 'peer', [HOST]); row('rootDate' + name, 'ldate' + name, 'rdate' + name);
}

// the algorithm that a certificate names, and the one that signed it
peer('algorithmOutside', [HOST], { outer: SHA384 });
peer('algorithmInside', [HOST], { inner: SHA384, outer: SHA256 });
peer('algorithmBoth', [HOST], { inner: SHA384 });
peer('signatureUnusedBits', [HOST], { unused: 1 });
const RSA = [common('Odd RSA')], padding = constants.RSA_PKCS1_PSS_PADDING;
certificate('oddRsa', RSA, RSA, 'rsa2048', [CA, SIGNS], { by: 'rsa2048', inner: pss(32), padding, saltLength: 32 });
for (const [name, salt] of [['pssSalt', 32], ['pssSaltOther', 20]]) peer(name, [HOST], { issuer: RSA, ca: 'oddRsa', by: 'rsa2048', inner: pss(salt), padding, saltLength: 32 });

// revocation lists: what they speak of, and what a certificate says of where they are
const point = (...parts) => sequence(...parts), full = (...all) => der(0xa0, der(0xa0, ...all)), below = der(0xa0, der(0xa1, sequence(oid('2.5.4.3'), der(12, 'list'))));
const here = PLACE('http://a.test/list'), REASONS = der(0x81, [1, 6]);
const SERIAL = [2, 7], ROOT = [3, 7], points = (...all) => extension('2.5.29.31', sequence(...all));
certificate('listed', ODD, ODD, 'authority', [CA, SIGNS, points(point(full(here)))], { serial: ROOT });
const placed = { plain: [], placed: [points(point(full(here)))], placedReasons: [points(point(full(here), REASONS))], placedElsewhere: [points(point(full(here), der(0xa2, NAME(common('Else')))))], placedBelow: [points(point(below))] };
for (const [name, more] of Object.entries(placed)) certificate('l' + name, LOCAL, ODD, 'peer', [HOST, ...more], { serial: SERIAL });
peer('placeReasonsOnly', [HOST, points(point(REASONS))]);
const reason = (value) => extension('2.5.29.21', der(10, [value])), scope = (...parts) => [extension('2.5.29.28', sequence(...parts), true)];
const revoked = (...reasons) => sequence(der(2, SERIAL), der(0x17, '250101000000Z'), ...(reasons.length ? [sequence(...reasons)] : []));
function list(name, entries = [], extensions = [], how = {}) {
  const contents = sequence(der(2, [1]), how.inner ?? SHA256, sequence(...ODD), der(0x17, '240601000000Z'), der(0x18, '21230101000000Z'), ...(entries.length ? [sequence(...entries)] : []), ...(extensions.length ? [der(0xa0, sequence(...extensions))] : []));
  write(name + '.crl', 'X509 CRL', signed(contents, how));
}
list('whole'); list('here', [], scope(full(here))); list('below', [], scope(below)); list('empty', [], scope()); list('peersNo', [], scope(der(0x81, [0]))); list('hereRevokes', [revoked()], scope(full(here)));
list('restored', [revoked(reason(8))]); list('twice', [revoked(reason(8), reason(1))]); list('demandsReason', [sequence(der(2, [9]), der(0x17, '250101000000Z'), sequence(extension('2.5.29.21', der(10, [1]), true)))]);
list('longSerial', [sequence(der(2, [0, 5]), der(0x17, '250101000000Z'))]); list('algorithmTwo', [], [], { inner: SHA384, outer: SHA256 });
for (const [chain, file] of [['plain', 'whole'], ['plain', 'here'], ['plain', 'below'], ['plain', 'empty'], ['plain', 'peersNo'], ['plain', 'restored'], ['plain', 'twice'], ['plain', 'demandsReason'], ['plain', 'longSerial'], ['plain', 'algorithmTwo'],
  ['placed', 'whole'], ['placed', 'here'], ['placed', 'hereRevokes'], ['placed', 'below'], ['placedReasons', 'whole'], ['placedReasons', 'here'], ['placedElsewhere', 'whole'], ['placedElsewhere', 'here'], ['placedBelow', 'whole'], ['placedBelow', 'below']]) row(`list[${chain} ${file}]`, 'l' + chain, 'listed', file);
