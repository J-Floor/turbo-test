// ReadableStream with its default reader and default controller, and what both kinds of
// controller share. node_web_readable_bytes.js has the byte streams, node_web_readable_ops.js
// tee, pipeTo, from and the async iterator.
let __webReadableOf, __webReaderOf, __webByobReaderOf, __webDefaultControllerOf;
const __webReadableSlots = () => ({ object: undefined, state: 'readable', reader: undefined, storedError: undefined, disturbed: false, controller: undefined, finished: undefined });
const __webReadableLocked = (stream) => stream.reader !== undefined;
const __webHasReader = (stream, byob) => __webReadableLocked(stream) && stream.reader.byob === byob;
const __webPendingReads = (stream, byob) => (__webHasReader(stream, byob) ? stream.reader.requests.length : 0);
function __webReadableCancel(stream, reason) {
  stream.disturbed = true;
  if (stream.state === 'closed') return __webResolved(undefined);
  if (stream.state === 'errored') return __webRejected(stream.storedError);
  __webReadableClose(stream);
  if (__webHasReader(stream, true)) {
    for (const request of stream.reader.requests.splice(0)) request.close(undefined);
  }
  return __webReact(stream.controller.kind.cancel(stream.controller, reason), __webNoop);
}
function __webReadableClose(stream) {
  stream.state = 'closed';
  __webSettleFinished(stream);
  if (!__webReadableLocked(stream)) return;
  stream.reader.closed.resolve(undefined);
  if (stream.reader.byob) return;
  for (const request of stream.reader.requests.splice(0)) request.close();
}
function __webReadableError(stream, error) {
  stream.state = 'errored';
  stream.storedError = error;
  __webSettleFinished(stream);
  if (!__webReadableLocked(stream)) return;
  __webRejectDeferred(stream.reader.closed, error);
  for (const request of stream.reader.requests.splice(0)) request.error(error);
}
// ---- readers ----
function __webReaderClosed(stream) {
  if (stream.state === 'readable') return __webDeferred();
  return stream.state === 'closed' ? __webResolvedDeferred() : __webRejectedDeferred(stream.storedError);
}
function __webReaderAttach(stream, object, byob) {
  if (__webReadableLocked(stream)) throw __webStateError('ReadableStream is locked');
  const reader = { object, stream, byob, requests: [], closed: __webReaderClosed(stream) };
  stream.reader = reader;
  return reader;
}
function __webReaderRelease(reader) {
  const { stream } = reader;
  if (stream === undefined) return;
  __webRejectOrReplace(reader, 'closed', __webStateError('Reader released'));
  stream.controller.kind.release(stream.controller);
  stream.reader = undefined;
  reader.stream = undefined;
  const requests = reader.requests.splice(0);
  if (!requests.length) return;
  const error = __webStateError('Releasing reader');
  for (const request of requests) request.error(error);
}
function __webReaderCancel(reader, reason) {
  if (reader.stream === undefined) return __webRejected(__webStateError('The reader is not attached to a stream'));
  return __webReadableCancel(reader.stream, reason);
}
function __webReaderRead(reader, request) {
  const { stream } = reader;
  stream.disturbed = true;
  if (stream.state === 'closed') request.close();
  else if (stream.state === 'errored') request.error(stream.storedError);
  else stream.controller.kind.pull(stream.controller, request);
}
// The read request behind the promise of a public read().
function __webReadPromise(start) {
  return new __WebPromise((resolve, reject) => start({
    chunk: (value) => resolve({ value, done: false }),
    close: (value) => resolve({ value, done: true }),
    error: reject,
  }));
}
// ---- pulling, for both kinds of controller ----
function __webShouldPull(controller) {
  const { stream } = controller;
  if (!controller.started || controller.closeRequested || stream.state !== 'readable') return false;
  return __webPendingReads(stream, false) > 0 || __webPendingReads(stream, true) > 0 || __webDesiredSize(controller) > 0;
}
function __webPullIfNeeded(controller) {
  if (!__webShouldPull(controller)) return;
  if (controller.pulling) { controller.pullAgain = true; return; }
  controller.pulling = true;
  __webReact(controller.pull(controller.object), () => {
    controller.pulling = false;
    if (!controller.pullAgain) return;
    controller.pullAgain = false;
    __webPullIfNeeded(controller);
  }, (error) => controller.kind.error(controller, error));
}
function __webDesiredSize(controller) {
  const { state } = controller.stream;
  if (state === 'errored') return null;
  return state === 'closed' ? 0 : controller.highWaterMark - controller.queue.total;
}
// Run start() and allow pulls once it has settled; a start() that throws makes the constructor throw.
function __webStartReadable(controller, start) {
  const started = start(controller.object);
  __webReact(__webConverted(started), () => { controller.started = true; __webPullIfNeeded(controller); },
    (error) => controller.kind.error(controller, error));
}
function __webClearReadable(controller) {
  controller.pull = undefined;
  controller.cancel = undefined;
  controller.size = undefined;
}
function __webCancelAlgorithm(controller, reason) {
  controller.queue.reset();
  const result = controller.cancel(reason);
  __webClearReadable(controller);
  return result;
}
// ---- default controller ----
const __webCanEnqueue = (controller) => !controller.closeRequested && controller.stream.state === 'readable';
function __webDefaultClose(controller) {
  if (!__webCanEnqueue(controller)) return;
  controller.closeRequested = true;
  if (controller.queue.length) return;
  __webClearReadable(controller);
  __webReadableClose(controller.stream);
}
function __webDefaultEnqueue(controller, chunk) {
  if (!__webCanEnqueue(controller)) return;
  if (__webPendingReads(controller.stream, false) > 0) controller.stream.reader.requests.shift().chunk(chunk);
  else __webDefaultQueue(controller, chunk);
  __webPullIfNeeded(controller);
}
function __webDefaultQueue(controller, chunk) {
  try { controller.queue.add(chunk, __webSizeOf(controller, chunk)); }
  catch (error) { __webDefaultError(controller, error); throw error; }
}
function __webDefaultError(controller, error) {
  if (controller.stream.state !== 'readable') return;
  controller.queue.reset();
  __webClearReadable(controller);
  __webReadableError(controller.stream, error);
}
function __webDefaultPull(controller, request) {
  if (!controller.queue.length) {
    controller.stream.reader.requests.push(request);
    __webPullIfNeeded(controller);
    return;
  }
  const chunk = controller.queue.take();
  if (controller.closeRequested && !controller.queue.length) {
    __webClearReadable(controller);
    __webReadableClose(controller.stream);
  } else __webPullIfNeeded(controller);
  request.chunk(chunk);
}
// How the shared operations reach the kind of a controller.
const __webDefaultKind = { cancel: __webCancelAlgorithm, pull: __webDefaultPull, release: __webNoop, error: __webDefaultError, close: __webDefaultClose };
const __WebReadableStreamDefaultController = class ReadableStreamDefaultController {
  #slots;
  static { __webDefaultControllerOf = (value) => (__webIsObject(value) && #slots in value ? value.#slots : undefined); }
  constructor(token, slots) { __webIllegalConstructor(token); this.#slots = slots; slots.object = this; }
  get desiredSize() { return __webDesiredSize(__webSlots(__webDefaultControllerOf, this, 'ReadableStreamDefaultController')); }
  close() {
    const controller = __webSlots(__webDefaultControllerOf, this, 'ReadableStreamDefaultController');
    if (!__webCanEnqueue(controller)) throw __webStateError('Controller is already closed');
    __webDefaultClose(controller);
  }
  enqueue(chunk = undefined) {
    const controller = __webSlots(__webDefaultControllerOf, this, 'ReadableStreamDefaultController');
    if (!__webCanEnqueue(controller)) throw __webStateError('Controller is already closed');
    __webDefaultEnqueue(controller, chunk);
  }
  error(error = undefined) { __webDefaultError(__webSlots(__webDefaultControllerOf, this, 'ReadableStreamDefaultController'), error); }
};
__webFinish(__WebReadableStreamDefaultController, ['desiredSize', 'close', 'enqueue', 'error'], () => ({}));
const __webControllerSlots = (stream, kind, algorithms, highWaterMark) => ({
  object: undefined, stream, kind, queue: new __WebQueue(), highWaterMark, size: undefined,
  started: false, closeRequested: false, pulling: false, pullAgain: false, pull: algorithms.pull, cancel: algorithms.cancel,
});
function __webSetupDefault(stream, algorithms, highWaterMark, size) {
  const controller = __webControllerSlots(stream, __webDefaultKind, algorithms, highWaterMark);
  controller.size = size;
  new __WebReadableStreamDefaultController(__webInternal, controller);
  stream.controller = controller;
  __webStartReadable(controller, algorithms.start);
}
// The standard's CreateReadableStream: a stream of the runtime's own algorithms, as slots.
function __webCreateReadable(algorithms, highWaterMark = 1, size = undefined) {
  const stream = __webReadableSlots();
  new __WebReadableStream(__webInternal, stream);
  __webSetupDefault(stream, { start: __webNoop, ...algorithms }, highWaterMark, size);
  return stream;
}
const __WebReadableStreamDefaultReader = class ReadableStreamDefaultReader {
  #slots;
  static { __webReaderOf = (value) => (__webIsObject(value) && #slots in value ? value.#slots : undefined); }
  constructor(stream) {
    const slots = __webReadableOf(stream);
    if (slots === undefined) throw __webTypeError('stream', 'an instance of ReadableStream', stream);
    this.#slots = __webReaderAttach(slots, this, false);
  }
  get closed() {
    const reader = __webReaderOf(this);
    return reader === undefined ? __webRejected(__webThisError('ReadableStreamDefaultReader')) : reader.closed.promise;
  }
  cancel(reason = undefined) { return __webAttempt(() => __webReaderCancel(__webSlots(__webReaderOf, this, 'ReadableStreamDefaultReader'), reason)); }
  read() {
    const reader = __webReaderOf(this);
    if (reader === undefined) return __webRejected(__webThisError('ReadableStreamDefaultReader'));
    if (reader.stream === undefined) return __webRejected(__webStateError('The reader is not attached to a stream'));
    return __webReadPromise((request) => __webReaderRead(reader, request));
  }
  releaseLock() { __webReaderRelease(__webSlots(__webReaderOf, this, 'ReadableStreamDefaultReader')); }
};
const __webShownReader = (reader, requests) => ({ stream: __webPublic(reader.stream), [requests]: reader.requests.length, close: reader.closed.promise });
__webFinish(__WebReadableStreamDefaultReader, ['closed', 'cancel', 'read', 'releaseLock'], (value) => __webShownReader(__webReaderOf(value), 'readRequests'));
// ---- ReadableStream ----
// The members in the order WebIDL reads a dictionary, which a test's getters can observe.
function __webSourceMembers(source) {
  const { autoAllocateChunkSize } = source;
  const cancel = __webCallback(source, 'cancel', 'source');
  const pull = __webCallback(source, 'pull', 'source');
  const start = __webCallback(source, 'start', 'source');
  const { type } = source;
  if (type !== undefined && `${type}` !== 'bytes') throw __webValueError('source.type', type);
  return { autoAllocateChunkSize, start, bytes: type !== undefined, pull: __webAlgorithm(pull, source), cancel: __webAlgorithm(cancel, source) };
}
function __webSetupReadable(stream, source, strategy) {
  const { highWaterMark, size } = __webStrategy(strategy);
  const members = __webSourceMembers(source);
  const start = (controller) => (members.start === undefined ? undefined : __webApply(members.start, source, [controller]));
  const algorithms = { start, pull: members.pull, cancel: members.cancel };
  if (!members.bytes) { __webSetupDefault(stream, algorithms, highWaterMark ?? 1, size); return; }
  if (size !== undefined) throw __webValueError('strategy.size', size, 'is invalid', RangeError);
  __webSetupBytes(stream, algorithms, highWaterMark ?? 0, __webAutoAllocate(members.autoAllocateChunkSize));
}
function __webPipeOptions(options) {
  const dictionary = __webDictionary(options, 'options');
  const preventAbort = Boolean(dictionary.preventAbort);
  const preventCancel = Boolean(dictionary.preventCancel);
  const preventClose = Boolean(dictionary.preventClose);
  const { signal } = dictionary;
  __validateAbortSignal(signal, 'options.signal');
  return { preventAbort, preventCancel, preventClose, signal };
}
function __webPipeStart(source, destination, options) {
  if (__webReadableLocked(source)) throw __webStateError('The ReadableStream is locked');
  if (destination.writer !== undefined) throw __webStateError('The WritableStream is locked');
  return __webPipe(source, destination, options);
}
function __webWritableArgument(value) {
  const slots = __webWritableOf(value);
  if (slots === undefined) throw __webTypeError('transform.writable', 'an instance of WritableStream', value);
  return slots;
}
const __WebReadableStream = class ReadableStream {
  #slots;
  static { __webReadableOf = (value) => (__webIsObject(value) && #slots in value ? value.#slots : undefined); }
  constructor(source = undefined, strategy = undefined) {
    const internal = source === __webInternal;
    const slots = internal ? strategy : __webReadableSlots();
    this.#slots = slots;
    slots.object = this;
    __webMarkUncloneable(this);
    if (!internal) __webSetupReadable(slots, __webUnderlying(source, 'source'), strategy);
  }
  static from(iterable) { return __webReadableFrom(iterable).object; }
  get locked() { return __webReadableLocked(__webSlots(__webReadableOf, this, 'ReadableStream')); }
  cancel(reason = undefined) {
    return __webAttempt(() => {
      const stream = __webSlots(__webReadableOf, this, 'ReadableStream');
      if (__webReadableLocked(stream)) throw __webStateError('ReadableStream is locked');
      return __webReadableCancel(stream, reason);
    });
  }
  getReader(options = undefined) {
    __webSlots(__webReadableOf, this, 'ReadableStream');
    const { mode } = __webDictionary(options, 'options');
    if (mode === undefined) return new __WebReadableStreamDefaultReader(this);
    if (`${mode}` !== 'byob') throw __webValueError('options.mode', mode);
    return new __WebReadableStreamBYOBReader(this);
  }
  pipeThrough(transform, options = undefined) {
    const source = __webSlots(__webReadableOf, this, 'ReadableStream');
    const readable = transform?.readable;
    if (__webReadableOf(readable) === undefined) throw __webTypeError('transform.readable', 'an instance of ReadableStream', readable);
    const destination = __webWritableArgument(transform.writable);
    __webHandled(__webPipeStart(source, destination, __webPipeOptions(options)));
    return readable;
  }
  pipeTo(destination, options = undefined) {
    try {
      const source = __webSlots(__webReadableOf, this, 'ReadableStream');
      return __webPipeStart(source, __webWritableArgument(destination), __webPipeOptions(options));
    } catch (error) { return __webRejected(error); }
  }
  tee() { return __webTee(__webSlots(__webReadableOf, this, 'ReadableStream')).map(__webPublic); }
  values(options = undefined) {
    const stream = __webSlots(__webReadableOf, this, 'ReadableStream');
    return __webIterator(stream, Boolean(__webDictionary(options, 'options').preventCancel));
  }
};
Object.defineProperty(__WebReadableStream.prototype, Symbol.asyncIterator, { value: __WebReadableStream.prototype.values, writable: true, configurable: true });
Object.defineProperty(__WebReadableStream, 'from', { enumerable: true });
__webFinish(__WebReadableStream, ['locked', 'cancel', 'getReader', 'pipeThrough', 'pipeTo', 'tee', 'values'], (value) => {
  const stream = __webReadableOf(value);
  return { locked: __webReadableLocked(stream), state: stream.state, supportsBYOB: stream.controller.kind === __webBytesKind };
});
