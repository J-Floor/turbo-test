// The server of node:http, after Node v24's lib/_http_server.js (MIT): a net.Server whose
// connections each carry many requests, answered in the order they came.
const __httpBadAnswers = { HPE_HEADER_OVERFLOW: 431, HPE_CHUNK_EXTENSIONS_OVERFLOW: 413, ERR_HTTP_REQUEST_TIMEOUT: 408 };
const __httpNow = () => __loop.now || 1;
const __httpStatusCodes = {
  100: 'Continue', 101: 'Switching Protocols', 102: 'Processing', 103: 'Early Hints', 200: 'OK', 201: 'Created', 202: 'Accepted',
  203: 'Non-Authoritative Information', 204: 'No Content', 205: 'Reset Content', 206: 'Partial Content', 207: 'Multi-Status', 208: 'Already Reported',
  226: 'IM Used', 300: 'Multiple Choices', 301: 'Moved Permanently', 302: 'Found', 303: 'See Other', 304: 'Not Modified', 305: 'Use Proxy',
  307: 'Temporary Redirect', 308: 'Permanent Redirect', 400: 'Bad Request', 401: 'Unauthorized', 402: 'Payment Required', 403: 'Forbidden',
  404: 'Not Found', 405: 'Method Not Allowed', 406: 'Not Acceptable', 407: 'Proxy Authentication Required', 408: 'Request Timeout', 409: 'Conflict',
  410: 'Gone', 411: 'Length Required', 412: 'Precondition Failed', 413: 'Payload Too Large', 414: 'URI Too Long', 415: 'Unsupported Media Type',
  416: 'Range Not Satisfiable', 417: 'Expectation Failed', 418: "I'm a Teapot", 421: 'Misdirected Request', 422: 'Unprocessable Entity',
  423: 'Locked', 424: 'Failed Dependency', 425: 'Too Early', 426: 'Upgrade Required', 428: 'Precondition Required', 429: 'Too Many Requests',
  431: 'Request Header Fields Too Large', 451: 'Unavailable For Legal Reasons', 500: 'Internal Server Error', 501: 'Not Implemented',
  502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout', 505: 'HTTP Version Not Supported', 506: 'Variant Also Negotiates',
  507: 'Insufficient Storage', 508: 'Loop Detected', 509: 'Bandwidth Limit Exceeded', 510: 'Not Extended', 511: 'Network Authentication Required',
};
const __httpStatusText = (status) => __httpStatusCodes[status] || 'unknown';

