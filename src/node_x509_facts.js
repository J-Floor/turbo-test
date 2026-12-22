// What a certificate says, read from its DER and written as Node (OpenSSL) writes it. The native
// parser has accepted the certificate before anything here reads it.
const __X509_ATTRIBUTES = {
  '2.5.4.3': 'CN', '2.5.4.4': 'SN', '2.5.4.5': 'serialNumber', '2.5.4.6': 'C', '2.5.4.7': 'L', '2.5.4.8': 'ST', '2.5.4.9': 'street',
  '2.5.4.10': 'O', '2.5.4.11': 'OU', '2.5.4.12': 'title', '2.5.4.13': 'description', '2.5.4.15': 'businessCategory', '2.5.4.16': 'postalAddress',
  '2.5.4.17': 'postalCode', '2.5.4.18': 'postOfficeBox', '2.5.4.19': 'physicalDeliveryOfficeName', '2.5.4.20': 'telephoneNumber',
  '2.5.4.41': 'name', '2.5.4.42': 'GN', '2.5.4.43': 'initials', '2.5.4.44': 'generationQualifier', '2.5.4.45': 'x500UniqueIdentifier',
  '2.5.4.46': 'dnQualifier', '2.5.4.65': 'pseudonym', '2.5.4.72': 'role', '2.5.4.97': 'organizationIdentifier',
  '1.2.840.113549.1.9.1': 'emailAddress', '1.2.840.113549.1.9.2': 'unstructuredName', '1.2.840.113549.1.9.8': 'unstructuredAddress',
  '0.9.2342.19200300.100.1.1': 'UID', '0.9.2342.19200300.100.1.3': 'mail', '0.9.2342.19200300.100.1.25': 'DC',
  '1.3.6.1.4.1.311.60.2.1.1': 'jurisdictionL', '1.3.6.1.4.1.311.60.2.1.2': 'jurisdictionST', '1.3.6.1.4.1.311.60.2.1.3': 'jurisdictionC',
};
const __X509_SIGNATURES = {
  '1.2.840.113549.1.1.4': 'md5WithRSAEncryption', '1.2.840.113549.1.1.5': 'sha1WithRSAEncryption', '1.2.840.113549.1.1.10': 'rsassaPss',
  '1.2.840.113549.1.1.11': 'sha256WithRSAEncryption', '1.2.840.113549.1.1.12': 'sha384WithRSAEncryption', '1.2.840.113549.1.1.13': 'sha512WithRSAEncryption',
  '1.2.840.113549.1.1.14': 'sha224WithRSAEncryption', '1.2.840.113549.1.1.15': 'sha512-224WithRSAEncryption', '1.2.840.113549.1.1.16': 'sha512-256WithRSAEncryption',
  '1.2.840.10045.4.1': 'ecdsa-with-SHA1', '1.2.840.10045.4.3.1': 'ecdsa-with-SHA224', '1.2.840.10045.4.3.2': 'ecdsa-with-SHA256',
  '1.2.840.10045.4.3.3': 'ecdsa-with-SHA384', '1.2.840.10045.4.3.4': 'ecdsa-with-SHA512', '1.2.840.10040.4.3': 'dsaWithSHA1',
  '2.16.840.1.101.3.4.3.1': 'dsa_with_SHA224', '2.16.840.1.101.3.4.3.2': 'dsa_with_SHA256', '1.3.101.112': 'ED25519', '1.3.101.113': 'ED448',
};
const __X509_ACCESS = {
  '1.3.6.1.5.5.7.48.1': 'OCSP', '1.3.6.1.5.5.7.48.2': 'CA Issuers', '1.3.6.1.5.5.7.48.3': 'AD Time Stamping',
  '1.3.6.1.5.5.7.48.4': 'ad dvcs', '1.3.6.1.5.5.7.48.5': 'CA Repository',
};
// the othername forms Node prints, by type: their label and the string type each needs
const __X509_OTHER_NAMES = {
  '1.3.6.1.4.1.311.20.2.3': ['UPN', 12], '1.3.6.1.5.5.7.8.5': ['XmppAddr', 12], '1.3.6.1.5.5.7.8.7': ['SRVName', 22],
  '1.3.6.1.5.5.7.8.8': ['NAIRealm', 12], '1.3.6.1.5.5.7.8.9': ['SmtpUTF8Mailbox', 12],
};
function __x509Oid(body) {
  const arcs = [];
  let arc = 0n;
  for (const byte of body) {
    arc = arc * 128n + BigInt(byte & 127);
    if (byte < 128) { arcs.push(arc); arc = 0n; }
  }
  const root = arcs[0] < 80n ? arcs[0] / 40n : 2n;
  return [root, arcs[0] - root * 40n, ...arcs.slice(1)].join('.');
}
function __x509CodeUnits(body, width) {
  let text = '';
  for (let at = 0; at + width <= body.length; at += width) text += String.fromCodePoint(body.readUIntBE(at, width));
  return text;
}
// a string of any ASN.1 string type: UTF8String, UniversalString, BMPString, or one byte each
function __x509Text({ tag, body }) {
  if (tag === 12) return body.toString('utf8');
  if (tag === 28) return __x509CodeUnits(body, 4);
  return tag === 30 ? __x509CodeUnits(body, 2) : body.toString('latin1');
}
// an X.501 name: its RDNs, each a list of { oid, name, tag, value }
function __x509Name(item) {
  return __derChildren(item.body).map((rdn) => __derChildren(rdn.body).map((attribute) => {
    const [type, value] = __derChildren(attribute.body);
    const oid = __x509Oid(type.body);
    return { oid, name: __X509_ATTRIBUTES[oid] || oid, tag: value.tag, value: __x509Text(value) };
  }));
}
// RFC 2253 escapes, and control characters as \XX
function __x509Escaped(value) {
  return value.replace(/[,+"\\<>;]|^[ #]| $/g, '\\$&')
    .replace(/[\x00-\x1f\x7f]/g, (control) => '\\' + control.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
}
function __x509NameLines(rdns, together) {
  return rdns.map((rdn) => rdn.map(({ name, value }) => name + '=' + __x509Escaped(value)).join(together));
}
// Node quotes a value that could be read as more than one name, as JSON with \u escapes
function __x509AltName(prefix, value, utf8) {
  const safe = utf8 ? /^[^"\\,'\x00-\x1f\x7f]*$/ : /^[^"\\,'\x00-\x1f\x7f-\uffff]*$/;
  if (safe.test(value)) return prefix + value;
  const escaped = (prefix + value).replace(/["\\]/g, '\\$&')
    .replace(utf8 ? /[,\x00-\x1f\x7f]/g : /[,\x00-\x1f\x7f-\uffff]/g, (unit) => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0'));
  return '"' + escaped + '"';
}
function __x509Ip(body) {
  if (body.length === 4) return body.join('.');
  if (body.length !== 16) return `<invalid length=${body.length}>`;
  return Array.from({ length: 8 }, (_, at) => body.readUInt16BE(2 * at).toString(16).toUpperCase()).join(':');
}
// the type and the string of an othername
function __x509OtherName(item) {
  const [type, holder] = __derChildren(item.body);
  return { oid: __x509Oid(type.body), text: __derRead(holder.body, 0) };
}
function __x509PrintOther(item) {
  const { oid, text } = __x509OtherName(item);
  const [label, tag] = __X509_OTHER_NAMES[oid] || [];
  if (!label || text.tag !== tag) return 'othername:<unsupported>';
  return 'othername:' + __x509AltName(label + ':', __x509Text(text), tag === 12);
}
const __x509Printed = (label) => (item) => label + __x509AltName('', item.body.toString('latin1'), false);
// a GeneralName by its context tag
const __X509_GENERAL_NAMES = {
  0: __x509PrintOther,
  1: __x509Printed('email:'),
  2: __x509Printed('DNS:'),
  3: () => 'X400Name:<unsupported>',
  4: (item) => 'DirName:' + __x509AltName('', __x509NameLines(__x509Name(__derRead(item.body, 0)).reverse(), '+').join(','), true),
  5: () => 'EdiPartyName:<unsupported>',
  6: __x509Printed('URI:'),
  7: (item) => 'IP Address:' + __x509Ip(item.body),
  8: (item) => 'Registered ID:' + __x509Oid(item.body),
};
// the subjectAltNames, if each can be read
function __x509AltNames(extensions) {
  const names = extensions.get('2.5.29.17');
  return __x509Items(names, __x509GeneralName) && __x509Items(names);
}
function __x509GeneralName(item) { return __X509_GENERAL_NAMES[item.tag & 31](item); }
// the items of an extension that is a SEQUENCE, each read by `use`: undefined without the extension,
// and for one that does not parse, as OpenSSL has it
function __x509Items(der, use = (item) => item) {
  if (!der) return undefined;
  const whole = __derRead(der, 0);
  const items = __derChildren(whole.body);
  if (whole.end !== der.length || (items.length && items[items.length - 1].end !== whole.body.length)) return undefined;
  try { return items.map(use); } catch { return undefined; }
}
function __x509Access(der) {
  return __x509Items(der, (access) => {
    const [method, location] = __derChildren(access.body);
    const oid = __x509Oid(method.body);
    return (__X509_ACCESS[oid] || oid) + ' - ' + __x509GeneralName(location);
  })?.join('\n');
}
// the v3 extensions: OID -> the DER inside
function __x509Extensions(items) {
  const holder = items.find((item) => item.tag === 0xa3);
  const list = holder ? __derChildren(__derRead(holder.body, 0).body) : [];
  return new Map(list.map((extension) => {
    const parts = __derChildren(extension.body);
    return [__x509Oid(parts[0].body), parts[parts.length - 1].body];
  }));
}
// a certificate's parts: what is signed, the signature, the names and the extensions
function __x509Parts(raw) {
  const [tbs, algorithm, signature] = __derChildren(__derRead(raw, 0).body);
  const fields = __derChildren(tbs.body);
  if (fields[0].tag === 0xa0) fields.shift();
  const [kind, parameters] = __derChildren(algorithm.body);
  return {
    signed: raw.subarray(raw.length - __derRead(raw, 0).body.length, raw.length - __derRead(raw, 0).body.length + tbs.end),
    inner: fields[1].body, outer: algorithm.body, parameters, signatureOid: __x509Oid(kind.body), signature: signature.body.subarray(1),
    issuer: __x509Name(fields[2]), subject: __x509Name(fields[4]), extensions: __x509Extensions(fields),
  };
}
// whether keyUsage, if there is one, has the bit keyCertSign
function __x509MaySign(extensions) {
  const usage = extensions.get('2.5.29.15');
  return !usage || (usage[3] & 4) !== 0;
}
function __x509IsCa(extensions) {
  const limits = __x509Items(extensions.get('2.5.29.19'));
  return !!limits?.[0] && limits[0].tag === 1 && limits[0].body[0] !== 0 && __x509MaySign(extensions);
}
