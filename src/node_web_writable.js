// WritableStream with its writer and controller. The states are the standard's: a failure first
// makes the stream 'erroring', and it becomes 'errored' when the write in flight has settled.
let __webWritableOf, __webWriterOf, __webWritableControllerOf;
const __webWritableSlots = () => ({
  object: undefined, state: 'writable', storedError: undefined, writer: undefined, controller: undefined,
  requests: [], writing: undefined, closeRequest: undefined, closing: undefined, pendingAbort: undefined, backpressure: false, finished: undefined,
});
const __webCloseMark = Symbol('close');
// The standard's WritableStreamCloseQueuedOrInFlight.
const __webClosing = (stream) => stream.closeRequest !== undefined || stream.closing !== undefined;
const __webWriteLocked = (stream) => stream.writer !== undefined;
const __webWritableDone = (stream) => stream.state === 'closed' || stream.state === 'errored';
function __webWritableAbort(stream, reason) {
  if (!__webWritableDone(stream)) __webSignalAbort(stream.controller, reason);
  // a listener of the signal may have changed the state
  if (__webWritableDone(stream)) return __webResolved(undefined);
  if (stream.pendingAbort !== undefined) return stream.pendingAbort.deferred.promise;
  const wasErroring = stream.state === 'erroring';
  stream.pendingAbort = { deferred: __webDeferred(), reason: wasErroring ? undefined : reason, wasErroring };
  const { promise } = stream.pendingAbort.deferred;
  if (!wasErroring) __webStartErroring(stream, reason);
  return promise;
}
function __webWritableClose(stream) {
  if (__webWritableDone(stream)) return __webRejected(__webStateError('WritableStream is closed'));
  stream.closeRequest = __webDeferred();
  const { promise } = stream.closeRequest;
  if (__webWriteLocked(stream) && stream.backpressure && stream.state === 'writable') stream.writer.ready.resolve(undefined);
  stream.controller.queue.add(__webCloseMark, 0);
  __webAdvance(stream.controller);
  return promise;
}
const __webDealWithRejection = (stream, error) => { if (stream.state === 'writable') __webStartErroring(stream, error); else __webFinishErroring(stream); };
function __webStartErroring(stream, reason) {
  stream.state = 'erroring';
  stream.storedError = reason;
  if (__webWriteLocked(stream)) __webRejectOrReplace(stream.writer, 'ready', reason);
  if (stream.writing === undefined && stream.closing === undefined && stream.controller.started) __webFinishErroring(stream);
}
function __webFinishErroring(stream) {
  stream.state = 'errored';
  stream.controller.queue.reset();
  for (const request of stream.requests.splice(0)) request.reject(stream.storedError);
  const abort = stream.pendingAbort;
  stream.pendingAbort = undefined;
  if (abort === undefined) { __webRejectClosed(stream); return; }
  if (abort.wasErroring) { abort.deferred.reject(stream.storedError); __webRejectClosed(stream); return; }
  const aborted = stream.controller.abort(abort.reason);
  __webClearWritable(stream.controller);
  __webReact(aborted, () => { abort.deferred.resolve(undefined); __webRejectClosed(stream); },
    (error) => { abort.deferred.reject(error); __webRejectClosed(stream); });
}
// close() and `closed` report the stored error once the stream has failed for good.
function __webRejectClosed(stream) {
  __webSettleFinished(stream);
  if (stream.closeRequest !== undefined) {
    stream.closeRequest.reject(stream.storedError);
    stream.closeRequest = undefined;
  }
  if (__webWriteLocked(stream)) __webRejectDeferred(stream.writer.closed, stream.storedError);
}
function __webFinishClose(stream) {
  stream.closing.resolve(undefined);
  stream.closing = undefined;
  if (stream.state === 'erroring') {
    // too late to fail: the sink has closed
    stream.storedError = undefined;
    if (stream.pendingAbort !== undefined) stream.pendingAbort.deferred.resolve(undefined);
    stream.pendingAbort = undefined;
  }
  stream.state = 'closed';
  __webSettleFinished(stream);
  if (__webWriteLocked(stream)) stream.writer.closed.resolve(undefined);
}
function __webFinishCloseFailed(stream, error) {
  stream.closing.reject(error);
  stream.closing = undefined;
  if (stream.pendingAbort !== undefined) stream.pendingAbort.deferred.reject(error);
  stream.pendingAbort = undefined;
  __webDealWithRejection(stream, error);
}
function __webUpdateBackpressure(stream, backpressure) {
  if (__webWriteLocked(stream) && backpressure !== stream.backpressure) {
    if (backpressure) stream.writer.ready = __webDeferred();
    else stream.writer.ready.resolve(undefined);
  }
  stream.backpressure = backpressure;
}
// ---- controller ----
const __webHasBackpressure = (controller) => controller.highWaterMark - controller.queue.total <= 0;
function __webClearWritable(controller) {
  controller.write = undefined;
  controller.close = undefined;
  controller.abort = undefined;
  controller.size = undefined;
}
// The AbortController is made when somebody asks for the signal: most sinks never do.
function __webSignalAbort(controller, reason) {
  if (controller.aborted !== undefined) return;
  controller.aborted = { reason };
  if (controller.abortController !== undefined) controller.abortController.abort(reason);
}
function __webControllerSignal(controller) {
  if (controller.abortController === undefined) {
    controller.abortController = new globalThis.AbortController();
    if (controller.aborted !== undefined) controller.abortController.abort(controller.aborted.reason);
  }
  return controller.abortController.signal;
}
function __webAdvance(controller) {
  const { stream } = controller;
  if (!controller.started || stream.writing !== undefined) return;
  if (stream.state === 'erroring') { __webFinishErroring(stream); return; }
  if (!controller.queue.length) return;
  const { value } = controller.queue.peek();
  if (value === __webCloseMark) __webRunClose(controller);
  else __webRunWrite(controller, value.chunk);
}
function __webRunClose(controller) {
  const { stream } = controller;
  stream.closing = stream.closeRequest;
  stream.closeRequest = undefined;
  controller.queue.take();
  const closed = controller.close();
  __webClearWritable(controller);
  __webReact(closed, () => __webFinishClose(stream), (error) => __webFinishCloseFailed(stream, error));
}
function __webRunWrite(controller, chunk) {
  const { stream } = controller;
  stream.writing = stream.requests.shift();
  __webReact(controller.write(chunk, controller.object), () => {
    stream.writing.resolve(undefined);
    stream.writing = undefined;
    controller.queue.take();
    if (!__webClosing(stream) && stream.state === 'writable') __webUpdateBackpressure(stream, __webHasBackpressure(controller));
    __webAdvance(controller);
  }, (error) => {
    if (stream.state === 'writable') __webClearWritable(controller);
    stream.writing.reject(error);
    stream.writing = undefined;
    __webDealWithRejection(stream, error);
  });
}
function __webWritableErrorIfNeeded(controller, error) {
  if (controller.stream.state === 'writable') __webWritableError(controller, error);
}
function __webWritableError(controller, error) {
  __webClearWritable(controller);
  __webStartErroring(controller.stream, error);
}
function __webChunkSize(controller, chunk) {
  try { return __webSizeOf(controller, chunk); } catch (error) { __webWritableErrorIfNeeded(controller, error); return 1; }
}
function __webQueueWrite(controller, chunk, size) {
  const { stream } = controller;
  try { controller.queue.add({ chunk }, size); } catch (error) { __webWritableErrorIfNeeded(controller, error); return; }
  if (!__webClosing(stream) && stream.state === 'writable') __webUpdateBackpressure(stream, __webHasBackpressure(controller));
  __webAdvance(controller);
}
const __WebWritableStreamDefaultController = class WritableStreamDefaultController {
  #slots;
  static { __webWritableControllerOf = (value) => (__webIsObject(value) && #slots in value ? value.#slots : undefined); }
  constructor(token, slots) { __webIllegalConstructor(token); this.#slots = slots; slots.object = this; }
  get signal() { return __webControllerSignal(__webSlots(__webWritableControllerOf, this, 'WritableStreamDefaultController')); }
  error(error = undefined) { __webWritableErrorIfNeeded(__webSlots(__webWritableControllerOf, this, 'WritableStreamDefaultController'), error); }
};
__webFinish(__WebWritableStreamDefaultController, ['signal', 'error'], (value) => ({ stream: __webPublic(__webWritableControllerOf(value).stream) }));
function __webSetupWritable(stream, algorithms, highWaterMark, size) {
  const { write, close, abort } = algorithms;
  const controller = { object: undefined, stream, queue: new __WebQueue(), started: false, highWaterMark, size, write, close, abort, abortController: undefined, aborted: undefined };
  new __WebWritableStreamDefaultController(__webInternal, controller);
  stream.controller = controller;
  __webUpdateBackpressure(stream, __webHasBackpressure(controller));
  const started = algorithms.start(controller.object);
  __webReact(__webConverted(started), () => { controller.started = true; __webAdvance(controller); },
    (error) => { controller.started = true; __webDealWithRejection(stream, error); });
}
// The standard's CreateWritableStream, as slots.
function __webCreateWritable(algorithms, highWaterMark, size) {
  const stream = __webWritableSlots();
  new __WebWritableStream(__webInternal, stream);
  __webSetupWritable(stream, algorithms, highWaterMark, size);
  return stream;
}
// ---- writer ----
function __webWriterPromises(stream) {
  if (stream.state === 'writable') {
    const waiting = !__webClosing(stream) && stream.backpressure;
    return { ready: waiting ? __webDeferred() : __webResolvedDeferred(), closed: __webDeferred() };
  }
  if (stream.state === 'erroring') return { ready: __webRejectedDeferred(stream.storedError), closed: __webDeferred() };
  if (stream.state === 'closed') return { ready: __webResolvedDeferred(), closed: __webResolvedDeferred() };
  return { ready: __webRejectedDeferred(stream.storedError), closed: __webRejectedDeferred(stream.storedError) };
}
function __webWriterRelease(writer) {
  const { stream } = writer;
  if (stream === undefined) return;
  const error = __webStateError('Writer has been released');
  __webRejectOrReplace(writer, 'ready', error);
  __webRejectOrReplace(writer, 'closed', error);
  stream.writer = undefined;
  writer.stream = undefined;
}
function __webWriterDesiredSize(stream) {
  if (stream.state === 'errored' || stream.state === 'erroring') return null;
  return stream.state === 'closed' ? 0 : stream.controller.highWaterMark - stream.controller.queue.total;
}
function __webWriterRefusal(writer, stream) {
  if (stream !== writer.stream) return { error: __webStateError('Mismatched WritableStreams') };
  if (stream.state === 'errored') return { error: stream.storedError };
  if (__webClosing(stream) || stream.state === 'closed') return { error: __webStateError('WritableStream is closed') };
  return stream.state === 'erroring' ? { error: stream.storedError } : undefined;
}
function __webWriterWrite(writer, chunk) {
  const { stream } = writer;
  const size = __webChunkSize(stream.controller, chunk);
  const refusal = __webWriterRefusal(writer, stream);
  if (refusal !== undefined) return __webRejected(refusal.error);
  const request = __webDeferred();
  stream.requests.push(request);
  __webQueueWrite(stream.controller, chunk, size);
  return request.promise;
}
// The close of a pipe: a stream that is closing already is no error.
function __webWriterCloseOnce(writer) {
  const { stream } = writer;
  if (__webClosing(stream) || stream.state === 'closed') return __webResolved(undefined);
  return stream.state === 'errored' ? __webRejected(stream.storedError) : __webWritableClose(stream);
}
const __webUnbound = () => __webStateError('Writer is not bound to a WritableStream');
function __webBoundWriter(value) {
  const writer = __webSlots(__webWriterOf, value, 'WritableStreamDefaultWriter');
  if (writer.stream === undefined) throw __webUnbound();
  return writer;
}
const __WebWritableStreamDefaultWriter = class WritableStreamDefaultWriter {
  #slots;
  static { __webWriterOf = (value) => (__webIsObject(value) && #slots in value ? value.#slots : undefined); }
  constructor(stream) {
    const slots = __webWritableOf(stream);
    if (slots === undefined) throw __webTypeError('stream', 'an instance of WritableStream', stream);
    if (__webWriteLocked(slots)) throw __webStateError('WritableStream is locked');
    this.#slots = { object: this, stream: slots, ...__webWriterPromises(slots) };
    slots.writer = this.#slots;
  }
  get closed() {
    const writer = __webWriterOf(this);
    return writer === undefined ? __webRejected(__webThisError('WritableStreamDefaultWriter')) : writer.closed.promise;
  }
  get desiredSize() { return __webWriterDesiredSize(__webBoundWriter(this).stream); }
  get ready() {
    const writer = __webWriterOf(this);
    return writer === undefined ? __webRejected(__webThisError('WritableStreamDefaultWriter')) : writer.ready.promise;
  }
  abort(reason = undefined) { return __webAttempt(() => __webWritableAbort(__webBoundWriter(this).stream, reason)); }
  close() {
    return __webAttempt(() => {
      const { stream } = __webBoundWriter(this);
      if (__webClosing(stream)) throw __webStateError('Failure to close WritableStream');
      return __webWritableClose(stream);
    });
  }
  releaseLock() { __webWriterRelease(__webSlots(__webWriterOf, this, 'WritableStreamDefaultWriter')); }
  write(chunk = undefined) { return __webAttempt(() => __webWriterWrite(__webBoundWriter(this), chunk)); }
};
__webFinish(__WebWritableStreamDefaultWriter, ['closed', 'desiredSize', 'ready', 'abort', 'close', 'releaseLock', 'write'], (value) => {
  const writer = __webWriterOf(value);
  return { stream: __webPublic(writer.stream), close: writer.closed.promise, ready: writer.ready.promise, desiredSize: writer.stream && __webWriterDesiredSize(writer.stream) };
});
// ---- WritableStream ----
function __webSetupSink(stream, sink, strategy) {
  const { highWaterMark, size } = __webStrategy(strategy);
  const abort = __webCallback(sink, 'abort', 'sink');
  const close = __webCallback(sink, 'close', 'sink');
  const start = __webCallback(sink, 'start', 'sink');
  const { type } = sink;
  const write = __webCallback(sink, 'write', 'sink');
  if (type !== undefined) throw __webValueError('type', type, 'is invalid', RangeError);
  __webSetupWritable(stream, {
    start: (controller) => (start === undefined ? undefined : __webApply(start, sink, [controller])),
    write: __webAlgorithm(write, sink), close: __webAlgorithm(close, sink), abort: __webAlgorithm(abort, sink),
  }, highWaterMark ?? 1, size);
}
const __WebWritableStream = class WritableStream {
  #slots;
  static { __webWritableOf = (value) => (__webIsObject(value) && #slots in value ? value.#slots : undefined); }
  constructor(sink = undefined, strategy = undefined) {
    const internal = sink === __webInternal;
    const slots = internal ? strategy : __webWritableSlots();
    this.#slots = slots;
    slots.object = this;
    __webMarkUncloneable(this);
    if (!internal) __webSetupSink(slots, __webUnderlying(sink, 'sink'), strategy);
  }
  get locked() { return __webWriteLocked(__webSlots(__webWritableOf, this, 'WritableStream')); }
  abort(reason = undefined) {
    return __webAttempt(() => {
      const stream = __webSlots(__webWritableOf, this, 'WritableStream');
      if (__webWriteLocked(stream)) throw __webStateError('WritableStream is locked');
      return __webWritableAbort(stream, reason);
    });
  }
  close() {
    return __webAttempt(() => {
      const stream = __webSlots(__webWritableOf, this, 'WritableStream');
      if (__webWriteLocked(stream)) throw __webStateError('WritableStream is locked');
      if (__webClosing(stream)) throw __webStateError('Failure closing WritableStream');
      return __webWritableClose(stream);
    });
  }
  getWriter() {
    __webSlots(__webWritableOf, this, 'WritableStream');
    return new __WebWritableStreamDefaultWriter(this);
  }
};
__webFinish(__WebWritableStream, ['locked', 'abort', 'close', 'getWriter'], (value) => {
  const stream = __webWritableOf(value);
  return { locked: __webWriteLocked(stream), state: stream.state };
});
