// navigator.locks and worker_threads.locks, adapted from Node's lib/internal/locks.js and
// src/node_locks.cc: the locks of the test file. A worker, a Node process of its own here, has others.
(() => {
const key = Symbol('locks');
const illegal = () => __codecError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor');
const invalidThis = (name) => __codecError(TypeError, 'ERR_INVALID_THIS', `Value of "this" must be of type ${name}`);
const refused = (message) => new DOMException(message, 'NotSupportedError');
const aborted = () => new DOMException('The operation was aborted', 'AbortError');
const channels = Object.fromEntries(['start', 'grant', 'miss', 'end'].map((step) => [step, __dc.channel(`locks.request.${step}`)]));
const tell = (step, message) => { if (channels[step].hasSubscribers) channels[step].publish(message); };

class Lock {
  #name;
  #mode;
  constructor(token, name, mode) {
    if (token !== key) throw illegal();
    this.#name = name;
    this.#mode = mode;
  }
  get name() { if (!(#name in this)) throw invalidThis('Lock'); return this.#name; }
  get mode() { if (!(#name in this)) throw invalidThis('Lock'); return this.#mode; }
}

// what is held and what waits, each { name, mode, callback, promise, ifAvailable }
let held = [], waiting = [];
__runtimeBackendResets.push(() => { held = []; waiting = []; });
const shares = (one, other) => one.name !== other.name || (one.mode === 'shared' && other.mode === 'shared');
const free = (request, before) => [...held, ...before].every((other) => shares(request, other));
function release(request) {
  held = held.filter((other) => other !== request);
  grantAll();
}
// a callback without a promise is done at once
function run(request, lock) {
  const { promise } = request;
  const done = (settle) => (value) => { if (lock) release(request); settle(value); };
  let result;
  try { result = request.callback(lock); } catch (error) { done(promise.reject)(error); return; }
  if (result instanceof Promise) result.then(done(promise.resolve), done(promise.reject));
  else done(promise.resolve)(result);
}
function grant(request) {
  waiting = waiting.filter((other) => other !== request);
  held.push(request);
  run(request, new Lock(key, request.name, request.mode));
}
function grantAll() {
  for (const request of [...waiting]) {
    const at = waiting.indexOf(request);
    if (at >= 0 && free(request, waiting.slice(0, at))) grant(request);
  }
}
function steal(request) {
  const stolen = held.filter(({ name }) => name === request.name);
  held = held.filter((other) => !stolen.includes(other));
  for (const { promise } of stolen) promise.reject(aborted());
  waiting.unshift(request);
}
function ask(name, options, callback) {
  const request = { name, mode: options.mode, callback, promise: Promise.withResolvers() };
  if (options.steal) steal(request);
  else if (options.ifAvailable && !free(request, waiting)) { run(request, null); return request.promise.promise; }
  else waiting.push(request);
  grantAll();
  return request.promise.promise;
}

function lockMode(mode = 'exclusive') {
  if (mode !== 'exclusive' && mode !== 'shared') throw __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `mode '${mode}' is not a valid enum value of type LockMode.`);
  return mode;
}
const isObject = (value) => value !== null && typeof value === 'object';
function checkSignal(signal) {
  if (signal === undefined) return;
  if (!isObject(signal)) throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', 'signal is not an object.');
  if (!('aborted' in signal)) throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.signal" property must be an instance of AbortSignal.${__usageReceived(signal)}`);
}
function readOptions(options) {
  const { ifAvailable, mode, signal, steal: stealing } = dictionary(options);
  const read = { ifAvailable: Boolean(ifAvailable), mode: lockMode(mode), signal, steal: Boolean(stealing) };
  checkSignal(signal);
  return read;
}
function dictionary(value) {
  if (value == null || typeof value === 'function') return value ?? {};
  if (typeof value !== 'object') throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Value cannot be converted to a dictionary');
  return value;
}
const rules = [
  [({ name }) => name.startsWith('-'), 'Lock name may not start with hyphen'],
  [({ ifAvailable, steal: stealing }) => ifAvailable && stealing, 'ifAvailable and steal are mutually exclusive'],
  [({ mode, steal: stealing }) => mode !== 'exclusive' && stealing, 'mode: "shared" and steal are mutually exclusive'],
  [({ signal, ifAvailable, steal: stealing }) => signal && (stealing || ifAvailable), 'signal cannot be used with steal or ifAvailable'],
];
function check(name, options) {
  options.signal?.throwIfAborted();
  const broken = rules.find(([breaks]) => breaks({ ...options, name }));
  if (broken) throw refused(broken[1]);
}
// An abort before the lock is there rejects at once; the request then gets the lock and lets it go.
function askUntil(signal, name, options, callback) {
  return new Promise((resolve, reject) => {
    let granted = false;
    const abort = () => { if (!granted) reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    const wrapped = async (lock) => {
      await undefined;
      if (signal.aborted) return undefined;
      granted = true;
      return callback(lock);
    };
    ask(name, options, wrapped).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
function observed(name, mode, callback) {
  return (lock) => {
    tell(lock ? 'grant' : 'miss', { name, mode });
    return callback(lock);
  };
}
class LockManager {
  constructor(token) { if (token !== key) throw illegal(); }
  async request(name, options, callback = undefined) {
    if (callback === undefined) { callback = options; options = undefined; }
    name = `${name}`;
    if (typeof callback !== 'function') throw __argTypeError('callback', 'of type function', callback);
    const read = readOptions(options), { mode, ifAvailable, steal: stealing, signal } = read;
    check(name, read);
    tell('start', { name, mode });
    const end = (error) => tell('end', { name, mode, ifAvailable, steal: stealing, error });
    const wrapped = observed(name, mode, callback);
    try {
      const result = await (signal ? askUntil(signal, name, read, wrapped) : ask(name, read, wrapped));
      end(undefined);
      return result;
    } catch (error) { end(error); throw error; }
  }
  async query() {
    if (!(this instanceof LockManager)) throw invalidThis('LockManager');
    const facts = ({ name, mode }) => ({ name, mode, clientId: `node-${process.pid}-0` });
    return { held: held.map(facts), pending: waiting.map(facts) };
  }
}
for (const [{ prototype }, tag, names] of [[Lock, 'Lock', ['name', 'mode']], [LockManager, 'LockManager', ['request', 'query']]]) {
  for (const name of names) Object.defineProperty(prototype, name, { enumerable: true });
  Object.defineProperty(prototype, Symbol.toStringTag, __hiddenTag(tag));
}
return { locks: new LockManager(key) };
})()
