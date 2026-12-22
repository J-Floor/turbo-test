// Loopback HTTP/1 transport. Socket ownership and byte framing are native; callbacks stay in V8.
const __httpConnections = new Map();
const __httpServers = new Map();
let __httpPollTimer = null;
// A reset the kernel reported reads as Node's socket errors do.
function __httpFailure(data) {
  const reset = data.code === 'ECONNRESET' && data.message.includes('os error');
  const error = Object.assign(new Error(reset ? 'read ECONNRESET' : data.message), { code: data.code });
  if (reset) Object.assign(error, { errno: process.platform === 'darwin' ? -54 : -104, syscall: 'read' });
  return error;
}
function __httpNative(operation, args = {}) {
  const result = JSON.parse(globalThis.__ttHttp(operation, JSON.stringify(args)));
  if (result.error) throw __httpFailure(result.error);
  return result.value;
}
function __httpBytes(value, encoding) {
  if (typeof value === 'string') return Buffer.from(value, encoding);
  if (value instanceof Uint8Array) return Buffer.from(value);
  throw new TypeError('HTTP chunks must be strings, Buffers or Uint8Arrays');
}
function __httpLater(fn) { __realJobs.queueMicrotask(fn); }
function __httpCapture(fn) { return typeof __captureAsyncContext === 'function' ? __captureAsyncContext(fn) : fn; }
class __HttpSocket extends __EventEmitter {
  constructor(connection, address) { super(); Object.assign(this, address); this._connection = connection; }
  get readable() { return !this._connection.closed; }
  get writable() { return !this._connection.closed; }
  get destroyed() { return Boolean(this._connection.closed); }
  destroy(error) { __httpClose(this._connection, error); return this; }
  // Node's inactivity timeout. The transport poll checks it, so it adds no timer of its own.
  setTimeout(delay, callback) {
    this.timeout = __httpTimeoutDelay(delay);
    if (callback) this._timeoutListener(callback);
    __httpSocketActivity(this._connection);
    return this;
  }
  _timeoutListener(callback) {
    if (this.timeout) this.once('timeout', callback);
    else this.removeListener('timeout', callback);
  }
  // Keep-alive probes have no observable effect on a loopback connection.
  setKeepAlive() { return this; }
  setNoDelay(noDelay = true) {
    if (!this.destroyed) __httpNative('setNoDelay', { id: this._connection.id, enabled: !!noDelay });
    return this;
  }
  address() { return { address: this.localAddress, port: this.localPort, family: String(this.localAddress).includes(':') ? 'IPv6' : 'IPv4' }; }
}
function __httpTimeoutDelay(delay) {
  if (typeof delay !== 'number') throw Object.assign(new TypeError('The "msecs" argument must be of type number'), { code: 'ERR_INVALID_ARG_TYPE' });
  if (!(delay >= 0 && delay < Infinity)) throw Object.assign(new RangeError('The value of "msecs" is out of range. It must be a non-negative finite number'), { code: 'ERR_OUT_OF_RANGE' });
  return delay;
}
function __httpSocketActivity(connection) {
  const delay = connection.socket.timeout;
  connection.idleDue = delay > 0 ? __loop.now + delay : Infinity;
}
function __httpCheckIdle(connection) {
  if (connection.idleDue <= __loop.now) __hostCallback(__httpIdle, connection);
}
function __httpIdle(connection) {
  connection.idleDue = Infinity;
  connection.dispatch({ kind: 'idle' });
}
function __httpSocketClosed(connection, error) {
  const socket = connection.socket;
  if (!socket) return;
  __httpLater(() => {
    if (error && socket.listenerCount('error')) socket.emit('error', error);
    socket.emit('close', Boolean(error));
  });
}
function __httpRegister(connection) {
  const Socket = connection.socket.encrypted && !connection.server ? __HttpsSocket : __HttpSocket;
  connection.socket = new Socket(connection, connection.socket);
  connection.dispatch = __httpCapture((event) => __httpConnectionEvent(connection, event));
  __httpConnections.set(connection.id, connection);
}
function __httpEnsurePoll() {
  if (__httpPollTimer !== null) return;
  __httpPollTimer = __realTimers.setTimeout(__httpPoll, 1);
}
function __httpPoll() {
  __httpPollTimer = null;
  const events = __httpNative('poll');
  // A listener that throws is uncaught; the other events and the next poll still run.
  for (const group of __httpEventGroups(events)) {
    try { __hostCallback(__httpDispatchGroup, group); } catch (error) { __reportUncaught(error, __httpPoll); }
  }
  for (const connection of __httpConnections.values()) {
    try { __httpCheckIdle(connection); } catch (error) { __reportUncaught(error, __httpPoll); }
  }
  if (__httpConnections.size || __httpServers.size) __httpEnsurePoll();
}
// One socket read is one Node callback: its parser emits a message's headers, body and end
// before the read's nextTicks and promise jobs run. Consecutive parsed events of a connection
// in a poll come from one read, so they share a host callback scope.
const __httpParsed = (event) => event.kind === 'headers' || event.kind === 'data' || event.kind === 'end';
function __httpEventGroups(events) {
  const groups = [];
  for (const event of events) {
    const last = groups[groups.length - 1];
    if (last && __httpParsed(event) && __httpParsed(last[0]) && last[0].id === event.id) last.push(event);
    else groups.push([event]);
  }
  return groups;
}
function __httpDispatchGroup(group) { for (const event of group) __httpEvent(event); }
function __httpReset() {
  if (__httpPollTimer !== null) __realTimers.clearTimeout(__httpPollTimer);
  __httpPollTimer = null;
  __fetchFailOpen(); __httpNative('reset'); __httpConnections.clear(); __httpServers.clear();
}
function __httpWrite(connection, bytes, finish, callback) {
  if (!bytes.length && !finish) { __httpLater(callback); return; }
  __httpWriteChunk(connection, bytes, 0, finish, __httpCapture(callback));
}
function __httpWriteChunk(connection, bytes, offset, finish, callback) {
  const end = Math.min(offset + 65536, bytes.length);
  const last = end === bytes.length;
  try {
    __httpNative('send', { id: connection.id, data: bytes.subarray(offset, end).toString('base64'), finish: finish && last });
    if (end > offset) __httpRequestActivity(connection);
    connection.callbacks.push((error) => {
      if (error || last) callback(error);
      else __httpWriteChunk(connection, bytes, end, finish, callback);
    });
    __httpEnsurePoll();
  } catch (error) { __httpWriteRefused(connection, error, callback); }
}
// The transport can have closed while the peer's answer still waits to be delivered. As in Node,
// the answer comes first: the close event behind it settles the write.
function __httpWriteRefused(connection, error, callback) {
  const answerWaits = error.code === 'ERR_SOCKET_CLOSED' && connection.id && !connection.closed;
  if (answerWaits) connection.callbacks.push(callback);
  else __httpLater(() => callback(error));
}
function __httpForget(connection) {
  if (connection.closed) return false;
  connection.closed = true;
  __httpConnections.delete(connection.id);
  if (connection.server) __httpServerForgets(connection);
  return true;
}
function __httpServerForgets(connection) {
  const { server } = connection;
  server._connections.delete(connection); server._upgraded.delete(connection); server._checkClosed();
}
function __httpClose(connection, reason, owner) {
  if (!connection || !__httpForget(connection)) return;
  __httpNative('close', { id: connection.id });
  const error = reason || __streamError('ECONNRESET', 'Socket was destroyed');
  connection.callbacks.splice(0).forEach((callback) => callback(error));
  if (connection.incoming !== owner) __httpCloseIncoming(connection, error, owner);
  if (connection.outgoing !== owner) __httpOutgoingClosed(connection, error);
  __httpSocketClosed(connection, reason);
}
function __httpCloseIncoming(connection, error, owner) {
  // Node lets a redirect client discard the response before the request abort propagates.
  const close = () => __httpIncomingClosed(connection.incoming, error);
  if (!connection.server && owner === connection.outgoing) __httpLater(close);
  else close();
}
function __httpEvent(event) {
  if (event.kind === 'accept') { __httpAccept(event); return; }
  const connection = __httpConnections.get(event.id);
  if (!connection) return;
  connection.dispatch(event);
}
function __httpRequestActivity(connection) {
  __httpSocketActivity(connection);
  if (!connection.server) connection.outgoing?._refreshTimeout();
}
// The socket handed to an 'upgrade' or 'connect' listener: the connection's bytes both ways.
class __HttpUpgradedSocket extends __Duplex {
  constructor(connection) {
    super();
    const { localAddress, localPort, remoteAddress, remotePort, encrypted } = connection.socket;
    Object.assign(this, { localAddress, localPort, remoteAddress, remotePort, encrypted, _connection: connection });
  }
  _read() {}
  _write(chunk, encoding, callback) { __httpWrite(this._connection, __httpBytes(chunk, encoding), false, callback); }
  _final(callback) {
    if (this._connection.closed) callback();
    else __httpWrite(this._connection, Buffer.alloc(0), true, callback);
  }
  _destroy(error, callback) { __httpClose(this._connection, error); callback(error); }
  setNoDelay(noDelay = true) {
    if (!this._connection.closed) __httpNative('setNoDelay', { id: this._connection.id, enabled: !!noDelay });
    return this;
  }
  setKeepAlive() { return this; }
  setTimeout(delay, callback) {
    if (callback) this.once('timeout', callback);
    this._connection.socket.setTimeout(delay);
    return this;
  }
  ref() { return this; }
  unref() { return this; }
}
// Hand the connection to the listener of its server or request; false when there is none.
function __httpUpgrade(connection, incoming) {
  const owner = connection.server || connection.outgoing;
  const method = connection.server ? incoming.method : owner.method;
  const name = method === 'CONNECT' ? 'connect' : 'upgrade';
  if (!owner.listenerCount(name)) return false;
  const stream = new __HttpUpgradedSocket(connection);
  incoming.socket = incoming.connection = stream; incoming.complete = true; incoming.push(null);
  connection.upgraded = stream; connection.incoming = connection.outgoing = null;
  if (!connection.server) __httpRequestUpgraded(owner);
  else __httpServerUpgraded(connection);
  owner.emit(name, incoming, stream, Buffer.alloc(0));
  return true;
}
// As in Node, the server no longer counts an upgraded connection among those closeIdle- and
// closeAllConnections() end, but close() still waits for it.
function __httpServerUpgraded({ server, socket }) {
  socket.setTimeout(0);
  const connection = __httpConnections.get(socket._connection.id);
  server._connections.delete(connection); server._upgraded.add(connection);
}
function __httpRequestUpgraded(request) {
  request._clearTimeout(); request._timeoutDelay = 0;
  __httpLater(() => { request.closed = true; request.emit('close'); });
}
function __httpUpgradedEvent(connection, event) {
  if (event.kind === 'data') { __httpSocketActivity(connection); connection.upgraded.push(Buffer.from(event.data, 'base64')); }
  else if (event.kind === 'eof') __httpUpgradedEof(connection);
  else if (event.kind === 'idle') connection.upgraded.emit('timeout');
  else if (event.kind === 'drain') connection.callbacks.splice(0).forEach((callback) => callback());
  else if (event.kind === 'close') __httpUpgradedClosed(connection, event.error);
}
// The peer sent its FIN: a server's socket stays writable, a client's ends too, as in Node.
function __httpUpgradedEof(connection) {
  const stream = connection.upgraded;
  connection.readShut = true;
  if (!connection.server) stream.once('end', () => stream.end());
  __httpEndStream(stream);
}
// As net.Socket: the end is reached also by a stream nothing reads from.
function __httpEndStream(stream) {
  stream.push(null);
  if (!stream.readableLength) stream.read(0);
}
function __httpUpgradedClosed(connection, data) {
  if (!__httpForget(connection)) return;
  const stream = connection.upgraded;
  const error = data && __httpFailure(data);
  connection.callbacks.splice(0).forEach((callback) => callback(error || __streamError('ECONNRESET', 'Socket closed')));
  __httpSocketClosed(connection, error);
  if (error) { stream.destroy(error); return; }
  if (stream.readableEnded) { stream.destroy(); return; }
  stream.once('end', () => stream.destroy());
  if (!connection.readShut) __httpEndStream(stream);
}
function __httpConnectionEvent(connection, event) {
  if (connection.upgraded) { __httpUpgradedEvent(connection, event); return; }
  const side = __httpSideEvents.get(event.kind);
  if (side) { side(connection, event); return; }
  if (event.kind === 'secureConnect') { Object.assign(connection.socket, event.socket, { encrypted: true, connecting: false }); connection.socket.emit('connect'); connection.socket.emit('secureConnect'); return; }
  if (event.kind === 'headers' || event.kind === 'data') __httpRequestActivity(connection);
  if (event.kind === 'headers') __httpHeaders(connection, event);
  else __httpBodyEvent(connection, event);
}
function __httpSecured(connection, tls) {
  const { protocol, cipher, peerCertificates, ...agreed } = tls;
  Object.assign(connection.socket, agreed, { getProtocol: () => protocol, getPeerCertificate: (detailed) => __tlsPeerCertificate(peerCertificates, detailed) });
  connection.secured = true;
  connection.server.emit('secureConnection', connection.socket);
}
// A 1xx answer: Node emits 'information' for each, and 'continue' for a 100 as well.
function __httpInformation(request, event) {
  const { statusCode, statusMessage, httpVersion, httpVersionMajor, httpVersionMinor } = __httpStatusLine(event.line);
  if (statusCode === 100) request.emit('continue');
  request.emit('information', { statusCode, statusMessage, httpVersion, httpVersionMajor, httpVersionMinor, headers: __httpHeaderObject(event.headers), rawHeaders: event.headers.flat() });
}
function __httpVersion(text) {
  const httpVersion = text.slice(5), [major, minor] = httpVersion.split('.');
  return { httpVersion, httpVersionMajor: Number(major), httpVersionMinor: Number(minor) };
}
function __httpStatusLine(line) {
  const [version, status, ...reason] = line.split(' ');
  return { ...__httpVersion(version), statusCode: Number(status), statusMessage: reason.join(' ') };
}
function __httpRequestLine(line) {
  const [method, url, version] = line.split(' ');
  return { ...__httpVersion(version), method, url };
}
// The events that carry no part of a message.
const __httpSideEvents = new Map([
  ['information', (connection, event) => __httpInformation(connection.outgoing, event)],
  ['secureConnection', (connection, event) => __httpSecured(connection, event.tls)],
]);
function __httpBodyEvent(connection, event) {
  if (event.kind === 'data') connection.incoming.push(Buffer.from(event.data, 'base64'));
  else if (event.kind === 'end') __httpEnd(connection, event.trailers);
  else if (event.kind === 'drain') connection.callbacks.splice(0).forEach((callback) => callback());
  else if (event.kind === 'close') __httpClosed(connection, event.error);
  else if (event.kind === 'idle') connection.socket.emit('timeout');
}
function __httpAccept(event) {
  const server = __httpServers.get(event.server);
  if (!server) { __httpNative('close', { id: event.id }); return; }
  server._accept(event);
}
function __httpAccepted(server, event) {
  const connection = { id: event.id, server, callbacks: [], incoming: null, outgoing: null, socket: event.socket };
  __httpRegister(connection); server._connections.add(connection);
  connection.socket.on('timeout', () => __httpServerIdle(connection));
  if (server.timeout) connection.socket.setTimeout(server.timeout);
  server.emit('connection', connection.socket);
}
// Node's socketOnTimeout: the unfinished request, the response and the server each hear it,
// and a connection nobody listens on is destroyed.
function __httpServerIdle({ server, socket, incoming, outgoing }) {
  const heard = [
    incoming && !incoming.complete && incoming.emit('timeout', socket),
    outgoing && outgoing.emit('timeout', socket),
    server.emit('timeout', socket),
  ];
  if (!heard.includes(true)) socket.destroy();
}
function __httpHeaderObject(pairs) {
  const headers = Object.create(null);
  for (const [key, value] of pairs) __httpAddHeader(headers, key.toLowerCase(), value);
  return headers;
}
// Of these the first value counts (Node's matchKnownFields).
const __httpSingleHeaders = new Set(['age', 'authorization', 'content-length', 'content-type', 'etag', 'expires', 'from', 'host', 'if-modified-since', 'if-unmodified-since',
  'last-modified', 'location', 'max-forwards', 'proxy-authorization', 'referer', 'retry-after', 'server', 'user-agent']);