// ---- ServerResponse ----
function __HttpResponse(request, options) {
  __HttpOutgoing.call(this, options);
  if (request.method === 'HEAD') this._hasBody = false;
  this.req = request; this.sendDate = true; this._sent100 = false; this._expect_continue = false;
  if (request.httpVersionMajor < 1 || request.httpVersionMinor < 1) {
    this.useChunkedEncodingByDefault = /(?:^|\W)chunked(?:$|\W)/i.test(request.headers?.te);
    this.shouldKeepAlive = false;
  }
}
Object.setPrototypeOf(__HttpResponse, __HttpOutgoing);
Object.setPrototypeOf(__HttpResponse.prototype, __HttpOutgoing.prototype);
Object.defineProperty(__HttpResponse, 'name', { value: 'ServerResponse' });
function __httpResponseClosed() { if (this._httpMessage) __httpEmitClose(this._httpMessage); }
const __httpLinkFormat = /^(?:<[^>\r\n]*>)(?:\s*;\s*[^;"\s]+(?:=(")?[^;"\s]*\1)?)*$/;
function __httpLink(link) {
  const links = [link].flat();
  const text = links.every((one) => typeof one === 'string' && __httpLinkFormat.test(one));
  if (!text) throw __httpError('ERR_INVALID_ARG_VALUE', `The argument 'hints' must be an array or string of format "</styles.css>; rel=preload; as=style". Received ${__util.inspect(link)}`, TypeError);
  return links.join(', ');
}
Object.assign(__HttpResponse.prototype, {
  statusCode: 200,
  statusMessage: undefined,
  assignSocket(socket) {
    if (socket._httpMessage) throw __httpError('ERR_HTTP_SOCKET_ASSIGNED', 'ServerResponse has an already assigned socket');
    socket._httpMessage = this;
    socket.on('close', __httpResponseClosed);
    this.socket = socket;
    this.emit('socket', socket);
    this._flush();
  },
  detachSocket(socket) {
    socket.removeListener('close', __httpResponseClosed);
    socket._httpMessage = null;
    this.socket = null;
  },
  writeInformation(status, headers, callback) {
    if (this._header) throw __httpSentError('write');
    __httpInteger(status, 'statusCode', 100, 199);
    if (status === 101) throw __httpError('ERR_HTTP_INVALID_STATUS_CODE', `Invalid status code: ${status}`, RangeError);
    let head = `HTTP/1.1 ${status} ${__httpStatusText(status)}\r\n`;
    for (const [name, value] of __httpPairs(headers ?? {})) {
      __httpCheckName(name);
      __httpCheckValue(name, value);
      head += `${name}: ${value}\r\n`;
    }
    return this._writeRaw(head + '\r\n', 'latin1', callback);
  },
  writeContinue(callback) { this.writeInformation(100, null, callback); this._sent100 = true; },
  writeProcessing(callback) { this.writeInformation(102, null, callback); },
  writeEarlyHints(hints, callback) {
    if (hints === null || typeof hints !== 'object' || Array.isArray(hints)) throw __httpArgument('hints', 'of type object', hints);
    const { link, ...others } = hints;
    if (link === null || link === undefined) return;
    const text = __httpLink(link);
    if (text) this.writeInformation(103, { Link: text, ...others }, callback);
  },
  _implicitHeader() { this.writeHead(this.statusCode); },
  writeHead(status, ...rest) {
    if (this._header) throw __httpSentError('write');
    const code = this.statusCode = __httpStatusCode(status), [reason] = rest;
    if (typeof reason === 'string') this.statusMessage = reason;
    this.statusMessage ||= __httpStatusText(code);
    const headers = __httpMergeHead(this, rest.findLast((value) => typeof value === 'object' && value));
    if (__httpBadValue.test(this.statusMessage)) throw __httpInvalidChar('statusMessage');
    this._hasBody &&= !__httpEndsWithHead(code);
    __httpHeldBack(this);
    this._storeHeader(`HTTP/1.1 ${code} ${this.statusMessage}\r\n`, headers);
    return this;
  },
});
__HttpResponse.prototype.writeHeader = __HttpResponse.prototype.writeHead;
// The body that a client holds back never comes on this connection.
function __httpHeldBack(response) { if (response._expect_continue && !response._sent100) response.shouldKeepAlive = false; }
function __httpStatusCode(status) {
  const code = status | 0;
  if (code < 100 || code > 999) throw __httpError('ERR_HTTP_INVALID_STATUS_CODE', `Invalid status code: ${__util.inspect(status)}`, RangeError);
  return code;
}
const __httpEndsWithHead = (code) => code === 204 || code === 304 || code < 200;
// The headers of writeHead join, and win over, the ones that were set.
function __httpMergeHead(response, headers) {
  if (!response[__kHttpHeaders]) return headers;
  const pairs = __httpPairs(headers ?? {}).filter(([name]) => name), list = Array.isArray(headers);
  if (list) for (const [name] of pairs) response.removeHeader(name);
  const add = list ? 'appendHeader' : 'setHeader';
  for (const [name, value] of pairs) response[add](name, value);
  return response[__kHttpHeaders];
}

// ---- options ----
function __httpValidation(options) {
  const { httpValidation: mode } = options;
  __httpBoolean(options, 'insecureHTTPParser');
  if (mode === undefined) return;
  if (!['strict', 'relaxed', 'insecure'].includes(mode)) throw __httpError('ERR_INVALID_ARG_VALUE', `The property 'options.httpValidation' must be one of: 'strict', 'relaxed', 'insecure'. Received ${__util.inspect(mode)}`, TypeError);
  if (options.insecureHTTPParser !== undefined) throw __httpError('ERR_INVALID_ARG_VALUE', `The property 'options.httpValidation' cannot be used together with options.insecureHTTPParser. Received ${__util.inspect(mode)}`, TypeError);
}
function __httpTimeouts(server, options) {
  const given = (name, fallback) => (options[name] === undefined ? fallback : __httpInteger(options[name], name));
  server.requestTimeout = given('requestTimeout', 300000);
  server.headersTimeout = given('headersTimeout', Math.min(60000, server.requestTimeout));
  if (server.requestTimeout > 0 && server.headersTimeout > server.requestTimeout) throw __httpError('ERR_OUT_OF_RANGE', `The value of "headersTimeout" is out of range. It must be <= requestTimeout. Received ${options.headersTimeout}`, RangeError);
  server.keepAliveTimeout = given('keepAliveTimeout', 5000);
  server.keepAliveTimeoutBuffer = given('keepAliveTimeoutBuffer', 1000);
  server.connectionsCheckingInterval = given('connectionsCheckingInterval', 30000);
  server.maxHeaderSize = given('maxHeaderSize', undefined);
}
function __httpServerOptions(server, options) {
  server._incoming = options.IncomingMessage || __HttpIncoming;
  server._response = options.ServerResponse || __HttpResponse;
  __httpValidation(options);
  __httpTimeouts(server, options);
  __httpUpgradeChoice(server, options);
  Object.assign(server, { insecureHTTPParser: options.insecureHTTPParser, httpValidation: options.httpValidation, requireHostHeader: __httpBoolean(options, 'requireHostHeader') ?? true,
    joinDuplicateHeaders: __httpBoolean(options, 'joinDuplicateHeaders'), rejectNonStandardBodyWrites: __httpBoolean(options, 'rejectNonStandardBodyWrites') ?? false,
    httpAllowHalfOpen: false, timeout: 0, maxHeadersCount: null, maxRequestsPerSocket: 0, [__kHttpUnique]: __httpUnique(options.uniqueHeaders), _httpStates: new Set(), _httpCheckAt: Infinity });
  server.on('listening', () => { server._httpCheckAt = __loop.now + server.connectionsCheckingInterval; });
}
function __httpUpgradeChoice(server, { shouldUpgradeCallback: chooses }) {
  if (chooses !== undefined && typeof chooses !== 'function') throw __httpArgument('options.shouldUpgradeCallback', 'of type function', chooses);
  server.shouldUpgradeCallback = chooses ?? function() { return this.listenerCount('upgrade') > 0; };
}
function __httpServerArguments(options, listener) {
  if (typeof options === 'function') return [{}, options];
  if (options !== undefined && options !== null && typeof options !== 'object') throw __httpArgument('options', 'of type object', options);
  return [options ?? {}, listener];
}

// ---- Server ----
// What http.Server and https.Server have in common.
const __httpServerMethods = {
  setTimeout(delay, callback) {
    this.timeout = delay;
    if (callback) this.on('timeout', callback);
    return this;
  },
  closeAllConnections() { for (const { socket } of [...this._httpStates]) socket.destroy(); },
  // A connection that never sent anything counts as busy, until headersTimeout.
  // also ends a connection that has not sent anything, as Node 26 does: 22 and 24 leave it open,
  // and close() waits for it
  closeIdleConnections() {
    for (const { socket, began, unused } of [...this._httpStates]) if ((!began || unused) && (socket._httpMessage?.finished ?? true)) socket.destroy();
  },
  // called with each poll of the transport
  _tcpTick() {
    if (__loop.now < this._httpCheckAt) return;
    this._httpCheckAt = __loop.now + this.connectionsCheckingInterval;
    const late = (limit, since) => limit > 0 && __loop.now - since > limit;
    for (const state of [...this._httpStates]) {
      const { began, headed, socket } = state;
      if (!began || !(late(this.requestTimeout, began) || (!headed && late(this.headersTimeout, began)))) continue;
      state.began = 0;
      __httpSocketError.call(socket, __httpError('ERR_HTTP_REQUEST_TIMEOUT', 'Request timeout'));
    }
  },
};
class __HttpServerState extends __TcpServer {
  constructor(options, listener) {
    const [given, handler] = __httpServerArguments(options, listener);
    const { noDelay = true, keepAlive, keepAliveInitialDelay, highWaterMark } = given;
    super({ allowHalfOpen: true, noDelay, keepAlive, keepAliveInitialDelay, highWaterMark });
    __httpServerOptions(this, given);
    if (handler) this.on('request', handler);
    this.on('connection', __httpConnection);
  }
  close(callback) { this.closeIdleConnections(); return super.close(callback); }
}
Object.assign(__HttpServerState.prototype, __httpServerMethods);
// Node's http.Server is callable without `new`.
function __HttpServer(options, listener) { return Reflect.construct(__HttpServerState, [options, listener], new.target || __HttpServer); }
Object.setPrototypeOf(__HttpServer, __TcpServer);
__HttpServer.prototype = __HttpServerState.prototype;
Object.defineProperty(__HttpServer, 'name', { value: 'Server' });
Object.defineProperty(__HttpServer.prototype, 'constructor', { value: __HttpServer, writable: true, configurable: true });

// ---- one connection ----
// `began`: when the message being read started, 0 between messages; `headed`: its headers are in.
function __httpConnection(socket) {
  const server = this;
  const state = { server, socket, parser: null, incoming: [], outgoing: [], pending: 0, requests: 0, idleTimer: false, began: __httpNow(), unused: true, headed: false, listeners: {} };
  socket.server = server;
  if (server.timeout && typeof socket.setTimeout === 'function') socket.setTimeout(server.timeout);
  state.parser = socket.parser = new __HttpParser(true, __httpServerParser(state), server.maxHeaderSize);
  state.listeners = {
    timeout: __httpSocketTimeout, error: __httpSocketError, data: (bytes) => __httpServerData(state, bytes), end: () => __httpServerEnd(state), close: () => __httpServerClosed(state),
    drain: () => __httpServerDrain(state), pause() { this._tcpHold?.(true); },
    resume() { if (this._paused) this.pause(); else this._tcpHold?.(false); },
  };
  for (const [name, listener] of Object.entries(state.listeners)) socket.on(name, listener);
  socket._paused = false;
  server._httpStates.add(state);
}
function __httpForgetState(state) {
  state.server._httpStates.delete(state);
  __httpFreeParser(state.socket);
}
function __httpFreeParser(socket) {
  if (socket.parser) { socket.parser._state = 'freed'; socket.parser.stop(); }
  socket.parser = null;
}
// Node's socketOnTimeout: the unfinished request, the response and the server each hear it,
// and a connection nobody listens on is destroyed.
function __httpSocketTimeout() {
  const request = this.parser?.incoming, response = this._httpMessage;
  const heard = [request && !request.complete && request.emit('timeout', this), response && response.emit('timeout', this), this.server.emit('timeout', this)];
  if (!heard.includes(true)) this.destroy();
}
// What is wrong with a connection goes to 'clientError', which then owns the socket; without a
// listener the server answers by itself.
function __httpSocketError(error) { if (!__httpRefuse(this, error)) this.destroy(error); }
// True when 'clientError' has taken over the socket.
function __httpRefuse(socket, error) {
  socket.removeListener('error', __httpSocketError);
  if (!socket.listenerCount('error')) socket.on('error', __httpNoop);
  if (socket.server.emit('clientError', error, socket)) return true;
  if (socket.writable && !socket._httpMessage?._headerSent) {
    const status = __httpBadAnswers[error.code] ?? 400;
    socket.write(`HTTP/1.1 ${status} ${__httpStatusText(status)}\r\nConnection: close\r\n\r\n`, 'latin1');
  }
  return false;
}
// Node closes a socket at the end of a turn: the reader of a cut body has what it waited for by then.
function __httpCutShort(socket, error) {
  if (!__httpRefuse(socket, error)) __realTimers.setImmediate(() => socket.destroy(error));
}
// A connection closed while its bytes are read hands over the rest of them first.
function __httpServerClosed(state) {
  if (state.reading) { state.closed = true; return; }
  __httpForgetState(state);
  for (const message of [...state.incoming.splice(0), ...state.outgoing.splice(0)]) message.destroy(__httpLost('aborted'));
}
function __httpServerEnd(state) {
  const { socket, server, parser, outgoing } = state;
  const failure = parser.finish();
  const last = outgoing.at(-1) ?? socket._httpMessage;
  if (failure) __httpCutShort(socket, failure);
  else if (server.httpAllowHalfOpen && last) last._last = true;
  else socket.end();
}
function __httpServerData(state, bytes) {
  const { socket, parser } = state;
  const taken = __httpServerRead(state, bytes);
  if (!parser.idle) { state.began ||= __httpNow(); state.unused = false; }
  if (taken instanceof Error) {
    taken.rawPacket = bytes;
    __httpSocketError.call(socket, taken);
  } else if (parser.incoming?.upgrade) __httpServerUpgrade(state, bytes.subarray(taken));
}
function __httpServerRead(state, bytes) {
  state.reading = true;
  try { return state.parser.execute(bytes); } finally {
    state.reading = false;
    if (state.closed) __realTimers.setImmediate(() => __httpServerClosed(state));
  }
}
// The connection leaves HTTP: its new owner gets a socket no request listens on.
function __httpServerUpgrade(state, head) {
  const { socket, server, parser } = state, request = parser.incoming;
  for (const [name, listener] of Object.entries(state.listeners)) socket.removeListener(name, listener);
  socket._tcpHold?.(false);
  __httpForgetState(state);
  const name = request.method === 'CONNECT' ? 'connect' : 'upgrade';
  if (!server.listenerCount(name)) { socket.destroy(); return; }
  __httpUnflow(socket);
  server.emit(name, request, socket, head);
}
// What arrives before the new owner listens waits for it.
function __httpUnflow(socket) { if (socket._rs) socket._rs.flowing = null; }
function __httpServerDrain({ socket, pending }) {
  if (socket._paused && pending <= socket.writableHighWaterMark) {
    socket._paused = false;
    socket.resume();
  }
  const message = socket._httpMessage;
  if (message && !message.finished) __httpDrained(message);
}
// ---- its requests ----
function __httpServerParser(state) {
  return {
    head(message) {
      const { server, socket, parser } = state;
      const request = __httpIncomingOf(server._incoming, socket, message, server.maxHeadersCount);
      parser.incoming = request;
      state.headed = true; state.began ||= __httpNow();
      return __httpServerRequest(state, request, message.keep);
    },
    body(bytes) { __httpBody(state.parser.incoming, state.socket, bytes); __httpBodyTurn(state.socket); },
    end(trailers) {
      state.headed = false; state.began = 0;
      __httpBodyEnd(state.parser.incoming, state.socket, trailers);
    },
  };
}
// Node's parser reads the server's socket by itself, and each piece of a body is an event of its own:
// what the handler waits for runs before the next piece, and before the request is complete.
function __httpBodyTurn(socket) {
  if (socket instanceof __TcpSocket && __loop.callbackDepth === 1) __processTicksAndRejections();
}
function __httpIncomingOf(Incoming, socket, message, most, join) {
  const incoming = new Incoming(socket);
  const [major, minor] = message.version.split('.');
  incoming.httpVersion = message.version;
  incoming.httpVersionMajor = Number(major); incoming.httpVersionMinor = Number(minor);
  incoming.joinDuplicateHeaders = join || socket.server?.joinDuplicateHeaders;
  incoming.upgrade = message.upgrade;
  incoming.rawHeaders = message.headers.slice(0, typeof most === 'number' && most > 0 ? most * 2 : 4000);
  if (message.request) { incoming.method = message.method; incoming.url = message.url; }
  else { incoming.statusCode = message.status; incoming.statusMessage = message.reason; }
  return incoming;
}
function __httpBody(incoming, socket, bytes) {
  if (incoming && !incoming._dumped && !incoming.push(bytes)) socket.pause();
}
function __httpBodyEnd(incoming, socket, trailers) {
  if (incoming) {
    incoming.complete = true;
    if (trailers.length) __httpTrailersCame(incoming, trailers);
    incoming.push(null);
  }
  __httpReadStart(socket);
}
function __httpServerRequest(state, request, alive) {
  const { server, socket } = state;
  if (state.idleTimer) { socket.setTimeout(server.timeout || 0); state.idleTimer = false; }
  request.upgrade = request.upgrade && (request.method === 'CONNECT' || Boolean(server.shouldUpgradeCallback(request)));
  if (request.upgrade) return 2;
  state.incoming.push(request);
  __httpHoldBack(state);
  const response = __httpServerResponse(state, request, alive);
  __httpTell('http.server.request.start', { request, response, socket, server });
  if (!__httpRefusedRequest(state, request, response)) server.emit('request', request, response);
  return 0;
}
// A client that sends faster than it reads its answers waits.
function __httpHoldBack({ socket, pending }) {
  if (socket._paused || !(socket.writableNeedDrain || pending >= socket.writableHighWaterMark)) return;
  socket._paused = true;
  socket.pause();
}
function __httpServerResponse(state, request, alive) {
  const { server, socket } = state;
  const response = new server._response(request, { highWaterMark: socket.writableHighWaterMark, rejectNonStandardBodyWrites: server.rejectNonStandardBodyWrites });
  __httpTell('http.server.response.created', { request, response });
  response._keepAliveTimeout = server.keepAliveTimeout;
  response._maxRequestsPerSocket = server.maxRequestsPerSocket;
  response._onPendingData = (size) => { state.pending += size; __httpServerDrain(state); };
  response.shouldKeepAlive = alive;
  response[__kHttpUnique] = server[__kHttpUnique];
  if (socket._httpMessage) state.outgoing.push(response);
  else response.assignSocket(socket);
  response.on('finish', () => __httpServerAnswered(state, request, response));
  return response;
}
// The requests of HTTP/1.1 that the server handles by itself: true when 'request' is not for it.
function __httpRefusedRequest(state, request, response) {
  if (request.httpVersion !== '1.1') return false;
  const { server } = state, most = server.maxRequestsPerSocket;
  if (server.requireHostHeader && request.headers.host === undefined) {
    response.writeHead(400, ['Connection', 'close']).end();
    return true;
  }
  if (most > 0 && __httpPastLimit(state, request, response)) return true;
  return request.headers.expect !== undefined && __httpExpected(server, request, response);
}
function __httpPastLimit(state, request, response) {
  const { server, socket } = state, over = ++state.requests - server.maxRequestsPerSocket;
  response.maxRequestsOnConnectionReached = over >= 0;
  if (over <= 0) return false;
  server.emit('dropRequest', request, socket);
  response.writeHead(503).end();
  return true;
}
function __httpExpected(server, request, response) {
  if (!/(?:^|\W)100-continue(?:$|\W)/i.test(request.headers.expect)) {
    if (!server.emit('checkExpectation', request, response)) response.writeHead(417).end();
    return true;
  }
  response._expect_continue = true;
  if (server.emit('checkContinue', request, response)) return true;
  response.writeContinue();
  return false;
}
// The answer is out: what is left of its request is read away, and the next one has its turn.
function __httpServerAnswered(state, request, response) {
  const { server, socket } = state;
  __httpTell('http.server.response.finish', { request, response, socket, server });
  __httpForgetSignal(request);
  state.incoming.shift();
  if (!request._consuming && !request._rs.resumeScheduled) request._dump();
  response.detachSocket(socket);
  __httpClearIncoming(request, socket);
  __httpTick(__httpEmitClose, response);
  if (response._last) __httpFinishSocket(socket);
  else if (state.outgoing.length) state.outgoing.shift().assignSocket(socket);
  else __httpKeepOpen(state);
}
function __httpClearIncoming(request, socket) {
  const clear = () => { if (socket.parser?.incoming === request) socket.parser.incoming = null; };
  if (request.readableEnded) clear();
  else request.on('end', clear);
}
function __httpFinishSocket(socket) {
  if (typeof socket.destroySoon === 'function') socket.destroySoon();
  else socket.end();
}
const __httpDelay = (value, fallback) => (Number.isFinite(value) && value >= 0 ? value : fallback);
function __httpKeepOpen(state) {
  const { server, socket } = state, delay = __httpDelay(server.keepAliveTimeout, 0);
  if (!delay || typeof socket.setTimeout !== 'function') return;
  socket.setTimeout(delay + __httpDelay(server.keepAliveTimeoutBuffer, 1000));
  state.idleTimer = true;
}

// What fetch sends its requests through. Unlike http.Agent it never picks a socket the peer has
// already closed, and it keeps an idle one for as long as Node's fetch does.
const __kFetchLast = Symbol('last');
class __FetchAgent extends __Agent {
  constructor() { super({ keepAlive: true, timeout: 4000 }); }
  // Up to Node 24, fetch gives up its pool for a place when the only open connection there closes:
  // one that is being made then carries the requests that wait, and closes after them.
  removeSocket(socket, options) {
    super.removeSocket(socket, options);
    if (!socket.destroyed || globalThis.__ttNodeFeatures >= 26) return;
    // (the close of a connection is told at the end of the turn, when the next request has begun)
    __realTimers.setImmediate(() => this._giveUp(this.getName(options)));
  }
  _giveUp(name) {
    const rest = this.sockets[name] ?? [];
    if (!this.freeSockets[name] && rest.every((other) => other.connecting)) for (const other of rest) other[__kFetchLast] = true;
  }
  keepSocketAlive(socket) { return !socket[__kFetchLast] && super.keepSocketAlive(socket); }
  addRequest(request, options) {
    for (const free of Object.values(this.freeSockets)) for (const socket of [...free]) if (__tcpGone(socket)) __agentRetire(this, socket);
    super.addRequest(request, options);
  }
}
let __fetchAgent = null;
const __httpFetchAgent = () => (__fetchAgent ??= new __FetchAgent());
const __nodeHttp = { Server: __HttpServer, ClientRequest: __HttpRequest, IncomingMessage: __HttpIncoming, OutgoingMessage: __HttpOutgoing, ServerResponse: __HttpResponse, Agent: __Agent,
  globalAgent: new __Agent(__agentGlobalOptions), createServer: (options, listener) => new __HttpServer(options, listener), request: __httpRequest, get: __httpGet, METHODS: __httpMethods.toSorted(), STATUS_CODES: __httpStatusCodes };
// Another file starts: the transport drops the sockets, and no agent may still offer one.
function __httpReset() {
  __fetchFailOpen();
  __fetchAgent = null;
  __http.globalAgent = new __Agent(__agentGlobalOptions);
  __https.globalAgent = new __HttpsAgent(__agentGlobalOptions);
}
