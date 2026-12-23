// ---- where sockets connect to and servers listen, after Node v24's lib/net.js (MIT) ----
const __TCP_ANY = { 4: '0.0.0.0', 6: '::' };
const __tcpCheckNumber = (value, name) => { if (typeof value !== 'number') throw __usageTypeError(name, 'property', 'number', value); };
function __tcpCheckAttemptTimeout(delay) {
  const name = 'options.autoSelectFamilyAttemptTimeout';
  __tcpCheckNumber(delay, name);
  const wanted = Number.isInteger(delay) ? '>= 1 && <= 2147483647' : 'an integer';
  if (!(Number.isInteger(delay) && delay >= 1 && delay <= 2147483647)) throw __codecError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be ${wanted}. Received ${delay}`);
  return Math.max(delay, 10);
}
function __tcpCheckOwnEnd({ localAddress, localPort }) {
  if (localAddress && !globalThis.__ttIsIP(localAddress)) throw __tcpBadAddress(localAddress);
  if (localPort) __tcpCheckNumber(localPort, 'options.localPort');
}
const __tcpBadAddress = (address) => __codecError(TypeError, 'ERR_INVALID_IP_ADDRESS', `Invalid IP address: ${address}`);
function __tcpTargetPort(port) {
  if (port === undefined) throw __codecError(TypeError, 'ERR_MISSING_ARGS', 'The "options" or "port" or "path" argument must be specified');
  if (typeof port !== 'number' && typeof port !== 'string') throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.port" property must be one of type number or string.${__usageReceived(port)}`);
  return __tcpPort(port);
}
// What `connect` was asked for, checked.
function __tcpTarget(options) {
  const port = __tcpTargetPort(options.port), host = options.host || 'localhost';
  __dnsCheckText(host, 'options.host');
  __tcpCheckOwnEnd(options);
  const { autoSelectFamily = __tcpAutoSelectFamily, autoSelectFamilyAttemptTimeout = __tcpAutoSelectFamilyTimeout } = options;
  if (typeof autoSelectFamily !== 'boolean') throw __usageTypeError('options.autoSelectFamily', 'property', 'boolean', autoSelectFamily);
  return { ...options, host, port, autoSelectFamily, attemptTimeout: __tcpCheckAttemptTimeout(autoSelectFamilyAttemptTimeout) };
}
// Connects to the address that is the host, or to those of its name.
function __tcpSeek(socket, target) {
  const { host } = target, family = globalThis.__ttIsIP(host);
  if (family) { __tcpLater(() => { if (socket.connecting) __tcpOpenOne(socket, target, host, family); }); return; }
  socket._host = host; // whom a TLS socket over it asks for
  const question = __tcpQuestion(target), lookup = target.lookup || __dns.lookup;
  if (__tcpWantsAll(target, question)) lookup(host, { ...question, all: true }, (error, found) => __tcpFoundAll(socket, target, error, found));
  else lookup(host, question, (error, address, kind) => __tcpFoundOne(socket, target, error, { address, family: kind }));
}
function __tcpQuestion({ family, hints }) {
  const kind = __dnsFamilyNames[family] ?? family;
  const usual = kind === 4 || kind === 6 || globalThis.__ttPlatform === 'win32' ? 0 : __dns.ADDRCONFIG;
  return { family: kind, hints: hints || usual };
}
const __tcpWantsAll = ({ localAddress, autoSelectFamily }, { family }) => family !== 4 && family !== 6 && !localAddress && autoSelectFamily;
const __tcpUsable = ({ address, family }) => Boolean(globalThis.__ttIsIP(address)) && (family === 4 || family === 6);
const __tcpFailLater = (socket, error) => __tcpLater(() => socket.destroy(error));
function __tcpUnusable({ address, family }, { host, port }) {
  if (!globalThis.__ttIsIP(address)) return __tcpBadAddress(address);
  return Object.assign(__codecError(RangeError, 'ERR_INVALID_ADDRESS_FAMILY', `Invalid address family: ${family} ${host}:${port}`), { host, port });
}
function __tcpFoundOne(socket, target, error, found) {
  socket.emit('lookup', error, found.address, found.family, target.host);
  if (!socket.connecting) return;
  if (error) { __tcpFailLater(socket, error); return; }
  if (!__tcpUsable(found)) { __tcpFailLater(socket, __tcpUnusable(found, target)); return; }
  socket._tcpActivity();
  __tcpOpenOne(socket, target, found.address, found.family);
}
function __tcpFoundAll(socket, target, error, found) {
  if (!socket.connecting) return;
  if (error) { socket.emit('lookup', error, undefined, undefined, target.host); __tcpFailLater(socket, error); return; }
  for (const { address, family } of found) {
    socket.emit('lookup', error, address, family, target.host);
    if (!socket.connecting) return;
  }
  const addresses = __tcpAlternate(Array.from(found).filter(__tcpUsable));
  if (!addresses.length) { __tcpFailLater(socket, __tcpUnusable(found[0], target)); return; }
  socket._tcpActivity();
  if (addresses.length === 1) __tcpOpenOne(socket, target, addresses[0].address, addresses[0].family);
  else __tcpOpenAny(socket, target, addresses);
}
// Each address once, the two families in turn, beginning with that of the first one.
function __tcpAlternate(found) {
  const once = found.filter((one, index) => found.findIndex(({ address }) => address === one.address) === index);
  const [first, second] = [true, false].map((same) => once.filter(({ family }) => (family === once[0].family) === same));
  return Array.from({ length: Math.max(first.length, second.length) }, (_, index) => [first[index], second[index]]).flat().filter(Boolean);
}

