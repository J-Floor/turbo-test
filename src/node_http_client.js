// The client of node:http, after Node v24's lib/_http_client.js (MIT). A request gets its socket
// from an Agent, which can give it one that already carried others; when the peer has closed such
// a socket meanwhile, the request fails with ECONNRESET and `reusedSocket` tells why.
const __httpBodiless = new Set(['GET', 'HEAD', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT']);
const __kHttpPath = Symbol('kPath'), __kHttpError = Symbol('kError');
const __httpInformational = (status) => status >= 100 && status < 200 && status !== 101;
function __httpUrlOptions(url) {
  const { protocol, hostname, hash, search, pathname, href, port, username, password } = url;
  const options = { __proto__: null, ...url, protocol, hostname: hostname.startsWith('[') ? hostname.slice(1, -1) : hostname, hash, search, pathname, path: `${pathname || ''}${search || ''}`, href };
  if (port !== '') options.port = Number(port);
  if (username || password) options.auth = `${decodeURIComponent(username)}:${decodeURIComponent(password)}`;
  return options;
}
// request(url, options, callback) with any of the first two left out
const __httpIsUrl = (value) => value instanceof URL || Boolean(value?.href && value.protocol && value.auth === undefined && value.path === undefined);
function __httpUrlArgument(input) {
  if (typeof input === 'string') return __httpUrlOptions(new URL(input));
  return __httpIsUrl(input) ? __httpUrlOptions(input) : null;
}
function __httpArguments(...args) {
  const url = __httpUrlArgument(args[0]);
  const [options, callback] = url ? args.slice(1) : args;
  if (typeof options === 'function') return { options: url ?? {}, callback: options };
  return { options: { __proto__: null, ...url, ...options }, callback };
}
function __httpHostOption(options, name) {
  const host = options[name];
  if (host !== null && host !== undefined && typeof host !== 'string') throw __httpArgument('options.' + name, 'of type string, undefined or null', host);
  return host;
}
function __httpChooseAgent({ agent, createConnection, _defaultAgent }) {
  const fallback = _defaultAgent || __http.globalAgent;
  if (agent === false) return new fallback.constructor();
  if (agent === null || agent === undefined) return typeof createConnection === 'function' ? agent : fallback;
  if (typeof agent.addRequest !== 'function') throw __httpArgument('options.agent', 'one of Agent-like Object, undefined, or false', agent);
  return agent;
}
function __httpCheckProtocol(options, agent) {
  const fallback = (options._defaultAgent || __http.globalAgent).protocol;
  const expected = agent?.protocol || fallback, protocol = options.protocol || fallback;
  if (protocol !== expected) throw __httpError('ERR_INVALID_PROTOCOL', `Protocol "${protocol}" not supported. Expected "${expected}"`, TypeError);
  return protocol;
}
function __httpMethod({ method }) {
  if (method !== null && method !== undefined && typeof method !== 'string') throw __httpArgument('options.method', 'of type string', method);
  if (!method) return 'GET';
  if (!__httpToken.test(method)) throw __httpError('ERR_INVALID_HTTP_TOKEN', `Method must be a valid HTTP token ["${method}"]`, TypeError);
  return method.toUpperCase();
}
function __httpCheckPath(path) {
  if (/[^\u0021-\u00ff]/.test(path)) throw __httpError('ERR_UNESCAPED_CHARACTERS', 'Request path contains unescaped characters', TypeError);
  return path;
}
function __httpTimerDelay(value, name) {
  __tcpCheckDelay(value, name);
  return Math.min(value, 2147483647);
}
function __httpHostHeader(host, port, usual) {
  const name = host.includes(':') && host.indexOf(':') !== host.lastIndexOf(':') && host[0] !== '[' ? `[${host}]` : host;
  return port && +port !== usual ? `${name}:${port}` : name;
}

function __HttpRequest(input, options, callback) {
  if (!(this instanceof __HttpRequest)) return new __HttpRequest(input, options, callback);
  __HttpOutgoing.call(this);
  __httpStartRequest(this, __httpArguments(input, options, callback));
}
function __httpStartRequest(request, { options, callback }) {
  const agent = request.agent = __httpChooseAgent(options);
  if (options.path) __httpCheckPath(String(options.path));
  const protocol = __httpCheckProtocol(options, agent);
  const usual = options.defaultPort || agent?.defaultPort, target = __httpTarget(options, usual);
  __httpRequestFields(request, options, target.host, protocol);
  if (options.signal) __addAbortSignal(options.signal, request);
  if (callback) request.once('response', callback);
  __httpRequestHeaders(request, options, __httpHostHeader(target.host, target.port, usual));
  __httpFindSocket(request, target);
  __httpTell('http.client.request.created', { request });
}
function __httpRequestError(request, error) {
  __httpTell('http.client.request.error', { request, error });
  request.emit('error', error);
}
function __httpFindSocket(request, target) {
  if (request.agent) request.agent.addRequest(request, target);
  else __httpConnectAlone(request, target);
}
// The options as the agent and the connection take them.
function __httpTarget(options, usual) {
  const { signal, ...target } = options;
  target.port = options.port || usual || 80;
  target.host = __httpHostOption(options, 'hostname') || __httpHostOption(options, 'host') || 'localhost';
  return target;
}
Object.setPrototypeOf(__HttpRequest, __HttpOutgoing);
Object.setPrototypeOf(__HttpRequest.prototype, __HttpOutgoing.prototype);
__HttpRequest.prototype._finish = function() {
  __HttpOutgoing.prototype._finish.call(this);
  __httpTell('http.client.request.start', { request: this });
};
Object.defineProperty(__HttpRequest, 'name', { value: 'ClientRequest' });
function __httpRequestFields(request, options, host, protocol) {
  const bare = options.setDefaultHeaders === false;
  __httpValidation(options);
  if (options.maxHeaderSize !== undefined) __httpInteger(options.maxHeaderSize, 'maxHeaderSize');
  if (options.timeout !== undefined) request.timeout = __httpTimerDelay(options.timeout, 'timeout');
  if (options.highWaterMark != null) request[__kHttpWatermark] = options.highWaterMark;
  // the events of a socket that is used again belong to the request it now serves
  Object.defineProperty(request, '_httpScope', { value: __httpCapture((fn) => fn()), configurable: true });
  Object.assign(request, { method: __httpMethod(options), [__kHttpPath]: options.path || '/', socketPath: options.socketPath, maxHeaderSize: options.maxHeaderSize, insecureHTTPParser: options.insecureHTTPParser,
    httpValidation: options.httpValidation, joinDuplicateHeaders: __httpBoolean(options, 'joinDuplicateHeaders'), _removedConnection: bare, _removedContLen: bare, _removedTE: bare,
    [__kHttpUnique]: __httpUnique(options.uniqueHeaders), _ended: false, res: null, aborted: false, timeoutCb: null, upgradeOrConnect: false, parser: null, maxHeadersCount: null, reusedSocket: false, host, protocol });
  request.useChunkedEncodingByDefault = !__httpBodiless.has(request.method);
  const { agent } = request;
  request.shouldKeepAlive = Boolean(agent && (agent.keepAlive || Number.isFinite(agent.maxSockets)));
  request._last = !request.shouldKeepAlive;
}
function __httpRequestHeaders(request, options, host) {
  const { headers, auth } = options;
  if (Array.isArray(headers)) { request._storeHeader(__httpFirstLine(request), headers); return; }
  for (const [name, value] of Object.entries(headers ?? {})) request.setHeader(name, value);
  const supply = (wanted, name, value) => { if (wanted && !request.getHeader(name)) request.setHeader(name, value); };
  supply(options.setHost ?? options.setDefaultHeaders !== false, 'Host', host);
  supply(auth, 'Authorization', 'Basic ' + Buffer.from(auth || '').toString('base64'));
  // a request that waits for 100 Continue sends its headers at once
  if (request.getHeader('expect')) request._storeHeader(__httpFirstLine(request), request[__kHttpHeaders]);
}
const __httpFirstLine = (request) => `${request.method} ${request.path} HTTP/1.1\r\n`;
function __httpConnectAlone(request, target) {
  request._last = true; request.shouldKeepAlive = false;
  const options = { ...target, path: target.socketPath || undefined };
  let told = false;
  const created = (error, socket) => {
    if (told) return;
    told = true;
    if (error) __httpTick(() => __httpRequestError(request, error));
    else request.onSocket(socket);
  };
  try {
    const socket = (options.createConnection ?? __tcpConnect)(options, created);
    if (socket) created(null, socket);
  } catch (error) { created(error); }
}
Object.defineProperty(__HttpRequest.prototype, 'path', { get() { return this[__kHttpPath]; }, set(value) { this[__kHttpPath] = __httpCheckPath(String(value)); }, configurable: true, enumerable: true });
Object.assign(__HttpRequest.prototype, {
  _implicitHeader() {
    if (this._header) throw __httpSentError('render');
    this._storeHeader(__httpFirstLine(this), this[__kHttpHeaders]);
  },
  abort() {
    if (this.aborted) return;
    this.aborted = true;
    __httpTick(() => this.emit('abort'));
    this.destroy();
  },
  destroy(error) {
    if (this.destroyed) return this;
    this.destroyed = true;
    // what is left of the response is not wanted
    this.res?._dump();
    // the exchange is over: the socket may already serve another request
    if (this.writableFinished && this.res?.complete) return this;
    this[__kHttpError] = error;
    this.socket?.destroy(error);
    return this;
  },
  onSocket(socket, error) {
    if (socket && !error) { socket._httpMessage = this; socket.on('error', __httpClientError); }
    __httpTick(() => this._httpScope(() => __httpOnSocket(this, socket, error)));
  },
  _deferToConnect(method, args) {
    const call = () => { if (method) this.socket[method](...args); };
    const ready = () => { if (this.socket.connecting) this.socket.once('connect', call); else call(); };
    if (this.socket) ready();
    else this.once('socket', ready);
  },
  setTimeout(delay, callback) {
    if (this._ended) return this;
    __httpWatchTimeout(this);
    const most = __httpTimerDelay(delay, 'msecs');
    if (callback) this.once('timeout', callback);
    if (this.socket) __httpSetTimeout(this.socket, most);
    else this.once('socket', (socket) => __httpSetTimeout(socket, most));
    return this;
  },
  setNoDelay(noDelay) { this._deferToConnect('setNoDelay', [noDelay]); },
  setSocketKeepAlive(enable, delay) { this._deferToConnect('setKeepAlive', [enable, delay]); },
  clearTimeout(callback) { this.setTimeout(0, callback); },
});
// the time counts from the connection on
function __httpSetTimeout(socket, delay) {
  if (socket.connecting) socket.once('connect', () => socket.setTimeout(delay));
  else socket.setTimeout(delay);
}
function __httpEmitTimeout() { this._httpMessage?.emit('timeout'); }
function __httpWatchTimeout(request) {
  if (request.timeoutCb) return;
  request.timeoutCb = __httpEmitTimeout;
  if (request.socket) request.socket.once('timeout', __httpEmitTimeout);
  else request.on('socket', (socket) => socket.once('timeout', __httpEmitTimeout));
}
function __httpResponseTimeout() { this._httpMessage?.res?.emit('timeout'); }

// ---- the request gets its socket ----
function __httpOnSocket(request, socket, error) {
  if (request.destroyed || error) { request.destroyed = true; __httpNoSocket(request, socket, error); return; }
  request.socket = socket;
  const parser = request.parser = socket.parser = new __HttpParser(false, __httpClientParser(request, socket), request.maxHeaderSize);
  parser.outgoing = request;
  socket._httpMessage = request;
  socket.on('data', __httpClientData); socket.on('end', __httpClientEnd); socket.on('close', __httpClientClose); socket.on('drain', __httpClientDrain);
  if (request.timeout !== undefined || request.agent?.options?.timeout) __httpWatchTimeout(request);
  request.emit('socket', socket);
  request._flush();
}
// A request that was destroyed before it got its socket, or whose connection could not be made.
function __httpNoSocket(request, socket, error) {
  const cause = error || request[__kHttpError];
  if (!socket) __httpFailed(request, cause);
  else if (error || !request.agent || socket.destroyed) {
    socket.destroy(cause);
    __finished(socket, (failure) => __httpFailed(request, (failure?.code === 'ERR_STREAM_PREMATURE_CLOSE' ? null : failure) || error, socket));
  } else {
    // another request can still use it
    socket.emit('free');
    socket.removeListener('error', __httpClientError);
    __httpFailed(request, cause, socket);
  }
}
function __httpFailed(request, error, socket) {
  if (!request.aborted && !error) error = __httpLost('socket hang up');
  if (error && !socket?._hadError) __httpRequestError(request, error);
  request._closed = true;
  request.emit('close');
}

// ---- the events of the socket ----
// Each runs where the request was made: the socket may have been opened for an earlier one.
const __httpInRequest = (listener) => function(...args) {
  const request = this._httpMessage;
  if (request?._httpScope) request._httpScope(() => listener(this, request, ...args));
  else listener(this, request, ...args);
};
function __httpClientFree(request, socket) {
  if (!socket.parser) return;
  socket.parser.finish();
  __httpFreeParser(socket);
  if (request) request.parser = null;
}
function __httpHangUp(request, socket) {
  if (request.res || socket._hadError) return;
  socket._hadError = true;
  __httpRequestError(request, __httpLost('socket hang up'));
}
const __httpClientDrain = __httpInRequest((socket, request) => { if (request && !request.finished && request[__kHttpDrain]) { request[__kHttpDrain] = false; request.emit('drain'); } });
const __httpClientError = __httpInRequest((socket, request, error) => {
  if (request) { socket._hadError = true; __httpRequestError(request, error); }
  __httpClientFree(request, socket);
  socket.removeListener('data', __httpClientData);
  socket.removeListener('end', __httpClientEnd);
  socket.destroy();
});
const __httpClientEnd = __httpInRequest((socket, request) => {
  __httpHangUp(request, socket);
  __httpClientFree(request, socket);
  socket.destroy();
});
const __httpClientClose = __httpInRequest((socket, request) => {
  const { res: response } = request;
  request.destroyed = true;
  if (!response) __httpHangUp(request, socket);
  else if (!response.complete) response.destroy(__httpLost('aborted'));
  request._closed = true;
  request.emit('close');
  if (response && !response.aborted && response.readable) response.push(null);
  request.outputData.length = 0;
  __httpClientFree(request, socket);
});
const __httpClientData = __httpInRequest((socket, request, bytes) => {
  const { parser } = socket, taken = parser.execute(bytes);
  if (taken instanceof Error) {
    taken.rawPacket = bytes;
    __httpClientFree(request, socket);
    __httpClientDetach(socket);
    socket.destroy();
    socket._hadError = true;
    __httpRequestError(request, taken);
  } else if (parser.incoming?.upgrade) __httpClientUpgrade(request, socket, bytes.subarray(taken));
  else if (parser.incoming?.complete && !__httpInformational(parser.incoming.statusCode)) {
    __httpClientDetach(socket);
    __httpClientFree(request, socket);
  }
});
function __httpClientDetach(socket) {
  socket.removeListener('data', __httpClientData);
  socket.removeListener('end', __httpClientEnd);
  socket.removeListener('drain', __httpClientDrain);
}
function __httpClientUpgrade(request, socket, head) {
  const response = request.res = socket.parser.incoming;
  __httpClientDetach(socket);
  if (request.timeoutCb) socket.removeListener('timeout', request.timeoutCb);
  socket.removeListener('timeout', __httpResponseTimeout);
  __httpClientFree(request, socket);
  const name = request.method === 'CONNECT' ? 'connect' : 'upgrade';
  if (!request.listenerCount(name)) { socket.destroy(); return; }
  request.upgradeOrConnect = true;
  socket.emit('agentRemove');
  socket.removeListener('close', __httpClientClose);
  socket.removeListener('error', __httpClientError);
  socket._httpMessage = null;
  __httpUnflow(socket);
  request.emit(name, response, socket, head);
  request.destroyed = request._closed = true;
  request.emit('close');
}

// ---- the response ----
function __httpClientParser(request, socket) {
  return {
    head: (message) => __httpClientHead(request, socket, message),
    body: (bytes) => __httpBody(socket.parser?.incoming, socket, bytes),
    end: (trailers) => __httpBodyEnd(socket.parser?.incoming, socket, trailers),
  };
}
function __httpClientHead(request, socket, message) {
  const response = socket.parser.incoming = __httpIncomingOf(__HttpIncoming, socket, message, request.maxHeadersCount, request.joinDuplicateHeaders);
  // a second response nobody asked for: its body goes nowhere, and the first one is left alone
  if (request.res) { socket.destroy(); return 0; }
  request.res = response;
  response.upgrade ||= request.method === 'CONNECT';
  if (response.upgrade) return 2;
  if (__httpInformational(response.statusCode)) return __httpInformation(request, response);
  if (!message.keep) request.shouldKeepAlive = false;
  return __httpClientResponse(request, socket, response);
}
function __httpClientResponse(request, socket, response) {
  response.req = request;
  response.on('end', __httpResponseEnd);
  request.on('finish', __httpRequestFinish);
  socket.on('timeout', __httpResponseTimeout);
  __httpTell('http.client.response.finish', { request, response });
  if (request.aborted || !request.emit('response', response)) response._dump();
  if (response.statusCode !== 304) return request.method === 'HEAD' ? 1 : 0;
  response.complete = true;
  return 1;
}
// A 1xx answer: Node emits 'information' for each, and 'continue' for a 100 as well.
function __httpInformation(request, response) {
  const { statusCode, statusMessage, httpVersion, httpVersionMajor, httpVersionMinor, headers, rawHeaders } = response;
  request.res = null;
  if (statusCode === 100) request.emit('continue');
  request.emit('information', { statusCode, statusMessage, httpVersion, httpVersionMajor, httpVersionMinor, headers, rawHeaders });
  return 1;
}
function __httpResponseEnd() {
  const { req: request } = this, { socket } = request;
  __httpForgetSignal(this);
  if (socket) {
    socket.removeListener('timeout', __httpResponseTimeout);
    if (request.timeoutCb) socket.removeListener('timeout', __httpEmitTimeout);
  }
  request._ended = true;
  if (request.shouldKeepAlive) { if (request.writableFinished && !this.aborted) __httpRelease(request); }
  else __httpEndSocket(socket, request);
}
// fetch has no use for the connection from here on, and closes it at once.
function __httpEndSocket(socket, request) {
  if (request.agent instanceof __FetchAgent && request.writableFinished) socket?.destroy();
  else if (socket?.writable) __httpFinishSocket(socket);
}
function __httpRequestFinish() { if (this.shouldKeepAlive && this._ended && !this.destroyed) __httpRelease(this); }
// Both messages are complete: the agent may hand the socket to the next request.
function __httpRelease(request) {
  const { socket } = request;
  if (request.timeoutCb) { socket.setTimeout(0, request.timeoutCb); request.timeoutCb = null; }
  socket.removeListener('close', __httpClientClose);
  socket.removeListener('error', __httpClientError);
  socket.removeListener('data', __httpClientData);
  socket.removeListener('end', __httpClientEnd);
  __httpTick(() => {
    request._closed = true;
    request.emit('close');
    request.socket?.emit('free');
  });
  request.destroyed = true;
  if (request.res) request.res.socket = null;
}
function __httpRequest(input, options, callback) { return new __HttpRequest(input, options, callback); }
function __httpGet(input, options, callback) {
  const request = __httpRequest(input, options, callback);
  request.end();
  return request;
}
