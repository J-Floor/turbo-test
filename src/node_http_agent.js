// http.Agent, after Node v24's lib/_http_agent.js (MIT): which socket a request gets, and what
// becomes of the socket when the request is done with it.
const __kAgentScope = Symbol('kRequestAsyncResource'), __kAgentOptions = Symbol('kRequestOptions');
function __agentLimit(value) {
  if (value === undefined) return Infinity;
  if (typeof value !== 'number') throw __httpArgument('maxTotalSockets', 'of type number', value);
  if (!(value >= 1)) throw __httpError('ERR_OUT_OF_RANGE', `The value of "maxTotalSockets" is out of range. It must be >= 1. Received ${value}`, RangeError);
  return value;
}
function __agentInit(agent, options) {
  __EventEmitter.call(agent);
  const given = agent.options = { __proto__: null, ...options };
  given.noDelay ??= true;
  given.path = null;
  // what stands for a value that is not given, or is zero
  const usual = { defaultPort: 80, protocol: 'http:', keepAliveMsecs: 1000, keepAlive: false, maxSockets: __Agent.defaultMaxSockets, maxFreeSockets: 256, scheduling: 'lifo' };
  for (const [name, value] of Object.entries(usual)) agent[name] = given[name] || value;
  if (!['fifo', 'lifo'].includes(agent.scheduling)) throw __httpError('ERR_INVALID_ARG_VALUE', `The argument 'scheduling' must be one of: 'fifo', 'lifo'. Received ${__util.inspect(agent.scheduling)}`, TypeError);
  Object.assign(agent, { requests: Object.create(null), sockets: Object.create(null), freeSockets: Object.create(null), maxTotalSockets: __agentLimit(given.maxTotalSockets), totalSocketCount: 0,
    agentKeepAliveTimeoutBuffer: given.agentKeepAliveTimeoutBuffer >= 0 && Number.isFinite(given.agentKeepAliveTimeoutBuffer) ? given.agentKeepAliveTimeoutBuffer : 1000 });
  agent.on('free', (socket, target) => __agentFree(agent, socket, target));
}
function __Agent(options) {
  if (!(this instanceof __Agent)) return new __Agent(options);
  __agentInit(this, options);
}
Object.setPrototypeOf(__Agent, __EventEmitter);
Object.setPrototypeOf(__Agent.prototype, __EventEmitter.prototype);
Object.defineProperty(__Agent, 'name', { value: 'Agent' });
__Agent.defaultMaxSockets = Infinity;
const __agentFamily = ({ family }) => (family === 4 || family === 6 ? `:${family}` : '');
Object.assign(__Agent.prototype, {
  createConnection(...args) { return __tcpConnect(...args); },
  getName(options = {}) {
    return `${options.host || 'localhost'}:${options.port || ''}:${options.localAddress || ''}${__agentFamily(options)}${options.socketPath ? `:${options.socketPath}` : ''}`;
  },
  addRequest(request, options, port, localAddress) {
    if (typeof options === 'string') options = { __proto__: null, host: options, port, localAddress };
    options = __agentTarget(this, request, options);
    const name = this.getName(options), sockets = this.sockets[name] ||= [];
    const socket = __agentTake(this, name);
    if (socket) {
      this.reuseSocket(socket, request);
      __agentAssign(this, request, socket);
      sockets.push(socket);
    } else if (__agentHasRoom(this, name)) {
      this.createSocket(request, options, (error, created) => {
        if (error) request.onSocket(created, error);
        else __agentAssign(this, request, created);
      });
    } else {
      request[__kAgentOptions] = options;
      request[__kAgentScope] = __httpCapture((fn) => fn());
      (this.requests[name] ||= []).push(request);
    }
  },
  createSocket(request, options, callback) {
    options = __agentTarget(this, request, options);
    const timeout = request.timeout || this.options.timeout;
    if (timeout) options.timeout = timeout;
    const name = options._agentKey = this.getName(options);
    options.encoding = null;
    if (this.keepAlive) Object.assign(options, { keepAlive: this.keepAlive, keepAliveInitialDelay: this.keepAliveMsecs });
    let told = false;
    const created = (error, socket) => {
      if (told) return;
      told = true;
      if (error) { callback(error); return; }
      (this.sockets[name] ||= []).push(socket);
      this.totalSocketCount++;
      __agentWatch(this, socket, options);
      callback(null, socket);
    };
    const socket = this.createConnection(options, created);
    if (socket) created(null, socket);
  },
  removeSocket(socket, options) {
    const name = this.getName(options);
    __agentDrop(this.sockets, name, socket);
    if (!socket.writable) __agentDrop(this.freeSockets, name, socket);
    // a request that waited for the room gets a socket of its own
    const next = __agentWaiting(this, name);
    if (!next) return;
    const target = next[__kAgentOptions] ?? options;
    next[__kAgentOptions] = undefined;
    this.createSocket(next, target, (error, created) => {
      if (error) next.onSocket(null, error);
      else created.emit('free');
    });
  },
  // Whether the socket may wait for another request; how long, the server can shorten.
  keepSocketAlive(socket) {
    socket.setKeepAlive(true, this.keepAliveMsecs);
    socket.unref();
    const most = __agentHint(socket) * 1000 - this.agentKeepAliveTimeoutBuffer;
    if (most <= 0) return false;
    const timeout = Math.min(this.options.timeout || 0, most);
    if (socket.timeout !== timeout) socket.setTimeout(timeout);
    return true;
  },
  reuseSocket(socket, request) {
    socket.removeListener('error', __agentFreeError);
    for (const name of ['data', 'end']) socket.removeListener(name, __agentPoisoned);
    request.reusedSocket = true;
    socket.ref();
  },
  destroy() {
    for (const set of [this.freeSockets, this.sockets]) for (const sockets of Object.values(set)) for (const socket of [...sockets]) socket.destroy();
  },
});
// For how many seconds the server said it keeps the connection.
function __agentHint(socket) {
  const hint = /^timeout=(\d+)/.exec(socket._httpMessage?.res?.headers['keep-alive'] ?? '');
  return hint ? Number(hint[1]) : Infinity;
}
const __agentCount = (sets, name) => sets[name]?.length ?? 0;
function __agentHasRoom(agent, name) {
  return __agentCount(agent.freeSockets, name) + __agentCount(agent.sockets, name) < agent.maxSockets && agent.totalSocketCount < agent.maxTotalSockets;
}
// The options of a connection: the agent's own win, and TLS learns the name of the server.
function __agentTarget(agent, request, options) {
  const target = { __proto__: null, ...options, ...agent.options };
  if (target.socketPath) target.path = target.socketPath;
  if (!target.servername && target.servername !== '') target.servername = __agentServerName(target.host, request.getHeader('host'));
  return target;
}
function __agentServerName(host, header) {
  if (header && typeof header !== 'string') throw __httpArgument('options.headers.host', 'of type string', header);
  const name = header ? __agentHeaderName(header) : host;
  return globalThis.__ttIsIP(name) ? '' : name;
}
function __agentHeaderName(header) {
  const [, address] = /^\[([^\]]*)\]/.exec(header) || [];
  return address ?? (header[0] === '[' ? header : header.split(':', 1)[0]);
}
function __agentTake(agent, name) {
  const free = agent.freeSockets[name];
  if (!free) return undefined;
  while (free.length && free[0].destroyed) free.shift();
  const socket = agent.scheduling === 'fifo' ? free.shift() : free.pop();
  if (!free.length) delete agent.freeSockets[name];
  return socket;
}
function __agentAssign(agent, request, socket) {
  request.onSocket(socket);
  if (request.timeout !== undefined && request.timeout !== (agent.options.timeout || 0)) socket.setTimeout(request.timeout);
}
function __agentDrop(sets, name, socket) {
  const at = sets[name]?.indexOf(socket) ?? -1;
  if (at < 0) return;
  sets[name].splice(at, 1);
  if (!sets[name].length) delete sets[name];
}
function __agentWaiting(agent, name) {
  if (agent.requests[name]?.length) return agent.requests[name][0];
  const [other] = Object.keys(agent.requests);
  return other === undefined || agent.sockets[other]?.length ? undefined : agent.requests[other][0];
}
function __agentWatch(agent, socket, options) {
  const listeners = {
    free: () => agent.emit('free', socket, options),
    close() { agent.totalSocketCount--; agent.removeSocket(socket, options); },
    timeout() { if (Object.values(agent.freeSockets).some((free) => free.includes(socket))) socket.destroy(); },
    agentRemove() {
      agent.totalSocketCount--;
      agent.removeSocket(socket, options);
      for (const [name, listener] of Object.entries(listeners)) socket.removeListener(name, listener);
    },
  };
  for (const [name, listener] of Object.entries(listeners)) socket.on(name, listener);
}
function __agentFreeError() { this.destroy(); this.emit('agentRemove'); }
// A socket nobody asked anything has nothing to say: it is not used again.
function __agentPoisoned() { this.destroy(); }
function __agentFree(agent, socket, options) {
  const name = agent.getName(options);
  if (!socket.writable) socket.destroy();
  else if (agent.requests[name]?.length) __agentServeNext(agent, name, socket);
  else if (__agentKeeps(agent, name, socket)) __agentStore(agent, name, socket, options);
  else socket.destroy();
}
function __agentServeNext(agent, name, socket) {
  const waiting = agent.requests[name], next = waiting.shift();
  if (!waiting.length) delete agent.requests[name];
  const inScope = next[__kAgentScope] ?? ((fn) => fn());
  inScope(() => __agentAssign(agent, next, socket));
}
function __agentStore(agent, name, socket, options) {
  (agent.freeSockets[name] ||= []).push(socket);
  socket._httpMessage = null;
  agent.removeSocket(socket, options);
  socket.once('error', __agentFreeError);
  if (socket.readableLength) { socket.destroy(); return; }
  socket.on('end', __agentPoisoned);
  socket.on('data', __agentPoisoned);
}
function __agentKeeps(agent, name, socket) {
  if (!agent.keepAlive || !socket._httpMessage?.shouldKeepAlive) return false;
  const free = __agentCount(agent.freeSockets, name), all = free + __agentCount(agent.sockets, name);
  const room = agent.totalSocketCount <= agent.maxTotalSockets && all <= agent.maxSockets && free < agent.maxFreeSockets;
  return room && agent.keepSocketAlive(socket);
}
// The socket is gone, though its events have not come yet.
function __agentRetire(agent, socket) {
  for (const name of Object.keys(agent.freeSockets)) __agentDrop(agent.freeSockets, name, socket);
  socket.destroy();
}
const __agentGlobalOptions = { keepAlive: true, scheduling: 'lifo', timeout: 5000 };
