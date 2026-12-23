// node:https: the http client and server over tls.connect and tls.Server, after Node v24's
// lib/https.js (MIT). It needs the Node test environment, as node:tls does.
function __httpsNodeOnly() {
  if ((globalThis.__ttEnvName || 'node') !== 'node') throw __streamError('ERR_HTTPS_NODE_ENV_ONLY', 'HTTPS clients require the Node test environment');
}
function __httpsPem(value, name) {
  if (typeof value === 'string') return value;
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('utf8');
  throw __keyArgType('options.' + name, 'of type string or an instance of Buffer, TypedArray, or DataView', value);
}
function __httpsVersion(name) {
  if (['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'].includes(name)) return name;
  throw Object.assign(new TypeError(JSON.stringify(name) + ' is not a valid TLS protocol version'), { code: 'ERR_TLS_INVALID_PROTOCOL_VERSION' });
}
// An empty text asks for nothing, but it is no list of revocations.
const __httpsGiven = (value, name) => Boolean(value) || (name === 'crl' && value === '');
// The certificate options both ends take, as lists of PEM strings, and the version range.
function __httpsTlsOptions(options) {
  const result = __tlsIdentity(options);
  for (const name of ['minVersion', 'maxVersion']) {
    if (options[name] != null) result[name] = __httpsVersion(options[name]);
  }
  if (options.secureProtocol) Object.assign(result, __tlsMethod(options));
  return __tlsTakeCiphers(result, options.ciphers);
}

// ---- the agent ----
// A check of the server that belongs to one request: its socket serves no other.
const __kHttpsOwnCheck = Symbol('kPerRequestCheckServerIdentity');
let __httpsOwnChecks = 0;
const __HTTPS_NAME = ['ca', 'cert', 'clientCertEngine', 'ciphers', 'key', 'pfx', 'rejectUnauthorized', 'servername', 'minVersion', 'maxVersion', 'secureProtocol', 'crl', 'honorCipherOrder', 'ecdhCurve', 'dhparam',
  'secureOptions', 'sessionIdContext', 'sigalgs', 'privateKeyIdentifier', 'privateKeyEngine'];
const __httpsNameParts = {
  __proto__: null,
  pfx: ({ pfx, passphrase }) => (Array.isArray(pfx) ? pfx.map((one) => `:${one?.buf || one}:${one?.passphrase || passphrase}`).join('') : pfx || ''),
  servername: ({ servername, host }) => (servername && servername !== host ? servername : ''),
  sigalgs: ({ sigalgs }) => (sigalgs ? JSON.stringify(sigalgs) : ''),
  // these count also when they are off
  rejectUnauthorized: ({ rejectUnauthorized: value }) => value ?? '',
  honorCipherOrder: ({ honorCipherOrder: value }) => value ?? '',
  secureOptions: ({ secureOptions: value }) => value ?? '',
};
function __HttpsAgent(options) {
  if (!(this instanceof __HttpsAgent)) return new __HttpsAgent(options);
  __Agent.call(this, { ...options, defaultPort: options?.defaultPort ?? 443, protocol: options?.protocol ?? 'https:' });
  this.maxCachedSessions = this.options.maxCachedSessions ?? 100;
}
Object.setPrototypeOf(__HttpsAgent, __Agent);
Object.setPrototypeOf(__HttpsAgent.prototype, __Agent.prototype);
Object.defineProperty(__HttpsAgent, 'name', { value: 'Agent' });
Object.assign(__HttpsAgent.prototype, {
  createConnection(...args) {
    const { options } = __tlsConnectArguments(args);
    const socket = __tlsConnect({ ...options, remote: true });
    if (options[__kHttpsOwnCheck]) socket[__kHttpsOwnCheck] = true;
    return socket;
  },
  keepSocketAlive(socket) { return !socket[__kHttpsOwnCheck] && __Agent.prototype.keepSocketAlive.call(this, socket); },
  getName(options = {}) {
    const parts = __HTTPS_NAME.map((name) => (name in __httpsNameParts ? __httpsNameParts[name](options) : options[name] || ''));
    const own = options[__kHttpsOwnCheck];
    return [__Agent.prototype.getName.call(this, options), ...parts].join(':') + (own ? `:${own}` : '');
  },
});

// ---- requests ----
function __httpsAgentChecks({ agent, createConnection }) {
  if (agent === false) return false;
  const chosen = agent ?? (typeof createConnection === 'function' ? null : __https.globalAgent);
  return chosen?.options?.checkServerIdentity !== undefined;
}
function __httpsRequest(input, options, callback) {
  __httpsNodeOnly();
  const given = __httpArguments(input, options, callback);
  const target = { __proto__: null, ...given.options, _defaultAgent: __https.globalAgent };
  const { checkServerIdentity: check } = target;
  if (check !== undefined && check !== __tlsCheckServerIdentity && !__httpsAgentChecks(target)) target[__kHttpsOwnCheck] = ++__httpsOwnChecks;
  return new __HttpRequest(target, given.callback);
}
function __httpsGet(input, options, callback) {
  const request = __httpsRequest(input, options, callback);
  request.end();
  return request;
}

// ---- the server ----
class __HttpsServerState extends __TlsServerState {
  constructor(options, listener) {
    __httpsNodeOnly();
    const [given, handler] = __httpServerArguments(options, listener);
    const protocols = given.ALPNProtocols || given.ALPNCallback ? {} : { ALPNProtocols: ['http/1.1'] };
    super({ noDelay: true, ...protocols, ...given }, __httpConnection);
    __httpServerOptions(this, given);
    if (handler) this.on('request', handler);
    this.on('tlsClientError', (error, socket) => { if (!this.emit('clientError', error, socket)) socket.destroy(error); });
  }
  close(callback) { this.closeIdleConnections(); return super.close(callback); }
}
Object.assign(__HttpsServerState.prototype, __httpServerMethods);
// Node's https.Server is callable without `new`.
function __HttpsServer(options, listener) { return Reflect.construct(__HttpsServerState, [options, listener], new.target || __HttpsServer); }
Object.setPrototypeOf(__HttpsServer, __TlsServer);
__HttpsServer.prototype = __HttpsServerState.prototype;
Object.defineProperty(__HttpsServer, 'name', { value: 'Server' });
Object.defineProperty(__HttpsServer.prototype, 'constructor', { value: __HttpsServer, writable: true, configurable: true });
Object.assign(__https, { Agent: __HttpsAgent, globalAgent: new __HttpsAgent(__agentGlobalOptions), request: __httpsRequest, get: __httpsGet,
  Server: __HttpsServer, createServer: (options, listener) => new __HttpsServer(options, listener) });
