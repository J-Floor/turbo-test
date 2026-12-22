// ---- names few files use, of node:http and node:net ----
function __headersUnsent(message, what) {
  if (message.headersSent) throw __streamError('ERR_HTTP_HEADERS_SENT', `Cannot ${what} headers after they are sent to the client`);
}
const __isHeaderMap = (headers) => Boolean(headers) && !Array.isArray(headers) && typeof headers.keys === 'function' && typeof headers.get === 'function';
Object.assign(__HttpOutgoing.prototype, {
  setHeaders(headers) {
    __headersUnsent(this, 'set');
    if (!__isHeaderMap(headers)) throw __argTypeError('headers', 'an instance of Headers or Map', headers);
    // each cookie stays a header of its own
    const cookies = [];
    for (const [name, value] of headers) {
      if (name === 'set-cookie') cookies.push(...[value].flat());
      else this.setHeader(name, value);
    }
    if (cookies.length) this.setHeader('set-cookie', cookies);
    return this;
  },
  appendHeader(name, value) {
    __headersUnsent(this, 'append');
    __validateHeaderName(name);
    __validateHeaderValue(name, value);
    const before = this.getHeader(name);
    if (before === undefined) return this.setHeader(name, value);
    const entry = this._headers.get(name.toLowerCase());
    entry.value = [before, __httpHeaderValue(value)].flat();
    return this;
  },
  getRawHeaderNames() { return Array.from(this._headers.values(), (entry) => entry.name); },
});
__HttpServer.prototype.getConnections = function getConnections(callback) {
  __httpLater(() => callback(null, this._connections.size + this._upgraded.size));
  return this;
};

// The `lookup` option of a request or its agent: the caller's function finds the addresses.
const __httpGivenLookup = (options) => options.agent?.options?.lookup ?? options.lookup;
function __httpNeedsLookup(options) {
  const lookup = __httpGivenLookup(options);
  if (!lookup || options.socketPath || globalThis.__ttIsIP(options.hostname)) return false;
  if (typeof lookup !== 'function') throw __usageTypeError('options.lookup', 'property', 'function', lookup);
  options.lookup = lookup;
  return true;
}
function __httpLookup(request, options) {
  const { hostname, family = 0, hints = 0, lookup } = options;
  const all = __tcpAutoSelectFamily && options.autoSelectFamily !== false && family === 0;
  request._constructed = false;
  let answered = false;
  lookup(hostname, all ? { family, hints, all } : { family, hints }, __httpCapture((error, address) => {
    if (answered || request.destroyed) return;
    answered = true;
    if (error) request._refused(error);
    else __httpOpenFirst(request, options, [address].flat().map((one) => one?.address ?? one));
    __streamConstructed(request);
    if (request._flushWaits) request.flushHeaders();
  }));
}
// A TLS connection is made on a thread of its own, which tries the addresses itself.
function __httpOpenFirst(request, options, addresses) {
  if (options._tls) { request._open({ ...options, _tls: { ...options._tls, addresses } }); return; }
  const errors = [];
  for (const hostname of addresses) {
    const refused = __httpTryOpen(request, { ...options, hostname });
    if (!refused) return;
    errors.push(refused);
  }
  request._refused(errors.length === 1 ? errors[0] : Object.assign(new AggregateError(errors), { code: errors[0]?.code ?? 'ENOTFOUND' }));
}
function __httpTryOpen(request, options) {
  let refused = null;
  request._refused = (error) => { refused = error; };
  request._open(options);
  delete request._refused;
  return refused;
}

// Node's destroySoon and resetAndDestroy: once all is written, or at once with a RST.
function __destroySoon() {
  if (this.writable) this.end();
  if (this.writableFinished) this.destroy();
  else this.once('finish', this.destroy);
}
function __tcpResetAndDestroy() {
  if (this.connecting) { this.once('connect', () => this.resetAndDestroy()); return this; }
  if (this._tcpId === null || this._tcpNativeClosed) { this.destroy(__streamError('ERR_SOCKET_CLOSED', 'Socket is closed')); return this; }
  __tcpNative('resetOnClose', { id: this._tcpId });
  this.resetAndClosing = true;
  return this.destroy();
}
function __httpResetAndDestroy() {
  if (this.destroyed) return this;
  __httpNative('resetOnClose', { id: this._connection.id });
  return this.destroy();
}
const __tcpReadyState = (socket) => {
  if (socket.connecting) return 'opening';
  if (socket.readable && socket.writable) return 'open';
  if (socket.readable) return 'readOnly';
  return socket.writable ? 'writeOnly' : 'closed';
};
for (const [target, name, value] of [
  [__TcpSocket, 'destroySoon', __destroySoon], [__HttpUpgradedSocket, 'destroySoon', __destroySoon],
  [__TcpSocket, 'resetAndDestroy', __tcpResetAndDestroy], [__HttpSocket, 'resetAndDestroy', __httpResetAndDestroy], [__HttpUpgradedSocket, 'resetAndDestroy', __httpResetAndDestroy],
]) Object.defineProperty(target.prototype, name, { value, writable: true, configurable: true });
Object.defineProperty(__TcpSocket.prototype, 'readyState', { get() { return this._tcpId === null && !this.connecting ? 'closed' : __tcpReadyState(this); }, configurable: true });
