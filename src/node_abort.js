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
  signal.addEventListener('abort', listener, { once: true });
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
// the result follows the first source to abort and lets go of the others when it does
function __abortSignalAny(signals) {
  const list = __abortSignalArray(signals);
  const controller = new globalThis.AbortController();
  const done = list.find((signal) => signal.aborted);
  if (done) {
    controller.abort(done.reason);
    return controller.signal;
  }
  const removers = [];
  for (const source of list) {
    const onAbort = () => { removers.forEach((remove) => remove()); controller.abort(source.reason); };
    if (typeof source.addEventListener !== 'function') continue;
    source.addEventListener('abort', onAbort, { once: true });
    removers.push(() => source.removeEventListener('abort', onAbort));
  }
  return controller.signal;
}
if (typeof globalThis.AbortSignal === 'function' && typeof globalThis.AbortSignal.any !== 'function') {
  Object.defineProperty(__abortSignalAny, 'name', { value: 'any', configurable: true });
  Object.defineProperty(globalThis.AbortSignal, 'any', { value: __abortSignalAny, writable: true, configurable: true, enumerable: false });
}
Object.defineProperty(__addAbortListener, 'name', { value: 'addAbortListener', configurable: true });
