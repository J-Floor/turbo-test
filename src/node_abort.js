// events.addAbortListener (Node 20.5.0, 18.18.0; in 22, 24 and 26) and AbortSignal.any (Node
// 20.3.0, 18.17.0; in 22, 24 and 26), so baseline 22 and no flag. With Node's
// argument checks and error codes. Both take a signal by its public surface (`aborted`,
// `reason`, addEventListener), so a signal of any implementation works.
if (!Symbol.dispose) Object.defineProperty(Symbol, 'dispose', { value: Symbol('Symbol.dispose') });
function __abortInstanceError(name, value) {
  const kind = name.includes('.') ? 'property' : 'argument';
  return __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" ${kind} must be an instance of AbortSignal. Received ${__bufferReceived(value)}`);
}
// Node's validateAbortSignal: undefined passes, anything else must be an object with `aborted`
function __validateAbortSignal(signal, name) {
  if (signal === undefined) return;
  if (signal === null || typeof signal !== 'object' || !('aborted' in signal)) throw __abortInstanceError(name, signal);
}
function __abortDisposable(remove) {
  const disposable = Object.create(null);
  disposable[Symbol.dispose] = () => remove();
  return disposable;
}
function __addAbortListener(signal, listener) {
  if (signal === undefined) throw __abortInstanceError('signal', signal);
  __validateAbortSignal(signal, 'signal');
  if (typeof listener !== 'function') {
    throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "listener" argument must be of type function. Received ${__bufferReceived(listener)}`);
  }
  if (signal.aborted) {
    __realJobs.queueMicrotask(() => listener());
    return __abortDisposable(() => {});
  }
  signal.addEventListener('abort', listener, __abortListenOptions);
  return __abortDisposable(() => signal.removeEventListener('abort', listener));
}
// the WebIDL sequence<any> conversion of AbortSignal.any's argument
function __abortSignalList(signals) {
  const object = signals !== null && (typeof signals === 'object' || typeof signals === 'function');
  if (!object || typeof signals[Symbol.iterator] !== 'function') {
    throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Value can not be converted to sequence.');
  }
  return Array.from(signals);
}
function __abortSignalArray(signals) {
  const list = __abortSignalList(signals);
  list.forEach((signal, index) => {
    const name = `signals[${index}]`;
    if (signal === undefined || signal === null) throw __abortInstanceError(name, signal);
    __validateAbortSignal(signal, name);
  });
  return list;
}
// `result` aborts with `source`. A source that itself follows others passes those on. One of
// another implementation is listened to; `result` is then a source too, for signals built on it.
function __followAbortSource(result, source) {
  if (source[__kAborted] === undefined) {
    result[__kSources].add(result);
    source.addEventListener?.('abort', () => __abortNodeSignal(result, source.reason), __abortListenOptions);
    return;
  }
  for (const one of source[__kComposite] ? source[__kSources] : [source]) {
    result[__kSources].add(one);
    (one[__kDependants] ??= new Set()).add(result);
  }
}
function __abortSignalAny(signals) {
  const list = __abortSignalArray(signals);
  const done = list.find((signal) => signal.aborted);
  const result = new __NodeAbortSignal(__kMakeSignal, { composite: true });
  result[__kSources] = new Set();
  if (done) __abortNodeSignal(result, done.reason);
  else for (const source of list) __followAbortSource(result, source);
  return result;
}
if (typeof globalThis.AbortSignal === 'function' && typeof globalThis.AbortSignal.any !== 'function') {
  Object.defineProperty(__abortSignalAny, 'name', { value: 'any', configurable: true });
  Object.defineProperty(globalThis.AbortSignal, 'any', { value: __abortSignalAny, writable: true, configurable: true, enumerable: false });
}
Object.defineProperty(__addAbortListener, 'name', { value: 'addAbortListener', configurable: true });
