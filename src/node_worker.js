// `worker_threads.Worker`. Under Vitest a worker is plain Node: no transforms and no mocks apply
// in it. So each Worker runs in a Node process of its own, which creates the real Worker
// (src/node_worker_child.js) and relays its events over the IPC channel. Values cross in V8's
// serialization format. Memory cannot cross: see __workerUnsupported.
const __workerStates = new WeakMap();
const __workerSlice = 393216;
let __workerCount = 0;
function __workerReset() { __workerCount = 0; }

function __workerUnsupported(part, reason) {
  return Object.assign(new Error('turbo-test: worker_threads.Worker does not support ' + part + ' (' + reason + ')'), { code: 'ERR_WORKER_UNSUPPORTED' });
}
const __workerOwnProcess = 'each worker runs in a Node process of its own';
const __workerUnsendable = [
  [/SharedArrayBuffer/, () => __workerUnsupported('SharedArrayBuffer', __workerOwnProcess + ', so memory cannot be shared and Atomics cannot reach the other side')],
  [/MessagePort/, () => __workerUnsupported('sending a MessagePort', __workerOwnProcess)],
  [/wasm_module/, () => __workerUnsupported('sending a WebAssembly.Module', __workerOwnProcess)],
];
function __workerSendError(message) {
  const known = __workerUnsendable.find(([pattern]) => pattern.test(message));
  return known ? known[1]() : null;
}

// ---- arguments, checked as Node checks them ----
function __workerReceived(value) {
  if (value == null) return ' Received ' + value;
  if (typeof value === 'object') return ' Received an instance of ' + (value.constructor?.name || 'Object');
  if (typeof value === 'function') return ' Received function ' + value.name;
  return ' Received type ' + typeof value + ' (' + (typeof value === 'string' ? "'" + value + "'" : String(value)) + ')';
}
function __workerInvalidType(subject, expected, value) { return __processType('The "' + subject + expected + '.' + __workerReceived(value)); }
function __workerIsUrl(value) { return Boolean(value && typeof value === 'object' && value.href && value.protocol && value.auth === undefined); }
function __workerCoded(Type, code, message) { return Object.assign(new Type(message), { code }); }
function __workerUrlEntry(url, options) {
  if (options.eval) throw __workerCoded(TypeError, 'ERR_INVALID_ARG_VALUE', "The property 'options.eval' must be false when 'filename' is not a string. Received " + options.eval);
  if (url.protocol !== 'file:' && url.protocol !== 'data:') throw __workerCoded(TypeError, 'ERR_INVALID_URL_SCHEME', 'The URL must be of scheme file');
  return { url: url.href };
}
function __workerPathEntry(filename) {
  if (__path.isAbsolute(filename) || /^\.\.?[\\/]/.test(filename)) return { file: __path.resolve(process.cwd(), filename) };
  const wrap = filename.startsWith('file://') ? ' Wrap file:// URLs with `new URL`.' : '';
  throw __workerCoded(TypeError, 'ERR_WORKER_PATH', "The worker script or module filename must be an absolute path or a relative path starting with './' or '../'." + wrap + ' Received "' + filename + '"');
}
function __workerEntry(filename, options) {
  if (__workerIsUrl(filename)) return __workerUrlEntry(filename, options);
  if (typeof filename !== 'string') throw __workerInvalidType('filename" argument', ' must be of type string or an instance of URL', filename);
  return options.eval ? { file: filename } : __workerPathEntry(filename);
}
function __workerList(options, name) {
  const list = options[name];
  if (!list) return undefined;
  if (!Array.isArray(list)) throw __workerInvalidType('options.' + name + '" property', ' must be an instance of Array', list);
  return list.map(String);
}
function __workerEnvironment(env) {
  if (env === __worker_threads.SHARE_ENV) throw __workerUnsupported('env: SHARE_ENV', __workerOwnProcess);
  if (env != null && typeof env !== 'object') throw __workerInvalidType('options.env" property', ' must be of type object or one of undefined, null, or worker_threads.SHARE_ENV', env);
  return Object.fromEntries(Object.entries(env ?? process.env).map(([name, value]) => [name, String(value)]));
}
function __workerName(name) {
  if (name === undefined) return 'WorkerThread';
  if (typeof name !== 'string') throw __workerInvalidType('options.name" property', ' must be of type string', name);
  return name;
}
function __workerLimits(limits) {
  return { maxYoungGenerationSizeMb: -1, maxOldGenerationSizeMb: -1, codeRangeSizeMb: -1, stackSizeMb: 4, ...(typeof limits === 'object' ? limits : null) };
}
function __workerOptions(options) {
  return { eval: Boolean(options.eval), env: __workerEnvironment(options.env), argv: __workerList(options, 'argv'), execArgv: __workerList(options, 'execArgv'),
    resourceLimits: options.resourceLimits, name: __workerName(options.name), stdin: Boolean(options.stdin), trackUnmanagedFds: options.trackUnmanagedFds };
}

