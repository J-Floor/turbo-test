// tls.connect and tls.Server over the loopback TCP transport, with rustls (TLS 1.2 and 1.3).
const __tlsProtocols = (names) => [names ?? []].flat().map(String);
function __tlsUnsupported(options) {
  for (const name of ['socket', 'path', 'pfx', 'passphrase', 'secureContext', 'checkServerIdentity', 'ciphers']) {
    if (options[name] !== undefined) throw __streamError('ERR_TLS_UNSUPPORTED_OPTION', 'TLS option ' + name + ' is not supported');
  }
}
function __tlsClientContext(options) {
  __httpsNodeOnly();
  __tlsUnsupported(options);
  return {
    ...__httpsTlsOptions(options),
    rejectUnauthorized: options.rejectUnauthorized ?? process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0',
    servername: options.servername, extraCa: process.env.NODE_EXTRA_CA_CERTS, alpn: __tlsProtocols(options.ALPNProtocols),
  };
}
// "CN=a\nO=b" as the object getPeerCertificate() gives.
const __tlsName = (text) => Object.fromEntries(String(text ?? '').split('\n').filter(Boolean).map((line) => line.split(/=(.*)/s, 2)));
class __TlsSocket extends __TcpSocket {
  constructor(options) {
    super({ allowHalfOpen: Boolean(options?.allowHalfOpen) });
    this.encrypted = true; this.authorized = false; this.authorizationError = null; this.alpnProtocol = false;
    this._tls = { context: null, server: null, protocol: null, peer: null, failed: null };
  }
  _tcpConnectOptions(options) { return { ...options, tls: this._tls.context }; }
  _tlsSecured(terms) {
    this._tlsTerms(terms);
    const { server, failed } = this._tls;
    if (!server) { this.emit('secureConnect'); return; }
    this.removeListener('error', failed);
    server.emit('secureConnection', this);
  }
  _tlsTerms(terms) {
    this.authorized = terms.authorized; this.authorizationError = terms.authorizationError ?? null;
    this.alpnProtocol = terms.alpnProtocol ?? false;
    this._tls.protocol = terms.protocol; this._tls.peer = terms.peerCertificate;
    if (terms.servername !== undefined) this.servername = terms.servername ?? false;
  }
  getProtocol() { return this._tls.protocol; }
  getPeerCertificate() {
    if (!this._tls.peer) return {};
    const certificate = new __X509Certificate(Buffer.from(this._tls.peer, 'base64'));
    const { subjectAltName: subjectaltname, validFrom: valid_from, validTo: valid_to, fingerprint256, raw } = certificate;
    return { subject: __tlsName(certificate.subject), issuer: __tlsName(certificate.issuer), subjectaltname, valid_from, valid_to, fingerprint256, raw };
  }
}
// connect(options), connect(port, options) and connect(port, host, options), each with a callback
function __tlsConnectArguments(args) {
  const values = [...args];
  const callback = typeof values[values.length - 1] === 'function' ? values.pop() : undefined;
  const [first, second, third] = values;
  if (typeof first === 'object') return { options: { ...first }, callback };
  if (typeof second === 'object') return { options: { ...second, port: first }, callback };
  return { options: { ...third, port: first, host: second }, callback };
}
function __tlsConnect(...args) {
  const { options, callback } = __tlsConnectArguments(args);
  const socket = new __TlsSocket(options);
  socket._tls.context = __tlsClientContext(options);
  socket.servername = options.servername ?? false;
  if (callback) socket.once('secureConnect', callback);
  if (options.timeout) socket.setTimeout(options.timeout);
  return socket.connect({ port: options.port, host: options.host || 'localhost' });
}
class __TlsServer extends __TcpServer {
  constructor(options, listener) {
    super();
    if (typeof options === 'function') { listener = options; options = {}; }
    __httpsNodeOnly();
    this._tlsOptions = options ?? {};
    this._tlsContext = { ...__httpsCheckedContext(this._tlsOptions), alpn: __tlsProtocols(this._tlsOptions.ALPNProtocols), contexts: [] };
    this._tcpOptions = { allowHalfOpen: Boolean(this._tlsOptions.allowHalfOpen) };
    if (listener) this.on('secureConnection', listener);
  }
  addContext(name, context) {
    if (this.listening) throw __streamError('ERR_TLS_UNSUPPORTED_OPTION', 'addContext() on a listening tls.Server is not supported');
    this._tlsContext.contexts.push({ name: String(name), ...__httpsTlsOptions(context) });
  }
  _tcpListenOptions(options) { return { ...options, tls: this._tlsContext }; }
  // a failed handshake is the server's 'tlsClientError', not an unhandled socket error
  _tcpAccepted() {
    const socket = new __TlsSocket(this._tcpOptions);
    socket._tls.server = this;
    socket._tls.failed = (error) => this.emit('tlsClientError', error, socket);
    socket.on('error', socket._tls.failed);
    return socket;
  }
}
const __tls = { Server: __TlsServer, TLSSocket: __TlsSocket, connect: __tlsConnect, createSecureContext: () => ({}), createServer: (options, listener) => new __TlsServer(options, listener), checkServerIdentity: () => undefined, rootCertificates: [] };
__tls.default = __tls;
