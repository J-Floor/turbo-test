// Raw loopback TCP owns native handles independently of the HTTP framing transport.
const __tcpSockets = new Map();
const __tcpServers = new Map();
const __tcpOwnedSockets = new Set();
let __tcpPollTimer = null;
let __tcpUsed = false;
let __tcpTerminalBatch = new Set();
function __tcpFailure({ message, code, errno }) { return Object.assign(new Error(message), { code }, errno && { errno }); }
// The system's errors as Node words them; the ones a socket reports also name the call.
const __tcpReasons = { EADDRINUSE: 'address already in use', EACCES: 'permission denied', EADDRNOTAVAIL: 'address not available', EINVAL: 'invalid argument' };
const __tcpPlace = ({ path, host, port }) => path ?? (port ? `${host}:${port}` : host);
function __tcpSystemError(error, syscall, { path, host, port }, reason) {
  if (!error.errno) return error;
  const { code, errno } = error, place = __tcpPlace({ path, host, port });
  return Object.assign(new Error(`${syscall} ${code}${reason ? `: ${reason}` : ''} ${place}`), { code, errno, syscall, address: path ?? host }, path === undefined && port && { port });
}
function __tcpListenError(error, options) {
  // as libuv, a socket file in a folder that is not there is a matter of access
  if (options.path !== undefined && error.code === 'ENOENT') Object.assign(error, { code: 'EACCES', errno: -13 });
  const failure = __tcpSystemError(error, 'listen', options, __tcpReasons[error.code] ?? 'unknown error');
  return options.path === undefined ? failure : Object.assign(failure, { port: -1 });
}
function __tcpNative(operation, args = {}, bytes) {
  __tcpUsed = true;
  const result = JSON.parse(globalThis.__ttTcp(operation, JSON.stringify(args), bytes));
  if (result.error) throw __tcpFailure(result.error);
  return result.value;
}
// As in Node after what promises already have to do, not in the middle of it.
const __tcpLater = (fn) => __realJobs.nextTick(fn);
function __tcpOtherWork() {
  if (__loop.nextTicks.length || __fsWatchers.size) return true;
  if (__loop.internal.some(timer => timer.gen === __loop.gen)) return true;
  return __loop.macro.some(timer => timer.gen === __loop.gen && timer.id !== __tcpPollTimer);
}
function __tcpReferenced() {
  for (const socket of __tcpSockets.values()) if (socket._tcpRef) return true;
  for (const server of __tcpServers.values()) if (server._tcpRef) return true;
  return false;
}
function __tcpStopPoll() {
  if (__tcpPollTimer !== null) __realTimers.clearTimeout(__tcpPollTimer);
  __tcpPollTimer = null;
}
function __tcpPreparePoll() {
  if (!__tcpSockets.size && !__tcpServers.size) { __tcpStopPoll(); return false; }
  if (!__tcpReferenced() && !__tcpOtherWork()) { __tcpStopPoll(); return false; }
  if (__tcpPollTimer === null) __tcpPollTimer = __realTimers.setTimeout(__tcpPoll, 1);
  return true;
}
globalThis.__ttTcpPreparePoll = __tcpPreparePoll;
__loop.pollers.push(() => __tcpPollTimer);
// Readiness is a poll phase, so recursively queued immediates cannot starve socket events.
globalThis.__ttTcpPump = () => { __tcpStopPoll(); return __tcpPoll(); };
function __tcpPoll() {
  __tcpPollTimer = null;
  let progressed = __tcpRound();
  for (const socket of __tcpSockets.values()) {
    if (!socket._tcpLate()) continue;
    progressed = true;
    __deliverHostEvent(() => socket._tcpCheckTimeout());
  }
  for (const server of __tcpServers.values()) if (server._tcpTick) __deliverHostEvent(() => server._tcpTick());
  __tcpPreparePoll();
  return progressed;
}
// One step gives the events of one connection; what its listeners do comes before the next.
function __tcpRound() {
  let progressed = false, step = __tcpNative('poll');
  for (;;) {
    progressed ||= step.events.length > 0;
    __tcpDeliver(step.events);
    if (!step.more) return progressed;
    step = __tcpNative('poll', { next: true });
  }
}
function __tcpDeliver(events) {
  const previous = __tcpTerminalBatch;
  __tcpTerminalBatch = __tcpTerminalIds(events);
  const outer = __tcpBatch;
  __tcpBatch = events;
  try { for (let event = events.shift(); event; event = events.shift()) __deliverHostEvent(__tcpEvent, event); }
  finally { __tcpTerminalBatch = previous; __tcpBatch = outer; }
}
// What has been read of a connection and not been told yet, for the one that takes it over.
let __tcpBatch = [];
function __tcpTakeData(id) {
  const isIts = (event) => event.id === id && event.kind === 'data';
  const data = __tcpBatch.filter(isIts).map((event) => Buffer.from(event.data, 'base64'));
  __tcpBatch.splice(0, Infinity, ...__tcpBatch.filter((event) => !isIts(event)));
  return data;
}
function __tcpTerminalIds(events) {
  const retired = new Set();
  for (const event of events) if (event.kind === 'closed' || event.kind === 'error') retired.add(event.id);
  // Rust releases terminal handles before returning their ordered final event batch.
  for (const id of retired) {
    const socket = __tcpSockets.get(id);
    if (socket) socket._tcpNativeClosed = true;
  }
  return retired;
}
function __tcpReference(handle, enabled) {
  handle._tcpRef = enabled;
  if (handle instanceof __TcpSocket) handle._tcpReferenceTimeout();
  if (handle._tcpId !== null && !handle._tcpNativeClosed) __tcpNative('ref', { id: handle._tcpId, enabled });
  __tcpPreparePoll(); return handle;
}
function __tcpResource(owner, type) {
  owner._tcpResource = new __AsyncResource(type);
  owner._tcpDispatch = event => owner._tcpResource.runInAsyncScope(() => owner._tcpEvent(event), owner);
}
function __tcpDestroyResource(owner, resource = owner._tcpResource) {
  if (owner._tcpResource === resource) owner._tcpResource = null;
  if (resource) resource.emitDestroy();
}
function __tcpBytes(chunk, encoding) {
  if (typeof chunk === 'string') return Buffer.from(chunk, encoding);
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  throw new TypeError('TCP chunks must be strings, Buffers or Uint8Arrays');
}
function __tcpPort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw __streamError('ERR_SOCKET_BAD_PORT', 'TCP port must be between 0 and 65535');
  return port;
}
// Node takes null for an option that is not given.
function __tcpGiven(options) { return Object.fromEntries(Object.entries(options || {}).filter(([, value]) => value !== null)); }
function __tcpInput(values) {
  if (typeof values[0] === 'object') return __tcpGiven(values[0]);
  if (typeof values[0] === 'string' && !/^\d+$/.test(values[0])) return { path: values[0] };
  if (typeof values[1] === 'number') return { port: values[0], backlog: values[1] };
  return { port: values[0], host: values[1] };
}
function __tcpArguments(args) {
  const values = Array.from(args);
  const callback = typeof values[values.length - 1] === 'function' ? values.pop() : null;
  const options = __tcpInput(values);
  __tcpValidateOptions(options);
  options.port = __tcpPort(options.port === undefined ? 0 : options.port);
  options.host = options.host || (options.lookup ? 'localhost' : '127.0.0.1');
  return { options, callback };
}
function __tcpValidateOptions(options) {
  if (options.path !== undefined && typeof options.path !== 'string') throw Object.assign(new TypeError('Unix socket path must be a string'), { code: 'ERR_INVALID_ARG_TYPE' });
  if (options.lookup !== undefined && typeof options.lookup !== 'function') throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.lookup" property must be of type function. Received ${__bufferReceived(options.lookup)}`);
  const unsupported = [ 'fd', 'onread', 'reusePort', 'pauseOnConnect', 'blockList'];
  for (const key of unsupported) if (options[key] !== undefined) throw __streamError('ERR_TCP_UNSUPPORTED_OPTION', `TCP option ${key} is unsupported`);
}
function __tcpKeepAliveDelay(value) {
  const delay = Number(value);
  if (!Number.isInteger(delay) || delay < 0 || delay > 4294967295) throw __streamError('ERR_OUT_OF_RANGE', 'TCP keepalive delay must be an unsigned 32-bit integer');
  return delay;
}
function __tcpSocketOptions(given) {
  const options = __tcpGiven(given);
  __tcpValidateOptions({ ...options, fd: undefined });
  if (options.objectMode || options.readableObjectMode || options.writableObjectMode) throw __streamError('ERR_INVALID_ARG_VALUE', 'TCP sockets carry bytes');
  return { ...options, autoDestroy: true };
}
// new net.Socket({ fd }): a socket, pipe or terminal of this process, which the socket now owns.
function __tcpFromDescriptor(socket, { fd, readable = true, writable = true }) {
  const request = { fd: __fdChecked(fd), readable: readable !== false, writable: writable !== false };
  let opened;
  try { opened = __tcpNative('open', request); }
  catch (error) { throw Object.assign(new TypeError(error.message), { code: error.code }); }
  socket.pending = false;
  __tcpResource(socket, 'TCPWRAP');
  socket._tcpAttach(opened.id);
  if (request.readable) __tcpLater(() => { if (!socket.destroyed) socket.read(0); });
}
// An aborted signal destroys the socket.
function __tcpFollow(socket, signal) {
  __validateAbortSignal(signal, 'signal');
  const abort = () => socket.destroy(__eventsAbortError(signal));
  if (signal.aborted) { __tcpLater(abort); return; }
  signal.addEventListener('abort', abort, __abortListenOptions);
  socket.once('close', () => signal.removeEventListener('abort', abort));
}
// `listen({ signal })`: an abort closes the server (also node:http's).
function __serverFollow(server, signal) {
  if (signal === undefined) return;
  __validateAbortSignal(signal, 'options.signal');
  const close = () => server.close();
  if (signal.aborted) { __tcpLater(close); return; }
  signal.addEventListener('abort', close, __abortListenOptions);
  server.once('close', () => signal.removeEventListener('abort', close));
}
const __tcpNeedsLookup = ({ path, host, lookup }) => typeof lookup === 'function' && path === undefined && !globalThis.__ttIsIP(host);
// The host's addresses from the caller's `lookup`: the next one is tried when one refuses.
function __tcpLookup(socket, options) {
  const { host, family = 0, hints = 0, lookup } = options;
  const all = __tcpAutoSelectFamily && options.autoSelectFamily !== false && family === 0;
  const answer = (error, address, kind) => {
    const found = Array.isArray(address) ? address : [{ address, family: kind }];
    if (socket.destroyed) return;
    if (error) { socket.emit('lookup', error, undefined, undefined, host); __tcpLater(() => socket.destroy(error)); return; }
    for (const one of found) socket.emit('lookup', null, one.address, one.family, host);
    socket._tcpNext = found.map((one) => ({ ...options, host: one.address }));
    socket._tcpErrors = [];
    __tcpOpenNext(socket);
  };
  lookup(host, all ? { family, hints, all } : { family, hints }, answer);
}
function __tcpOpenNext(socket) {
  const address = socket._tcpNext.shift();
  socket._tcpTried = { address: address.host, port: address.port };
  socket._tcpOpen(address);
}
// An address refused the connection: true when the next one is tried.
function __tcpTryNext(socket, error) {
  if (!socket.connecting || !socket._tcpNext) return false;
  const { address, port } = socket._tcpTried;
  const failure = Object.assign(new Error(`connect ${error.code} ${address}:${port}`), { errno: error.errno, code: error.code, syscall: 'connect', address, port });
  socket._tcpErrors.push(failure);
  if (!socket._tcpNext.length) return false;
  __tcpSockets.delete(socket._tcpId);
  __tcpOpenNext(socket);
  return true;
}
// What the socket reports once every address failed: as Node, one error of its own or all of them.
function __tcpConnectError(socket, error) {
  if (!socket.connecting) return __tcpBrokenError(error);
  const errors = socket._tcpErrors || [];
  if (errors.length < 2) return errors[0] || __tcpSystemError(error, 'connect', socket._tcpTarget);
  return Object.assign(new AggregateError(errors), { code: errors[0].code });
}
// What broke an open connection: the peer reset it, or takes nothing more.
function __tcpBrokenError(error) {
  if (!error.errno) return error;
  const syscall = error.code === 'EPIPE' ? 'write' : 'read';
  return Object.assign(new Error(`${syscall} ${error.code}`), { errno: error.errno, code: error.code, syscall });
}
function __tcpCheckDelay(delay, name) {
  if (typeof delay !== 'number') throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" argument must be of type number.${__usageReceived(delay)}`);
  if (!(delay >= 0 && delay < Infinity)) throw __codecError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be a non-negative finite number. Received ${delay}`);
}
// What the transport is told: options can hold anything else, also an object that refers to itself.
const __tcpWhere = ({ host, port, path, localAddress, localPort, remote }) => ({ host, port, path, localAddress, localPort, remote });
// Written in parts, so that no single write is too large for the transport.
const __TCP_PART = 4 * 1024 * 1024;
class __TcpSocket extends __Duplex {
  constructor(options = {}) {
    super(__tcpSocketOptions(options));
    this._tcpId = null; this._tcpRef = true; this._tcpWrite = null; this._tcpFinal = null;
    this._tcpNoDelay = options.noDelay === undefined ? null : Boolean(options.noDelay); this._tcpKeepAlive = null; this._tcpNativeClosed = false; this._tcpTimeout = 0; this._tcpTimeoutId = null; this._tcpTimeoutDue = null;
    this.connecting = false; this.pending = true; this.allowHalfOpen = Boolean(options.allowHalfOpen);
    this.bytesRead = 0; this._tcpSentBytes = 0; this._tcpPaused = false; this._tcpHeld = false; this._tcpLingers = false; this.timeout = 0;
    this.on('close', () => { this._tcpClearTimeout(); __tcpOwnedSockets.delete(this); __tcpDestroyResource(this); });
    if (options.signal) __tcpFollow(this, options.signal);
    if (options.fd !== undefined) __tcpFromDescriptor(this, options);
    if (options.keepAlive !== undefined) this.setKeepAlive(options.keepAlive, options.keepAliveInitialDelay);
  }
  emit(event, ...args) {
    if (event === 'close') args = [Boolean(this._tcpHadError)];
    return super.emit(event, ...args);
  }
  connect(...args) {
    const { options, callback } = __tcpArguments(args);
    if (this.destroyed) throw __streamError('ERR_SOCKET_CLOSED', 'TCP socket is destroyed');
    if (this._tcpId !== null) throw __streamError('ERR_SOCKET_CONNECTING', 'TCP socket already has a connection');
    if (callback) this.once('connect', callback);
    this.connecting = true; this._tcpTarget = options; __tcpResource(this, 'TCPWRAP');
    if (options.path === undefined && !globalThis.__ttIsIP(options.host)) this._host = options.host; // whom a TLS socket over it asks for
    if (__tcpNeedsLookup(options)) __tcpLookup(this, options);
    else this._tcpOpen(options);
    return this;
  }
  _tcpOpen(target) {
    try { this._tcpAttach(__tcpNative('connect', this._tcpConnectOptions(__tcpWhere(target))).id); }
    catch (error) { if (!__tcpTryNext(this, error)) { const failure = __tcpConnectError(this, error); __tcpLater(() => this.destroy(failure)); } }
  }
  _tcpConnectOptions(options) { return options; }
  _tcpAttach(id) {
    this._tcpId = id; __tcpSockets.set(id, this); __tcpOwnedSockets.add(this);
    this._tcpNativeClosed = __tcpTerminalBatch.has(id);
    if (this._tcpNativeClosed) { __tcpPreparePoll(); return; }
    if (!this._tcpRef) __tcpNative('ref', { id, enabled: false });
    if (this._tcpNoDelay !== null) __tcpNative('setNoDelay', { id, enabled: this._tcpNoDelay });
    if (this._tcpKeepAlive) __tcpNative('setKeepAlive', { id, ...this._tcpKeepAlive });
    __tcpPreparePoll();
  }
  _tcpEvent(event) {
    const handlers = { connect: __tcpConnected, data: __tcpData, end: __tcpEnd, write: __tcpWritten, finish: __tcpFinished, closed: __tcpClosed, error: __tcpErrored, secure: __tcpSecured };
    handlers[event.kind](this, event);
  }
  // Reading stops when the buffer is full (`__tcpData`), and not at pause(): a paused socket still
  // hears that the other side has ended.
  _read() { if (!this._tcpHeld) this._tcpPause(false); }
  // An HTTP server does stop it at pause(): what the client does next waits until resume().
  _tcpHold(held) { this._tcpHeld = held; this._tcpPause(held); }
  _tcpPause(enabled) {
    if (this._tcpPaused === enabled || this._tcpId === null || this._tcpNativeClosed) return;
    this._tcpPaused = enabled;
    __tcpNative('pause', { id: this._tcpId, enabled });
  }
  _write(chunk, encoding, callback) {
    this._tcpWrite = { bytes: __tcpBytes(chunk, encoding), callback, sent: false };
    if (!this.connecting) this._tcpSend();
  }
  // what waited behind a write, or was corked, goes out as one
  _writev(jobs, callback) { this._write(Buffer.concat(jobs.map(({ chunk, encoding }) => (typeof chunk === 'string' ? Buffer.from(chunk, encoding) : chunk))), 'buffer', callback); }
  _tcpSend() {
    const pending = this._tcpWrite;
    if (!pending || pending.sent || this.destroyed || this._tcpNativeClosed) return;
    pending.sent = true;
    const done = __tcpHandOver(this, pending);
    if (done) { this._tcpWrite = null; pending.callback(done.error); }
  }
  _final(callback) {
    this._tcpFinal = callback;
    if (!this.connecting) this._tcpFinish();
  }
  _tcpFinish() {
    if (this.destroyed || this._tcpNativeClosed) return;
    if (this._tcpId === null) { this._tcpFinal(__streamError('ERR_SOCKET_CLOSED', 'TCP socket is not connected')); return; }
    __tcpNative('end', { id: this._tcpId }); __tcpPreparePoll();
  }
  _destroy(error, callback) {
    this.connecting = false; this.pending = false;
    if (this._tcpId !== null) { __tcpNative('close', { id: this._tcpId, linger: this._tcpLingers }); __tcpSockets.delete(this._tcpId); }
    this._tcpId = null; this._tcpNativeClosed = true;
    this._tcpHadError = Boolean(error);
    this._tcpClearTimeout(); __tcpPreparePoll(); __tcpCancelWrite(this); callback(error);
  }
  // Everything that was written, also what still waits to be sent.
  get bytesWritten() {
    const waiting = this._ws.buffered.reduce((size, { chunk }) => size + chunk.length, 0);
    return this._tcpSentBytes + waiting + (this._tcpWrite?.bytes.length ?? 0);
  }
  get readyState() {
    if (this.connecting) return 'opening';
    if (this.destroyed) return 'closed';
    if (this.readable && this.writable) return 'open';
    if (this.readable) return 'readOnly';
    return this.writable ? 'writeOnly' : 'closed';
  }
  // Close once everything written is out.
  destroySoon() {
    if (this.writable) this.end();
    this._tcpLingers = true;
    if (this.writableFinished) this.destroy();
    else this.once('finish', this.destroy);
  }
  address() {
    if (this._tcpId === null || this.localPort === undefined) return {};
    return { address: this.localAddress, port: this.localPort, family: this.localFamily };
  }
  setNoDelay(enabled = true) {
    this._tcpNoDelay = Boolean(enabled);
    if (this._tcpId !== null && !this._tcpNativeClosed) __tcpNative('setNoDelay', { id: this._tcpId, enabled: this._tcpNoDelay });
    return this;
  }
  setKeepAlive(enabled = false, initialDelay = 0) {
    const delay = __tcpKeepAliveDelay(initialDelay);
    this._tcpKeepAlive = { enabled: Boolean(enabled), delay };
    if (this._tcpId !== null && !this._tcpNativeClosed) __tcpNative('setKeepAlive', { id: this._tcpId, ...this._tcpKeepAlive });
    return this;
  }
  setTimeout(timeout, callback) {
    __tcpCheckDelay(timeout, 'msecs');
    if (callback !== undefined && typeof callback !== 'function') throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "callback" argument must be of type function.${__usageReceived(callback)}`);
    this.timeout = this._tcpTimeout = timeout;
    if (callback) this[timeout ? 'once' : 'removeListener']('timeout', callback);
    this._tcpActivity();
    return this;
  }
  _tcpClearTimeout() {
    if (this._tcpTimeoutId !== null) __realTimers.clearTimeout(this._tcpTimeoutId);
    this._tcpTimeoutId = null;
  }
  _tcpActivity() {
    this._tcpTimeoutDue = this._tcpTimeout > 0 ? __loop.now + this._tcpTimeout : null;
    this._tcpReferenceTimeout();
  }
  _tcpReferenceTimeout() {
    this._tcpClearTimeout();
    if (this._tcpRef && this._tcpTimeoutDue !== null && !this.destroyed) this._tcpTimeoutId = __realTimers.setTimeout(() => this._tcpCheckTimeout(), Math.max(0, this._tcpTimeoutDue - __loop.now));
  }
  _tcpLate() { return this._tcpTimeoutDue !== null && __loop.now >= this._tcpTimeoutDue; }
  _tcpCheckTimeout() {
    if (!this._tcpLate()) return;
    this._tcpClearTimeout(); this._tcpTimeoutDue = null; this.emit('timeout');
  }
  ref() { return __tcpReference(this, true); }
  unref() { return __tcpReference(this, false); }
}
function __tcpConnected(socket, event) {
  Object.assign(socket, event.address); socket.connecting = false; socket.pending = false;
  socket._tcpActivity(); socket.emit('connect'); socket.emit('ready');
  socket._tcpSend(); if (socket._tcpFinal) socket._tcpFinish();
}
function __tcpSecured(socket, event) { socket._tlsSecured(event.tls); }
function __tcpData(socket, event) {
  const bytes = Buffer.from(event.data, 'base64'); socket.bytesRead += bytes.length; socket._tcpActivity();
  if (!socket.push(bytes)) socket._tcpPause(true);
}
function __tcpEnd(socket) {
  socket.push(null);
  // Native EOF must complete an empty readable side even when it never flowed.
  // Keep paused buffered bytes intact until the application consumes them.
  if (!socket.readableLength) socket.read(0);
}
function __tcpWritten(socket) {
  const pending = socket._tcpWrite;
  if (pending?.bytes.length) { pending.sent = false; socket._tcpSend(); return; }
  socket._tcpWrite = null;
  if (pending) pending.callback();
}
function __tcpFinished(socket) {
  const callback = socket._tcpFinal; socket._tcpFinal = null;
  if (callback) callback();
}
function __tcpClosed(socket) {
  socket._tcpNativeClosed = true; __tcpSockets.delete(socket._tcpId); socket._tcpId = null;
  __tcpRetirePendingWrite(socket, Object.assign(__tcpFailure({ code: 'EPIPE', message: 'write EPIPE' }), { syscall: 'write' }), false);
}
function __tcpErrored(socket, event) {
  if (__tcpTryNext(socket, event.error)) return;
  const error = __tcpConnectError(socket, __tcpFailure(event.error));
  socket._tcpNativeClosed = true;
  __tcpRetirePendingWrite(socket, error, true);
}
// Gives a write to the native side, in parts. The answer says that it is over: all taken at once,
// or failed.
function __tcpHandOver(socket, pending) {
  if (socket._tcpId === null) return { error: __streamError('ERR_SOCKET_CLOSED', 'TCP socket is not connected') };
  try {
    while (__tcpSendPart(socket, pending)) if (!pending.bytes.length) return {};
    return null;
  } catch (error) { return { error }; }
}
function __tcpSendPart(socket, pending) {
  const part = pending.bytes.subarray(0, __TCP_PART);
  pending.bytes = pending.bytes.subarray(part.length);
  const taken = __tcpNative('send', { id: socket._tcpId }, part);
  socket._tcpSentBytes += part.length;
  socket._tcpActivity(); __tcpPreparePoll();
  return taken;
}
// A socket that is destroyed before its write is over: as in Node the callback still comes, ahead
// of 'close', and the writes behind it get the same error.
function __tcpCancelWrite(socket) {
  const pending = socket._tcpWrite;
  if (!pending) return;
  socket._tcpWrite = null;
  if (!pending.sent) { socket.once('close', () => pending.callback(__streamError('ERR_SOCKET_CLOSED_BEFORE_CONNECTION', 'Socket closed before the connection was established'))); return; }
  socket._tcpSentBytes += pending.bytes.length;
  __tcpLater(() => pending.callback(Object.assign(new Error('write ECANCELED'), { errno: -__os.constants.errno.ECANCELED, code: 'ECANCELED', syscall: 'write' })));
}
// The connection ended by itself. A write that was never sent fails with `error` (the connection's
// error, or EPIPE after a clean close), and so does one that failed itself; a write that the end
// cut off is cancelled by the destroy, and one that was all sent is simply over.
function __tcpRetirePendingWrite(socket, error, fatal) {
  const pending = socket._tcpWrite;
  if (pending && (!pending.sent || (fatal && error.code === 'EPIPE'))) { socket._tcpWrite = null; pending.callback(error); }
  if (fatal) socket.destroy(error);
  if (socket._tcpWrite) { socket._tcpWrite = null; pending.callback(null); }
}
// `listen(server)`: the open socket of another server, taken out of the arguments. From then on its
// connections come to the server that took it, and the first of the two that closes closes it.
function __tcpHeldServer(args) {
  const [target] = args;
  if (target === null || typeof target !== 'object') return null;
  if (target instanceof __TcpServer && target.listening) return args.shift();
  __tcpCheckTarget(target);
  return null;
}
// An object must say where to listen.
function __tcpCheckTarget(target) {
  if ('port' in target || 'fd' in target || (typeof target.path === 'string' && target.path)) return;
  const fault = 'path' in target ? 'is invalid' : 'must have the property "port" or "path"';
  const shown = __nodeBuiltins.util.inspect(target);
  throw __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'options' ${fault}. Received ${shown.length > 128 ? `${shown.slice(0, 128)}...` : shown}`);
}
class __TcpServer extends __EventEmitter {
  constructor(options = {}, listener) {
    super();
    if (typeof options === 'function') { listener = options; options = {}; }
    __tcpValidateOptions(options); this._tcpOptions = options;
    this._tcpId = null; this._tcpRef = true; this._tcpAddress = null; this._tcpConnections = new Set(); this._tcpClosing = false;
    this.listening = false;
    if (listener) this.on('connection', listener);
  }
  listen(...args) {
    const held = __tcpHeldServer(args);
    const { options, callback } = __tcpArguments(args);
    if (this.listening) throw __streamError('ERR_SERVER_ALREADY_LISTEN', 'TCP server is already listening');
    if (callback) this.once('listening', callback);
    __serverFollow(this, options.signal);
    __tcpResource(this, 'TCPSERVERWRAP');
    try { this._tcpListen(options, held); } catch (error) { const resource = this._tcpResource, failure = __tcpListenError(error, options); __tcpLater(() => { __tcpDestroyResource(this, resource); this.emit('error', failure); }); }
    return this;
  }
  _tcpListen({ signal, ...address }, held) {
    const result = held ? { id: held._tcpId, address: held._tcpAddress } : __tcpNative('listen', this._tcpListenOptions(address));
    this._tcpId = result.id; this._tcpAddress = result.address; this.listening = true; this._tcpClosing = false;
    __tcpServers.set(result.id, this); __tcpReference(this, this._tcpRef);
    if (held) this._tlsRenew?.();
    __tcpLater(() => { if (this.listening) this.emit('listening'); });
  }
  _tcpListenOptions(options) { return options; }
  _tcpAccepted() { return new __TcpSocket(this._tcpOptions); }
  _tcpEvent(event) {
    if (event.kind === 'serverError') { this.emit('error', __tcpFailure(event.error)); return; }
    if (this._tcpConnections.size >= (this.maxConnections ?? Infinity)) { __tcpNative('close', { id: event.id }); this.emit('drop', event.address); return; }
    const socket = this._tcpAccepted(); __tcpResource(socket, 'TCPWRAP'); socket._tcpAttach(event.id);
    Object.assign(socket, event.address, { server: this, _server: this }); socket.pending = false; this._tcpConnections.add(socket);
    socket.once('close', () => { this._tcpConnections.delete(socket); this._tcpCheckClosed(); });
    this.emit('connection', socket);
  }
  address() { return this._tcpAddress; }
  getConnections(callback) { __tcpLater(() => callback(null, this._tcpConnections.size)); }
  close(callback) {
    if (!this.listening) { if (callback) __tcpLater(() => callback(__streamError('ERR_SERVER_NOT_RUNNING', 'TCP server is not running'))); return this; }
    if (callback) this.once('close', () => callback());
    if (__tcpServers.delete(this._tcpId)) __tcpNative('close', { id: this._tcpId });
    this._tcpId = null; this._tcpAddress = null; this.listening = false; this._tcpClosing = true;
    __tcpPreparePoll(); this._tcpCheckClosed(); return this;
  }
  _tcpCheckClosed() {
    if (!this._tcpClosing || this._tcpConnections.size) return;
    this._tcpClosing = false;
    const resource = this._tcpResource;
    __tcpLater(() => { __tcpDestroyResource(this, resource); this.emit('close'); });
  }
  ref() { return __tcpReference(this, true); }
  unref() { return __tcpReference(this, false); }
}
function __tcpEvent(event) {
  if (event.server !== undefined) {
    const server = __tcpServers.get(event.server);
    if (server) server._tcpDispatch(event);
    else if (event.kind === 'accept') __tcpNative('close', { id: event.id });
    return;
  }
  const socket = __tcpSockets.get(event.id);
  if (socket && !socket.destroyed) socket._tcpDispatch(event);
}
function __tcpReset() {
  __tcpStopPoll();
  for (const socket of __tcpOwnedSockets) { socket._tcpClearTimeout(); socket.destroyed = true; socket.closed = true; socket._tcpId = null; socket._tcpNativeClosed = true; }
  if (__tcpUsed) __tcpNative('reset');
  __tcpSockets.clear(); __tcpOwnedSockets.clear(); __tcpServers.clear(); __tcpUsed = false;
  __tcpAutoSelectFamily = true; __tcpAutoSelectFamilyTimeout = 250;
}
function __tcpConnect(...args) {
  const { options } = __tcpArguments(args);
  const socket = new __TcpSocket(options);
  if (options.timeout) socket.setTimeout(options.timeout);
  return socket.connect(...args);
}
// Whether an idle connection can carry nothing more: its peer closed it, or spoke unasked.
const __tcpGone = (socket) => socket instanceof __TcpSocket && (socket._tcpId === null || __tcpNative('spent', { id: socket._tcpId }));
// Node 20+ defaults (Node 18.18/19.4+ have the accessors, Node 20 flipped the default to true).
let __tcpAutoSelectFamily = true;
let __tcpAutoSelectFamilyTimeout = 250;
function __tcpSetAutoSelectFamily(value) {
  if (typeof value !== 'boolean') throw __streamError('ERR_INVALID_ARG_TYPE', 'The "value" argument must be of type boolean');
  __tcpAutoSelectFamily = value;
}
function __tcpSetAutoSelectFamilyTimeout(value) {
  if (!Number.isInteger(value) || value < 1 || value > 2147483647) throw __streamError('ERR_OUT_OF_RANGE', 'The value of "value" is out of range. It must be >= 1 && <= 2147483647');
  __tcpAutoSelectFamilyTimeout = Math.max(value, 10);
}
const __nodeTcp = { getDefaultAutoSelectFamily: () => __tcpAutoSelectFamily, setDefaultAutoSelectFamily: __tcpSetAutoSelectFamily,
  getDefaultAutoSelectFamilyAttemptTimeout: () => __tcpAutoSelectFamilyTimeout, setDefaultAutoSelectFamilyAttemptTimeout: __tcpSetAutoSelectFamilyTimeout, Socket: __TcpSocket, Server: __TcpServer, createServer: (options, listener) => new __TcpServer(options, listener), createConnection: __tcpConnect, connect: __tcpConnect };
