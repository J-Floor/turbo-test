// ---- node:dgram: UDP sockets ----
// A bound socket is a handle in node_tcp.js's table (native side: src/udp_compat.rs), so the TCP
// event loop polls it, wakes for it and keeps awaits alive while it is referenced, on real time.
const __udpState = Symbol('dgram state');
const __udpFail = (Type, code, message) => Object.assign(new Type(message), { code });
const __udpErrors = {
  ERR_SOCKET_ALREADY_BOUND: [Error, 'Socket is already bound'],
  ERR_SOCKET_BAD_BUFFER_SIZE: [TypeError, 'Buffer size must be a positive integer'],
  ERR_SOCKET_BAD_TYPE: [TypeError, 'Bad socket type specified. Valid types are: udp4, udp6'],
  ERR_SOCKET_DGRAM_IS_CONNECTED: [Error, 'Already connected'],
  ERR_SOCKET_DGRAM_NOT_CONNECTED: [Error, 'Not connected'],
  ERR_SOCKET_DGRAM_NOT_RUNNING: [Error, 'Not running'],
};
const __udpError = (code) => __udpFail(__udpErrors[code][0], code, __udpErrors[code][1]);
// Node's ErrnoException and ExceptionWithHostPort
function __udpWhere(address, port) {
  if (port > 0) return ` ${address}:${port}`;
  return address ? ` ${address}` : '';
}
function __udpSystemError({ errno, code }, syscall, address, port) {
  const error = Object.assign(new Error(`${syscall} ${code}${__udpWhere(address, port)}`), { errno, code, syscall });
  if (address !== undefined || port) error.address = address;
  if (port) error.port = port;
  return error;
}
const __udpBlocked = (ip) => __udpFail(Error, 'ERR_IP_BLOCKED', `IP(${ip}) is blocked by net.BlockList`);
const __udpBlocks = (list, ip) => Boolean(list) && list.check(ip, 'ipv' + globalThis.__ttIsIP(ip));

