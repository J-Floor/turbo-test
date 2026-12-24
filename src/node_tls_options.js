// The options of tls.connect, tls.createServer and tls.createSecureContext: what each means here.
// One that has no meaning here and would change who is trusted or what is agreed is refused by
// name. Left alone, because nothing depends on them: `minDHSize` and `honorCipherOrder` (there
// are only ECDHE suites, each a strong one), `sessionTimeout` and `sessionIdContext` (no session
// is resumed), and `enableTrace`.
const __TLS_CONTEXT_REFUSED = ['sigalgs', 'ticketKeys', 'secureOptions', 'clientCertEngine', 'privateKeyEngine', 'privateKeyIdentifier'];
const __TLS_CLIENT_REFUSED = ['session', 'pskCallback', 'requestOCSP'];
const __TLS_SERVER_REFUSED = ['SNICallback', 'ALPNCallback', 'pskCallback', 'pskIdentityHint'];
function __tlsRefuse(options, names) {
  // null, false and 0 ask for nothing
  const name = names.find((key) => options[key]);
  if (name) throw __streamError('ERR_TLS_UNSUPPORTED_OPTION', 'TLS option ' + name + ' is not supported');
}
function __tlsType(name, expected, value) { return __keyArgType(name, expected, value); }
function __tlsObject(options) {
  if (typeof options !== 'object') throw __tlsType('options', 'of type object', options);
  return options ?? {};
}
// the methods of OpenSSL's older interface, as version ranges
const __TLS_METHODS = { TLS: {}, SSLv23: { maxVersion: 'TLSv1.2' }, TLSv1: 'TLSv1', TLSv1_1: 'TLSv1.1', TLSv1_2: 'TLSv1.2' };
function __tlsMethodError(message) { return Object.assign(new TypeError(message), { code: 'ERR_TLS_INVALID_PROTOCOL_METHOD' }); }
function __tlsMethodAlone(method, version) {
  if (version != null) throw Object.assign(new TypeError(`TLS protocol version ${JSON.stringify(version)} conflicts with secureProtocol ${JSON.stringify(method)}`), { code: 'ERR_TLS_PROTOCOL_VERSION_CONFLICT' });
}
function __tlsMethod({ secureProtocol: method, minVersion, maxVersion }) {
  __tlsMethodAlone(method, minVersion ?? maxVersion);
  const [, name] = /^(\w+?)(?:_client|_server)?_method$/.exec(method) || [];
  if (name === 'SSLv2' || name === 'SSLv3') throw __tlsMethodError(name + ' methods disabled');
  if (!Object.hasOwn(__TLS_METHODS, name)) throw __tlsMethodError('Unknown method: ' + method);
  const range = __TLS_METHODS[name];
  return typeof range === 'string' ? { minVersion: range, maxVersion: range } : { minVersion: 'TLSv1', ...range };
}
const __tlsRecords = new WeakMap();
class __SecureContext {
  constructor(options) {
    __httpsNodeOnly();
    __tlsRefuse(options, __TLS_CONTEXT_REFUSED);
    __tlsRefuse(options, ['ecdhCurve', 'dhparam'].filter((name) => options[name] !== 'auto'));
    const record = { ...__httpsTlsOptions(options), allowPartialTrustChain: Boolean(options.allowPartialTrustChain) };
    if (__tlsOwnRoots && !record.ca) record.ca = __tlsOwnRoots;
    __tcpNative('context', record);
    __tlsRecords.set(this, record);
    this.context = {};
  }
}
Object.defineProperty(__SecureContext, 'name', { value: 'SecureContext' });
function __tlsCreateSecureContext(options) { return new __SecureContext(__tlsObject(options || {})); }
// the certificates and versions of `options`, or of the secureContext in it
function __tlsRecord(options) {
  const context = options instanceof __SecureContext ? options : options.secureContext || new __SecureContext(options);
  const record = __tlsRecords.get(context);
  if (!record) throw __tlsType('options.secureContext', 'an instance of SecureContext', context);
  return record;
}
// ALPNProtocols: a list of names, or their wire format, each with its length before it. The names
// travel as one character to a byte.
function __tlsProtocolName(name, index) {
  const bytes = typeof name === 'string' ? Buffer.from(name) : Buffer.from(name.buffer, name.byteOffset, name.byteLength);
  if (!bytes.length) throw Object.assign(new TypeError(`The argument 'protocols[${index}]' must be a non-empty string. Received ''`), { code: 'ERR_INVALID_ARG_VALUE' });
  if (bytes.length > 255) throw Object.assign(new RangeError(`The byte length of the protocol at index ${index} exceeds the maximum length. It must be <= 255. Received ${bytes.length}`), { code: 'ERR_OUT_OF_RANGE' });
  return bytes.toString('latin1');
}
function __tlsProtocolError(fault, value) { return Object.assign(new TypeError(`The argument 'ALPNProtocols' ${fault}. Received ${__util.inspect(value)}`), { code: 'ERR_INVALID_ARG_VALUE' }); }
function __tlsWireNames(bytes) {
  const names = [];
  let at = 0;
  for (; at < bytes.length; at += bytes[at] + 1) names.push(bytes.subarray(at + 1, at + 1 + bytes[at]).toString('latin1'));
  if (names.includes('')) throw __tlsProtocolError('must not contain zero-length protocol', bytes);
  if (at !== bytes.length) throw __tlsProtocolError('contains truncated protocol', bytes);
  return names;
}
function __tlsProtocols(names) {
  if (ArrayBuffer.isView(names)) return __tlsWireNames(Buffer.from(names.buffer, names.byteOffset, names.byteLength));
  return Array.isArray(names) ? names.map(__tlsProtocolName) : [];
}
// The options that are the TCP connection's own. It takes, or refuses, each by itself.
const __TLS_NET_OPTIONS = ['port', 'host', 'path', 'family', 'hints', 'lookup', 'localAddress', 'localPort', 'autoSelectFamily', 'autoSelectFamilyAttemptTimeout', 'blockList', 'fd'];
const __TLS_SOCKET_OPTIONS = ['allowHalfOpen', 'highWaterMark', 'readableHighWaterMark', 'writableHighWaterMark', 'noDelay', 'keepAlive', 'keepAliveInitialDelay', 'signal', 'onread'];
const __TLS_LISTENER_OPTIONS = ['allowHalfOpen', 'highWaterMark', 'noDelay', 'keepAlive', 'keepAliveInitialDelay', 'pauseOnConnect', 'blockList'];
const __tlsPick = (options, names) => Object.fromEntries(names.filter((name) => options[name] != null).map((name) => [name, options[name]]));
// as Node: one that is there, even undefined, must be a function
function __tlsIdentityCheck(options) {
  if (!('checkServerIdentity' in options)) return __tlsCheckServerIdentity;
  if (typeof options.checkServerIdentity !== 'function') throw __tlsType('options.checkServerIdentity', 'of type function', options.checkServerIdentity);
  return options.checkServerIdentity;
}
function __tlsClientContext(options) {
  __tlsRefuse(options, __TLS_CLIENT_REFUSED);
  __tlsIdentityCheck(options);
  if (options.servername && typeof options.servername !== 'string') throw __tlsType('name', 'of type string', options.servername);
  // only a servername that is given is sent
  return { ...__tlsRecord(options), servername: options.servername || '', extraCa: process.env.NODE_EXTRA_CA_CERTS, alpn: __tlsProtocols(options.ALPNProtocols) };
}
// as Node: a rejectUnauthorized that is there, even undefined, wins over the environment
function __tlsRejects(options) {
  return 'rejectUnauthorized' in options ? options.rejectUnauthorized !== false : process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0';
}
function __tlsServerContext(options) {
  if (options.ALPNCallback && options.ALPNProtocols) throw Object.assign(new TypeError('The ALPNCallback and ALPNProtocols TLS options are mutually exclusive'), { code: 'ERR_TLS_ALPN_CALLBACK_WITH_PROTOCOLS' });
  __tlsRefuse(options, __TLS_SERVER_REFUSED);
  return {
    // (Node leaves allowPartialTrustChain to clients)
    ...__tlsRecord(options), allowPartialTrustChain: false, requestCert: options.requestCert === true, rejectUnauthorized: options.rejectUnauthorized !== false,
    extraCa: process.env.NODE_EXTRA_CA_CERTS, alpn: __tlsProtocols(options.ALPNProtocols),
  };
}
