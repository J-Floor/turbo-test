// TLS on a connection that is there already: tls.connect({ socket }) and new tls.TLSSocket(stream),
// as for a tunnel through a proxy. A socket of the system changes hands. Any other Duplex stays
// what it is: rustls gets what it reads, and it writes what rustls has to say.
const __TLS_ADDRESSES = ['localAddress', 'localPort', 'localFamily', 'remoteAddress', 'remotePort', 'remoteFamily'];
const __tlsGone = (socket) => socket._tcpId === null || socket._tcpNativeClosed;
const __tlsIsSystems = (raw) => raw instanceof __TcpSocket && !(raw instanceof __TlsSocket);
// What the listeners of the raw socket had not read yet belongs to TLS.
function __tlsUnread(raw) {
  const parts = [];
  for (let part = raw.read(); part !== null; part = raw.read()) parts.push(Buffer.from(part));
  return Buffer.concat(parts);
}
// The native connection changes hands: from here on only the TLS socket reads and writes it.
function __tlsTakeOver(socket, raw) {
  if (socket.destroyed) return;
  if (__tlsGone(raw)) { socket.destroy(__streamError('ERR_SOCKET_CLOSED', 'TCP socket is closed')); return; }
  const id = raw._tcpId, unread = Buffer.concat([__tlsUnread(raw), ...__tcpTakeData(id)]);
  try { __tcpNative('wrap', { id, tls: socket._tls.context }, unread); }
  catch (error) { socket.destroy(error); return; }
  raw._tcpId = null; raw._tcpNativeClosed = true; raw._tcpClearTimeout();
  for (const name of __TLS_ADDRESSES) socket[name] = raw[name];
  socket.connecting = false; socket.pending = false;
  socket._tcpAttach(id);
}
// after what the raw socket still has to write
function __tlsTakeOverIdle(socket, raw) {
  if (raw._tcpWrite || raw.writableLength) raw.write('', () => __tlsTakeOver(socket, raw));
  else __tlsTakeOver(socket, raw);
}

// ---- over a stream ----
function __tlsStreamRead(socket, raw, chunk) {
  if (__tlsGone(socket)) return;
  if (typeof chunk === 'string' || raw.readableObjectMode) {
    raw.pause();
    socket.destroy(__streamError('ERR_STREAM_WRAP', 'Stream has StringDecoder set or is in objectMode'));
    return;
  }
  __tcpNative('feed', { id: socket._tcpId }, chunk);
  __tlsPump(socket);
}
function __tlsStreamEnd(socket) {
  if (__tlsGone(socket)) return;
  __tcpNative('feedEnd', { id: socket._tcpId });
  __tlsPump(socket);
}
function __tlsCarry(socket, raw) {
  socket._tls.stream = raw; socket.connecting = false; socket.pending = false;
  socket._tcpId = __tcpNative('over', { tls: socket._tls.context }).id;
  __tcpOwnedSockets.add(socket);
  raw.on('data', (chunk) => __tlsStreamRead(socket, raw, chunk));
  if (raw.readableEnded) __tcpLater(() => __tlsStreamEnd(socket));
  else raw.on('end', () => __tlsStreamEnd(socket));
  raw.resume(); // also one that was paused
}
// The events of the connection, until there are none: what a listener does can bring more, which
// come after the ones that are there.
function __tlsPump(socket) {
  const state = socket._tls;
  if (!state.stream || state.pumping) return;
  state.pumping = true;
  try { for (let event = __tlsNextEvent(socket); event; event = __tlsNextEvent(socket)) socket._tcpDispatch(event); }
  finally {
    state.pumping = false;
    // a listener has thrown
    if (state.events.length) __tcpLater(() => __tlsPump(socket));
  }
}
function __tlsNextEvent(socket) {
  const { events } = socket._tls;
  if (!events.length && !__tlsGone(socket)) {
    events.push(...__tcpNative('step', { id: socket._tcpId }));
    // the native side has let go of it
    if (events.some(({ kind }) => kind === 'closed' || kind === 'error')) socket._tcpNativeClosed = true;
  }
  return socket.destroyed ? undefined : events.shift();
}
// One batch at a time: the next one waits until the stream has written this one.
function __tlsWire(socket, { data }) {
  const { stream } = socket._tls;
  if (stream.destroyed || stream.writableEnded) return;
  stream.write(Buffer.from(data, 'base64'), (error) => {
    // the stream's own 'error' or 'close' says it too
    if (error || __tlsGone(socket)) return;
    __tcpNative('written', { id: socket._tcpId });
    __tlsPump(socket);
  });
}
// The stream ends with TLS, and only then has the TLS socket finished.
function __tlsWireEnd(socket, event) {
  const { stream } = socket._tls;
  if (!stream || stream.destroyed || stream.writableFinished) __tcpFinished(socket, event);
  else stream.end(() => __tcpFinished(socket, event));
}

