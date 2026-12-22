// HTTPS clients are native and Node-only. The ordinary HTTP path stays unchanged.
class __HttpsSocket extends __HttpSocket {
  setTimeout(delay, callback) {
    // An upgraded connection has no request left: its socket times itself out, as over http.
    if (this._connection.upgraded) return super.setTimeout(delay, callback);
    if (callback) this.once('timeout', callback);
    const request = this._connection.outgoing;
    if (typeof request?.setTimeout !== 'function') throw __streamError('ERR_HTTP_UNSUPPORTED_TIMEOUT', 'Socket timeouts require a client request');
    if (!this._timeoutForwarder) { this._timeoutForwarder = () => this.emit('timeout'); request.on('timeout', this._timeoutForwarder); }
    request.setTimeout(delay); return this;
  }
}

class __HttpsIncoming extends __HttpIncoming {
  setTimeout(delay, callback) {
    if (callback) this.once('timeout', callback);
    if (!this._timeoutForwarder) { this._timeoutForwarder = () => this.emit('timeout'); this.socket.on('timeout', this._timeoutForwarder); }
    this.socket.setTimeout(delay); return this;
  }
}

class __HttpsAgentState extends __Agent {
  constructor(options) { super(options); this.protocol = 'https:'; this.defaultPort = 443; }
}
const __HttpsAgent = __agentConstructor(__HttpsAgentState);
function __httpsNodeOnly() {
  if ((globalThis.__ttEnvName || 'node') !== 'node') throw __streamError('ERR_HTTPS_NODE_ENV_ONLY', 'HTTPS clients require the Node test environment');
}
function __httpsPem(value, name) {
  if (typeof value === 'string') return value;
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('utf8');
  throw __keyArgType('options.' + name, 'of type string or an instance of Buffer, TypedArray, or DataView', value);
}
// one PEM text or a list; an entry of a list of keys can be { pem }
function __httpsPems(value, name) {
  const plain = (entry) => (name === 'key' && entry?.pem !== undefined && !entry.passphrase ? entry.pem : entry);
  return Array.isArray(value) ? value.map((entry) => __httpsPem(plain(entry), name)) : [__httpsPem(value, name)];
}
function __httpsValidate(options) {
  for (const name of ['pfx', 'passphrase', 'secureContext', 'checkServerIdentity', 'lookup', 'socketPath', 'ciphers']) {
    if (options[name] !== undefined) throw __streamError('ERR_HTTPS_UNSUPPORTED_OPTION', 'HTTPS option ' + name + ' is not supported');
  }
  if (options.rejectUnauthorized !== undefined && typeof options.rejectUnauthorized !== 'boolean') throw new TypeError('rejectUnauthorized must be a boolean');
  if (options.servername !== undefined && typeof options.servername !== 'string') throw new TypeError('servername must be a string');
}
function __httpsParameters(options) {
  const result = {
    tls: true, servername: options.servername,
    rejectUnauthorized: __tlsRejects(options),
    extraCa: process.env.NODE_EXTRA_CA_CERTS,
  };
  Object.assign(result, __httpsTlsOptions(options));
  return result;
}
function __httpsVersion(name) {
  if (['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'].includes(name)) return name;
  throw Object.assign(new TypeError(JSON.stringify(name) + ' is not a valid TLS protocol version'), { code: 'ERR_TLS_INVALID_PROTOCOL_VERSION' });
}
// An empty text asks for nothing, but it is no list of revocations.
const __httpsGiven = (value, name) => Boolean(value) || (name === 'crl' && value === '');
// The certificate options both ends take, as lists of PEM strings, and the version range.
function __httpsTlsOptions(options) {
  const result = {};
  for (const name of ['ca', 'cert', 'key', 'crl']) {
    if (__httpsGiven(options[name], name)) result[name] = __httpsPems(options[name], name);
  }
  for (const name of ['minVersion', 'maxVersion']) {
    if (options[name] != null) result[name] = __httpsVersion(options[name]);
  }
  return options.secureProtocol ? { ...result, ...__tlsMethod(options) } : result;
}
function __httpsRequest(input, options, callback) {
  __httpsNodeOnly();
  if (typeof options === 'function') { callback = options; options = undefined; }
  const normalized = __httpOptions(input, options, 'https:');
  const agent = normalized.agent === undefined ? __https.globalAgent : normalized.agent;
  const merged = { ...(agent?.options || {}), ...normalized, agent };
  __httpsValidate(merged);
  __httpRequestOptions(merged);
  merged._tls = __httpsParameters(merged);
  return new __HttpRequest(merged, callback);
}
function __httpsGet(...args) { const request = __httpsRequest(...args); request.end(); return request; }
function __httpsServerContext(options) {
  for (const name of ['pfx', 'passphrase', 'secureContext', 'SNICallback', 'ALPNCallback', 'ciphers']) {
    if (options[name] !== undefined) throw __streamError('ERR_HTTPS_UNSUPPORTED_OPTION', 'HTTPS option ' + name + ' is not supported');
  }
  const context = __httpsTlsOptions(options);
  context.requestCert = options.requestCert === true;
  context.rejectUnauthorized = options.rejectUnauthorized !== false;
  context.alpn = options.ALPNProtocols === undefined ? ['http/1.1'] : __tlsProtocols(options.ALPNProtocols);
  return context;
}
// A bad or mismatched key throws here, as in Node, not when the server listens.
function __httpsCheckedContext(options) {
  const context = __httpsServerContext(options);
  if (context.cert && context.key) __httpNative('check', context);
  return context;
}
class __HttpsServer extends __HttpServer {
  constructor(options, listener) {
    __httpsNodeOnly();
    super(options, listener);
    this._context = __httpsCheckedContext(typeof options === 'object' && options ? options : {});
    this._contexts = [];
  }
  _listenExtra() { return { ...this._context, tls: true, contexts: this._contexts }; }
  addContext(name, context) {
    const named = __httpsTlsOptions(context);
    __httpNative('check', named);
    this._contexts.push({ name: String(name), ...named });
    this._secure();
  }
  setSecureContext(options) {
    this._context = __httpsCheckedContext(options);
    this._secure();
  }
  _secure() {
    if (this.listening) __httpNative('secure', { id: this._id, ...this._listenExtra() });
  }
}
Object.assign(__https, { Agent: __HttpsAgent, globalAgent: new __HttpsAgent(), request: __httpsRequest, get: __httpsGet,
  Server: __HttpsServer, createServer: (options, listener) => new __HttpsServer(options, listener) });
