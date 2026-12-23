// tls.connect and tls.Server over the loopback TCP transport, with rustls (TLS 1.2 and 1.3).
const __TLS_INSTALL = "; if the root CA is installed locally, try running Node.js with --use-system-ca";
// OpenSSL's words for a chain that does not count
const __TLS_VERDICTS = {
  DEPTH_ZERO_SELF_SIGNED_CERT: 'self-signed certificate' + __TLS_INSTALL, UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'unable to verify the first certificate' + __TLS_INSTALL,
  SELF_SIGNED_CERT_IN_CHAIN: 'self-signed certificate in certificate chain', UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'unable to get local issuer certificate',
  CERT_HAS_EXPIRED: 'certificate has expired', CERT_NOT_YET_VALID: 'certificate is not yet valid', CERT_REVOKED: 'certificate revoked', INVALID_PURPOSE: 'unsuitable certificate purpose',
  UNABLE_TO_GET_CRL: 'unable to get certificate CRL', CRL_HAS_EXPIRED: 'CRL has expired', CERT_SIGNATURE_FAILURE: 'certificate signature failure',
};
function __tlsVerdict(code) { return Object.assign(new Error(__TLS_VERDICTS[code] || 'the certificate was refused'), { code }); }
// OpenSSL's name of a TLS 1.2 suite: TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256 is ECDHE-RSA-AES128-GCM-SHA256
function __tlsCipher(suite) {
  if (suite.startsWith('TLS13_')) { const name = suite.replace('TLS13_', 'TLS_'); return { name, standardName: name, version: 'TLSv1.3' }; }
  const name = suite.replace('TLS_', '').replace('_WITH_', '-').replace(/AES_(\d+)/, 'AES$1').replace(/(POLY1305)_SHA256/, '$1').replace(/_/g, '-');
  return { name, standardName: suite, version: 'TLSv1.2' };
}
// What the peer sent, as getPeerCertificate() gives it; `detailed` links each to its issuer, which
// can also be one that this side trusts.
function __tlsPeerCertificate(sent, detailed, issuers = []) {
  const certificates = (detailed ? [...sent, ...issuers] : sent).map((der) => new __X509Certificate(Buffer.from(der, 'base64')));
  const legacy = certificates.map((certificate) => certificate.toLegacyObject());
  if (detailed) legacy.forEach((object, at) => __tlsLink(certificates, legacy, at));
  return legacy[0] || {};
}
function __tlsLink(certificates, legacy, at) {
  const issuer = certificates.findIndex((other) => certificates[at].checkIssued(other));
  if (issuer >= 0) legacy[at].issuerCertificate = legacy[issuer];
}
class __TlsSocketState extends __TcpSocket {
  constructor(socket, options = {}) {
    super(__tlsPick(options, __TLS_SOCKET_OPTIONS));
    this.encrypted = true; this.authorized = false; this.authorizationError = null; this.alpnProtocol = null; this.secureConnecting = true;
    this._tls = { context: null, server: null, secured: false, protocol: null, cipher: undefined, sent: [], issuers: [], required: true, identity: null, host: '', stream: null, below: null, events: [], pumping: false, alone: false, left: false };
    if (socket) { this._tlsOptions = options; __tlsAlone(this, socket, options); }
  }
  _tcpPause(enabled) {
    const { stream } = this._tls, before = this._tcpPaused;
    super._tcpPause(enabled);
    if (!stream || this._tcpPaused === before) return;
    if (enabled) { stream.pause(); return; }
    stream.resume(); __tlsPump(this);
  }
  _tlsBegin() {
    if (this._tls.context?.waits && !__tlsGone(this)) { this._tls.context.waits = false; __tcpNative('proceed', { id: this._tcpId }); }
    __tlsPump(this);
  }
  _tcpSend() { super._tcpSend(); this._tlsBegin(); }
  _tcpFinish() {
    if (this._tls.left && !this.destroyed) { __tlsWireEnd(this); return; }
    super._tcpFinish(); this._tlsBegin();
  }
  // what is below closes first
  _destroy(error, callback) {
    super._destroy(error, (failure) => {
      const { below } = this._tls;
      if (!below || below.closed) { callback(failure); return; }
      below.once('close', () => callback(failure));
      below.destroy();
    });
  }
  _tcpConnectOptions(options) { return { ...options, tls: this._tls.context }; }
  // Before it is secure, a server's connection has no 'error': the server tells of it.
  _tcpEvent(event) {
    const { failed, secured } = this._tls;
    if (event.kind !== 'error' || !failed || secured) { this._tlsEvent(event); return; }
    this._tcpNativeClosed = true;
    this.destroy();
    failed(__tcpFailure(event.error));
  }
  _tlsEvent(event) {
    const own = __tlsOwnEvents[event.kind];
    if (own) own(this, event);
    else super._tcpEvent(event);
  }
  // the native side waits for `proceed` before it answers the server
  _tlsSecured(terms) {
    this._tlsTerms(terms);
    if (this._tls.alone) __tlsAloneSecured(this, terms);
    else if (this._tls.server) __tlsAccepted(this, terms);
    else this._tlsConnected(terms);
    this.emit('secure');
  }
  _tlsConnected(terms) {
    let error;
    // a certificate that cannot be shown ends the connection, and says why
    try { error = this._tlsJudged(terms.authorizationError); } catch (thrown) { this.destroy(thrown); return; }
    this.authorized = !error; this.authorizationError = error ? error.code || error.message : null;
    if (error && this._tls.required) { this.destroy(error); return; }
    this._tls.secured = true; this.secureConnecting = false;
    __tcpNative('proceed', { id: this._tcpId });
    this.emit('secureConnect');
  }
  _tlsJudged(code) { return code ? __tlsVerdict(code) : this._tls.identity(this._tls.host, this.getPeerCertificate(true)); }
  _tlsTerms(terms) {
    this.alpnProtocol = terms.alpnProtocol ?? false;
    Object.assign(this._tls, { protocol: terms.protocol, cipher: terms.cipher, sent: terms.peerCertificates, issuers: terms.issuers });
  }
  getProtocol() { return this._tls.protocol; }
  getCipher() { return this._tls.cipher && __tlsCipher(this._tls.cipher); }
  getPeerCertificate(detailed) { return __tlsPeerCertificate(this._tls.sent, detailed, this._tls.issuers); }
  getPeerX509Certificate() { return this._tls.sent.length ? new __X509Certificate(Buffer.from(this._tls.sent[0], 'base64')) : undefined; }
  // no session is resumed, and none is renegotiated
  getSession() { return undefined; }
  isSessionReused() { return false; }
  disableRenegotiation() {}
}
// Node's TLSSocket is callable without `new`.
function __TlsSocket(socket, options) { return Reflect.construct(__TlsSocketState, [socket, options], new.target || __TlsSocket); }
Object.setPrototypeOf(__TlsSocket, __TcpSocket);
__TlsSocket.prototype = __TlsSocketState.prototype;
Object.defineProperty(__TlsSocket, 'name', { value: 'TLSSocket' });
Object.defineProperty(__TlsSocket.prototype, 'constructor', { value: __TlsSocket, writable: true, configurable: true });
// connect(options), connect(port, options) and connect(port, host, options), each with a callback
function __tlsConnectArguments(args) {
  const values = [...args];
  const callback = typeof values[values.length - 1] === 'function' ? values.pop() : undefined;
  const [first, second, third] = values;
  if (first !== null && typeof first === 'object') return { options: { ...first }, callback };
  if (second !== null && typeof second === 'object') return { options: { ...second, port: first }, callback };
  return { options: { ...third, port: first, ...(second == null ? {} : { host: second }) }, callback };
}
// Where to connect. An HTTPS client may leave the machine, and then has a name to look up.
function __tlsTarget(options) {
  const target = { host: 'localhost', ...__tlsPick(options, __TLS_NET_OPTIONS) };
  if (target.remote && target.host !== 'localhost') target.lookup ??= __dns.lookup;
  return target;
}
const __tlsName = ({ servername, host, socket }) => servername || host || socket?._host || 'localhost';
function __tlsConnect(...args) {
  const { options, callback } = __tlsConnectArguments(args);
  const context = __tlsClientContext(options);
  const socket = new __TlsSocket(null, options);
  Object.assign(socket._tls, {
    context, required: __tlsRejects(options), identity: __tlsIdentityCheck(options), host: __tlsName(options),
  });
  socket.servername = options.servername ?? null;
  if (callback) socket.once('secureConnect', callback);
  if (options.timeout) socket.setTimeout(options.timeout);
  return options.socket ? __tlsOver(socket, options.socket) : socket.connect(__tlsTarget(options));
}
function __tlsAccepted(socket, terms) {
  const { server } = socket._tls;
  socket.authorized = terms.authorized; socket.authorizationError = terms.authorizationError ?? null; socket.servername = terms.servername ?? false;
  socket._tls.secured = true; socket.secureConnecting = false;
  __realTimers.clearTimeout(socket._tls.timer);
  server.emit('secureConnection', socket);
}
// A connection that ends before it is secure, or takes too long, is the server's
// 'tlsClientError', once. As in Node, one that takes too long stays open.
function __tlsWatchHandshake(server, socket) {
  let reported = false;
  // The listener stays, as in Node: an error of a secure socket that nobody listens to is no crash.
  const failed = (error) => { if (!reported && !socket._tls.secured) { reported = true; server.emit('tlsClientError', error, socket); } };
  Object.assign(socket._tls, { server, failed });
  socket.on('error', failed);
  socket.on('close', () => {
    __realTimers.clearTimeout(socket._tls.timer);
    failed(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
  });
  if (server._tlsTimeout) socket._tls.timer = __realTimers.setTimeout(() => failed(Object.assign(new Error('TLS handshake timeout'), { code: 'ERR_TLS_HANDSHAKE_TIMEOUT' })), server._tlsTimeout);
}
class __TlsServerState extends __TcpServer {
  constructor(options, listener) {
    if (typeof options === 'function') { listener = options; options = undefined; }
    const given = __tlsObject(options ?? null);
    super(__tlsPick(given, __TLS_LISTENER_OPTIONS));
    if (typeof (given.handshakeTimeout ?? 0) !== 'number') throw __tlsType('options.handshakeTimeout', 'of type number', given.handshakeTimeout);
    this._tlsTimeout = given.handshakeTimeout;
    this._tlsOptions = given;
    this._tlsContext = { ...__tlsServerContext(given), contexts: [] };
    if (listener) this.on('secureConnection', listener);
  }
  addContext(name, context) {
    if (!name) throw Object.assign(new Error('"servername" is required parameter for Server.addContext'), { code: 'ERR_TLS_REQUIRED_SERVER_NAME' });
    this._tlsContext.contexts.push({ name: String(name), ...__tlsRecord(context) });
    this._tlsRenew();
  }
  setSecureContext(options) {
    const { contexts, requestCert, rejectUnauthorized, alpn, extraCa } = this._tlsContext;
    this._tlsContext = { ...__tlsRecord(__tlsObject(options)), allowPartialTrustChain: false, contexts, requestCert, rejectUnauthorized, alpn, extraCa };
    this._tlsRenew();
  }
  _tlsRenew() { if (this.listening) __tcpNative('secure', { id: this._tcpId, tls: this._tlsContext }); }
  _tcpListenOptions(options) { return { ...options, tls: this._tlsContext }; }
  // the handshake waits until the 'connection' listeners have seen the socket
  _tcpEvent(event) {
    super._tcpEvent(event);
    const socket = __tcpSockets.get(event.id);
    if (event.kind === 'accept' && socket && !socket._tcpNativeClosed) __tcpNative('proceed', { id: event.id });
  }
  _tcpAccepted() {
    const socket = new __TlsSocket(null, this._tcpOptions);
    __tlsWatchHandshake(this, socket);
    return socket;
  }
}
// Node's tls.Server is callable without `new`.
function __TlsServer(options, listener) { return Reflect.construct(__TlsServerState, [options, listener], new.target || __TlsServer); }
Object.setPrototypeOf(__TlsServer, __TcpServer);
__TlsServer.prototype = __TlsServerState.prototype;
Object.defineProperty(__TlsServer.prototype, 'constructor', { value: __TlsServer, writable: true, configurable: true });
const __tls = {
  Server: __TlsServer, TLSSocket: __TlsSocket, connect: __tlsConnect, createSecureContext: __tlsCreateSecureContext,
  createServer: (options, listener) => new __TlsServer(options, listener), checkServerIdentity: __tlsCheckServerIdentity, rootCertificates: [],
};
__tls.default = __tls;
