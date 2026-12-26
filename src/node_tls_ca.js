// ---- node:tls's CA certificates: rootCertificates and getCACertificates (Node 22.15) ----
const __tlsStores = new Map();
const __tlsPemsOf = (text) => text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || [];
const __tlsPems = (path) => {
  try { return __tlsPemsOf(__fs.readFileSync(path, 'utf8')); } catch { return []; }
};
const __tlsStore = (key, read) => {
  if (!__tlsStores.has(key)) __tlsStores.set(key, Object.freeze(read()));
  return __tlsStores.get(key);
};
// Mozilla's roots, the set Node bundles
const __tlsBundled = () => __tlsStore('bundled', () => globalThis.__ttRootCertificates());
const __tlsExtra = () => {
  const path = process.env.NODE_EXTRA_CA_CERTS || '';
  return __tlsStore('extra:' + path, () => (path ? __tlsPems(path) : []));
};
// where OpenSSL builds keep the system's store
const __tlsSystemPaths = ['/etc/ssl/certs/ca-certificates.crt', '/etc/pki/tls/certs/ca-bundle.crt', '/etc/ssl/cert.pem'];
const __tlsSystem = () => {
  const paths = process.env.SSL_CERT_FILE ? [process.env.SSL_CERT_FILE] : __tlsSystemPaths;
  return __tlsStore('system:' + paths[0], () => paths.map(__tlsPems).find((found) => found.length) || []);
};
const __tlsDefault = () => {
  const extra = __tlsExtra();
  return extra.length ? __tlsStore('default', () => [...__tlsBundled(), ...extra]) : __tlsBundled();
};
// setDefaultCACertificates: the roots of every context made from then on that names none
let __tlsOwnRoots = null;
const __tlsRootText = (certificate) => __tlsPemsOf(typeof certificate === 'string' ? certificate : Buffer.from(certificate.buffer, certificate.byteOffset, certificate.byteLength).toString()).map((pem) => new __X509Certificate(pem).toString());
function __setDefaultCACertificates(certs) {
  if (!Array.isArray(certs)) throw __argTypeError('certs', 'an instance of Array', certs);
  certs.forEach((one, index) => { if (typeof one !== 'string' && !ArrayBuffer.isView(one)) throw __argTypeError(`certs[${index}]`, 'of type string or an instance of ArrayBufferView', one); });
  const roots = new Set(certs.flatMap(__tlsRootText));
  if (certs.length && !roots.size) throw __codecError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'No valid certificates found in the provided array');
  __tlsOwnRoots = Object.freeze([...roots]);
}
const __tlsKinds = { default: () => __tlsOwnRoots ?? __tlsDefault(), bundled: __tlsBundled, system: __tlsSystem, extra: __tlsExtra };
function __getCACertificates(type = 'default') {
  if (typeof type !== 'string') throw Object.assign(new TypeError('The "type" argument must be of type string.' + __usageReceived(type)), { code: 'ERR_INVALID_ARG_TYPE' });
  if (!Object.hasOwn(__tlsKinds, type)) throw Object.assign(new TypeError("The argument 'type' is invalid. Received " + __shownValue(type)), { code: 'ERR_INVALID_ARG_VALUE' });
  return __tlsKinds[type]();
}
Object.defineProperty(__tls, 'rootCertificates', { get: __tlsBundled, enumerable: true, configurable: true });
Object.assign(__tls, {
  getCACertificates: __getCACertificates,
  setDefaultCACertificates: __setDefaultCACertificates,
  CLIENT_RENEG_LIMIT: 3,
  CLIENT_RENEG_WINDOW: 600,
  DEFAULT_CIPHERS: 'TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-AES256-GCM-SHA384:DHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-SHA256:DHE-RSA-AES128-SHA256:ECDHE-RSA-AES256-SHA384:DHE-RSA-AES256-SHA384:ECDHE-RSA-AES256-SHA256:DHE-RSA-AES256-SHA256:HIGH:!aNULL:!eNULL:!EXPORT:!DES:!RC4:!MD5:!PSK:!SRP:!CAMELLIA',
  DEFAULT_ECDH_CURVE: 'auto',
  DEFAULT_MIN_VERSION: 'TLSv1.2',
  DEFAULT_MAX_VERSION: 'TLSv1.3',
});
