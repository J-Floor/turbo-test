// An incremental HTTP/1 parser for both ends: what node:http reads from a socket. It refuses what
// llhttp refuses, with the same codes and reasons. `execute` returns how many bytes it took, or
// the error; the callbacks run as soon as a part is complete.
const __httpMethods = ['DELETE', 'GET', 'HEAD', 'POST', 'PUT', 'CONNECT', 'OPTIONS', 'TRACE', 'COPY', 'LOCK', 'MKCOL', 'MOVE', 'PROPFIND', 'PROPPATCH', 'SEARCH', 'UNLOCK', 'BIND', 'REBIND', 'UNBIND',
  'ACL', 'REPORT', 'MKACTIVITY', 'CHECKOUT', 'MERGE', 'M-SEARCH', 'NOTIFY', 'SUBSCRIBE', 'UNSUBSCRIBE', 'PATCH', 'PURGE', 'MKCALENDAR', 'LINK', 'UNLINK', 'SOURCE', 'QUERY'];
const __httpProtocols = ['HTTP/', 'RTSP/', 'ICE/'];
const __httpNoBodyStatus = new Set([204, 304]);
const __httpVersions = new Set(['0.9', '1.0', '1.1', '2.0']);
const __httpFieldFormat = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*([^\0-\x08\n-\x1f\x7f]*)\r$/;
const __httpExtensionFormat = /^(?:;[!#$%&'*+.^_`|~0-9A-Za-z-]*(?:=(?:"(?:[^"\\]|\\.)*"|[!#$%&'*+.^_`|~0-9A-Za-z-]*))?)*$/;
function __httpParseError(code, reason, bytesParsed) {
  return Object.assign(new Error('Parse Error: ' + reason), { bytesParsed, code, reason });
}
// ---- the first line ----
function __httpMethodStarts(text) {
  const [method] = text.split(' ', 1);
  return text.includes(' ') ? __httpMethods.includes(method) : __httpMethods.some((known) => known.startsWith(method));
}
const __httpProtocolStarts = (text) => __httpProtocols.some((known) => text.startsWith(known) || known.startsWith(text));
// Whether a line that has not all arrived can still become a good one.
function __httpStartHope(request, text) {
  if (request) return __httpMethodStarts(text) ? null : ['HPE_INVALID_METHOD', 'Invalid method encountered'];
  return __httpProtocolStarts(text) ? null : ['HPE_INVALID_CONSTANT', 'Expected HTTP/, RTSP/ or ICE/'];
}
function __httpVersionFault(text) {
  if (!__httpProtocols.some((known) => text.startsWith(known))) return ['HPE_INVALID_CONSTANT', 'Expected HTTP/, RTSP/ or ICE/'];
  const version = text.slice(text.indexOf('/') + 1);
  if (version[1] !== '.') return ['HPE_INVALID_VERSION', 'Expected dot'];
  return ['HPE_INVALID_VERSION', __httpVersions.has(version.slice(0, 3)) ? 'Expected CRLF after version' : 'Invalid HTTP version'];
}
function __httpRequestFault(line) {
  if (!__httpMethodStarts(line + ' ')) return ['HPE_INVALID_METHOD', 'Invalid method encountered'];
  const [, method, url, rest] = /^(\S+) *([^ \r\n]*)([^]*)$/.exec(line);
  if (!__httpUrlFits(method, url)) return ['HPE_INVALID_URL', url[0] === '/' ? 'Invalid char in url path' : 'Invalid characters in url'];
  return __httpVersionFault(rest.trimStart());
}
const __httpUrlFits = (method, url) => (method === 'CONNECT' ? /^[!-~]+$/ : /^(?:[/*]|[A-Za-z]+:\/\/)[!-~]*$/).test(url);
function __httpRequestStart(line) {
  const [, method, url, version = '0.9'] = /^(\S+) +(\S+)(?: (?:HTTP|RTSP|ICE)\/(\d\.\d))?\r$/.exec(line) || [];
  if (!__httpMethods.includes(method) || !__httpUrlFits(method, url) || !__httpVersions.has(version)) return null;
  return { version, method, url, size: url.length };
}
function __httpResponseStart(line) {
  const [, version, status, reason = ''] = /^(?:HTTP|RTSP|ICE)\/(\d\.\d) (\d{3})(?: ([^\r\n]*))?\r$/.exec(line) || [];
  return __httpVersions.has(version) ? { version, status: Number(status), reason, size: reason.length } : null;
}
function __httpResponseFault(line) {
  const [head, status, rest] = /^(\S* ?)(\d*)([^]*)$/.exec(line).slice(1);
  if (!/^(?:HTTP|RTSP|ICE)\/\d\.\d $/.test(head) || !__httpVersions.has(head.slice(-4, -1))) return __httpVersionFault(line);
  if (status.length < 3) return ['HPE_INVALID_STATUS', 'Invalid status code'];
  if (status.length > 3 || !/^[ \r\n]/.test(rest)) return ['HPE_INVALID_STATUS', 'Invalid response status'];
  return rest.endsWith('\r') ? ['HPE_STRICT', 'Expected LF after CR'] : ['HPE_CR_EXPECTED', 'Missing expected CR after response line'];
}
// ---- the header lines ----
function __httpFieldFault(line, first) {
  if (/^[ \t]/.test(line)) return first ? ['HPE_UNEXPECTED_SPACE', 'Unexpected space after start line'] : ['HPE_INVALID_HEADER_TOKEN', 'Unexpected whitespace after header value'];
  const [, value] = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+:([^]*)$/.exec(line) || [];
  return value === undefined ? ['HPE_INVALID_HEADER_TOKEN', 'Invalid header token'] : __httpValueFault(value);
}
function __httpValueFault(value) {
  if (/[\0-\x08\n\v\f\x0e-\x1f\x7f]/.test(value) || !value.trim()) return ['HPE_INVALID_HEADER_TOKEN', 'Invalid header value char'];
  return value.includes('\r') ? ['HPE_LF_EXPECTED', 'Missing expected LF after header value'] : ['HPE_CR_EXPECTED', 'Missing expected CR after header value'];
}
const __httpTokens = (value) => value.toLowerCase().split(',').map((token) => token.trim());
function __httpLengthFault(value, message) {
  if (message.transfer !== undefined) return ['HPE_INVALID_CONTENT_LENGTH', "Content-Length can't be present with Transfer-Encoding"];
  if (message.length !== undefined) return ['HPE_UNEXPECTED_CONTENT_LENGTH', 'Duplicate Content-Length'];
  if (!value) return ['HPE_INVALID_CONTENT_LENGTH', 'Empty Content-Length'];
  if (!/^\d+$/.test(value)) return ['HPE_INVALID_CONTENT_LENGTH', 'Invalid character in Content-Length'];
  return Number(value) < 2 ** 64 ? null : ['HPE_INVALID_CONTENT_LENGTH', 'Content-Length overflow'];
}
// Chunked is the last coding of a request, or it is not one.
function __httpTransferFault(value, message) {
  const codings = __httpTokens(value), chunked = codings.at(-1) === 'chunked';
  if (!value) return ['HPE_INVALID_TRANSFER_ENCODING', 'Empty Transfer-Encoding'];
  const early = message.transfer === 'chunked' || codings.slice(0, -1).includes('chunked');
  message.transfer = chunked ? 'chunked' : 'other';
  return message.request && early ? ['HPE_INVALID_TRANSFER_ENCODING', 'Invalid `Transfer-Encoding` header value'] : null;
}
// The headers that say where the message ends and what becomes of the connection.
const __httpFraming = {
  'content-length'(value, message) {
    const fault = __httpLengthFault(value, message);
    message.length = Number(value);
    return fault;
  },
  'transfer-encoding'(value, message) {
    if (message.length !== undefined) return ['HPE_INVALID_TRANSFER_ENCODING', "Transfer-Encoding can't be present with Content-Length"];
    return __httpTransferFault(value, message);
  },
  connection(value, message) {
    for (const token of __httpTokens(value)) message.connection.add(token);
    return null;
  },
  upgrade(value, message) { message.asks = true; return null; },
};
function __httpFrame(name, value, message) {
  const framing = name.length > 6 && name.length < 18 && __httpFraming[name.toLowerCase()];
  return framing ? framing(value, message) : null;
}
// Whether only the end of the connection ends the message.
function __httpEndsWithPeer({ request, status, transfer, length }) {
  if (request || status === 204 || status === 304 || (status >= 100 && status < 200)) return false;
  return transfer === undefined ? length === undefined : transfer !== 'chunked';
}
function __httpKeepsAlive(message) {
  const lives = message.version === '1.1' ? !message.connection.has('close') : message.connection.has('keep-alive');
  return lives && !__httpEndsWithPeer(message);
}
function __httpUpgrades({ request, asks, connection, status, method }) {
  if (asks && connection.has('upgrade')) return request || status === 101;
  return method === 'CONNECT';
}
class __HttpParser {
  // `callbacks`: head(message) tells whether a body follows: 0 for the one it announces, 1 for
  // none, 2 for none because the connection changes its protocol. Then body(bytes) and end(trailers).
  constructor(request, callbacks, limit = 16384) {
    this._request = request; this._on = callbacks; this._limit = limit || 16384;
    this._message = null; this._state = 'head'; this._held = ''; this._left = 0; this._extra = 0; this._stopped = false;
    this._chunk = null; this._at = 0; this.incoming = null;
  }
  // Between two messages, with nothing of the next one here.
  get idle() { return this._state !== 'head' ? this._state === 'closed' : !this._message && !this._held; }
  execute(bytes) {
    this._chunk = bytes; this._at = 0; this._stopped = false;
    while (this._at < bytes.length && !this._stopped) {
      const fault = __httpParserStates[this._state](this);
      if (fault) return this._fail(fault);
    }
    return this._at;
  }
  _fail([code, reason]) {
    this._state = 'failed'; this._error = __httpParseError(code, reason, this._at);
    return this._error;
  }
  // The connection ended: a message that only this ends is complete, any other is cut off.
  finish() {
    if (this._state === 'peer') { this._complete([]); return undefined; }
    return this.idle || this._state === 'failed' || this._state === 'freed' ? undefined : this._fail(['HPE_INVALID_EOF_STATE', 'Invalid EOF state']);
  }
  // Nothing more is wanted of the bytes at hand.
  stop() { this._stopped = true; }
  // The text of the next line without its LF, or undefined while it has not all arrived.
  _line(text, from) {
    const end = text.indexOf('\n', from);
    const part = text.slice(from, end < 0 ? undefined : end);
    this._at += part.length + (end < 0 ? 0 : 1);
    const line = this._held + part;
    this._held = end < 0 ? line : '';
    return end < 0 ? undefined : line;
  }
  _complete(trailers) {
    const { asked, keep, status } = this._message;
    this._message = null; this._state = keep ? 'head' : 'closed';
    if (asked || status === 101) this._stopped = true;
    this._on.end(trailers);
  }
}
// ---- the parts of a message, each read by one function that returns a fault or nothing ----
function __httpReadLines(parser, whole, take) {
  const from = parser._at, bytes = parser._chunk;
  const end = bytes.indexOf('\r\n\r\n', from, 'latin1');
  const text = bytes.latin1Slice(from, end < 0 ? bytes.length : end + 4);
  while (parser._at < from + text.length) {
    const line = parser._line(text, parser._at - from);
    if (line === undefined) return take.partly(parser, parser._held);
    if (line === '\r' && parser._message) return whole(parser);
    const fault = take.line(parser, line);
    if (fault) return fault;
  }
  return null;
}
const __httpHeadLines = {
  partly(parser, text) {
    const { _message: message, _limit: limit } = parser;
    if ((message?.size ?? 0) + text.length >= limit) return ['HPE_HEADER_OVERFLOW', 'Header overflow'];
    if (message) return __httpFieldPartFault(text);
    return text === '\r' ? null : __httpStartHope(parser._request, text);
  },
  line(parser, line) {
    if (parser._message) return __httpTakeField(parser, line, parser._message.headers);
    return line === '' || line === '\r' ? null : __httpTakeStart(parser, line);
  },
};
const __httpTrailerLines = {
  partly: (parser, text) => __httpFieldPartFault(text),
  line: (parser, line) => __httpTakeField(parser, line, parser._message.trailers),
};
// a CR that opens a line announces the end of the headers
function __httpFieldPartFault(text) {
  if (/^\r[^\n]/.test(text)) return ['HPE_STRICT', 'Expected LF after headers'];
  return /^(?![ \t])[^:]*[^!#$%&'*+.^_`|~0-9A-Za-z\r:-]/.test(text) ? ['HPE_INVALID_HEADER_TOKEN', 'Invalid header token'] : null;
}
function __httpTakeStart(parser, line) {
  const request = parser._request;
  const start = request ? __httpRequestStart(line) : __httpResponseStart(line);
  if (!start) return request ? __httpRequestFault(line) : __httpResponseFault(line);
  parser._message = { ...start, request, headers: [], trailers: [], connection: new Set(), length: undefined, transfer: undefined, asks: false, asked: false, upgrade: false, keep: false };
  return start.size >= parser._limit ? ['HPE_HEADER_OVERFLOW', 'Header overflow'] : null;
}
function __httpTakeField(parser, line, into) {
  const { _message: message } = parser;
  const field = __httpFieldFormat.exec(line);
  if (!field) return line[0] === '\r' ? ['HPE_STRICT', 'Expected LF after headers'] : __httpFieldFault(line, !into.length);
  const name = field[1], value = field[2].replace(/[ \t]+$/, '');
  into.push(name, value);
  message.size += name.length + value.length;
  if (message.size >= parser._limit) return ['HPE_HEADER_OVERFLOW', 'Header overflow'];
  return __httpFrame(name, value, message);
}
function __httpHeadDone(parser) {
  const message = parser._message;
  message.upgrade = message.asked = __httpUpgrades(message);
  message.keep = __httpKeepsAlive(message);
  const answer = parser._on.head(message);
  if (parser._state === 'freed') return null;
  // An upgrade nobody takes is a plain message, with its body. What follows it in the same bytes
  // is dropped, and what follows a CONNECT is never a body.
  message.asked ||= answer === 2;
  return answer || message.method === 'CONNECT' ? parser._complete([]) : __httpBodyFollows(parser, message);
}
function __httpBodyFollows(parser, message) {
  if (message.request && message.transfer === 'other') return ['HPE_INVALID_TRANSFER_ENCODING', 'Request has invalid `Transfer-Encoding`'];
  parser._extra = 0;
  parser._left = __httpNoBodyStatus.has(message.status) ? 0 : message.length;
  if (message.transfer === 'chunked') parser._state = 'size';
  else if (__httpEndsWithPeer(message)) parser._state = 'peer';
  else if (parser._left) parser._state = 'fixed';
  else parser._complete([]);
  return null;
}
function __httpTakeBody(parser) {
  const from = parser._at;
  parser._at = Math.min(from + parser._left, parser._chunk.length);
  parser._left -= parser._at - from;
  parser._on.body(parser._chunk.subarray(from, parser._at));
}
function __httpSizeFault(text) {
  const [, digits, extensions, end] = /^([0-9A-Fa-f]*)((?:;[^\r\n]*)?)([^]*)$/.exec(text);
  if (end && (!digits || end[0] !== '\r')) return ['HPE_INVALID_CHUNK_SIZE', 'Invalid character in chunk size'];
  if (end.length > 1) return ['HPE_STRICT', 'Expected LF after chunk size'];
  if (digits.replace(/^0+/, '').length > 16) return ['HPE_INVALID_CHUNK_SIZE', 'Chunk size overflow'];
  return __httpExtensionFault(extensions, end);
}
function __httpExtensionFault(extensions, end) {
  if (extensions.length > 16384) return ['HPE_CHUNK_EXTENSIONS_OVERFLOW', 'Chunk extensions overflow'];
  return end && !__httpExtensionFormat.test(extensions) ? ['HPE_STRICT', 'Invalid character in chunk extensions'] : null;
}
function __httpTakeSize(parser) {
  const { _chunk: bytes, _at: from } = parser;
  const end = bytes.indexOf(10, from);
  const line = parser._line(bytes.latin1Slice(from, end < 0 ? bytes.length : end + 1), 0);
  if (line === undefined) return __httpSizeFault(parser._held);
  const fault = __httpSizeFault(line);
  if (fault) return fault;
  if (!line.endsWith('\r')) return ['HPE_CR_EXPECTED', 'Missing expected CR after chunk size'];
  parser._extra += line.length - 1 - line.search(/[;\r]/);
  parser._left = parseInt(line, 16);
  parser._state = parser._left ? 'chunk' : 'trailers';
  return parser._extra > 16384 ? ['HPE_CHUNK_EXTENSIONS_OVERFLOW', 'Chunk extensions overflow'] : null;
}
// the CRLF behind a chunk's bytes, which can arrive in two parts
function __httpTakeChunkEnd(parser) {
  const expected = parser._held ? 10 : 13;
  if (parser._chunk[parser._at] !== expected) return parser._held || parser._chunk[parser._at] !== 10 ? ['HPE_STRICT', 'Expected LF after chunk data'] : ['HPE_CR_EXPECTED', 'Missing expected CR after chunk data'];
  parser._at++;
  if (parser._held) { parser._held = ''; parser._state = 'size'; } else parser._held = '\r';
  return null;
}
const __httpParserStates = {
  head: (parser) => __httpReadLines(parser, __httpHeadDone, __httpHeadLines),
  trailers: (parser) => __httpReadLines(parser, () => parser._complete(parser._message.trailers), __httpTrailerLines),
  size: __httpTakeSize,
  chunk(parser) {
    __httpTakeBody(parser);
    if (!parser._left && parser._state === 'chunk') parser._state = 'chunkEnd';
  },
  chunkEnd: __httpTakeChunkEnd,
  fixed(parser) {
    __httpTakeBody(parser);
    if (!parser._left && parser._state === 'fixed') parser._complete([]);
  },
  peer(parser) { parser._left = Infinity; __httpTakeBody(parser); },
  // after `Connection: close` only blank lines may follow
  closed(parser) {
    const byte = parser._chunk[parser._at];
    if (byte !== 13 && byte !== 10) return ['HPE_CLOSED_CONNECTION', 'Data after `Connection: close`'];
    parser._at++;
    return null;
  },
  failed: (parser) => { parser._stopped = true; },
  freed: (parser) => { parser._stopped = true; },
};