// ---- values ----
// The clone throws Node's DataCloneError and detaches the transferred buffers.
function __workerEncode(value, transfer = []) {
  const list = Array.from(transfer);
  if (list.some((item) => item instanceof __NodeMessagePort)) throw __workerUnsupported('sending a MessagePort', __workerOwnProcess);
  try { return Buffer.from(globalThis.__ttV8Serialize(globalThis.__ttStructuredClone(value, list, []))); }
  catch (error) { throw __workerSendError(String(error.message)) || error; }
}
function __workerDecode(bytes) { return globalThis.__ttV8Deserialize(bytes); }
function __workerHide(error, name, value, enumerable = false) { Object.defineProperty(error, name, { value, writable: true, enumerable, configurable: true }); }
function __workerError({ value, type, message, stack, own, cause }) {
  if (!type) return value;
  const error = new globalThis[type](message);
  __workerHide(error, 'stack', stack);
  for (const [name, item] of Object.entries(own)) __workerHide(error, name, item, name !== 'name');
  if (cause) __workerHide(error, 'cause', __workerError(cause));
  return error;
}
function __workerDecodeError(bytes) { return __workerError(__workerDecode(bytes)); }

// ---- the channel: one frame in flight, so that a large value never fills the native queue ----
function __workerSend(state, type, bytes = Buffer.alloc(0)) {
  let at = 0;
  for (; bytes.length - at > __workerSlice; at += __workerSlice) {
    state.frames.push({ type, more: true, part: bytes.subarray(at, at + __workerSlice).toString('base64') });
  }
  state.frames.push({ type, part: bytes.subarray(at).toString('base64') });
  __workerFlush(state);
}
function __workerFlush(state) {
  if (state.sending || !state.frames.length || state.exited) return;
  state.sending = true;
  __asyncChildWrite(state.child, 'send', { message: state.frames.shift() }, () => { state.sending = false; __workerFlush(state); });
}
function __workerReceive(worker, state, frame) {
  state.pieces.push(Buffer.from(frame.part, 'base64'));
  if (frame.more) return;
  const bytes = state.pieces.length === 1 ? state.pieces[0] : Buffer.concat(state.pieces);
  state.pieces = [];
  if (!state.exited) __workerEvents[frame.type](worker, state, bytes);
}
const __workerEvents = {
  online: (worker, state, bytes) => { state.resourceLimits = __workerDecode(bytes); worker.emit('online'); },
  message: (worker, state, bytes) => worker.emit('message', __workerDecode(bytes)),
  messageerror: (worker, state, bytes) => worker.emit('messageerror', __workerDecodeError(bytes)),
  error: (worker, state, bytes) => worker.emit('error', __workerDecodeError(bytes)),
  unsendable: (worker, state, bytes) => { const message = __workerDecode(bytes); worker.emit('error', __workerSendError(message) || new Error(message)); },
  stdout: (worker, state, bytes) => state.stdout.push(bytes),
  stderr: (worker, state, bytes) => state.stderr.push(bytes),
  load: (worker, state, bytes) => { state.load = __workerDecode(bytes); },
  answer: (worker, state, bytes) => __workerAnswer(state, __workerDecode(bytes)),
  exit: (worker, state, bytes) => __workerExit(worker, state, __workerDecode(bytes)),
};
function __workerExit(worker, state, code) {
  if (state.exited) return;
  Object.assign(state, { exited: true, threadId: -1, threadName: null, resourceLimits: {}, frames: [] });
  // the process ends by itself; it holds nothing open meanwhile
  state.child.unref();
  for (const id of state.asked.keys()) __workerAnswer(state, { id, error: __workerNotRunning() });
  state.stdout.push(null); state.stderr.push(null);
  worker.emit('exit', code);
}
// The process ended and did not say that its worker had: a crash, a signal, or
// a Node executable that cannot start.
function __workerLost(worker, state, code, signal) {
  if (state.exited) return;
  const cause = state.failure ? state.failure.message : signal ? 'signal ' + signal : 'code ' + code;
  try { worker.emit('error', __workerCoded(Error, 'ERR_WORKER_INIT_FAILED', 'turbo-test: the Node process of a worker_threads.Worker ended: ' + cause)); }
  finally { __workerExit(worker, state, code || 1); }
}

