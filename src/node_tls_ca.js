// ---- node:tls's CA certificates: rootCertificates and getCACertificates (Node 22.15) ----
const __tlsStores = new Map();
const __tlsPems = (path) => {
  try { return __fs.readFileSync(path, 'utf8').match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || []; } catch { return []; }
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
const __tlsKinds = { default: __tlsDefault, bundled: __tlsBundled, system: __tlsSystem, extra: __tlsExtra };
function __getCACertificates(type = 'default') {
  if (typeof type !== 'string') throw Object.assign(new TypeError('The "type" argument must be of type string.' + __usageReceived(type)), { code: 'ERR_INVALID_ARG_TYPE' });
  if (!Object.hasOwn(__tlsKinds, type)) throw Object.assign(new TypeError("The argument 'type' is invalid. Received '" + type + "'"), { code: 'ERR_INVALID_ARG_VALUE' });
  return __tlsKinds[type]();
}
Object.defineProperty(__tls, 'rootCertificates', { get: __tlsBundled, enumerable: true, configurable: true });
Object.assign(__tls, {
  getCACertificates: __getCACertificates,
  CLIENT_RENEG_LIMIT: 3,
  CLIENT_RENEG_WINDOW: 600,
  DEFAULT_CIPHERS: 'TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-AES256-GCM-SHA384:DHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-SHA256:DHE-RSA-AES128-SHA256:ECDHE-RSA-AES256-SHA384:DHE-RSA-AES256-SHA384:ECDHE-RSA-AES256-SHA256:DHE-RSA-AES256-SHA256:HIGH:!aNULL:!eNULL:!EXPORT:!DES:!RC4:!MD5:!PSK:!SRP:!CAMELLIA',
  DEFAULT_ECDH_CURVE: 'auto',
  DEFAULT_MIN_VERSION: 'TLSv1.2',
  DEFAULT_MAX_VERSION: 'TLSv1.3',
});
