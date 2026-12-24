// Certificate checks as OpenSSL makes them: host names, mailboxes, addresses, issuer and signature.
const __x509Lower = (text) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
// `.example.com` as the subject matches a longer name that ends in it, one label more with `single`
function __x509Suffix(pattern, subject, options) {
  if (subject.length < 2 || subject[0] !== '.' || pattern.length <= subject.length) return pattern;
  const cut = pattern.length - subject.length;
  const stops = options.singleLabelSubdomains ? /[\0.]/ : /\0/;
  return stops.test(pattern.slice(0, cut)) ? pattern : pattern.slice(cut);
}
function __x509SameText(pattern, subject, options) {
  const end = __x509Suffix(pattern, subject, options);
  return !end.includes('\0') && __x509Lower(end) === __x509Lower(subject);
}
// the position of a wildcard in the first of at least three valid labels, or -1
function __x509Star(pattern, options) {
  const labels = pattern.split('.');
  if (labels.length < 3 || !labels.every((label) => /^(?!-)[A-Za-z0-9*-]+(?<!-)$/.test(label))) return -1;
  const star = pattern.indexOf('*');
  if (star < 0 || pattern.indexOf('*', star + 1) >= 0 || star >= labels[0].length) return -1;
  return __x509StarFits(labels[0], options) ? star : -1;
}
function __x509StarFits(label, options) {
  if (label === '*') return true;
  return options.partialWildcards !== false && !/^xn--/i.test(label) && (label.startsWith('*') || label.endsWith('*'));
}
function __x509Wildcard(pattern, star, subject, options) {
  const head = pattern.slice(0, star); const tail = pattern.slice(star + 1);
  const end = subject.length - tail.length;
  if (end < star || __x509Lower(subject.slice(0, star)) !== __x509Lower(head) || __x509Lower(subject.slice(end)) !== __x509Lower(tail)) return false;
  const whole = star === 0 && tail[0] === '.';
  if (!whole && /^xn--/i.test(subject)) return false;
  return __x509WildcardTakes(subject.slice(star, end), whole, options);
}
function __x509WildcardTakes(part, whole, options) {
  if (whole && part === '') return false;
  return part === '*' || (whole && options.multiLabelWildcards ? /^[A-Za-z0-9.-]*$/ : /^[A-Za-z0-9-]*$/).test(part);
}
function __x509HostMatches(pattern, subject, options) {
  const plain = options.wildcards === false || (subject.length > 1 && subject[0] === '.');
  const star = plain ? -1 : __x509Star(pattern, options);
  return star < 0 ? __x509SameText(pattern, subject, options) : __x509Wildcard(pattern, star, subject, options);
}
// a mailbox: the domain in any case, the local part exactly
function __x509EmailMatches(pattern, subject) {
  const at = Math.max(pattern.lastIndexOf('@'), subject.lastIndexOf('@'));
  if (pattern.length !== subject.length) return false;
  if (at <= 0) return pattern === subject;
  return pattern.slice(0, at) === subject.slice(0, at) && __x509Lower(pattern.slice(at)) === __x509Lower(subject.slice(at));
}
// what each check compares: its GeneralName tag, the subject attribute that may stand in, the rule
const __X509_HOST = { tag: 2, attribute: '2.5.4.3', matches: __x509HostMatches };
const __X509_EMAIL = { tag: 1, attribute: '1.2.840.113549.1.9.1', matches: __x509EmailMatches };
function __x509Mailbox(item) {
  const { oid, text } = __x509OtherName(item);
  return oid === '1.3.6.1.5.5.7.8.9' && text.tag === 12 ? text.body.toString('latin1') : undefined;
}
// the subjectAltNames a check reads, as bytes
function __x509Candidates(extensions, kind) {
  const names = __x509AltNames(extensions) || [];
  return names.map((item) => {
    if ((item.tag & 31) === kind.tag) return item.body.toString('latin1');
    return kind === __X509_EMAIL && item.tag === 0xa0 ? __x509Mailbox(item) : undefined;
  }).filter((name) => name !== undefined);
}
// the name in the certificate that `subject` matches; the subject's own only without alternatives
function __x509Match(parts, kind, subject, options) {
  const bytes = Buffer.from(subject).toString('latin1');
  const fits = (name) => name !== '' && kind.matches(name, bytes, options);
  const names = __x509Candidates(parts.extensions, kind);
  const found = names.find(fits);
  if (found !== undefined) return found;
  const skip = options.subject === 'never' || (names.length > 0 && options.subject !== 'always');
  if (skip) return undefined;
  const own = parts.subject.flat().filter(({ oid }) => oid === kind.attribute).map(({ value }) => Buffer.from(value).toString('latin1'));
  return own.find(fits);
}
function __x509Ipv4(text) {
  const match = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.exec(text);
  const bytes = match ? match.slice(1).map(Number) : [256];
  return bytes.every((byte) => byte < 256) ? bytes : undefined;
}
function __x509Ipv6Half(text) {
  if (text === '') return [];
  const groups = text.split(':');
  const last = groups[groups.length - 1].includes('.') ? __x509Ipv4(groups.pop()) : [];
  if (!last || !groups.every((group) => /^[0-9a-fA-F]{1,4}$/.test(group))) return undefined;
  return [...groups.flatMap((group) => [parseInt(group, 16) >> 8, parseInt(group, 16) & 255]), ...last];
}
function __x509Ipv6(text) {
  const halves = text.split('::').map(__x509Ipv6Half);
  if (halves.length > 2 || halves.includes(undefined)) return undefined;
  const missing = 16 - halves.flat().length;
  if (halves.length === 1) return missing === 0 ? halves[0] : undefined;
  return missing > 0 ? [...halves[0], ...new Array(missing).fill(0), ...halves[1]] : undefined;
}
function __x509Address(text) { return text.includes(':') ? __x509Ipv6(text) : __x509Ipv4(text); }
// names compare without case and without extra spaces, whatever their string types
function __x509Canonical(rdns) {
  const attribute = ({ oid, value }) => oid + '=' + __x509Lower(value).trim().replace(/\s+/g, ' ');
  return JSON.stringify(rdns.map((rdn) => rdn.map(attribute).sort()));
}
// the authority key identifier, where both certificates have what it names
function __x509AuthorityFits(parts, issuer) {
  const authority = __x509Items(parts.extensions.get('2.5.29.35')) || [];
  const own = issuer.parts.extensions.get('2.5.29.14');
  return authority.every(({ tag, body }) => {
    if (tag === 0x80) return !own || __derRead(own, 0).body.equals(body);
    if (tag === 0x82) return body.length > 0 && BigInt('0x' + body.toString('hex')) === BigInt('0x' + issuer.facts.serialNumber);
    return __x509AuthorityName(body, issuer);
  });
}
function __x509AuthorityName(names, issuer) {
  const directory = __derChildren(names).find((name) => name.tag === 0xa4);
  return !directory || __x509Canonical(__x509Name(__derRead(directory.body, 0))) === __x509Canonical(issuer.parts.issuer);
}
// how each signature algorithm verifies: the type of key, and the digest
const __X509_VERIFIERS = {
  '1.2.840.113549.1.1.5': ['rsa', 'sha1'], '1.2.840.113549.1.1.11': ['rsa', 'sha256'], '1.2.840.113549.1.1.12': ['rsa', 'sha384'],
  '1.2.840.113549.1.1.13': ['rsa', 'sha512'], '1.2.840.113549.1.1.14': ['rsa', 'sha224'], '1.2.840.113549.1.1.10': ['rsa', 'pss'],
  '1.2.840.10045.4.1': ['ec', 'sha1'], '1.2.840.10045.4.3.1': ['ec', 'sha224'], '1.2.840.10045.4.3.2': ['ec', 'sha256'],
  '1.2.840.10045.4.3.3': ['ec', 'sha384'], '1.2.840.10045.4.3.4': ['ec', 'sha512'], '1.3.101.112': ['ed25519', null],
};
function __x509Issued(parts, issuer, issuerKey) {
  if (__x509Canonical(parts.issuer) !== __x509Canonical(issuer.parts.subject) || !__x509AuthorityFits(parts, issuer)) return false;
  const [algorithm] = __X509_VERIFIERS[parts.signatureOid] || [];
  return algorithm === issuerKey.asymmetricKeyType && __x509MaySign(issuer.parts.extensions);
}
const __X509_DIGESTS = { '1.3.14.3.2.26': 'sha1', '2.16.840.1.101.3.4.2.4': 'sha224', '2.16.840.1.101.3.4.2.1': 'sha256', '2.16.840.1.101.3.4.2.2': 'sha384', '2.16.840.1.101.3.4.2.3': 'sha512' };
// RSASSA-PSS-params: the digest, which MGF1 must share, and the salt's length
function __x509PssTerms(parameters) {
  const fields = Object.fromEntries(__derChildren(parameters.body).map(({ tag, body }) => [tag & 31, __derRead(body, 0)]));
  const digest = (item) => (item ? __X509_DIGESTS[__x509Oid(__derChildren(item.body)[0].body)] : 'sha1');
  const hash = digest(fields[0]);
  const salt = fields[2] ? parseInt(fields[2].body.toString('hex'), 16) : 20;
  return hash && digest(fields[1] && __derChildren(fields[1].body)[1]) === hash ? { hash, salt } : undefined;
}
function __x509VerifyPss(parts, key) {
  const terms = __x509PssTerms(parts.parameters);
  if (!terms) __keyUnsupported('This RSASSA-PSS certificate signature');
  return globalThis.__ttWebCrypto('pss-verify', terms.hash, key.der, parts.signed, parts.signature, terms.salt);
}
function __x509Verified(parts, key) {
  const [algorithm, digest] = __X509_VERIFIERS[parts.signatureOid] || __keyUnsupported('Certificate signature algorithm ' + parts.signatureOid);
  // both places that name the algorithm must agree
  if (algorithm !== __keyRecords.get(key).algorithm || !parts.inner.equals(parts.outer)) return false;
  if (digest === 'pss') return __x509VerifyPss(parts, __keyRecords.get(key));
  return __verifyOneShot(digest, parts.signed, key, parts.signature);
}