function __udpNumber(value, name) {
  if (typeof value !== 'number') throw __argTypeError(name, 'of type number', value);
}
function __udpString(value, name) {
  if (typeof value !== 'string') throw __argTypeError(name, 'of type string', value);
}
const __udpPortText = (port) => typeof port === 'number' || (typeof port === 'string' && port.trim() !== '');
function __udpPort(port) {
  const value = __udpPortText(port) ? Number(port) : 0;
  if (Number.isInteger(value) && value > 0 && value < 65536) return value;
  throw __udpFail(RangeError, 'ERR_SOCKET_BAD_PORT', `Port should be > 0 and < 65536. Received ${__bufferReceived(port)}.`);
}
function __udpBufferOption(options, key) {
  const value = options[key];
  if (!value) return undefined;
  if (typeof value !== 'number') throw __usageTypeError('options.' + key, 'property', 'number', value);
  if (value >>> 0 === value) return value;
  const range = Number.isInteger(value) ? '>= 0 && <= 4294967295' : 'an integer';
  throw __udpFail(RangeError, 'ERR_OUT_OF_RANGE', `The value of "options.${key}" is out of range. It must be ${range}. Received ${value}`);
}
function __udpBlockListOption(options, key) {
  const value = options[key];
  if (!value) return undefined;
  if (__NodeBlockList.isBlockList(value)) return value;
  throw __udpFail(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.${key}" property must be an net.BlockList.${__usageReceived(value)}`);
}
const __udpFamilies = { udp4: 4, udp6: 6 };
function __udpFamily(type) {
  if (Object.hasOwn(__udpFamilies, type)) return __udpFamilies[type];
  throw __udpError('ERR_SOCKET_BAD_TYPE');
}

function __udpNative(args, bytes) {
  __tcpUsed = true;
  return JSON.parse(globalThis.__ttDatagram(JSON.stringify(args), bytes)) ?? {};
}

// -- names: dns.lookup, as in Node, so that a test's own function there is used. The lookup of the
// module itself knows one address only; when it is asked from here, also through a spy, the
// system's resolver answers. --
const __udpDnsLookup = __dns.lookup;
let __udpAsking = false;
__dns.lookup = function lookup(host, options, callback) {
  if (typeof options === 'function') { callback = options; options = undefined; }
  if (typeof callback !== 'function') throw __argTypeError('callback', 'of type function', callback);
  const { family, all } = __udpLookupOptions(options);
  const answer = (error, found) => (error ? callback(error) : __udpAnswer(found, all, callback));
  if (__udpAsking) __udpFind(host, family, answer);
  else __udpDnsLookup(host, options, (error, address, kind) => answer(error, [{ address, family: kind }]));
};
const __udpFamilyNames = { 4: 4, IPv4: 4, 6: 6, IPv6: 6 };
function __udpLookupOptions(options) {
  const { family, all } = options !== null && typeof options === 'object' ? options : { family: options };
  return { family: __udpFamilyNames[family] ?? 0, all: Boolean(all) };
}
function __udpAnswer(found, all, callback) {
  if (all) callback(null, found);
  else callback(null, found[0].address, found[0].family);
}
function __udpFind(host, family, answer) {
  const kind = globalThis.__ttIsIP(host);
  if (kind) __streamTick(() => answer(null, [{ address: host, family: kind }]));
  else __udpAsk(host, family, answer);
}
function __udpResolve(host, family, callback) {
  const kind = globalThis.__ttIsIP(host);
  if (kind) { __streamTick(() => callback(null, host, kind)); return; }
  const before = __udpAsking;
  __udpAsking = true;
  try { __dns.lookup(host, family, callback); } finally { __udpAsking = before; }
}
const __udpLookupError = (host, { errno, code }) => Object.assign(__dnsError(code, 'getaddrinfo', host), { errno });
// A lookup is an entry of node_tcp.js's table until the poll brings its answer. All who ask for a
// name in the meantime wait for that answer, and get it in the order in which they asked: datagrams
// to one name leave in the order of their send().
class __UdpLookup {
  constructor(id, host, family) {
    Object.assign(this, { _tcpRef: true, _id: id, _host: host, _family: family, _waiting: [] });
    const { failed } = __udpNative({ op: 'lookup', id, host, family });
    if (failed) { __streamTick(() => this._settle(__udpLookupError(host, failed))); return; }
    __tcpSockets.set(id, this);
    __tcpPreparePoll();
  }
  _tcpLate() { return false; }
  _tcpDispatch({ addresses }) {
    __tcpSockets.delete(this._id);
    const error = addresses.length ? null : __udpLookupError(this._host, { errno: -3008, code: 'ENOTFOUND' });
    this._settle(error, addresses);
  }
  _settle(error, addresses) {
    for (const answer of this._waiting) {
      __deliverHostEvent(answer, error, addresses?.map((address) => ({ address, family: globalThis.__ttIsIP(address) })));
    }
  }
}
function __udpAsk(host, family, callback) {
  const id = family + ' ' + host;
  const lookup = __tcpSockets.get(id) ?? new __UdpLookup(id, host, family);
  const resource = new __AsyncResource('GETADDRINFOREQWRAP');
  lookup._waiting.push((...answer) => {
    try { resource.runInAsyncScope(callback, undefined, ...answer); } finally { resource.emitDestroy(); }
  });
}
function __udpLookupOption(lookup) {
  if (lookup === undefined) return __udpResolve;
  if (typeof lookup !== 'function') throw __argTypeError('lookup', 'of type function', lookup);
  return lookup;
}

// The entry of node_tcp.js's table: the same fields as a TCP socket, for a socket without a
// connection, a timeout or an end.
class __UdpHandle {
  constructor(socket) {
    this._tcpId = null; this._tcpRef = true; this._tcpNativeClosed = false; this._socket = socket;
    __tcpResource(this, 'UDPWRAP');
  }
  _tcpLate() { return false; }
  _tcpClearTimeout() {}
  _tcpEvent(event) { __udpEvents[event.kind](this._socket, event); }
  // the value, or { failed } with the system's error
  call(op, args, bytes) { return __udpNative({ op, id: this._tcpId ?? 0, ...args }, bytes); }
  // a datagram is with the system once send() has run
  getSendQueueSize() { return 0; }
  getSendQueueCount() { return 0; }
  bind(args) {
    // The descriptor is made here, as in libuv: a handle binds once.
    if (this._tcpId !== null) return { failed: __udpInvalid() };
    const result = this.call('bind', args);
    if (!result.failed) this._attach(result.id);
    return result;
  }
  _attach(id) {
    this._tcpId = id; __tcpSockets.set(id, this); __tcpOwnedSockets.add(this);
    __tcpReference(this, this._tcpRef);
  }
  close() {
    if (this._tcpId !== null) { __tcpNative('close', { id: this._tcpId }); __tcpSockets.delete(this._tcpId); }
    __tcpOwnedSockets.delete(this);
    this._tcpId = null; this._tcpNativeClosed = true; __tcpPreparePoll();
  }
}
const __udpInvalid = () => ({ errno: process.platform === 'win32' ? -4071 : -22, code: 'EINVAL' });
const __udpEvents = {
  message(socket, { data, from }) {
    if (__udpBlocks(socket[__udpState].receiveBlockList, from.address.split('%')[0])) return;
    const { buffer, byteLength } = globalThis.__ttDatagramPayload(data);
    const bytes = Buffer.from(buffer, 0, byteLength);
    socket.emit('message', bytes, { ...from, size: bytes.length });
  },
  failed(socket, { failed }) { socket.emit('error', __udpSystemError(failed, 'recvmsg')); },
};

// -- the state of a socket --
function __udpHandle(socket) {
  const { handle } = socket[__udpState];
  if (!handle) throw __udpError('ERR_SOCKET_DGRAM_NOT_RUNNING');
  return handle;
}
function __udpCall(socket, syscall, op, args) {
  const result = socket[__udpState].handle.call(op, args);
  if (result.failed) throw __udpSystemError(result.failed, syscall);
  return result;
}
const __udpReasons = { EBADF: 'bad file descriptor', EINVAL: 'invalid argument', ENOBUFS: 'no buffer space available', ENOTSUP: 'operation not supported on socket' };
function __udpBufferSize(socket, size, receive) {
  if (size >>> 0 !== size) throw __udpError('ERR_SOCKET_BAD_BUFFER_SIZE');
  const { failed, size: result } = socket[__udpState].handle.call('bufferSize', { size, receive });
  if (!failed) return result;
  const syscall = receive ? 'uv_recv_buffer_size' : 'uv_send_buffer_size';
  const message = __udpReasons[failed.code] ?? failed.code;
  const error = __udpFail(Error, 'ERR_SOCKET_BUFFER_SIZE', `Could not get or set buffer size: ${syscall} returned ${failed.code} (${message})`);
  throw Object.assign(error, { name: 'SystemError', info: { errno: failed.errno, code: failed.code, message, syscall }, errno: failed.errno, syscall });
}
function __udpSetBufferSizes(socket) {
  const { recvBufferSize, sendBufferSize } = socket[__udpState];
  if (recvBufferSize) __udpBufferSize(socket, recvBufferSize, true);
  if (sendBufferSize) __udpBufferSize(socket, sendBufferSize, false);
}
// A datagram or connect that needs the bound socket waits for 'listening'; a failed bind drops it.
function __udpQueue(socket, job) {
  const state = socket[__udpState];
  if (!state.queue) {
    state.queue = [];
    state.flush = () => { const { queue } = state; state.queue = null; for (const queued of queue) queued(); };
    socket.once('listening', state.flush);
  }
  state.queue.push(job);
}
function __udpBindFailed(socket, error) {
  const state = socket[__udpState];
  state.bind = 'unbound';
  if (state.onListening) socket.removeListener('listening', state.onListening);
  if (state.queue) socket.removeListener('listening', state.flush);
  state.queue = null; state.onListening = null;
  socket.emit('error', error);
}
function __udpBindTo(socket, port, error, ip) {
  const state = socket[__udpState];
  if (!state.handle) return;
  if (error) { __udpBindFailed(socket, error); return; }
  const { family, reuseAddr, reusePort, ipv6Only } = state;
  const { failed } = state.handle.bind({ family, address: ip, port: (Number(port) || 0) & 65535, reuseAddr, reusePort, ipv6Only });
  if (failed) { __udpBindFailed(socket, __udpSystemError(failed, 'bind', ip, port)); return; }
  state.bind = 'bound';
  __udpSetBufferSizes(socket);
  socket.emit('listening');
}
function __udpBindTarget(port, address) {
  if (port === null || typeof port !== 'object') return { port, address: typeof address === 'function' ? '' : address };
  if (Number.isInteger(port.fd) && port.fd > 0) throw __udpFail(Error, 'ERR_DGRAM_UNSUPPORTED_OPTION', 'turbo-test: dgram bind to a file descriptor is unsupported');
  return port;
}
function __udpEnsureBound(socket) {
  if (socket[__udpState].bind === 'unbound') socket.bind({ port: 0, exclusive: true }, null);
}

// -- send's overloads --
const __udpBytes = (view) => Buffer.from(view.buffer, view.byteOffset, view.byteLength);
function __udpBuffer(value, name = 'buffer', shown = value) {
  if (typeof value === 'string') return Buffer.from(value);
  if (ArrayBuffer.isView(value)) return __udpBytes(value);
  throw __argTypeError(name, 'of type string or an instance of Buffer, TypedArray, or DataView', shown);
}
function __udpSlice(value, offset, length) {
  const bytes = __udpBuffer(value);
  offset >>>= 0; length >>>= 0;
  for (const [name, end] of [['offset', offset], ['length', offset + length]]) {
    if (end > bytes.length) throw __udpFail(RangeError, 'ERR_BUFFER_OUT_OF_BOUNDS', `"${name}" is outside of buffer bounds`);
  }
  return bytes.subarray(offset, offset + length);
}
function __udpMessage(value) {
  if (!Array.isArray(value)) return __udpBuffer(value);
  return Buffer.concat(value.map((part) => __udpBuffer(part, 'buffer list arguments', value)));
}
// send(message, [offset, length,] port[, address][, callback])
function __udpAddressed([message, offset, length, port, address, callback]) {
  if (address || (port && typeof port !== 'function')) return { message: __udpSlice(message, offset, length), port, address, callback };
  return { message, port: offset, address: length, callback: port };
}
// send(message[, offset, length][, callback])
function __udpConnected([message, offset, length, port, address, callback]) {
  let request = { message, callback: offset };
  if (typeof length === 'number') {
    request = { message: __udpSlice(message, offset, length), callback };
    if (typeof port === 'function') { request.callback = port; port = null; }
  }
  if (port || address) throw __udpError('ERR_SOCKET_DGRAM_IS_CONNECTED');
  return request;
}
function __udpRequest(args, connected) {
  const request = connected ? __udpConnected(args) : __udpAddressed(args);
  request.message = __udpMessage(request.message);
  if (!connected) request.port = __udpPort(request.port);
  if (typeof request.address === 'function') { request.callback = request.address; request.address = undefined; }
  else if (request.address != null) __udpString(request.address, 'address');
  if (typeof request.callback !== 'function') request.callback = undefined;
  return request;
}
function __udpDeliver(socket, request) {
  const { handle, connect, family } = socket[__udpState];
  if (connect === 'connected') { __udpTransmit(socket, request, null); return; }
  const { lookup } = socket[__udpState];
  if (handle) lookup(request.address || __udpLoopback[family], family, (error, ip) => __udpTransmit(socket, request, error, ip));
}
const __udpLoopback = { 4: '127.0.0.1', 6: '::1' };
// A name that does not resolve is an 'error' without a callback; a datagram that the system
// refuses is told to the callback only.
function __udpTransmit(socket, request, error, ip) {
  const { handle, family, sendBlockList } = socket[__udpState];
  const { callback, address, port } = request;
  if (error) { __streamTick(() => (callback ? callback(error) : socket.emit('error', error))); return; }
  if (!handle) return;
  const outcome = ip && __udpBlocks(sendBlockList, ip)
    ? { error: __udpBlocked(ip) }
    : handle.call('send', { address: ip, port, family }, request.message);
  if (outcome.failed) outcome.error = __udpSystemError(outcome.failed, 'send', address, port);
  if (callback) __streamTick(() => (outcome.error ? callback(outcome.error) : callback(null, outcome.sent)));
}

function __udpConnectTo(socket, port, address, callback) {
  const { lookup, family } = socket[__udpState];
  if (callback) socket.once('connect', callback);
  lookup(address || __udpLoopback[family], family, (error, ip) => __udpConnectResolved(socket, { port, address, callback, ip }, error));
}
function __udpConnectError(state, { port, address, ip }) {
  if (__udpBlocks(state.sendBlockList, ip)) return __udpBlocked(ip);
  const { failed } = state.handle.call('connect', { address: ip, port, family: state.family });
  return failed ? __udpSystemError(failed, 'connect', address, port) : null;
}
function __udpConnectResolved(socket, target, lookupError) {
  const state = socket[__udpState];
  if (!state.handle) return;
  const error = lookupError || __udpConnectError(state, target);
  state.connect = error ? 'disconnected' : 'connected';
  __streamTick(() => {
    if (!error) { socket.emit('connect'); return; }
    if (!target.callback) { socket.emit('error', error); return; }
    socket.removeListener('connect', target.callback);
    target.callback(error);
  });
}

function __udpAbortable(socket, signal) {
  if (signal === undefined) return;
  __validateAbortSignal(signal, 'options.signal');
  const abort = () => { if (socket[__udpState].handle) socket.close(); };
  if (signal.aborted) { abort(); return; }
  const listening = __addAbortListener(signal, abort);
  socket.once('close', () => listening[Symbol.dispose]());
}
function __udpMembership(socket, syscall, join, group, address) {
  const handle = __udpHandle(socket);
  if (!group) throw __udpFail(TypeError, 'ERR_MISSING_ARGS', 'The "multicastAddress" argument must be specified');
  __udpJoin(socket, handle, syscall, { join, group: String(group), interface: address === undefined ? undefined : String(address) });
}
function __udpSourceMembership(socket, syscall, join, source, group, address) {
  const handle = __udpHandle(socket);
  __udpString(source, 'sourceAddress');
  __udpString(group, 'groupAddress');
  __udpJoin(socket, handle, syscall, { join, source, group, interface: address });
}
// libuv binds an unbound socket to any port before it joins a group
function __udpJoin(socket, handle, syscall, args) {
  const { family } = socket[__udpState];
  if (handle._tcpId === null) handle.bind({ family, address: family === 4 ? '0.0.0.0' : '::', port: 0, reuseAddr: true });
  __udpCall(socket, syscall, 'membership', args);
}

const __UdpSocket = class Socket extends __EventEmitter {
  constructor(type, listener) {
    super();
    const options = type !== null && typeof type === 'object' ? type : { type };
    const { reuseAddr, reusePort, ipv6Only } = options;
    const sizes = { recvBufferSize: __udpBufferOption(options, 'recvBufferSize'), sendBufferSize: __udpBufferOption(options, 'sendBufferSize') };
    const lists = { receiveBlockList: __udpBlockListOption(options, 'receiveBlockList'), sendBlockList: __udpBlockListOption(options, 'sendBlockList') };
    const lookup = __udpLookupOption(options.lookup);
    const family = __udpFamily(options.type);
    this.type = options.type;
    if (typeof listener === 'function') this.on('message', listener);
    this[__udpState] = {
      ...sizes, ...lists, lookup, family, reuseAddr: Boolean(reuseAddr), reusePort: Boolean(reusePort), ipv6Only: Boolean(ipv6Only),
      handle: new __UdpHandle(this), bind: 'unbound', connect: 'disconnected', queue: null, onListening: null,
    };
    __udpAbortable(this, options.signal);
  }
  bind(...args) {
    __udpHandle(this);
    const state = this[__udpState];
    if (state.bind !== 'unbound') throw __udpError('ERR_SOCKET_ALREADY_BOUND');
    const target = __udpBindTarget(args[0], args[1]);
    state.bind = 'binding';
    const callback = args[args.length - 1];
    if (typeof callback === 'function') {
      state.onListening = () => callback.call(this);
      this.once('listening', state.onListening);
    }
    const address = target.address || (state.family === 4 ? '0.0.0.0' : '::');
    state.lookup(address, state.family, (error, ip) => __udpBindTo(this, target.port, error, ip));
    return this;
  }
  connect(port, address = '', callback) {
    port = __udpPort(port);
    if (typeof address === 'function') { callback = address; address = ''; }
    __udpString(address, 'address');
    const state = this[__udpState];
    if (state.connect !== 'disconnected') throw __udpError('ERR_SOCKET_DGRAM_IS_CONNECTED');
    __udpHandle(this);
    state.connect = 'connecting';
    __udpEnsureBound(this);
    const go = () => __udpConnectTo(this, port, address, callback);
    if (state.bind === 'bound') go();
    else __udpQueue(this, go);
  }
  disconnect() {
    const state = this[__udpState];
    if (state.connect !== 'connected') throw __udpError('ERR_SOCKET_DGRAM_NOT_CONNECTED');
    __udpCall(this, 'connect', 'disconnect');
    state.connect = 'disconnected';
  }
  send(...args) {
    const state = this[__udpState];
    const request = __udpRequest(args, state.connect === 'connected');
    __udpHandle(this);
    __udpEnsureBound(this);
    if (state.bind === 'bound') __udpDeliver(this, request);
    else __udpQueue(this, () => __udpDeliver(this, request));
  }
  sendto(buffer, offset, length, port, address, callback) {
    for (const [value, name] of [[offset, 'offset'], [length, 'length'], [port, 'port']]) __udpNumber(value, name);
    __udpString(address, 'address');
    this.send(buffer, offset, length, port, address, callback);
  }
  close(callback) {
    const state = this[__udpState];
    if (typeof callback === 'function') this.on('close', callback);
    if (state.queue) { state.queue.push(() => this.close()); return this; }
    const handle = __udpHandle(this);
    const resource = handle._tcpResource;
    handle.close();
    state.handle = null;
    __streamTick(() => { __tcpDestroyResource(handle, resource); this.emit('close'); });
    return this;
  }
  async [Symbol.asyncDispose]() {
    if (this[__udpState].handle) await new Promise((resolve) => this.close(resolve));
  }
  address() { __udpHandle(this); return __udpCall(this, 'getsockname', 'name'); }
  remoteAddress() {
    __udpHandle(this);
    if (this[__udpState].connect !== 'connected') throw __udpError('ERR_SOCKET_DGRAM_NOT_CONNECTED');
    return __udpCall(this, 'getpeername', 'peer');
  }
  setBroadcast(enabled) { __udpCall(this, 'setBroadcast', 'option', { name: 'setBroadcast', value: Number(Boolean(enabled)) }); }
  setTTL(ttl) { __udpNumber(ttl, 'ttl'); __udpCall(this, 'setTTL', 'option', { name: 'setTTL', value: ttl | 0 }); return ttl; }
  setMulticastTTL(ttl) { __udpNumber(ttl, 'ttl'); __udpCall(this, 'setMulticastTTL', 'option', { name: 'setMulticastTTL', value: ttl | 0 }); return ttl; }
  setMulticastLoopback(enabled) {
    __udpCall(this, 'setMulticastLoopback', 'option', { name: 'setMulticastLoopback', value: Number(Boolean(enabled)) });
    return enabled;
  }
  setMulticastInterface(address) {
    __udpHandle(this);
    __udpString(address, 'interfaceAddress');
    __udpCall(this, 'setMulticastInterface', 'multicastInterface', { interface: address });
  }
  addMembership(group, address) { __udpMembership(this, 'addMembership', true, group, address); }
  dropMembership(group, address) { __udpMembership(this, 'dropMembership', false, group, address); }
  addSourceSpecificMembership(source, group, address) { __udpSourceMembership(this, 'addSourceSpecificMembership', true, source, group, address); }
  dropSourceSpecificMembership(source, group, address) { __udpSourceMembership(this, 'dropSourceSpecificMembership', false, source, group, address); }
  setRecvBufferSize(size) { __udpBufferSize(this, size, true); }
  setSendBufferSize(size) { __udpBufferSize(this, size, false); }
  getRecvBufferSize() { return __udpBufferSize(this, 0, true); }
  getSendBufferSize() { return __udpBufferSize(this, 0, false); }
  getSendQueueSize() { return this[__udpState].handle.getSendQueueSize(); }
  getSendQueueCount() { return this[__udpState].handle.getSendQueueCount(); }
  ref() { const { handle } = this[__udpState]; if (handle) __tcpReference(handle, true); return this; }
  unref() { const { handle } = this[__udpState]; if (handle) __tcpReference(handle, false); return this; }
};
const __dgram = { createSocket: (type, listener) => new __UdpSocket(type, listener), Socket: __UdpSocket };
__dgram.default = __dgram;
