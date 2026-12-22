// tls.checkServerIdentity: whether a certificate names the host, by Node's rules.
const __tlsUnfqdn = (host) => host.replace(/\.$/, '');
const __tlsLabels = (host) => __x509Lower(__tlsUnfqdn(host)).split('.');
// an address in one form, however it was written
const __tlsIp = (text) => (text.includes(':') ? new URL(`http://[${text}]`).hostname.slice(1, -1) : text);
// a wildcard stands in the first label only, once, and never directly below a top-level domain
function __tlsWildcard(host, pattern, labels) {
  const [prefix, suffix, more] = pattern.split('*');
  if (more !== undefined || labels <= 2) return false;
  return prefix.length + suffix.length <= host.length && host.startsWith(prefix) && host.endsWith(suffix);
}
function __tlsNameFits(host, pattern) {
  if (!pattern) return false;
  const parts = __tlsLabels(pattern);
  // control characters, blanks and names beyond ASCII are never matched
  if (parts.length !== host.length || !parts.every((part) => /^[\x21-\x7f]+$/.test(part))) return false;
  if (parts.slice(1).join('.') !== host.slice(1).join('.')) return false;
  const first = parts[0];
  return !first.includes('*') || first.includes('xn--') ? first === host[0] : __tlsWildcard(host[0], first, parts.length);
}
// "DNS:a, IP Address:1.2.3.4", where a name that could be read as more than one is a JSON string
function __tlsSplitNames(text) {
  if (!text.includes('"')) return text.split(', ');
  const token = /(?:"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|[^",])*/y;
  const names = [];
  for (let at = 0; at <= text.length; at = token.lastIndex + 2) {
    token.lastIndex = at;
    const [name] = token.exec(text);
    if (text[token.lastIndex] === '"') throw Object.assign(new SyntaxError('Invalid subject alternative name string'), { code: 'ERR_TLS_CERT_ALTNAME_FORMAT' });
    names.push(name.replace(/"(?:[^"\\]|\\.)*"/g, JSON.parse));
  }
  return names;
}
function __tlsAltNames(text) {
  const names = text ? __tlsSplitNames(text) : [];
  const after = (label) => names.filter((name) => name.startsWith(label)).map((name) => name.slice(label.length));
  return { dns: after('DNS:'), ips: after('IP Address:').map(__tlsIp) };
}
// why the certificate does not name `host`, or undefined
function __tlsMismatch(host, ascii, { subject, subjectaltname }) {
  const { dns, ips } = __tlsAltNames(subjectaltname);
  if (globalThis.__ttIsIP(host)) return ips.includes(__tlsIp(host)) ? undefined : `IP: ${host} is not in the cert's list: ` + ips.join(', ');
  const fits = (pattern) => __tlsNameFits(__tlsLabels(ascii), pattern);
  if (dns.length) return dns.some(fits) ? undefined : `Host: ${host}. is not in the cert's altnames: ${subjectaltname}`;
  return __tlsCommonMismatch(host, fits, subject?.CN);
}
// the subject's own name counts only without any DNS alternative
function __tlsCommonMismatch(host, fits, common) {
  if (!common) return 'Cert does not contain a DNS name';
  return [common].flat().some(fits) ? undefined : `Host: ${host}. is not cert's CN: ${common}`;
}
function __tlsCheckServerIdentity(hostname, cert) {
  const host = __tlsUnfqdn('' + hostname);
  const reason = __tlsMismatch(host, __urlHostname('' + hostname), cert);
  if (reason === undefined) return undefined;
  return Object.assign(new Error("Hostname/IP does not match certificate's altnames: " + reason), { code: 'ERR_TLS_CERT_ALTNAME_INVALID', reason, host, cert });
}