function __httpAddHeader(headers, key, value) {
  if (key === 'set-cookie') { (headers[key] || (headers[key] = [])).push(value); return; }
  if (headers[key] === undefined) headers[key] = value;
  else if (!__httpSingleHeaders.has(key)) headers[key] += (key === 'cookie' ? '; ' : ', ') + value;
}
// headersDistinct, trailersDistinct: every value of each name.
function __httpDistinct(raw) {
  const headers = Object.create(null);
  for (let i = 0; i < raw.length; i += 2) (headers[raw[i].toLowerCase()] ||= []).push(raw[i + 1]);
  return headers;
}
function __httpHeaders(connection, event) {
  const Incoming = connection.socket.encrypted && !connection.server ? __HttpsIncoming : __HttpIncoming;
  const incoming = new Incoming(connection, event);
  connection.incoming = incoming;
  if (event.upgrade) __httpUpgradeHeaders(connection, incoming, event.body);
  else __httpMessage(connection, incoming);
}
// Without a listener, as Node: a server takes an upgrade request as a plain one and drops a
// CONNECT, and a client drops the connection. A request's body follows as usual.
function __httpUpgradeHeaders(connection, incoming, body) {
  if (__httpUpgrade(connection, incoming)) return;
  if (!connection.server || incoming.method === 'CONNECT') { __httpClose(connection); return; }
  __httpMessage(connection, incoming);
  if (!body) __httpEnd(connection);
}
function __httpMessage(connection, incoming) {
  if (!connection.server) { connection.outgoing.emit('response', incoming); return; }
  const response = new __HttpResponse(connection, incoming);
  connection.outgoing = response;
  __httpServe(connection.server, incoming, response);
}
function __httpServe(server, incoming, response) {
  if (String(incoming.headers.expect).toLowerCase() !== '100-continue') { server.emit('request', incoming, response); return; }
  if (server.emit('checkContinue', incoming, response)) return;
  response.writeContinue();
  server.emit('request', incoming, response);
}
function __httpEnd(connection, trailers = []) {
  if (!connection.incoming) return;
  Object.assign(connection.incoming, { rawTrailers: trailers.flat(), trailers: __httpHeaderObject(trailers) });
  connection.incoming.complete = true;
  if (!connection.server) connection.outgoing._clearTimeout();
  connection.incoming.push(null);
}
function __httpClosed(connection, data) {
  if (!__httpForget(connection)) return;
  const error = data && __httpNoAnswer(connection, __httpFailure(data));
  __httpFailWrites(connection, error);
  __httpIncomingClosed(connection.incoming, error);
  __httpOutgoingClosed(connection, error);
  __httpSocketClosed(connection, error);
  if (__httpBadRequest(connection, error)) __httpClientError(connection, error);
}
// A client's bytes that are no request, or that break the one they are in.
function __httpBadRequest({ server, incoming }, error) {
  return Boolean(server && error) && (!incoming || String(error.code).startsWith('HPE_'));
}
function __httpClientError({ server, socket, secured }, error) {
  if (socket.encrypted && !secured) server.emit('tlsClientError', error, socket);
  else server.emit('clientError', error, { destroy() {} });
}
// A peer that closed before any response: Node's "socket hang up", not the parser's report.
function __httpNoAnswer(connection, error) {
  const unanswered = !connection.server && !connection.incoming && error.message.startsWith('Socket closed before');
  if (unanswered) error.message = 'socket hang up';
  return error;
}
// A request body still being written when the whole response is in is not an error.
function __httpFailWrites(connection, error) {
  const answered = !connection.server && connection.incoming?.complete;
  const failure = answered ? undefined : error || __streamError('ECONNRESET', 'Socket closed');
  connection.callbacks.splice(0).forEach((callback) => callback(failure));
}
function __httpOutgoingClosed(connection, error) {
  const outgoing = connection.outgoing;
  if (!outgoing || outgoing.destroyed) return;
  if (!connection.server) { __httpRequestClosed(outgoing, error); return; }
  if (!outgoing._transportFinished) outgoing.destroy(error);
  else __httpLater(() => { outgoing.closed = true; outgoing.emit('close'); });
}
function __httpIncomingClosed(incoming, error) {
  if (!incoming || incoming.destroyed) return;
  if (__httpCutOff(incoming)) __httpIncomingAborted(incoming, error);
  else __httpIncomingCompleteClose(incoming);
}
// As in Node, a server's response closes before the request reports the error.
function __httpIncomingAborted(incoming, error) {
  incoming.aborted = true; incoming.emit('aborted');
  const destroy = () => incoming.destroy(incoming.listenerCount('error') ? error || __streamError('ECONNRESET', 'aborted') : undefined);
  if (incoming._connection.server) __httpLater(() => __httpLater(destroy));
  else destroy();
}
// The message had not all arrived, or a server had neither read it nor answered yet.
function __httpCutOff(incoming) {
  const { server, outgoing } = incoming._connection;
  return !incoming.complete || Boolean(server && !incoming.readableEnded && !outgoing?._transportFinished);
}
function __httpIncomingCompleteClose(incoming) {
  if (incoming.destroyed) return;
  const close = () => __httpLater(() => {
    if (incoming.closed) return;
    incoming.closed = true; incoming.emit('close');
  });
  // A complete message can still hold unread bytes after its socket has closed.
  if (incoming.readableEnded) close();
  else incoming.once('end', close);
}
function __httpRequestClosed(request, error) {
  request._clearTimeout();
  if (request.destroyed) return;
  if (error && !request._connection.incoming) request.destroy(error);
  else if (!request._connection.incoming) request.destroy(__streamError('ECONNRESET', 'Socket closed before response'));
  else { request.closed = true; __httpLater(() => request.emit('close')); }
}
class __HttpIncoming extends __Readable {
  constructor(connection, event) {
    super({ autoDestroy: false });
    this._connection = connection; this.headers = __httpHeaderObject(event.headers);
    this.rawHeaders = event.headers.flat(); this.rawTrailers = []; this.trailers = {}; this.complete = false; this.aborted = false;
    Object.assign(this, connection.server ? __httpRequestLine(event.line) : __httpStatusLine(event.line));
    if (connection.server) {
      this.on('error', () => {});
      // a request read to its end closes, whatever its response still does
      this.once('end', () => __httpIncomingCompleteClose(this));
    }
    this.socket = connection.socket; this.connection = this.socket;
  }
  // Made at the first read and kept, so what a listener deletes or sets stays.
  get headersDistinct() { return this._headersDistinct ||= __httpDistinct(this.rawHeaders); }
  set headersDistinct(value) { this._headersDistinct = value; }
  get trailersDistinct() { return this._trailersDistinct ||= __httpDistinct(this.rawTrailers); }
  set trailersDistinct(value) { this._trailersDistinct = value; }
  _read() {}
  setTimeout(delay, callback) {
    if (callback) this.on('timeout', callback);
    if (!this._connection.server) this._forwardTimeout();
    this.socket.setTimeout(delay);
    return this;
  }
  // A server connection emits 'timeout' on its request itself; a response hears its socket's.
  _forwardTimeout() {
    if (this._timeoutForwarder) return;
    this._timeoutForwarder = () => this.emit('timeout');
    this.socket.on('timeout', this._timeoutForwarder);
  }
  _destroy(error, callback) { __httpClose(this._connection, error, this); callback(error); }
}
const __httpTokenFormat = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const __httpBadValue = /[^\t\x20-\x7e\x80-\xff]/;
function __httpHeaderName(name) {
  name = String(name);
  if (!__httpTokenFormat.test(name)) throw __streamError('ERR_INVALID_HTTP_TOKEN', 'Invalid HTTP header name');
  return name.toLowerCase();
}
function __httpHeaderValue(value) {
  if (Array.isArray(value)) return value.map((part) => __httpHeaderValue(part));
  value = String(value);
  if (/[^\t\x20-\xff]/.test(value)) throw __streamError('ERR_INVALID_CHAR', 'Invalid character in HTTP header');
  return value;
}
function __httpHeaderLines(entry) {
  const values = Array.isArray(entry.value) ? entry.value : [entry.value];
  return values.map((value) => entry.name + ': ' + value);
}
function __httpLatinBytes(text) {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return Buffer.from(bytes);
}
class __HttpOutgoing extends __Writable {
  constructor(connection) {
    super({ autoDestroy: false }); this._connection = connection;
    this._headers = new Map(); this.headersSent = false; this._chunked = false; this._bodySize = 0;
    this.useChunkedEncodingByDefault = true; this._contentLength = undefined;
  }
  end(chunk, encoding, callback) {
    // writes that still wait (corked, or for an address) are part of the body too
    if (!this.headersSent && !this.writableLength) this._contentLength = __httpBodyLength(typeof chunk === 'function' ? null : chunk, encoding);
    return super.end(chunk, encoding, callback);
  }
  setHeader(name, value) {
    if (this.headersSent) throw __streamError('ERR_HTTP_HEADERS_SENT', 'Headers already sent');
    const key = __httpHeaderName(name); this._headers.set(key, { name: String(name), value: __httpHeaderValue(value) }); return this;
  }
  getHeader(name) { return this._headers.get(String(name).toLowerCase())?.value; }
  hasHeader(name) { return this._headers.has(String(name).toLowerCase()); }
  removeHeader(name) {
    if (this.headersSent) throw __streamError('ERR_HTTP_HEADERS_SENT', 'Headers already sent');
    this._headers.delete(String(name).toLowerCase());
  }
  getHeaderNames() { return Array.from(this._headers.keys()); }
  // The headers go out now, ahead of the body.
  flushHeaders() {
    if (!this.headersSent && !this.destroyed && !this._connectionError) __httpWrite(this._connection, this._head(), false, () => {});
  }
  getHeaders() { return Object.fromEntries(Array.from(this._headers, ([key, entry]) => [key, entry.value])); }
  // sent after a chunked body
  addTrailers(headers) {
    const pairs = Array.isArray(headers) ? headers : Object.entries(headers);
    this._trailer = pairs.map(([name, value]) => { __httpHeaderName(name); return name + ': ' + __httpHeaderValue(value) + '\r\n'; }).join('');
  }
  _noBody() { return false; }
  _write(chunk, encoding, callback) {
    const bytes = __httpBytes(chunk, encoding); this._bodySize += bytes.length;
    const head = this._head();
    const body = this._noBody() ? Buffer.alloc(0) : __httpFrame(bytes, this._chunked);
    __httpWrite(this._connection, Buffer.concat([head, body]), false, callback);
  }
  _final(callback) {
    const head = this._head();
    const tail = this._chunked ? __httpLatinBytes('0\r\n' + (this._trailer || '') + '\r\n') : Buffer.alloc(0);
    __httpWrite(this._connection, Buffer.concat([head, tail]), this instanceof __HttpResponse, (error) => {
      if (!error) this._transportFinished = true;
      callback(error);
    });
  }
  _head() {
    if (this.headersSent) return Buffer.alloc(0);
    this.headersSent = true;
    this.setFraming();
    const lines = Array.from(this._headers.values(), (entry) => __httpHeaderLines(entry)).flat();
    return __httpLatinBytes(this._firstLine() + '\r\n' + lines.join('\r\n') + '\r\n\r\n');
  }
  setFraming() {
    __httpConnectionFraming(this);
    if (this._noBody()) return;
    if (!this._headers.has('content-length') && !this._headers.has('transfer-encoding')) __httpDefaultFraming(this);
    this._chunked = __httpTransferFraming(this);
  }
  _destroy(error, callback) { __httpClose(this._connection, error, this); callback(error); }
}
// Node's _storeHeader without explicit framing headers: GET/HEAD/DELETE/OPTIONS/TRACE/CONNECT
// requests (useChunkedEncodingByDefault false) send their body bare; other messages use
// Content-Length for a body handed whole to end() before the headers went out, else chunked.
function __httpDefaultFraming(message) {
  if (!message.useChunkedEncodingByDefault) return;
  if (typeof message._contentLength === 'number') message._headers.set('content-length', { name: 'Content-Length', value: String(message._contentLength) });
  else message._headers.set('transfer-encoding', { name: 'Transfer-Encoding', value: 'chunked' });
}
function __httpBodyLength(chunk, encoding) {
  if (chunk == null) return 0;
  return Buffer.byteLength(chunk, typeof encoding === 'string' ? encoding : undefined);
}
const __httpBodilessMethods = new Set(['GET', 'HEAD', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT']);
// Every connection carries one message pair and then closes. A message that asks for keep-alive
// is accepted (Node serves it) and goes out as `Connection: close`; the peer reconnects.
function __httpConnectionFraming(message) {
  const connection = String(message.getHeader('connection') || 'close').toLowerCase();
  if (connection === 'upgrade' && message.hasHeader('upgrade')) return;
  if (connection !== 'close' && connection !== 'keep-alive') throw __streamError('ERR_HTTP_UNSUPPORTED_KEEP_ALIVE', 'Only close and keep-alive connections are supported');
  message._headers.set('connection', { name: 'Connection', value: 'close' });
}
function __httpTransferFraming(message) {
  const transfer = message.getHeader('transfer-encoding');
  if (transfer === undefined) return false;
  if (String(transfer).toLowerCase() !== 'chunked') throw __streamError('ERR_HTTP_UNSUPPORTED_TRANSFER_ENCODING', 'Only chunked transfer encoding is supported');
  if (message.hasHeader('content-length')) throw __streamError('ERR_HTTP_CONTENT_LENGTH_MISMATCH', 'Conflicting HTTP body framing');
  return true;
}
function __httpFrame(bytes, chunked) {
  if (!chunked || !bytes.length) return bytes;
  return Buffer.concat([Buffer.from(bytes.length.toString(16) + '\r\n'), bytes, Buffer.from('\r\n')]);
}
const __httpLinkFormat = /^(?:<[^>\r\n]*>)(?:\s*;\s*[^;"\s]+(?:=(")?[^;"\s]*\1)?)*$/;
function __httpCheckHints(hints) {
  if (hints === null || typeof hints !== 'object' || Array.isArray(hints)) throw Object.assign(new TypeError('The "hints" argument must be of type object.' + __usageReceived(hints)), { code: 'ERR_INVALID_ARG_TYPE' });
}
function __httpCheckLink(link) {
  if (!__httpLinkFormat.test(link)) throw Object.assign(new TypeError(`The argument 'hints' must be an array or string of format "</styles.css>; rel=preload; as=style". Received ${__util.inspect(link)}`), { code: 'ERR_INVALID_ARG_VALUE' });
}
function __httpHintLine([name, value]) {
  if (!__httpTokenFormat.test(name)) throw __codecError(TypeError, 'ERR_INVALID_HTTP_TOKEN', `Header name must be a valid HTTP token ["${name}"]`);
  if (__httpBadValue.test(value)) throw __codecError(TypeError, 'ERR_INVALID_CHAR', `Invalid character in header content ["${name}"]`);
  return name + ': ' + value;
}
function __httpEarlyHints(hints) {
  __httpCheckHints(hints);
  const { link, ...others } = hints, links = [link ?? []].flat();
  links.forEach(__httpCheckLink);
  if (!links.length) return '';
  return ['Link: ' + links.join(', '), ...Object.entries(others).map(__httpHintLine)].join('\r\n') + '\r\n';
}
class __HttpResponse extends __HttpOutgoing {
  constructor(connection, incoming) {
    super(connection);
    // A client that went away closes the response; as in Node it is not an 'error' to handle.
    this.on('error', () => {});
    this.socket = connection.socket; this.connection = this.socket; this.req = incoming; this.statusCode = 200; this.statusMessage = undefined; }
  setTimeout(delay, callback) {
    if (callback) this.on('timeout', callback);
    this.socket.setTimeout(delay);
    return this;
  }
  _inform(head, callback) {
    if (this.headersSent) throw __streamError('ERR_HTTP_HEADERS_SENT', 'Cannot write headers after they are sent to the client');
    __httpWrite(this._connection, __httpLatinBytes('HTTP/1.1 ' + head + '\r\n'), false, () => callback?.());
  }
  writeContinue(callback) { this._inform('100 Continue\r\n', callback); }
  writeProcessing(callback) { this._inform('102 Processing\r\n', callback); }
  writeEarlyHints(hints, callback) {
    const lines = __httpEarlyHints(hints);
    if (lines) this._inform('103 Early Hints\r\n' + lines, callback);
  }
  _noBody() { return this.req.method === 'HEAD' || this.statusCode === 204 || this.statusCode === 304; }
  _firstLine() {
    if (!Number.isInteger(this.statusCode) || this.statusCode < 100 || this.statusCode > 999) throw new RangeError('Invalid HTTP status');
    if (this.statusCode < 200) throw __streamError('ERR_HTTP_UNSUPPORTED_STATUS', 'Informational responses and upgrades are not supported');
    return 'HTTP/1.1 ' + this.statusCode + ' ' + __httpHeaderValue(this.statusMessage || globalThis.__STATUS_TEXT[this.statusCode] || 'unknown');
  }
  writeHead(status, reason, headers) {
    if (typeof reason === 'object') { headers = reason; reason = undefined; }
    this.statusCode = status; this.statusMessage = reason;
    if (headers) for (const [key, value] of Object.entries(headers)) this.setHeader(key, value);
    return this;
  }
}
function __httpInput(input) {
  const url = typeof input === 'string' ? new URL(input) : input;
  if (!__isUrlLike(url)) return { ...input };
  return { ...url, protocol: url.protocol, hostname: url.hostname, port: url.port || undefined, path: (url.pathname || '') + (url.search || ''), auth: __httpUrlAuth(url) };
}
function __httpUrlAuth(url) {
  if (!url.username && !url.password) return undefined;
  return decodeURIComponent(url.username) + ':' + decodeURIComponent(url.password);
}
function __httpHostHeader(options) {
  const host = options.hostname.includes(':') && !options.hostname.startsWith('[') ? '[' + options.hostname + ']' : options.hostname;
  const defaultPort = options.defaultPort;
  return host + (options.port === defaultPort ? '' : ':' + options.port);
}
function __httpAuthorization(request, options) {
  if (!options.auth || request.hasHeader('authorization')) return;
  if (typeof options.auth !== 'string') throw new TypeError('HTTP auth must be a string');
  request.setHeader('Authorization', 'Basic ' + Buffer.from(options.auth).toString('base64'));
}
function __httpDefaultPort(options) {
  return options.defaultPort || options.agent?.defaultPort || (options.protocol === 'https:' ? 443 : 80);
}
function __httpTarget(options) {
  options.hostname = options.hostname || options.host || 'localhost';
  options.port = __httpPort(options.port ?? options.defaultPort);
}
function __httpPort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw __streamError('ERR_SOCKET_BAD_PORT', 'Invalid HTTP port');
  return port;
}
function __httpOptions(input, options, protocol = 'http:') {
  const result = { ...__httpInput(input), ...options };
  if (result.protocol && result.protocol !== protocol) throw __streamError('ERR_INVALID_PROTOCOL', 'Expected protocol ' + protocol);
  result.protocol = protocol;
  result.defaultPort = __httpDefaultPort(result);
  __httpTarget(result);
  result.method = String(result.method || 'GET').toUpperCase(); result.path = String(result.path || '/');
  return result;
}
function __httpRequestOptions(options) {
  if (!/^[!#$%&'*+.^_`|~0-9A-Z-]+$/.test(options.method)) throw __streamError('ERR_INVALID_HTTP_TOKEN', 'Invalid HTTP method');
  if (/[^\x21-\xff]/.test(options.path)) throw __streamError('ERR_UNESCAPED_CHARACTERS', 'Request path contains unescaped characters');
  __httpValidateAgent(options);
}
function __httpValidateAgent(options) {
  const allowedAgent = options.protocol === 'https:' ? options.agent instanceof __HttpsAgent : options.agent instanceof __Agent;
  if (options.agent && !allowedAgent) throw Object.assign(new TypeError('Expected an HTTP Agent'), {code:'ERR_INVALID_ARG_TYPE'});
  if (options.agent && options.agent.protocol !== options.protocol) throw Object.assign(new TypeError('Agent protocol does not match request protocol'), {code:'ERR_INVALID_PROTOCOL'});
}
class __HttpRequest extends __HttpOutgoing {
  constructor(options, callback) {
    const connection = { id: 0, callbacks: [], incoming: null, outgoing: null };
    super(connection); this._timeoutDelay = 0; this._timeoutId = null;
    connection.outgoing = this; this.method = options.method; this.path = options.path;
    this.useChunkedEncodingByDefault = !__httpBodilessMethods.has(options.method);
    if (callback) this.once('response', callback);
    this.setHeader('Host', __httpHostHeader(options));
    for (const [name, value] of Object.entries(options.headers || {})) this.setHeader(name, value);
    __httpAuthorization(this, options);
    if (__httpNeedsLookup(options)) __httpLookup(this, options);
    else this._open(options);
  }
  _open(options) {
    const connection = this._connection;
    try {
      const result = __httpNative('connect', { host: options.hostname, port: options.port, head: options.method === 'HEAD', tunnel: options.method === 'CONNECT', path: options.socketPath, ...options._tls });
      connection.id = result.id; connection.socket = result.socket; __httpRegister(connection);
      if (options.timeout !== undefined) this.setTimeout(options.timeout);
      this.socket = connection.socket; this.connection = this.socket;
      __httpLater(() => this.emit('socket', this.socket)); __httpEnsurePoll();
      // Node sends the headers at once when the request waits for 100 Continue
      if (this.hasHeader('expect')) __httpLater(() => this.flushHeaders());
    } catch (error) { this._refused(error); }
  }
  _refused(error) { this._connectionError = error; __httpLater(() => this.destroy(error)); }
  // a request whose address is still looked up: its writes wait in the stream
  flushHeaders() {
    if (this._constructed) super.flushHeaders();
    else this._flushWaits = true;
  }
  destroy(error) { this._constructed = true; return super.destroy(error); }
  _firstLine() { return this.method + ' ' + this.path + ' HTTP/1.1'; }
  _write(chunk, encoding, callback) {
    if (this._connectionError) { callback(this._connectionError); return; }
    super._write(chunk, encoding, callback);
  }
  _final(callback) {
    if (this._connectionError) { callback(this._connectionError); return; }
    super._final(callback);
  }
  setNoDelay(noDelay = true) {
    if (this._connectionError || this._connection.closed) return this;
    __httpNative('setNoDelay', { id: this._connection.id, enabled: !!noDelay });
    return this;
  }
  abort() { this.destroy(); return this; }
  setTimeout(delay, callback) {
    if (callback) this.once('timeout', callback);
    this._timeoutDelay = delay; this._refreshTimeout(); return this;
  }
  _clearTimeout() {
    if (this._timeoutId !== null) __realTimers.clearTimeout(this._timeoutId);
    this._timeoutId = null;
  }
  _refreshTimeout() {
    this._clearTimeout();
    if (!this._timeoutDelay || this.destroyed || this.closed || this._connection.incoming?.complete) return;
    this._timeoutId = __realTimers.setTimeout(__httpCapture(() => {
      this._timeoutId = null; this.emit('timeout');
    }), this._timeoutDelay);
  }
  // destroyed before any response, the request fails with Node's "socket hang up"
  _destroy(error, callback) {
    this._clearTimeout();
    super._destroy(error || __httpHangUp(this._connection), callback);
  }
}
function __httpHangUp(connection) {
  if (connection.closed || connection.incoming || connection.upgraded) return null;
  return __streamError('ECONNRESET', 'socket hang up');
}
function __httpRequest(input, options, callback) {
  if (typeof options === 'function') { callback = options; options = undefined; }
  const normalized = __httpOptions(input, options); __httpRequestOptions(normalized);
  return new __HttpRequest(normalized, callback);
}
function __httpGet(...args) { const request = __httpRequest(...args); request.end(); return request; }
// A string that is no number names a Unix socket (Node's isPipeName).
const __httpIsPath = (value) => typeof value === 'string' && value !== '' && !(Number(value) >= 0);
function __httpListenGiven([first, host]) {
  if (typeof first === 'object' && first) return first;
  return __httpIsPath(first) ? { path: first } : { port: first, host };
}
function __httpListenPath(options) {
  if (!__httpIsPath(options.path)) throw __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'options' must have the property "port" or "path". Received ${__util.inspect(options)}`);
  return { path: options.path };
}
function __httpListenOptions(args) {
  const callback = typeof args[args.length - 1] === 'function' ? args.pop() : undefined;
  const options = __httpListenGiven(args), { signal } = options;
  if ('path' in options && options.port === undefined) return { callback, signal, ...__httpListenPath(options) };
  return { callback, signal, host: options.host || '127.0.0.1', port: __httpPort(options.port ?? 0) };
}
function __httpListenError(error, { path, host, port }) {
  return Object.assign(error, { syscall: 'listen', address: path ?? host }, path === undefined && { port });
}
// The server ends a connection as a peer reset would: the response only closes, it does not error.
function __httpDropped(connection) {
  __httpClosed(connection);
  __httpNative('close', { id: connection.id });
}
// Node's validateInteger with a 0 floor, for a server option.
function __httpServerOption(options, name, fallback) {
  const value = options[name];
  if (value === undefined) return fallback;
  if (typeof value !== 'number') throw Object.assign(new TypeError(`The "${name}" argument must be of type number`), { code: 'ERR_INVALID_ARG_TYPE' });
  if (!Number.isSafeInteger(value) || value < 0) throw Object.assign(new RangeError(`The value of "${name}" is out of range. It must be an integer >= 0`), { code: 'ERR_OUT_OF_RANGE' });
  return value;
}
// Node 22 defaults and checks. Connections close after one message pair, so the header, request
// and keep-alive timeouts are exposed for code that reads or sets them but do not delay a close.
function __httpServerTimeouts(server, options) {
  server.requestTimeout = __httpServerOption(options, 'requestTimeout', 300000);
  server.headersTimeout = __httpServerOption(options, 'headersTimeout', Math.min(60000, server.requestTimeout));
  __httpCheckHeadersTimeout(server);
  server.keepAliveTimeout = __httpServerOption(options, 'keepAliveTimeout', 5000);
  server.maxRequestsPerSocket = 0;
  server.timeout = 0;
}
function __httpCheckHeadersTimeout({ headersTimeout, requestTimeout }) {
  if (requestTimeout > 0 && headersTimeout > requestTimeout) throw Object.assign(new RangeError('The value of "headersTimeout" is out of range. It must be <= requestTimeout'), { code: 'ERR_OUT_OF_RANGE' });
}
class __HttpServer extends __EventEmitter {
  constructor(options, listener) {
    super(); this._id = 0; this._address = null; this._connections = new Set(); this._upgraded = new Set(); this._closing = false; this.listening = false;
    if (typeof options === 'function') listener = options;
    __httpServerTimeouts(this, typeof options === 'object' && options ? options : {});
    if (listener) this.on('request', listener);
  }
  listen(...args) {
    if (this.listening) throw __streamError('ERR_SERVER_ALREADY_LISTEN', 'Server is already listening');
    const { signal, ...options } = __httpListenOptions(args);
    __serverFollow(this, signal);
    try {
      const bound = __httpNative('listen', { ...options, ...this._listenExtra() }); this._id = bound.id;
      this._address = bound.address; this.listening = true;
      this._accept = __httpCapture((event) => __httpAccepted(this, event));
      __httpServers.set(this._id, this); __httpEnsurePoll();
      __httpLater(() => { if (this.listening) { this.emit('listening'); options.callback?.(); } });
    } catch (error) { __httpLater(() => this.emit('error', __httpListenError(error, options))); }
    return this;
  }
  _listenExtra() { return {}; }
  address() { return this._address; }
  setTimeout(delay, callback) {
    this.timeout = delay;
    if (callback) this.on('timeout', callback);
    return this;
  }
  close(callback) {
    if (!this.listening) { if (callback) __httpLater(() => callback(__streamError('ERR_SERVER_NOT_RUNNING', 'Server is not running'))); return this; }
    if (callback) this.once('close', __httpCapture(callback));
    this.closeIdleConnections();
    this.listening = false; this._closing = true; this._address = null;
    __httpNative('close', { id: this._id }); __httpServers.delete(this._id); this._checkClosed(); return this;
  }
  _checkClosed() {
    if (!this._closing || this._connections.size || this._upgraded.size) return;
    this._closing = false; __httpLater(() => this.emit('close'));
  }
  closeAllConnections() { for (const connection of [...this._connections]) __httpDropped(connection); }
  closeIdleConnections() { for (const connection of [...this._connections]) if (!connection.incoming) __httpDropped(connection); }
  ref() { return this; }
  unref() { return this; }
}
const __nodeHttp = { Server: __HttpServer, ClientRequest: __HttpRequest, IncomingMessage: __HttpIncoming,
  ServerResponse: __HttpResponse, createServer: (options, listener) => new __HttpServer(options, listener),
  request: __httpRequest, get: __httpGet };
