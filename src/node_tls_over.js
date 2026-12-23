// TLS on a connection that is there already: tls.connect({ socket }), as for a tunnel through a proxy.
const __TLS_ADDRESSES = ['localAddress', 'localPort', 'localFamily', 'remoteAddress', 'remotePort', 'remoteFamily'];
// The native connection changes hands: from here on only the TLS socket reads and writes it.
function __tlsTakeOver(socket, raw) {
  if (socket.destroyed) return;
  if (raw._tcpId === null || raw._tcpNativeClosed) { socket.destroy(__streamError('ERR_SOCKET_CLOSED', 'TCP socket is closed')); return; }
  const id = raw._tcpId;
  try { __tcpNative('wrap', { id, tls: socket._tls.context }); }
  catch (error) { socket.destroy(error); return; }
  raw._tcpId = null; raw._tcpNativeClosed = true; raw._tcpClearTimeout();
  for (const name of __TLS_ADDRESSES) socket[name] = raw[name];
  socket.connecting = false; socket.pending = false;
  socket._tcpAttach(id);
}
// The two end together.
function __tlsOver(socket, raw) {
  if (!(raw instanceof __TcpSocket) || raw instanceof __TlsSocket) __tlsRefuse({ socket: raw }, ['socket']);
  socket._parent = raw; socket.connecting = raw.connecting;
  __tcpResource(socket, 'TCPWRAP');
  raw.on('close', () => socket.destroy());
  raw.on('error', (error) => socket.destroy(error));
  socket.on('close', () => raw.destroy());
  if (raw.connecting) raw.once('connect', () => __tlsTakeOver(socket, raw));
  else __tlsTakeOver(socket, raw);
  return socket;
}