// ---- the process ----
function __workerSpawn(worker, state) {
  if (!process.execPath) throw __workerUnsupported('running without Node', 'no Node executable was found; set TURBO_NODE_EXECUTABLE');
  // The program goes through stdin: with `-e` it would show in the worker's process.execArgv.
  const child = __spawnAsync(process.execPath, [...process.execArgv, '-'], { stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
  state.child = child;
  child.stdin.on('error', () => {});
  child.stdin.end('(' + __workerChildMain + ')();');
  child.stdout.on('data', (chunk) => process.stdout.write(chunk));
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  child.on('error', (error) => { state.failure = error; });
  child.on('message', (frame) => __workerReceive(worker, state, frame));
  child.on('close', (code, signal) => __workerLost(worker, state, code, signal));
}
function __workerOutput(piped, target) {
  const stream = new __Readable({ read() {} });
  if (piped) stream.on('data', (chunk) => target.write(chunk));
  return stream;
}
function __workerInput(state) {
  return new __Writable({
    write(chunk, encoding, callback) { __workerSend(state, 'stdin', Buffer.from(chunk)); callback(); },
    final(callback) { __workerSend(state, 'stdinEnd'); callback(); },
  });
}
function __workerState(options) {
  return { child: null, frames: [], pieces: [], sending: false, exited: false, failure: null, asked: new Map(), askedCount: 0, load: null,
    threadId: ++__workerCount, threadName: __workerName(options.name), resourceLimits: __workerLimits(options.resourceLimits),
    stdin: null, stdout: __workerOutput(!options.stdout, process.stdout), stderr: __workerOutput(!options.stderr, process.stderr) };
}

// ---- readings ----
function __workerNotRunning() { return __workerCoded(Error, 'ERR_WORKER_NOT_RUNNING', 'Worker instance not running'); }
function __workerAnswer(state, { id, value, error }) {
  const asked = state.asked.get(id);
  state.asked.delete(id);
  if (error) asked.reject(error instanceof Error ? error : __workerError(error)); else asked.resolve(value);
}
function __workerAsk(worker, method, args) {
  const state = __workerStates.get(worker);
  if (state.exited) return Promise.reject(__workerNotRunning());
  return new Promise((resolve, reject) => {
    const id = ++state.askedCount;
    const bytes = __workerEncode({ id, method, args });
    state.asked.set(id, { resolve, reject });
    __workerSend(state, 'ask', bytes);
  });
}
function __workerLoadBetween(now, before) {
  const idle = now.idle - before.idle;
  const active = now.active - before.active;
  return { idle, active, utilization: active / (idle + active) };
}
// A synchronous reading cannot come from another process. The first call returns zeros, as Node
// does for a worker that has not started, and asks the process to report every 100 ms.
function __workerLoad(state, later, earlier) {
  if (later && earlier) return __workerLoadBetween(later, earlier);
  if (!state.load) { state.load = { idle: 0, active: 0, utilization: 0 }; __workerSend(state, 'load'); }
  const started = state.load.idle + state.load.active > 0;
  return later && started ? __workerLoadBetween(state.load, later) : { ...state.load };
}

class __NodeWorker extends __EventEmitter {
  constructor(filename, options = {}) {
    super();
    options ||= {};
    const entry = __workerEntry(filename, options);
    const real = __workerOptions(options);
    if ('workerData' in options) real.workerData = options.workerData;
    const start = __workerEncode({ ...entry, threadId: __workerCount + 1, environmentData: [...__envData], options: real }, options.transferList || []);
    const state = __workerState(options);
    __workerSpawn(this, state);
    __workerStates.set(this, state);
    __workerSend(state, 'start', start);
    if (options.stdin) state.stdin = __workerInput(state);
    this.performance = { eventLoopUtilization: (later, earlier) => __workerLoad(state, later, earlier) };
  }
  postMessage(value, options) {
    const state = __workerStates.get(this);
    const bytes = __workerEncode(value, __portTransferOptions(options));
    if (!state.exited) __workerSend(state, 'message', bytes);
  }
  terminate() {
    const state = __workerStates.get(this);
    if (state.exited) return Promise.resolve();
    this.ref();
    // before everything that waits, as a running worker stops at once; `start` stays first
    const waiting = state.frames.findIndex((frame) => frame.type !== 'start');
    state.frames.splice(waiting < 0 ? state.frames.length : waiting, Infinity, { type: 'terminate', part: '' });
    __workerFlush(state);
    return new Promise((resolve) => this.once('exit', resolve));
  }
  ref() { const state = __workerStates.get(this); if (!state.exited) state.child.ref(); }
  unref() { const state = __workerStates.get(this); if (!state.exited) state.child.unref(); }
  get threadId() { return __workerStates.get(this).threadId; }
  get threadName() { return __workerStates.get(this).threadName; }
  get resourceLimits() { return { ...__workerStates.get(this).resourceLimits }; }
  get stdin() { return __workerStates.get(this).stdin; }
  get stdout() { return __workerStates.get(this).stdout; }
  get stderr() { return __workerStates.get(this).stderr; }
  getHeapStatistics() { return __workerAsk(this, 'getHeapStatistics', []); }
  cpuUsage(previous) { return __workerAsk(this, 'cpuUsage', previous === undefined ? [] : [previous]); }
  getHeapSnapshot() { return Promise.reject(__workerUnsupported('getHeapSnapshot', __workerOwnProcess)); }
  startCpuProfile() { return Promise.reject(__workerUnsupported('startCpuProfile', __workerOwnProcess)); }
  startHeapProfile() { return Promise.reject(__workerUnsupported('startHeapProfile', __workerOwnProcess)); }
  async [Symbol.asyncDispose]() { await this.terminate(); }
}
Object.defineProperty(__NodeWorker, 'name', { value: 'Worker' });
__worker_threads.Worker = __NodeWorker;