// -- attempts --
function __tcpHostError({ code, errno }, syscall, address, port, local) {
  const place = (port ? `${address}:${port}` : address) + (local ? ` - Local (${local})` : '');
  return Object.assign(new Error(`${syscall} ${code} ${place}`), { errno, code, syscall, address }, port && { port });
}
// Starts to connect to one address. The error, if it fails at once.
function __tcpAttempt(socket, target, address, family) {
  const { port, localPort } = target, localAddress = target.localAddress || (localPort ? __TCP_ANY[family] : undefined);
  socket._tcpTried = { address, port, family, localAddress, localPort };
  let failure = null;
  try { socket._tcpAttach(__tcpNative('connect', socket._tcpConnectOptions({ host: address, port, localAddress, localPort })).id); }
  catch (error) { failure = __tcpAttemptError(error, socket._tcpTried); }
  if (failure?.syscall !== 'bind') socket.emit('connectionAttempt', address, port, family);
  return failure;
}
function __tcpAttemptError(error, { address, port, localAddress, localPort }) {
  if (!error.errno) return error;
  if (error.syscall === 'bind') return __tcpHostError(error, 'bind', localAddress, localPort);
  const { local } = error;
  return __tcpHostError(error, 'connect', address, port, local && `${local.address}:${local.port}`);
}
// The error of an attempt that failed after its start: it names the socket's own end if that was chosen.
function __tcpRefusal(error, { address, port, localAddress, localPort }) {
  if (!localAddress || !localPort) return __tcpHostError(error, 'connect', address, port);
  return Object.assign(__tcpHostError(error, 'connect', address, port, `${localAddress}:${localPort}`), { localAddress, localPort });
}
function __tcpOpenOne(socket, target, address, family) {
  const failure = __tcpAttempt(socket, target, address, family);
  if (failure) socket.destroy(failure);
}
function __tcpOpenPath(socket, path) {
  socket._tcpTried = { address: path };
  try { socket._tcpAttach(__tcpNative('connect', socket._tcpConnectOptions({ path })).id); }
  catch (error) { __tcpFailLater(socket, error.errno ? __tcpHostError(error, 'connect', path) : error); }
}
// More than one address: the next one is tried when one fails, or takes too long.
function __tcpOpenAny(socket, target, addresses) {
  socket.autoSelectFamilyAttemptedAddresses = [];
  socket._tcpTrial = { target, addresses, errors: [], timer: null };
  __tcpOpenNext(socket, socket._tcpTrial);
}
function __tcpOpenNext(socket, trial) {
  __realTimers.clearTimeout(trial.timer);
  while (socket.connecting && trial.addresses.length) if (__tcpTryAddress(socket, trial, trial.addresses.shift())) return;
  if (socket.connecting) socket.destroy(Object.assign(new AggregateError(trial.errors), { code: trial.errors[0].code }));
}
// True while the connection is on its way.
function __tcpTryAddress(socket, trial, { address, family }) {
  const failure = __tcpAttempt(socket, trial.target, address, family), { port } = trial.target;
  if (!socket.connecting) return true;
  if (failure?.syscall !== 'bind') socket.autoSelectFamilyAttemptedAddresses.push(`${address}:${port}`);
  if (failure) { __tcpAttemptFailed(socket, trial, failure); return false; }
  if (trial.addresses.length) trial.timer = __realTimers.setTimeout(() => __tcpAttemptLate(socket, trial), trial.target.attemptTimeout);
  return true;
}
function __tcpAttemptFailed(socket, trial, failure) {
  const { address, port, family } = socket._tcpTried;
  trial?.errors.push(failure);
  if (failure.syscall !== 'bind') socket.emit('connectionAttemptFailed', address, port, family, failure);
}
function __tcpAttemptLate(socket, trial) {
  const { address, port, family } = socket._tcpTried;
  socket.emit('connectionAttemptTimeout', address, port, family);
  if (!socket.connecting) return;
  trial.errors.push(__tcpRefusal({ code: 'ETIMEDOUT', errno: -__os.constants.errno.ETIMEDOUT }, socket._tcpTried));
  __tcpNative('close', { id: socket._tcpId }); __tcpLeave(socket);
  __tcpOpenNext(socket, trial);
}
function __tcpLeave(socket) {
  __tcpSockets.delete(socket._tcpId);
  socket._tcpId = null;
}
// The system says that an attempt failed.
function __tcpRefused(socket, error) {
  const failure = error.errno ? __tcpRefusal(error, socket._tcpTried) : __tcpFailure(error);
  const trial = socket._tcpTrial;
  __tcpLeave(socket);
  __tcpAttemptFailed(socket, trial, failure);
  if (trial) __tcpOpenNext(socket, trial);
  else socket.destroy(failure);
}
function __tcpEndTrial(socket) {
  if (socket._tcpTrial) __realTimers.clearTimeout(socket._tcpTrial.timer);
  socket._tcpTrial = null;
}

