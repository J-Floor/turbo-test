// What both ends of node:http read and write: IncomingMessage and OutgoingMessage, after Node
// v24's lib/_http_incoming.js and lib/_http_outgoing.js (MIT). Constructors are functions, since
// packages call them on objects of their own.
const __httpNoop = () => {};
function __httpLater(fn) { __realJobs.queueMicrotask(fn); }
function __httpError(code, message, Base = Error) { return Object.assign(new Base(message), { code }); }
const __httpLost = (message) => __httpError('ECONNRESET', message);
const __httpSentError = (action) => __httpError('ERR_HTTP_HEADERS_SENT', `Cannot ${action} headers after they are sent to the client`);
const __httpArgument = (name, expected, value) => __httpError('ERR_INVALID_ARG_TYPE', `The ${name.includes('.') ? `"${name}" property` : `"${name}" argument`} must be ${expected}.${__usageReceived(value)}`, TypeError);
function __httpCapture(fn) { return typeof __captureAsyncContext === 'function' ? __captureAsyncContext(fn) : fn; }
const __httpTick = (fn, ...args) => __streamTick(args.length ? () => fn(...args) : fn);
function __httpReadStart(socket) {
  if (socket && !socket._paused && socket.readable && !socket._rs?.flowing) socket.resume();
}
function __httpInteger(value, name, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'number') throw __httpArgument(name, 'of type number', value);
  if (!Number.isInteger(value)) throw __httpError('ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be an integer. Received ${__util.inspect(value)}`, RangeError);
  if (value < minimum || value > maximum) throw __httpError('ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be >= ${minimum} && <= ${maximum}. Received ${__util.inspect(value)}`, RangeError);
  return value;
}
function __httpBoolean(options, name) {
  const value = options[name];
  if (value !== undefined && typeof value !== 'boolean') throw __httpArgument('options.' + name, 'of type boolean', value);
  return value;
}

// ---- IncomingMessage ----
// Of these the first value counts (Node's matchKnownFields).
const __httpSingleHeaders = new Set(['age', 'authorization', 'content-length', 'content-type', 'etag', 'expires', 'from', 'host', 'if-modified-since', 'if-unmodified-since',
  'last-modified', 'location', 'max-forwards', 'proxy-authorization', 'referer', 'retry-after', 'server', 'user-agent']);
function __httpAddHeader(headers, name, value, join) {
  const key = name.toLowerCase(), known = headers[key];
  if (!Object.hasOwn(headers, key)) headers[key] = key === 'set-cookie' ? [value] : value;
  else if (key === 'set-cookie') known.push(value);
  else if (join || !__httpSingleHeaders.has(key)) headers[key] = known + (key === 'cookie' ? '; ' : ', ') + value;
}
function __httpHeaderObject(raw, join) {
  const headers = {};
  for (let at = 0; at < raw.length; at += 2) __httpAddHeader(headers, raw[at], raw[at + 1], join);
  return headers;
}
// headersDistinct, trailersDistinct: every value of each name.
function __httpDistinct(raw) {
  const headers = Object.create(null);
  for (let at = 0; at < raw.length; at += 2) (headers[raw[at].toLowerCase()] ||= []).push(raw[at + 1]);
  return headers;
}
function __HttpIncoming(socket) {
  if (!(this instanceof __HttpIncoming)) return new __HttpIncoming(socket);
  __Readable.call(this, socket ? { highWaterMark: socket.readableHighWaterMark } : {});
  // nothing is read ahead of the first read
  this._rs.readingMore = true;
  this.socket = socket;
  Object.assign(this, { httpVersionMajor: null, httpVersionMinor: null, httpVersion: null, complete: false, rawHeaders: [], rawTrailers: [], joinDuplicateHeaders: false, aborted: false,
    upgrade: null, url: '', method: null, statusCode: null, statusMessage: null, client: socket, _consuming: false, _dumped: false });
}
Object.setPrototypeOf(__HttpIncoming, __Readable);
Object.setPrototypeOf(__HttpIncoming.prototype, __Readable.prototype);
Object.defineProperty(__HttpIncoming, 'name', { value: 'IncomingMessage' });
// Made at the first read and kept, so what a listener deletes or sets stays.
function __httpLazy(name, make) {
  const slot = Symbol(name);
  Object.defineProperty(__HttpIncoming.prototype, name, {
    get() { return (this[slot] ??= make(this)); }, set(value) { this[slot] = value; }, configurable: true,
  });
  return slot;
}
__httpLazy('headers', (message) => __httpHeaderObject(message.rawHeaders, message.joinDuplicateHeaders));
const __kHttpTrailers = __httpLazy('trailers', (message) => __httpHeaderObject(message.rawTrailers, message.joinDuplicateHeaders));
__httpLazy('headersDistinct', (message) => __httpDistinct(message.rawHeaders));
__httpLazy('trailersDistinct', (message) => __httpDistinct(message.rawTrailers));
// An object read before the trailers came gets them too.
function __httpTrailersCame(message, trailers) {
  message.rawTrailers = trailers;
  if (message[__kHttpTrailers]) Object.assign(message[__kHttpTrailers], __httpHeaderObject(trailers, message.joinDuplicateHeaders));
}
// `signal` aborts when the message is cut off, or its connection closes before the answer is out.
const __kHttpAbort = Symbol('kAbortController');
__httpLazy('signal', (message) => {
  const controller = message[__kHttpAbort] = new globalThis.AbortController();
  if (message.destroyed && !(message.readableEnded && message.complete)) controller.abort();
  else message.socket?.once('close', () => __httpAbortSignal(message));
  return controller.signal;
});
const __httpForgetSignal = (message) => { message[__kHttpAbort] = null; };
function __httpAbortSignal(message) {
  message[__kHttpAbort]?.abort();
  __httpForgetSignal(message);
}
Object.defineProperty(__HttpIncoming.prototype, 'connection', { get() { return this.socket; }, set(value) { this.socket = value; }, configurable: true });
Object.assign(__HttpIncoming.prototype, {
  setTimeout(delay, callback) {
    if (callback) this.on('timeout', callback);
    this.socket.setTimeout(delay);
    return this;
  },
  _read() {
    if (!this._consuming) { this._rs.readingMore = false; this._consuming = true; }
    __httpReadStart(this.socket);
  },
  _destroy(error, callback) {
    __httpCutOff(this);
    if (!error && !this.aborted) { callback(); return; }
    // an 'error' nobody listens for is not thrown
    const done = (failure) => callback(this.listenerCount('error') ? failure : undefined);
    if (this.aborted && this.socket?.destroyed === false) __httpCloseWith(this.socket, error, done);
    else __httpTick(done, error);
  },
  _addHeaderLine(name, value, headers) { __httpAddHeader(headers, name, value, this.joinDuplicateHeaders); },
  // Read the rest away: nobody wants it.
  _dump() {
    if (this._dumped) return;
    this._dumped = true;
    this.removeAllListeners('data');
    if (this.complete && !this.destroyed && this.readableLength === 0) this.read(0);
    else this.resume();
  },
});
function __httpCutOff(message) {
  if (message.readableEnded && message.complete) return;
  message.aborted = true;
  message.emit('aborted');
  __httpAbortSignal(message);
}
function __httpCloseWith(socket, error, done) {
  socket.destroy(error);
  const cleanup = __finished(socket, (failure) => {
    cleanup();
    __httpTick(done, (failure?.code === 'ERR_STREAM_PREMATURE_CLOSE' ? null : failure) || error);
  });
}

// ---- header names and values ----
const __httpBadValue = /[^\t\x20-\x7e\x80-\xff]/;
const __httpToken = /^[\^_`a-zA-Z\-0-9!#$%&'*+.|~]+$/;
const __httpInvalidChar = (what, name) => __httpError('ERR_INVALID_CHAR', `Invalid character in ${what}${name === undefined ? '' : ` ["${name}"]`}`, TypeError);
function __httpCheckName(name, label = 'Header name') {
  if (typeof name !== 'string' || !__httpToken.test(name)) throw __httpError('ERR_INVALID_HTTP_TOKEN', `${label} must be a valid HTTP token ["${name}"]`, TypeError);
}
function __httpCheckValue(name, value, what = 'header content') {
  if (value === undefined) throw __httpError('ERR_HTTP_INVALID_HEADER_VALUE', `Invalid value "${value}" for header "${name}"`, TypeError);
  if (__httpBadValue.test(value)) throw __httpInvalidChar(what, name);
}
function __httpCheckHeaderKey(name) {
  if (typeof name !== 'string') throw __httpArgument('name', 'of type string', name);
  return name.toLowerCase();
}
// [name, value] pairs of an object, a flat list or a list of pairs
function __httpPairs(headers) {
  if (!Array.isArray(headers)) return Object.entries(headers);
  if (Array.isArray(headers[0])) return headers;
  if (headers.length % 2) throw __httpError('ERR_INVALID_ARG_VALUE', `The argument 'headers' is invalid. Received ${__util.inspect(headers)}`, TypeError);
  return headers.flatMap((name, at) => (at % 2 ? [] : [[name, headers[at + 1]]]));
}
const __httpUnique = (names) => (Array.isArray(names) ? new Set(names.map((name) => name.toLowerCase())) : null);
let __httpDateText = '', __httpDateSecond = -1;
function __httpDate() {
  const now = Math.floor(__loop.realNow() / 1000);
  if (now !== __httpDateSecond) { __httpDateSecond = now; __httpDateText = new __loop.RealDate(now * 1000).toUTCString(); }
  return __httpDateText;
}

// ---- OutgoingMessage ----
const __kHttpSocket = Symbol('kSocket'), __kHttpHeaders = Symbol('kOutHeaders'), __kHttpCorked = Symbol('corked'), __kHttpChunks = Symbol('kChunkedBuffer'), __kHttpChunkSize = Symbol('kChunkedLength');
const __kHttpDrain = Symbol('kNeedDrain'), __kHttpErrored = Symbol('errored'), __kHttpFinished = Symbol('kWritableFinished'), __kHttpEnds = Symbol('kEndCallbacks'), __kHttpFlushError = Symbol('kFlushError');
const __kHttpWatermark = Symbol('kHighWaterMark'), __kHttpUnique = Symbol('kUniqueHeaders'), __kHttpWritten = Symbol('kBytesWritten'), __kHttpNoBodyWrites = Symbol('kRejectNonStandardBodyWrites');
function __HttpOutgoing(options) {
  __Stream.call(this);
  Object.assign(this, { outputData: [], outputSize: 0, writable: true, destroyed: false, _last: false, chunkedEncoding: false, shouldKeepAlive: true, maxRequestsOnConnectionReached: false,
    _defaultKeepAlive: true, useChunkedEncodingByDefault: true, sendDate: false, _removedConnection: false, _removedContLen: false, _removedTE: false, strictContentLength: false,
    _contentLength: null, _hasBody: true, _trailer: '', finished: false, _headerSent: false, _closed: false, _header: null, _keepAliveTimeout: 0, _onPendingData: __httpNoop,
    [__kHttpSocket]: null, [__kHttpHeaders]: null, [__kHttpCorked]: 0, [__kHttpChunks]: [], [__kHttpChunkSize]: 0, [__kHttpDrain]: false, [__kHttpErrored]: null, [__kHttpFinished]: false,
    [__kHttpEnds]: null, [__kHttpFlushError]: null, [__kHttpUnique]: null, [__kHttpWritten]: 0, [__kHttpWatermark]: options?.highWaterMark ?? __getDefaultHighWaterMark(false),
    [__kHttpNoBodyWrites]: options?.rejectNonStandardBodyWrites ?? false });
}
Object.setPrototypeOf(__HttpOutgoing, __Stream);
Object.setPrototypeOf(__HttpOutgoing.prototype, __Stream.prototype);
Object.defineProperty(__HttpOutgoing, 'name', { value: 'OutgoingMessage' });
Object.defineProperties(__HttpOutgoing.prototype, Object.getOwnPropertyDescriptors({
  get errored() { return this[__kHttpErrored]; },
  get closed() { return this._closed; },
  get writableFinished() { return this[__kHttpFinished]; },
  get writableEnded() { return this.finished; },
  get writableObjectMode() { return false; },
  get writableCorked() { return this[__kHttpCorked]; },
  get writableNeedDrain() { return !this.destroyed && !this.finished && this[__kHttpDrain]; },
  get writableHighWaterMark() { return this[__kHttpSocket] ? this[__kHttpSocket].writableHighWaterMark : this[__kHttpWatermark]; },
  get writableLength() { return this.outputSize + __httpChunkedLength(this) + (this[__kHttpSocket]?.writableLength ?? 0); },
  get headersSent() { return Boolean(this._header); },
  get connection() { return this[__kHttpSocket]; },
  set connection(value) { this.socket = value; },
  get socket() { return this[__kHttpSocket]; },
  set socket(value) {
    for (let n = 0; n < this[__kHttpCorked]; n++) { value?.cork(); this[__kHttpSocket]?.uncork(); }
    this[__kHttpSocket] = value;
  },
}));
function __httpChunkedLength(message) {
  const size = message[__kHttpChunkSize];
  if (!size) return 0;
  return size + size.toString(16).length + 4 + (!message._headerSent && message._header ? message._header.length : 0);
}
Object.assign(__HttpOutgoing.prototype, {
  setHeader(name, value) {
    if (this._header) throw __httpSentError('set');
    __httpCheckName(name);
    __httpCheckValue(name, value);
    (this[__kHttpHeaders] ??= Object.create(null))[name.toLowerCase()] = [name, value];
    return this;
  },
  setHeaders(headers) {
    if (this._header) throw __httpSentError('set');
    if (![headers?.keys, headers?.get].every((method) => typeof method === 'function')) throw __httpArgument('headers', 'an instance of Headers or Map', headers);
    __httpSetEach(this, headers);
    return this;
  },
  appendHeader(name, value) {
    if (this._header) throw __httpSentError('append');
    __httpCheckName(name);
    __httpCheckValue(name, value);
    const known = this[__kHttpHeaders]?.[name.toLowerCase()];
    if (!known) return this.setHeader(name, value);
    known[1] = [known[1], value].flat();
    return this;
  },
  getHeader(name) { return this[__kHttpHeaders]?.[__httpCheckHeaderKey(name)]?.[1]; },
  hasHeader(name) { return Boolean(this[__kHttpHeaders]?.[__httpCheckHeaderKey(name)]); },
  getHeaderNames() { return Object.keys(this[__kHttpHeaders] ?? {}); },
  getRawHeaderNames() { return Object.values(this[__kHttpHeaders] ?? {}).map(([name]) => name); },
  getHeaders() {
    const headers = Object.create(null);
    for (const [key, [, value]] of Object.entries(this[__kHttpHeaders] ?? {})) headers[key] = value;
    return headers;
  },
  removeHeader(name) {
    const key = __httpCheckHeaderKey(name);
    if (this._header) throw __httpSentError('remove');
    const removed = __httpRemovals[key];
    if (removed) this[removed] = removed !== 'sendDate';
    if (this[__kHttpHeaders]) delete this[__kHttpHeaders][key];
  },
  _renderHeaders() {
    if (this._header) throw __httpSentError('render');
    return Object.fromEntries(Object.values(this[__kHttpHeaders] ?? {}));
  },
  addTrailers(headers) {
    this._trailer = '';
    for (const [name, value] of Array.isArray(headers) ? headers : Object.entries(headers)) {
      __httpCheckName(name, 'Trailer name');
      for (const one of __httpValues(this, name, value)) {
        if (__httpBadValue.test(one)) throw __httpInvalidChar('trailer content', name);
        this._trailer += name + ': ' + one + '\r\n';
      }
    }
  },
  cork() { this[__kHttpCorked]++; this[__kHttpSocket]?.cork(); },
  uncork() {
    this[__kHttpCorked]--;
    const socket = this[__kHttpSocket];
    try {
      if (this[__kHttpCorked] || !this[__kHttpChunks].length) return;
      __httpFlushChunks(this, socket);
    } finally { socket?.uncork(); }
    __httpDrained(this);
  },
  setTimeout(delay, callback) {
    if (callback) this.on('timeout', callback);
    if (this[__kHttpSocket]) this[__kHttpSocket].setTimeout(delay);
    else this.once('socket', (socket) => socket.setTimeout(delay));
    return this;
  },
  destroy(error) {
    if (this.destroyed) return this;
    this.destroyed = true;
    this[__kHttpErrored] = error;
    if (this[__kHttpChunks].length) { this[__kHttpCorked] = 1; this.uncork(); }
    if (this[__kHttpSocket]) this[__kHttpSocket].destroy(error);
    else __httpTick(__httpEmitClose, this);
    return this;
  },
  write(chunk, encoding, callback) {
    if (typeof encoding === 'function') { callback = encoding; encoding = null; }
    const ready = __httpWrite(this, chunk, encoding, callback, false);
    if (!ready) this[__kHttpDrain] = true;
    return ready;
  },
  end(...args) {
    const callback = args.find((value) => typeof value === 'function');
    const [chunk, encoding] = args.map((value) => (typeof value === 'function' ? null : value));
    if (this.finished) return __httpEndAgain(this, chunk, callback);
    const waiting = __httpEndWith(this, chunk, encoding, callback);
    __httpCountStrict(this, 0, true);
    __httpEndChunks(this);
    if (!waiting) __httpEndBody(this, chunk);
    __httpUncorkAll(this);
    this.finished = true;
    if (!this.outputData.length && this[__kHttpSocket]?._httpMessage === this) this._finish();
    return this;
  },
  flushHeaders() {
    if (!this._header) this._implicitHeader();
    this._send('');
  },
  pipe() { this.emit('error', __httpError('ERR_STREAM_CANNOT_PIPE', 'Cannot pipe, not readable')); },
  _implicitHeader() { throw __httpError('ERR_METHOD_NOT_IMPLEMENTED', 'The _implicitHeader() method is not implemented'); },
  _finish() { this.emit('prefinish'); },
  // The headers go out in front of the first bytes of the body.
  _send(data, encoding, callback) {
    if (!this._headerSent && this._header !== null) {
      if (typeof data === 'string' && (!encoding || encoding === 'utf8' || encoding === 'latin1')) data = this._header + data;
      else {
        this.outputData.unshift({ data: this._header, encoding: 'latin1', callback: null });
        this.outputSize += this._header.length;
        this._onPendingData(this._header.length);
      }
      this._headerSent = true;
    }
    return this._writeRaw(data, encoding, callback);
  },
  _writeRaw(data, encoding, callback) {
    const socket = this[__kHttpSocket];
    if (socket?.destroyed) return false;
    if (socket?._httpMessage === this && socket.writable) {
      this._flushOutput(socket);
      return __httpSocketWrite(socket, data, encoding, callback);
    }
    // the connection is not there yet, or still answers an earlier request
    this.outputData.push({ data, encoding, callback });
    this.outputSize += data.length;
    this._onPendingData(data.length);
    return this.outputSize < this[__kHttpWatermark];
  },
  _flush() {
    const socket = this[__kHttpSocket];
    if (!socket?.writable) return;
    const ready = this._flushOutput(socket);
    if (this.finished) this._finish();
    else if (this[__kHttpDrain] && ready !== false) { this[__kHttpDrain] = false; this.emit('drain'); }
  },
  _flushOutput(socket) {
    const waiting = this.outputData;
    if (!waiting.length) return undefined;
    let ready;
    socket.cork();
    for (const { data, encoding, callback } of waiting) ready = __httpSocketWrite(socket, data, encoding, callback);
    socket.uncork();
    this.outputData = [];
    this._onPendingData(-this.outputSize);
    this.outputSize = 0;
    return ready;
  },
  // `headers`: the ones that were set, or what writeHead was given when none were.
  _storeHeader(firstLine, headers) {
    const seen = { connection: false, 'content-length': false, 'transfer-encoding': false, date: false, expect: false, trailer: false, 'keep-alive': false };
    let head = firstLine + __httpHeaderLines(this, seen, headers ?? {});
    if (this.sendDate && !seen.date) head += 'Date: ' + __httpDate() + '\r\n';
    head += __httpFramingLines(this, seen);
    if (!this.chunkedEncoding && seen.trailer) throw __httpError('ERR_HTTP_TRAILER_INVALID', 'Trailers are invalid with this transfer encoding');
    this._header = head + '\r\n';
    this._headerSent = false;
    if (seen.expect) this._send('');
  },
});
// The headers that were set are checked already; the others are checked here.
function __httpHeaderLines(message, seen, headers) {
  const set = headers === message[__kHttpHeaders];
  let lines = '';
  for (const [name, value] of set ? Object.values(headers) : __httpPairs(headers)) {
    if (!set) __httpCheckName(name);
    for (const one of __httpValues(message, name, value)) {
      if (!set) __httpCheckValue(name, one);
      const key = name.toLowerCase();
      lines += name + ': ' + (key === 'content-disposition' ? __httpDisposition(message, one) : one) + '\r\n';
      __httpNoteHeader(message, seen, key, one);
    }
  }
  return lines;
}
function __httpSetEach(message, headers) {
  const cookies = [];
  for (const [name, value] of headers) {
    if (name === 'set-cookie') message.setHeader(name, cookies.push(...[value].flat()) && cookies);
    else message.setHeader(name, value);
  }
}
const __httpSocketWrite = (socket, data, encoding, callback) => socket.write(data, encoding ?? undefined, callback ?? undefined);
const __httpRemovals = { __proto__: null, connection: '_removedConnection', 'content-length': '_removedContLen', 'transfer-encoding': '_removedTE', date: 'sendDate' };
// A head in front of a string body is written as UTF-8 with it: a file name given as Latin-1
// bytes has to come out as those bytes (as Node does, for this header alone).
const __httpDisposition = (message, value) => (message._contentLength ? Buffer.from(String(value), 'latin1').toString() : value);
// The lines a value makes: one for each of a list, but a request's cookies share one.
function __httpValues(message, name, value) {
  if (!Array.isArray(value)) return [value];
  const joined = message[__kHttpUnique]?.has(name.toLowerCase()) || (value.length > 1 && name.toLowerCase() === 'cookie');
  return joined ? [value.join('; ')] : value;
}
const __httpNotes = {
  __proto__: null,
  connection(message, value) {
    message._removedConnection = false;
    if (/(?:^|\W)close(?:$|\W)/i.test(value)) message._last = true;
    else message.shouldKeepAlive = true;
  },
  'transfer-encoding'(message, value) {
    message._removedTE = false;
    if (/(?:^|\W)chunked(?:$|\W)/i.test(value)) message.chunkedEncoding = true;
  },
  'content-length'(message, value) { message._contentLength = +value; message._removedContLen = false; },
  'keep-alive'(message) { message._defaultKeepAlive = false; },
};
function __httpNoteHeader(message, seen, key, value) {
  if (!(key in seen)) return;
  seen[key] = true;
  __httpNotes[key]?.(message, value);
}
function __httpFramingLines(message, seen) {
  if (message.chunkedEncoding && __httpNoBodyStatus.has(message.statusCode)) message.chunkedEncoding = message.shouldKeepAlive = false;
  return __httpConnectionLines(message, seen) + __httpBodyLines(message, seen);
}
function __httpConnectionLines(message, seen) {
  if (message._removedConnection) { message._last = !message.shouldKeepAlive; return ''; }
  if (seen.connection) return '';
  if (!__httpStaysOpen(message, seen)) { message._last = true; return 'Connection: close\r\n'; }
  return message.maxRequestsOnConnectionReached ? 'Connection: close\r\n' : 'Connection: keep-alive\r\n' + __httpKeepAliveLine(message);
}
// The end of the message has to show without the end of the connection.
const __httpStaysOpen = (message, seen) => message.shouldKeepAlive && Boolean(seen['content-length'] || message.useChunkedEncodingByDefault || message.agent);
function __httpKeepAliveLine(message) {
  if (!message._keepAliveTimeout || !message._defaultKeepAlive) return '';
  const most = ~~message._maxRequestsPerSocket > 0 ? `, max=${message._maxRequestsPerSocket}` : '';
  return `Keep-Alive: timeout=${Math.floor(message._keepAliveTimeout / 1000)}${most}\r\n`;
}
function __httpBodyLines(message, seen) {
  if (seen['content-length'] || seen['transfer-encoding']) return '';
  if (!message._hasBody) { message.chunkedEncoding = false; return ''; }
  if (!message.useChunkedEncodingByDefault) return __httpBodyToEnd(message);
  if (__httpKnowsLength(message, seen)) return `Content-Length: ${message._contentLength}\r\n`;
  if (message._removedTE) return __httpBodyToEnd(message);
  message.chunkedEncoding = true;
  return 'Transfer-Encoding: chunked\r\n';
}
const __httpKnowsLength = (message, seen) => !seen.trailer && !message._removedContLen && typeof message._contentLength === 'number';
// Only the end of the connection ends the body.
function __httpBodyToEnd(message) { message._last = true; return ''; }
function __httpEmitClose(message) {
  if (message._closed) return;
  message.destroyed = message._closed = true;
  message.emit('close');
}
// ---- writing ----
function __httpDrained(message) {
  if (!message[__kHttpDrain] || message.writableLength !== 0) return;
  message[__kHttpDrain] = false;
  message.emit('drain');
}
// What was written while corked goes out as one chunk.
function __httpFlushChunks(message, socket) {
  const jobs = message[__kHttpChunks].splice(0), size = message[__kHttpChunkSize];
  message[__kHttpChunkSize] = 0;
  if (message.destroyed || socket?.destroyed) { __httpFailChunks(message, socket, jobs); return; }
  message._send(size.toString(16) + '\r\n', 'latin1', null);
  for (const { chunk, encoding } of jobs) message._send(chunk, encoding, null);
  message._send('\r\n', 'latin1', (error) => { for (const job of jobs) job.callback(error); });
}
function __httpFailChunks(message, socket, jobs) {
  const error = message[__kHttpErrored] || socket?.errored || __httpError('ERR_STREAM_DESTROYED', 'Cannot call write after a stream was destroyed');
  for (const { callback } of jobs) if (callback !== __httpNoop) __httpTick(callback, error);
}
const __httpSize = (chunk, encoding) => (typeof chunk === 'string' ? Buffer.byteLength(chunk, encoding || undefined) : chunk.byteLength);
const __httpLengthMismatch = (written, length) => __httpError('ERR_HTTP_CONTENT_LENGTH_MISMATCH', `Response body's content-length of ${written} byte(s) does not match the content-length of ${length} byte(s) set in header`);
function __httpStrict(message) {
  if (!message.strictContentLength || message._contentLength == null || !message._hasBody) return false;
  return !message._removedContLen && !message.chunkedEncoding && !message.hasHeader('transfer-encoding');
}
function __httpCheckChunk(chunk) {
  if (chunk === null) throw __httpError('ERR_STREAM_NULL_VALUES', 'May not write null values to stream', TypeError);
  if (typeof chunk !== 'string' && !(chunk instanceof Uint8Array)) throw __httpArgument('chunk', 'of type string or an instance of Buffer or Uint8Array', chunk);
}
// Why this message takes no more: true once the callback has been told.
function __httpWriteRefused(message, callback) {
  if (message.destroyed) { __httpTick(callback, message.finished ? __httpWriteAfterEnd() : __httpError('ERR_STREAM_DESTROYED', 'Cannot call write after a stream was destroyed')); return true; }
  if (message.finished) __httpTick(__httpEmitError, message, __httpWriteAfterEnd(), callback);
  return message.finished;
}
const __httpWriteAfterEnd = () => __httpError('ERR_STREAM_WRITE_AFTER_END', 'write after end');
function __httpEmitError(message, error, callback) {
  callback(error);
  if (!message.destroyed) message.emit('error', error);
}
function __httpCountStrict(message, size, last) {
  const written = message[__kHttpWritten] + size;
  if (__httpStrict(message) && (last ? written !== message._contentLength : written > message._contentLength)) throw __httpLengthMismatch(written, message._contentLength);
  message[__kHttpWritten] = written;
}
function __httpStartBody(message, chunk, encoding, last) {
  const size = __httpSize(chunk, encoding);
  if (message.strictContentLength) __httpCountStrict(message, size, last);
  if (!message._header) {
    if (last) message._contentLength = size;
    message._implicitHeader();
  }
  return size;
}
function __httpWrite(message, chunk, encoding, given, last) {
  const callback = typeof given === 'function' ? given : __httpNoop;
  __httpCheckChunk(chunk);
  if (__httpWriteRefused(message, callback)) return false;
  const size = __httpStartBody(message, chunk, encoding, last);
  if (!message._hasBody) return __httpSkipBody(message, callback);
  if (!last) __httpCorkTurn(message);
  if (!message.chunkedEncoding || !(size + message[__kHttpChunks].length)) return message._send(chunk, encoding, callback);
  return __httpWriteChunk(message, { chunk, encoding, callback }, size);
}
// The writes of one turn leave together.
function __httpCorkTurn(message) {
  if (!message.socket || message.socket.writableCorked) return;
  message.cork();
  __httpTick(() => { if (message[__kHttpCorked]) message.uncork(); });
}
function __httpSkipBody(message, callback) {
  if (message[__kHttpNoBodyWrites]) throw __httpError('ERR_HTTP_BODY_NOT_ALLOWED', 'Adding content for this request method or response status is not allowed.');
  __httpTick(callback);
  return true;
}
function __httpWriteChunk(message, job, size) {
  if (job.encoding && typeof job.chunk === 'string' && !Buffer.isEncoding(job.encoding)) throw __httpError('ERR_UNKNOWN_ENCODING', `Unknown encoding: ${job.encoding}`, TypeError);
  message[__kHttpChunks].push(job);
  message[__kHttpChunkSize] += size;
  if (!message[__kHttpCorked]) __httpFlushChunks(message, message[__kHttpSocket]);
  return message.writableLength < message.writableHighWaterMark;
}
// ---- ending ----
function __httpEndAgain(message, chunk, callback) {
  if (chunk) {
    if (!message.destroyed) __httpTick(__httpEmitError, message, __httpWriteAfterEnd(), typeof callback === 'function' ? callback : __httpNoop);
  } else if (typeof callback === 'function') __httpQueueEnd(message, callback);
  return message;
}
function __httpQueueEnd(message, callback) {
  if (message[__kHttpFinished]) callback(__httpError('ERR_STREAM_ALREADY_FINISHED', 'Cannot call end after a stream was finished'));
  else if (message[__kHttpFlushError]) __httpTick(callback, message[__kHttpFlushError]);
  else (message[__kHttpEnds] ??= []).push(callback);
}
// Whether the last chunk alone completes the message, so that its write is what 'finish' waits for.
function __httpLastChunkEnds(message, chunk, encoding) {
  if (message.destroyed || message.strictContentLength) return false;
  if (!message._header) { message._contentLength = __httpSize(chunk, encoding); message._implicitHeader(); }
  return message._hasBody && !message.chunkedEncoding;
}
function __httpEndWith(message, chunk, encoding, callback) {
  const queue = () => { if (typeof callback === 'function') __httpQueueEnd(message, callback); };
  if (!chunk) { __httpEndEmpty(message); queue(); return false; }
  __httpCheckChunk(chunk);
  message[__kHttpSocket]?.cork();
  const waiting = __httpLastChunkEnds(message, chunk, encoding);
  if (waiting) queue();
  __httpWrite(message, chunk, encoding, waiting ? __httpOnFinish(message) : null, true);
  if (!waiting) queue();
  return waiting;
}
function __httpEndEmpty(message) {
  if (message._header) return;
  message[__kHttpSocket]?.cork();
  message._contentLength = 0;
  message._implicitHeader();
}
function __httpEndChunks(message) {
  if (!message[__kHttpChunks].length) return;
  message[__kHttpSocket]?.cork();
  message[__kHttpCorked] = 1;
  message.uncork();
}
function __httpEndBody(message, chunk) {
  const finish = __httpOnFinish(message);
  if (message._hasBody && message.chunkedEncoding) message._send('0\r\n' + message._trailer + '\r\n', 'latin1', finish);
  else if (!message._headerSent || message.writableLength || chunk) message._send('', 'latin1', finish);
  else __httpTick(finish);
}
const __httpEndCallbacks = (message, error) => {
  const callbacks = message[__kHttpEnds] ?? [];
  message[__kHttpEnds] = null;
  for (const callback of callbacks) callback(error);
};
// The events of node:diagnostics_channel.
function __httpTell(name, data) {
  const channel = __dc.channel(name);
  if (channel.hasSubscribers) channel.publish(data);
}
const __httpFlushFailure = (message, error) => {
  const socket = message[__kHttpSocket], known = error ?? message[__kHttpErrored] ?? socket?.errored;
  return known || (socket?._hadError ? __httpError('ERR_STREAM_DESTROYED', 'Cannot call end after a stream was destroyed') : null);
};
const __httpOnFinish = (message) => (error) => {
  const failure = __httpFlushFailure(message, error);
  message[__kHttpFlushError] = failure;
  message[__kHttpFinished] = !failure;
  __httpEndCallbacks(message, failure);
  if (!failure) message.emit('finish');
};
function __httpUncorkAll(message) {
  const socket = message[__kHttpSocket];
  if (socket) {
    if (socket._ws) socket._ws.corked = 1;
    socket.uncork();
  }
  message[__kHttpCorked] = 1;
  message.uncork();
}