// ---- SNICallback ----
function __tlsChosen(socket, context) {
  if (!context) return null;
  const record = __tlsRecords.get(context) ?? __tlsRecords.get(context.context);
  if (!record) throw new Error('Invalid SNI context');
  return record;
}
function __tlsHello(socket, { host }) {
  let answered = false;
  socket.servername = host || false;
  const answer = (error, context) => {
    if (answered || __tlsGone(socket)) return;
    answered = true;
    if (error) { socket.destroy(error); return; }
    try { __tcpNative('choose', { id: socket._tcpId, tls: __tlsChosen(socket, context) }); }
    catch (failure) { socket.destroy(failure); return; }
    __tlsPump(socket);
  };
  if (host) socket._tls.asks.call(socket, host, answer);
  else answer(null, null);
}

// ---- both ----
function __tlsCheckStream(raw) {
  if (typeof raw?.on !== 'function' || typeof raw.write !== 'function') throw __keyArgType('stream', 'an instance of Duplex', raw);
}
function __tlsStart(socket, raw) {
  __tcpResource(socket, 'TCPWRAP');
  if (!__tlsIsSystems(raw)) __tlsCarry(socket, raw);
  else if (raw.connecting) raw.once('connect', () => {
    socket.emit('connect');
    __tlsTakeOver(socket, raw);
  });
  else __tlsTakeOverIdle(socket, raw);
}
// The two end together.
function __tlsOver(socket, raw) {
  __tlsCheckStream(raw);
  socket._parent = raw; socket._tls.below = raw; socket.connecting = Boolean(raw.connecting); socket.allowHalfOpen = Boolean(raw.allowHalfOpen);
  raw.on('close', () => socket.destroy());
  raw.on('error', (error) => socket.destroy(error));
  // whoever made the socket has its listeners there before the first event
  socket._tls.pumping = true;
  __tcpLater(() => { socket._tls.pumping = false; __tlsPump(socket); });
  __tlsStart(socket, raw);
  return socket;
}
// new tls.TLSSocket(stream, options): one end of TLS without tls.connect or a tls.Server around it.
// As in Node, it does not judge the certificate of the other end: `authorized` stays false. A
// client begins when it has something to say.
function __tlsAlone(socket, raw, options) {
  const state = socket._tls;
  state.alone = true; state.isServer = Boolean(options.isServer);
  state.context = { ...(state.isServer ? __tlsAloneServer(state, options) : { ...__tlsClientContext({ ...options, servername: undefined }), waits: true }), unjudged: true };
  if (options.handshakeTimeout > 0) socket.setTimeout(options.handshakeTimeout);
  __tlsOver(socket, raw);
}
function __tlsAloneServer(state, options) {
  const { SNICallback: asks, ...rest } = options;
  if (asks && typeof asks !== 'function') throw __keyArgType('options.SNICallback', 'of type function', asks);
  state.asks = asks;
  return { ...__tlsServerContext(rest), isServer: true, asks: Boolean(asks), requestCert: Boolean(options.requestCert), rejectUnauthorized: Boolean(options.rejectUnauthorized) };
}
function __tlsAloneSecured(socket, terms) {
  const state = socket._tls;
  if (state.isServer) socket.servername = terms.servername ?? false;
  else socket.servername = false;
  state.secured = true; socket.secureConnecting = false;
  if (socket._tlsOptions?.handshakeTimeout > 0) socket.setTimeout(0);
}
// Nobody waits for the client of a server that stands alone: one that leaves has only ended.
function __tlsLeft(socket, { error }) {
  const { alone, isServer, secured } = socket._tls;
  if (!alone || !isServer || secured || error.code !== 'ECONNRESET') return false;
  socket._tcpNativeClosed = true; socket._tls.left = true;
  __tcpEnd(socket);
  return true;
}
const __tlsOwnEvents = {
  __proto__: null, wire: __tlsWire, hello: __tlsHello, finish: __tlsWireEnd,
  error: (socket, event) => { if (!__tlsLeft(socket, event)) __tcpErrored(socket, event); },
};