// -- servers --
// An address of one link only comes last: it needs a zone, which a name does not give.
function __tcpListenAddress(found) {
  const wide = found.find(({ address }) => !/^fe[89ab]/i.test(address));
  return (wide ?? found[0]).address;
}
function __tcpListenAtPort(server, options) {
  const { host } = options, port = __tcpPort(options.port ?? 0, 'options.port'), round = server._tcpRound;
  if (!host) { server._tcpStart({ ...options, port }); return; }
  __dns.lookup(host, { all: true }, (error, found) => {
    if (round !== server._tcpRound) return;
    if (error) server.emit('error', error);
    else server._tcpStart({ ...options, port, host: __tcpListenAddress(found) });
  });
}
// A server without a host takes both families, or IPv4 where the system has no IPv6.
function __tcpListenAt(server, { path, host, port, ipv6Only }) {
  if (path !== undefined || host) return __tcpListenOn(server, { path, host, port, ipv6Only });
  try { return __tcpListenOn(server, { host: __TCP_ANY[6], port, ipv6Only }); }
  catch (error) { if (!error.errno || error.code === 'EADDRINUSE') throw error; }
  return __tcpListenOn(server, { host: __TCP_ANY[4], port });
}
function __tcpListenOn(server, place) {
  try { return __tcpNative('listen', server._tcpListenOptions(place)); }
  catch (error) { throw __tcpListenError(error, place); }
}
