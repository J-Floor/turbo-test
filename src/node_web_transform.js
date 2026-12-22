// TransformStream: a write waits while the readable side is full, and an end of either side
// (close, abort or cancel) runs at most one of flush() and cancel().
let __webTransformOf, __webTransformControllerOf;
function __webSetBackpressure(stream, backpressure) {
  if (stream.changed !== undefined) stream.changed.resolve(undefined);
  stream.changed = __webDeferred();
  stream.backpressure = backpressure;
}
function __webTransformError(stream, error) {
  __webDefaultError(stream.readable.controller, error);
  __webTransformErrorWritable(stream, error);
}
function __webTransformErrorWritable(stream, error) {
  __webClearTransform(stream.controller);
  __webWritableErrorIfNeeded(stream.writable.controller, error);
  // a write that waits for the readable side must see the error
  if (stream.backpressure) __webSetBackpressure(stream, false);
}
function __webClearTransform(controller) {
  controller.transform = undefined;
  controller.flush = undefined;
  controller.cancel = undefined;
}
function __webTransformEnqueue(stream, chunk) {
  const { controller } = stream.readable;
  if (!__webCanEnqueue(controller)) throw __webStateError('Unable to enqueue');
  try { __webDefaultEnqueue(controller, chunk); } catch (error) {
    __webTransformErrorWritable(stream, error);
    throw stream.readable.storedError;
  }
  const backpressure = !__webShouldPull(controller);
  if (backpressure !== stream.backpressure) __webSetBackpressure(stream, true);
}
function __webTransformTerminate(stream) {
  __webDefaultClose(stream.readable.controller);
  __webTransformErrorWritable(stream, __webStateError('TransformStream has been terminated'));
}
// Runs one of the transformer's algorithms. An error, a terminate() or the end of a side clears
// them, and a write, an abort or a cancel that comes later has nothing left to run.
function __webRunTransformer(controller, name, ...args) {
  return controller[name] === undefined ? __webResolved(undefined) : controller[name](...args);
}
function __webPerformTransform(stream, chunk) {
  const { controller } = stream;
  return __webReact(__webRunTransformer(controller, 'transform', chunk, controller.object), undefined, (error) => {
    __webTransformError(stream, error);
    throw error;
  });
}
function __webTransformWrite(stream, chunk) {
  if (!stream.backpressure) return __webPerformTransform(stream, chunk);
  return __webReact(stream.changed.promise, () => {
    if (stream.writable.state === 'erroring') throw stream.writable.storedError;
    return __webPerformTransform(stream, chunk);
  });
}
// Runs the one last algorithm; both sides then share its outcome.
function __webTransformEnd(stream, algorithm, settled, failed) {
  const { controller } = stream;
  if (controller.finished !== undefined) return controller.finished.promise;
  const finished = __webDeferred();
  controller.finished = finished;
  const result = algorithm();
  __webClearTransform(controller);
  __webReact(result, () => {
    try { settled(); finished.resolve(undefined); } catch (error) { __webRejectDeferred(finished, error); }
  }, (error) => { failed(error); __webRejectDeferred(finished, error); });
  return finished.promise;
}
function __webTransformAbort(stream, reason) {
  const readable = stream.readable;
  return __webTransformEnd(stream, () => __webRunTransformer(stream.controller, 'cancel', reason), () => {
    if (readable.state === 'errored') throw readable.storedError;
    __webDefaultError(readable.controller, reason);
  }, (error) => __webDefaultError(readable.controller, error));
}
function __webTransformClose(stream) {
  const readable = stream.readable;
  return __webTransformEnd(stream, () => __webRunTransformer(stream.controller, 'flush', stream.controller.object), () => {
    if (readable.state === 'errored') throw readable.storedError;
    __webDefaultClose(readable.controller);
  }, (error) => __webDefaultError(readable.controller, error));
}
function __webTransformCancel(stream, reason) {
  const { writable } = stream;
  const unblock = () => { if (stream.backpressure) __webSetBackpressure(stream, false); };
  return __webTransformEnd(stream, () => __webRunTransformer(stream.controller, 'cancel', reason), () => {
    if (writable.state === 'errored') throw writable.storedError;
    __webWritableErrorIfNeeded(writable.controller, reason);
    unblock();
  }, (error) => { __webWritableErrorIfNeeded(writable.controller, error); unblock(); });
}
function __webTransformPull(stream) {
  __webSetBackpressure(stream, false);
  return stream.changed.promise;
}
const __WebTransformStreamDefaultController = class TransformStreamDefaultController {
  #slots;
  static { __webTransformControllerOf = (value) => (__webIsObject(value) && #slots in value ? value.#slots : undefined); }
  constructor(token, slots) { __webIllegalConstructor(token); this.#slots = slots; slots.object = this; }
  get desiredSize() { return __webDesiredSize(__webSlots(__webTransformControllerOf, this, 'TransformStreamDefaultController').stream.readable.controller); }
  enqueue(chunk = undefined) { __webTransformEnqueue(__webSlots(__webTransformControllerOf, this, 'TransformStreamDefaultController').stream, chunk); }
  error(reason = undefined) { __webTransformError(__webSlots(__webTransformControllerOf, this, 'TransformStreamDefaultController').stream, reason); }
  terminate() { __webTransformTerminate(__webSlots(__webTransformControllerOf, this, 'TransformStreamDefaultController').stream); }
};
__webFinish(__WebTransformStreamDefaultController, ['desiredSize', 'enqueue', 'error', 'terminate'], (value) => ({ stream: __webPublic(__webTransformControllerOf(value).stream) }));
function __webTransformMembers(transformer) {
  const cancel = __webCallback(transformer, 'cancel', 'transformer');
  const flush = __webCallback(transformer, 'flush', 'transformer');
  const { readableType } = transformer;
  const start = __webCallback(transformer, 'start', 'transformer');
  const transform = __webCallback(transformer, 'transform', 'transformer');
  const { writableType } = transformer;
  if (readableType !== undefined) throw __webValueError('transformer.readableType', readableType, 'is invalid', RangeError);
  if (writableType !== undefined) throw __webValueError('transformer.writableType', writableType, 'is invalid', RangeError);
  return { cancel, flush, start, transform };
}
function __webTransformSides(stream, writableStrategy, readableStrategy, start) {
  const begin = () => start.promise;
  stream.writable = __webCreateWritable({
    start: begin,
    write: (chunk) => __webTransformWrite(stream, chunk),
    close: () => __webTransformClose(stream),
    abort: (reason) => __webTransformAbort(stream, reason),
  }, writableStrategy.highWaterMark ?? 1, writableStrategy.size);
  stream.readable = __webCreateReadable({
    start: begin,
    pull: () => __webTransformPull(stream),
    cancel: (reason) => __webTransformCancel(stream, reason),
  }, readableStrategy.highWaterMark ?? 0, readableStrategy.size);
}
function __webSetupTransform(stream, transformer, writableStrategy, readableStrategy) {
  const members = __webTransformMembers(transformer);
  const start = __webDeferred();
  __webTransformSides(stream, writableStrategy, readableStrategy, start);
  __webSetBackpressure(stream, true);
  const identity = (chunk) => __webAttempt(() => __webTransformEnqueue(stream, chunk));
  stream.controller = {
    object: undefined, stream, finished: undefined,
    transform: members.transform === undefined ? identity : __webAlgorithm(members.transform, transformer),
    flush: __webAlgorithm(members.flush, transformer), cancel: __webAlgorithm(members.cancel, transformer),
  };
  const controller = new __WebTransformStreamDefaultController(__webInternal, stream.controller);
  start.resolve(members.start === undefined ? undefined : __webApply(members.start, transformer, [controller]));
}
const __WebTransformStream = class TransformStream {
  #slots;
  static { __webTransformOf = (value) => (__webIsObject(value) && #slots in value ? value.#slots : undefined); }
  constructor(transformer = undefined, writableStrategy = undefined, readableStrategy = undefined) {
    const source = __webUnderlying(transformer, 'transformer');
    const writable = __webStrategy(writableStrategy);
    const readable = __webStrategy(readableStrategy);
    const slots = { object: this, readable: undefined, writable: undefined, controller: undefined, backpressure: undefined, changed: undefined };
    this.#slots = slots;
    __webMarkUncloneable(this);
    __webSetupTransform(slots, source, writable, readable);
  }
  get readable() { return __webSlots(__webTransformOf, this, 'TransformStream').readable.object; }
  get writable() { return __webSlots(__webTransformOf, this, 'TransformStream').writable.object; }
};
__webFinish(__WebTransformStream, ['readable', 'writable'], (value) => {
  const { readable, writable, backpressure } = __webTransformOf(value);
  return { readable: readable.object, writable: writable.object, backpressure };
});
for (const cls of [__WebReadableStream, __WebReadableStreamDefaultReader, __WebReadableStreamBYOBReader, __WebReadableStreamBYOBRequest, __WebReadableByteStreamController, __WebReadableStreamDefaultController,
  __WebWritableStream, __WebWritableStreamDefaultWriter, __WebWritableStreamDefaultController, __WebTransformStream, __WebTransformStreamDefaultController]) __webDefineGlobal(cls);
