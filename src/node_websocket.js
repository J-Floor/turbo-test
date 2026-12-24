// The global WebSocket client of Node 22 (undici's WHATWG class) over the node:http and
// node:https upgrade, so wss: needs the Node environment, as node:https does.
const __wsGuid = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const __wsSchemes = { 'ws:': 'ws:', 'wss:': 'wss:', 'http:': 'ws:', 'https:': 'wss:' };
const __wsSyntax = (message) => new DOMException(message, 'SyntaxError');
function __wsUrl(input) {
  let url;
  try { url = new URL(String(input)); } catch { throw __wsSyntax('Invalid WebSocket URL: ' + input); }
  const scheme = __wsSchemes[url.protocol];
  if (!scheme) throw __wsSyntax('Expected a ws: or wss: protocol, got ' + url.protocol);
  if (url.href.includes('#')) throw __wsSyntax('A WebSocket URL cannot contain a fragment');
  return new URL(scheme + url.href.slice(url.protocol.length));
}
function __wsOptions(init) {
  if (init === undefined) return { protocols: [], headers: {} };
  if (typeof init === 'string') return { protocols: [init], headers: {} };
  if (typeof init[Symbol.iterator] === 'function') return { protocols: Array.from(init, String), headers: {} };
  return { protocols: __wsOptions(init.protocols).protocols, headers: init.headers || {} };
}
function __wsProtocols(protocols) {
  const valid = protocols.every((name) => /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name));
  if (!valid || new Set(protocols).size !== protocols.length) throw __wsSyntax('Invalid Sec-WebSocket-Protocol value');
  return protocols;
}
// The client is loaded after the page of a DOM environment is there. There it is a target of the page
// and its events are the page's, as jsdom's own client.
const __wsPage = typeof document === 'undefined' ? null : { EventTarget, Event, MessageEvent };
const __WsTarget = __wsPage?.EventTarget ?? __NodeEventTarget, __WsEvent = __wsPage?.Event ?? __NodeEvent, __WsMessageEvent = __wsPage?.MessageEvent ?? __NodeMessageEvent;
class __CloseEvent extends __WsEvent {
  #parts;
  constructor(type, init = {}) {
    if (arguments.length === 0) throw new TypeError('CloseEvent constructor: 1 argument required, but 0 found.');
    super(type, init);
    const { wasClean, code = 0, reason = '' } = init ?? {};
    this.#parts = { wasClean: Boolean(wasClean), code: (Math.trunc(code) || 0) % 65536, reason: `${reason}` };
  }
  static partOf(event, name) {
    if (!(#parts in event)) throw __codecError(TypeError, 'ERR_INVALID_THIS', 'Illegal invocation');
    return event.#parts[name];
  }
}
const __closePart = __CloseEvent.partOf;
delete __CloseEvent.partOf;
for (const name of ['wasClean', 'code', 'reason']) Object.defineProperty(__CloseEvent.prototype, name, { get() { return __closePart(this, name); }, enumerable: true, configurable: true });
Object.defineProperty(__CloseEvent, 'name', { value: 'CloseEvent' });
Object.defineProperty(__CloseEvent.prototype, Symbol.toStringTag, { value: 'CloseEvent', configurable: true });
const __WsCloseEvent = (__wsPage && globalThis.CloseEvent) || __CloseEvent;
// Node 23 made CloseEvent a global and newer versions report a dropped connection as an error
// too; both follow --node-features.
const __wsNewer = () => globalThis.__ttNodeFeatures >= 24;
if (typeof globalThis.CloseEvent === 'undefined') {
  Object.defineProperty(globalThis, 'CloseEvent', {
    configurable: true,
    get: () => (__wsNewer() ? __CloseEvent : undefined),
    set: (value) => { Object.defineProperty(globalThis, 'CloseEvent', { value, configurable: true, writable: true }); },
  });
}
function __wsLength(length) {
  if (length < 126) return Buffer.from([0, 128 | length]);
  const extended = length < 65536 ? 2 : 8;
  const head = Buffer.alloc(2 + extended);
  head[1] = 128 | (extended === 2 ? 126 : 127);
  if (extended === 2) head.writeUInt16BE(length, 2);
  else head.writeBigUInt64BE(BigInt(length), 2);
  return head;
}
// A client frame: final, masked with a random key (RFC 6455).
function __wsFrame(opcode, payload) {
  const head = __wsLength(payload.length);
  head[0] = 128 | opcode;
  const mask = __crypto.randomBytes(4);
  const body = Buffer.allocUnsafe(payload.length);
  for (let index = 0; index < payload.length; index++) body[index] = payload[index] ^ mask[index & 3];
  return Buffer.concat([head, mask, body]);
}
// The header of the frame at the start of `bytes`, or null while it is incomplete.
function __wsHeader(bytes) {
  if (bytes.length < 2) return null;
  const short = bytes[1] & 127;
  const extended = short === 126 ? 2 : short === 127 ? 8 : 0;
  if (bytes.length < 2 + extended) return null;
  const length = extended === 0 ? short : extended === 2 ? bytes.readUInt16BE(2) : Number(bytes.readBigUInt64BE(2));
  return { fin: !!(bytes[0] & 128), reserved: !!(bytes[0] & 112), opcode: bytes[0] & 15, masked: !!(bytes[1] & 128), size: 2 + extended, length };
}
const __wsControl = (frame) => frame.opcode >= 8;
function __wsBadControl(frame) { return __wsControl(frame) && (!frame.fin || frame.length > 125); }
function __wsBadFrame(frame, fragmented) {
  if (frame.reserved || frame.masked || __wsBadControl(frame)) return true;
  if (__wsControl(frame)) return frame.opcode > 10;
  return fragmented ? frame.opcode !== 0 : frame.opcode !== 1 && frame.opcode !== 2;
}
function __wsText(bytes) { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
// The codes a peer may send (RFC 6455 and its registry).
const __wsSendable = (code) => (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1014) || (code >= 3000 && code <= 4999);
// The code and reason of a close frame; null when it is malformed.
function __wsCloseStatus(payload) {
  if (!payload.length) return { code: 1005, reason: '' };
  if (payload.length < 2 || !__wsSendable(payload.readUInt16BE(0))) return null;
  return { code: payload.readUInt16BE(0), reason: __wsText(payload.subarray(2)) };
}
// The bytes received and not yet read, joined only when a whole header or frame is asked for.
class __WsInput {
  chunks = []; length = 0;
  push(chunk) { this.chunks.push(chunk); this.length += chunk.length; }
  // the first `count` bytes, or all there are
  peek(count) {
    while (this.chunks.length > 1 && this.chunks[0].length < count) this.chunks.splice(0, 2, Buffer.concat([this.chunks[0], this.chunks[1]]));
    return this.chunks[0] ?? Buffer.alloc(0);
  }
  take(count) {
    if (this.chunks[0].length < count) this.chunks = [Buffer.concat(this.chunks)];
    const [first] = this.chunks;
    if (first.length === count) this.chunks.shift();
    else this.chunks[0] = first.subarray(count);
    this.length -= count;
    return first.subarray(0, count);
  }
}
function __wsCloseCode(code) {
  if (code === undefined || code === 1000 || (code >= 3000 && code <= 4999)) return code;
  throw new DOMException('Invalid close code ' + code, 'InvalidAccessError');
}
function __wsClosePayload(code, reason) {
  const text = Buffer.from(String(reason ?? ''));
  if (text.length > 123) throw __wsSyntax('Close reason is longer than 123 bytes');
  if (code === undefined && !text.length) return Buffer.alloc(0);
  const head = Buffer.alloc(2);
  head.writeUInt16BE(code ?? 1000);
  return Buffer.concat([head, text]);
}
function __wsBytes(data) {
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) return Buffer.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return null;
}
// What send(data) puts on the wire; a Blob is read only once the frame is due.
function __wsPayload(data) {
  if (data instanceof Blob) return { opcode: 2, size: data.size, payload: () => data.arrayBuffer() };
  const binary = __wsBytes(data);
  const bytes = binary ?? Buffer.from(String(data));
  return { opcode: binary ? 2 : 1, size: bytes.length, payload: () => bytes };
}
function __wsRefused(response, key, protocols) {
  const accept = __crypto.createHash('sha1').update(key + __wsGuid).digest('base64');
  if (String(response.headers.upgrade).toLowerCase() !== 'websocket') return 'Server did not set Upgrade header';
  if (response.headers['sec-websocket-accept'] !== accept) return 'Incorrect hash received in Sec-WebSocket-Accept header';
  const protocol = response.headers['sec-websocket-protocol'];
  if (protocol !== undefined && !protocols.includes(protocol)) return 'Protocol was not set in the opening handshake';
  return null;
}
function __wsError(message, error = new TypeError(message)) {
  return Object.assign(new __WsEvent('error'), { message, error });
}
class __WebSocket extends __WsTarget {
  #url; #state = 0; #protocol = ''; #binaryType = 'blob'; #buffered = 0; #queue = Promise.resolve();
  #request = null; #socket = null; #input = new __WsInput(); #fragments = []; #opcode = 0; #status = null;
  #handlers = {};
  constructor(input, init) {
    super();
    const url = __wsUrl(input);
    const options = __wsOptions(init);
    const protocols = __wsProtocols(options.protocols);
    this.#url = url.href;
    __httpLater(() => this.#connect(url, protocols, options.headers));
  }
  get url() { return this.#url; }
  get readyState() { return this.#state; }
  get protocol() { return this.#protocol; }
  get extensions() { return ''; }
  get bufferedAmount() { return this.#buffered; }
  get binaryType() { return this.#binaryType; }
  set binaryType(type) { if (type === 'blob' || type === 'arraybuffer') this.#binaryType = type; }
  get onopen() { return this.#handlers.open?.value ?? null; }
  set onopen(value) { this.#handle('open', value); }
  get onmessage() { return this.#handlers.message?.value ?? null; }
  set onmessage(value) { this.#handle('message', value); }
  get onerror() { return this.#handlers.error?.value ?? null; }
  set onerror(value) { this.#handle('error', value); }
  get onclose() { return this.#handlers.close?.value ?? null; }
  set onclose(value) { this.#handle('close', value); }
  // an on* attribute keeps its place among the listeners, as the IDL event handlers do
  #handle(type, value) {
    let handler = this.#handlers[type];
    if (!handler) {
      handler = this.#handlers[type] = { value: null };
      this.addEventListener(type, (event) => handler.value?.call(this, event));
    }
    handler.value = typeof value === 'function' ? value : null;
  }
  #connect(url, protocols, headers) {
    if (this.#state !== 0) return;
    const key = __crypto.randomBytes(16).toString('base64');
    const offered = protocols.length ? { 'Sec-WebSocket-Protocol': protocols.join(', ') } : {};
    const transport = url.protocol === 'wss:' ? __https : __http;
    try {
      this.#request = transport.request(url.href.replace(/^ws/, 'http'), { headers: { ...headers, ...offered, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' } });
    } catch (error) { this.#fail(error.message, error); return; }
    this.#request.on('error', (error) => this.#fail(error.message, error));
    this.#request.on('response', (response) => { this.#request.destroy(); this.#fail('Received network error or non-101 status code.'); });
    this.#request.on('upgrade', (response, socket, head) => {
      // what the server sent right behind its answer
      if (head.length) socket.unshift(head);
      this.#open(response, socket, key, protocols);
    });
    this.#request.end();
  }
  #open(response, socket, key, protocols) {
    const refused = __wsRefused(response, key, protocols);
    this.#socket = socket;
    socket.on('error', () => {});
    socket.on('close', () => this.#closed());
    if (refused) { this.#fail(refused); return; }
    this.#protocol = response.headers['sec-websocket-protocol'] ?? '';
    this.#state = 1;
    socket.on('data', (bytes) => this.#receive(bytes));
    socket.on('end', () => socket.end());
    this.dispatchEvent(new __WsEvent('open'));
  }
  // the connection failed: an error event, then close 1006
  #fail(message, error) {
    if (this.#state === 3) return;
    this.#status = null;
    this.#socket?.destroy();
    this.#finish(__wsError(message, error));
  }
  #closed() {
    if (this.#state === 3) return;
    this.#finish(!this.#status && __wsNewer() ? __wsError('Connection closed abnormally') : null);
  }
  #finish(failure) {
    const status = this.#status ?? { code: 1006, reason: '' };
    this.#state = 3;
    if (failure) this.dispatchEvent(failure);
    this.dispatchEvent(new __WsCloseEvent('close', { ...status, wasClean: this.#status !== null }));
  }
  #receive(bytes) {
    this.#input.push(bytes);
    try {
      // nothing after the peer's close frame counts
      while (this.#state !== 3 && !this.#status && this.#next()) { /* one frame */ }
    } catch { this.#abort(1007, 'Invalid UTF-8'); }
  }
  #next() {
    const frame = __wsHeader(this.#input.peek(10));
    if (!frame) return false;
    if (__wsBadFrame(frame, this.#opcode !== 0)) { this.#abort(1002, 'Protocol error'); return false; }
    const end = frame.size + frame.length;
    if (this.#input.length < end) return false;
    const payload = Buffer.from(this.#input.take(end).subarray(frame.size));
    if (__wsControl(frame)) this.#control(frame.opcode, payload);
    else this.#message(frame, payload);
    return true;
  }
  // tell the peer why, and let the frame leave before the socket goes
  #abort(code, message) {
    this.#write(8, __wsClosePayload(code));
    const socket = this.#socket;
    socket.end(() => socket.destroy());
    this.#status = null;
    this.#finish(__wsError(message));
  }
  #control(opcode, payload) {
    if (opcode === 9) this.#write(10, payload);
    if (opcode !== 8) return;
    const status = __wsCloseStatus(payload);
    if (!status) { this.#abort(1002, 'Invalid close frame'); return; }
    this.#status = status;
    if (this.#state === 1) this.#write(8, payload.subarray(0, 2));
    this.#state = 2;
    this.#socket.end();
  }
  #message(frame, payload) {
    this.#opcode ||= frame.opcode;
    this.#fragments.push(payload);
    if (!frame.fin) return;
    const bytes = Buffer.concat(this.#fragments);
    const text = this.#opcode === 1;
    this.#opcode = 0; this.#fragments = [];
    if (this.#state !== 1) return;
    const data = text ? __wsText(bytes) : this.#binary(bytes);
    this.dispatchEvent(new __WsMessageEvent('message', { data, origin: new URL(this.#url).origin }));
  }
  #binary(bytes) {
    const copy = new Uint8Array(bytes).buffer;
    return this.#binaryType === 'arraybuffer' ? copy : new Blob([copy]);
  }
  #write(opcode, payload, done) {
    if (this.#socket && !this.#socket.destroyed && !this.#socket.writableEnded) this.#socket.write(__wsFrame(opcode, payload), done);
  }
  send(data) {
    if (this.#state === 0) throw new DOMException('Sent before the connection is established', 'InvalidStateError');
    const { opcode, size, payload } = __wsPayload(data);
    this.#buffered += size;
    if (this.#state === 1) this.#enqueue(opcode, payload(), size);
  }
  // frames leave in send() order, also behind a Blob that is still being read
  #enqueue(opcode, payload, size) {
    this.#queue = this.#queue.then(async () => {
      const bytes = Buffer.from(await payload);
      this.#write(opcode, bytes, () => { this.#buffered -= size; });
    });
  }
  close(code, reason) {
    const payload = __wsClosePayload(__wsCloseCode(code), reason);
    if (this.#state > 1) return;
    const connecting = this.#state === 0;
    this.#state = 2;
    if (connecting) {
      __httpLater(() => { this.#request?.destroy(); this.#fail('WebSocket was closed before the connection was established'); });
    } else this.#queue = this.#queue.then(() => this.#write(8, payload));
  }
}
for (const [value, name] of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].entries()) {
  for (const target of [__WebSocket, __WebSocket.prototype]) Object.defineProperty(target, name, { value, enumerable: true });
}
Object.defineProperty(__WebSocket, 'name', { value: 'WebSocket' });
Object.defineProperty(__WebSocket.prototype, Symbol.toStringTag, { value: 'WebSocket', configurable: true });
if (typeof globalThis.WebSocket === 'undefined') globalThis.WebSocket = __WebSocket;
