// Readable byte streams: the controller, the BYOB reader and the BYOB request.
let __webBytesControllerOf, __webByobRequestOf;
const __webTypedArrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;
const __webViewTypes = new Map();
for (const Type of [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array]) __webViewTypes.set(Type.name, Type);
if (typeof Float16Array === 'function') __webViewTypes.set('Float16Array', Float16Array);
// The constructor and element size of a view; a subclass such as Buffer counts as its typed array.
function __webViewType(view) {
  const Type = __webViewTypes.get(__webApply(__webTypedArrayTag, view, []));
  return Type === undefined ? { Type: DataView, elementSize: 1 } : { Type, elementSize: Type.BYTES_PER_ELEMENT };
}
const __webTransferBuffer = ArrayBuffer.prototype.transfer;
const __webSliceBuffer = ArrayBuffer.prototype.slice;
const __webDetached = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached').get;
const __webTransfer = (buffer) => __webApply(__webTransferBuffer, buffer, []);
const __webIsDetached = (buffer) => __webApply(__webDetached, buffer, []);
const __webCloneBytes = (view) => new Uint8Array(__webApply(__webSliceBuffer, view.buffer, [view.byteOffset, view.byteOffset + view.byteLength]));
const __webIsShared = (buffer) => typeof SharedArrayBuffer === 'function' && buffer instanceof SharedArrayBuffer;
function __webCheckView(view, name) {
  if (!ArrayBuffer.isView(view)) throw __webTypeError(name, 'an instance of Buffer, TypedArray, or DataView', view);
  if (__webIsShared(view.buffer)) throw __webValueError(name, view, 'must not be backed by a SharedArrayBuffer');
}
function __webCheckFilled(view, message) {
  if (view.byteLength === 0 || view.buffer.byteLength === 0) throw __webStateError(message);
}
function __webAutoAllocate(value) {
  if (value === undefined) return undefined;
  const size = __webUnsigned(value, 'source.autoAllocateChunkSize');
  if (size === 0) throw __webValueError('source.autoAllocateChunkSize', value);
  return size;
}
// WebIDL's [EnforceRange] unsigned long long.
function __webUnsigned(value, name) {
  const number = Math.trunc(+value);
  if (!(number >= 0 && number <= Number.MAX_SAFE_INTEGER)) throw __webValueError(name, value);
  return number + 0;
}
// ---- controller operations ----
function __webBytesClose(controller) {
  if (!__webCanEnqueue(controller)) return;
  if (controller.queue.total > 0) { controller.closeRequested = true; return; }
  const [first] = controller.pending;
  if (first !== undefined && first.filled % first.elementSize !== 0) {
    const error = __webStateError('Partial read');
    __webBytesError(controller, error);
    throw error;
  }
  __webClearReadable(controller);
  __webReadableClose(controller.stream);
}
function __webBytesError(controller, error) {
  if (controller.stream.state !== 'readable') return;
  __webClearPending(controller);
  controller.queue.reset();
  __webClearReadable(controller);
  __webReadableError(controller.stream, error);
}
function __webClearPending(controller) {
  __webInvalidateRequest(controller);
  controller.pending = [];
}
function __webInvalidateRequest(controller) {
  if (controller.byobRequest === undefined) return;
  controller.byobRequest.controller = undefined;
  controller.byobRequest.view = null;
  controller.byobRequest = undefined;
}
const __webBytesPush = (controller, buffer, byteOffset, byteLength) => controller.queue.add({ buffer, byteOffset, byteLength }, byteLength);
function __webBytesEnqueue(controller, chunk) {
  if (!__webCanEnqueue(controller)) return;
  const { buffer, byteOffset, byteLength } = chunk;
  if (__webIsDetached(buffer)) throw __webStateError('chunk ArrayBuffer is zero-length or detached');
  const bytes = { buffer: __webTransfer(buffer), byteOffset, byteLength };
  __webReleasePendingHead(controller);
  if (__webHasReader(controller.stream, false)) __webBytesToReader(controller, bytes);
  else {
    __webBytesPush(controller, bytes.buffer, byteOffset, byteLength);
    if (__webHasReader(controller.stream, true)) __webCommitAll(controller.stream, __webFillPending(controller));
  }
  __webPullIfNeeded(controller);
}
// An enqueue() takes over from an open BYOB request, whose buffer moves out of the source's reach.
function __webReleasePendingHead(controller) {
  const [first] = controller.pending;
  if (first === undefined) return;
  if (__webIsDetached(first.buffer)) throw __webStateError('Destination ArrayBuffer is detached');
  __webInvalidateRequest(controller);
  first.buffer = __webTransfer(first.buffer);
  if (first.reader === 'none') __webQueueDetachedHead(controller, first);
}
function __webBytesToReader(controller, { buffer, byteOffset, byteLength }) {
  const { requests } = controller.stream.reader;
  while (requests.length && controller.queue.total > 0) __webFillReadRequest(controller, requests.shift());
  if (!requests.length) { __webBytesPush(controller, buffer, byteOffset, byteLength); return; }
  controller.pending.shift();
  requests.shift().chunk(new Uint8Array(buffer, byteOffset, byteLength));
}
function __webQueueClone(controller, buffer, byteOffset, byteLength) {
  let clone;
  try { clone = __webApply(__webSliceBuffer, buffer, [byteOffset, byteOffset + byteLength]); }
  catch (error) { __webBytesError(controller, error); throw error; }
  __webBytesPush(controller, clone, 0, byteLength);
}
// The bytes a released reader had already received go back to the queue.
function __webQueueDetachedHead(controller, first) {
  if (first.filled > 0) __webQueueClone(controller, first.buffer, first.byteOffset, first.filled);
  __webShiftPending(controller);
}
function __webShiftPending(controller) {
  return controller.pending.shift();
}
function __webFillReadRequest(controller, request) {
  const { buffer, byteOffset, byteLength } = controller.queue.take();
  __webQueueDrained(controller);
  request.chunk(new Uint8Array(buffer, byteOffset, byteLength));
}
function __webQueueDrained(controller) {
  if (controller.queue.total > 0 || !controller.closeRequested) { __webPullIfNeeded(controller); return; }
  __webClearReadable(controller);
  __webReadableClose(controller.stream);
}
// How many bytes the queue gives a descriptor: whole elements once the minimum is reached.
function __webFillPlan(controller, descriptor) {
  const available = Math.min(controller.queue.total, descriptor.byteLength - descriptor.filled);
  const reached = descriptor.filled + available;
  const aligned = reached - (reached % descriptor.elementSize);
  const ready = aligned >= descriptor.minimum;
  return { ready, bytes: ready ? aligned - descriptor.filled : available };
}
function __webFillFromQueue(controller, descriptor) {
  const { queue } = controller;
  const plan = __webFillPlan(controller, descriptor);
  let left = plan.bytes;
  while (left > 0) {
    const entry = queue.peek();
    const head = entry.value;
    const count = Math.min(left, head.byteLength);
    new Uint8Array(descriptor.buffer, descriptor.byteOffset + descriptor.filled, count).set(new Uint8Array(head.buffer, head.byteOffset, count));
    if (head.byteLength === count) queue.take();
    else { head.byteOffset += count; head.byteLength -= count; entry.size -= count; queue.total -= count; }
    descriptor.filled += count;
    left -= count;
  }
  return plan.ready;
}
function __webFillPending(controller) {
  const filled = [];
  while (controller.pending.length && controller.queue.total > 0) {
    if (__webFillFromQueue(controller, controller.pending[0])) filled.push(__webShiftPending(controller));
  }
  return filled;
}
function __webDescriptorView(descriptor) {
  return new descriptor.Type(__webTransfer(descriptor.buffer), descriptor.byteOffset, descriptor.filled / descriptor.elementSize);
}
function __webCommit(stream, descriptor) {
  const request = stream.reader.requests.shift();
  const view = __webDescriptorView(descriptor);
  if (stream.state === 'closed') request.close(view);
  else request.chunk(view);
}
function __webCommitAll(stream, descriptors) {
  for (const descriptor of descriptors) __webCommit(stream, descriptor);
}
// ---- reading into a view ----
function __webPullInto(controller, view, minimum, request) {
  const { Type, elementSize } = __webViewType(view);
  const { byteOffset, byteLength } = view;
  let buffer;
  try { buffer = __webTransfer(view.buffer); } catch (error) { request.error(error); return; }
  const descriptor = { buffer, size: buffer.byteLength, byteOffset, byteLength, filled: 0, minimum: minimum * elementSize, elementSize, Type, reader: 'byob' };
  if (controller.pending.length) __webAwaitPull(controller, descriptor, request);
  else if (controller.stream.state === 'closed') request.close(new Type(buffer, byteOffset, 0));
  else if (controller.queue.total > 0) __webPullIntoQueued(controller, descriptor, request);
  else { __webAwaitPull(controller, descriptor, request); __webPullIfNeeded(controller); }
}
function __webAwaitPull(controller, descriptor, request) {
  controller.pending.push(descriptor);
  controller.stream.reader.requests.push(request);
}
function __webPullIntoQueued(controller, descriptor, request) {
  if (__webFillFromQueue(controller, descriptor)) {
    const view = __webDescriptorView(descriptor);
    __webQueueDrained(controller);
    request.chunk(view);
  } else if (controller.closeRequested) {
    const error = __webStateError('ReadableStream closed');
    __webBytesError(controller, error);
    request.error(error);
  } else { __webAwaitPull(controller, descriptor, request); __webPullIfNeeded(controller); }
}
// ---- answering a BYOB request ----
function __webRespond(controller, written) {
  const [first] = controller.pending;
  if (controller.stream.state === 'closed') {
    if (written !== 0) throw __webValueError('bytesWritten', written);
  } else {
    if (written === 0) throw __webValueError('bytesWritten', written);
    if (first.filled + written > first.byteLength) throw __webValueError('bytesWritten', written, 'is invalid', RangeError);
  }
  first.buffer = __webTransfer(first.buffer);
  __webRespondWith(controller, written);
}
function __webCheckNewView(controller, first, view) {
  if (controller.stream.state === 'closed') {
    if (view.byteLength !== 0) throw __webStateError('View is not zero-length');
  } else if (view.byteLength === 0) throw __webStateError('View is zero-length');
  const misplaced = first.byteOffset + first.filled !== view.byteOffset || first.size !== view.buffer.byteLength;
  if (misplaced || first.filled + view.byteLength > first.byteLength) throw __webValueError('view', view, 'is invalid', RangeError);
}
function __webRespondView(controller, view) {
  const [first] = controller.pending;
  __webCheckNewView(controller, first, view);
  const { byteLength } = view;
  first.buffer = __webTransfer(view.buffer);
  __webRespondWith(controller, byteLength);
}
function __webRespondWith(controller, written) {
  const [first] = controller.pending;
  __webInvalidateRequest(controller);
  if (controller.stream.state === 'closed') __webRespondClosed(controller, first);
  else __webRespondReadable(controller, first, written);
  __webPullIfNeeded(controller);
}
function __webRespondClosed(controller, first) {
  if (first.reader === 'none') __webShiftPending(controller);
  const descriptors = [];
  while (descriptors.length < __webPendingReads(controller.stream, true)) descriptors.push(__webShiftPending(controller));
  __webCommitAll(controller.stream, descriptors);
}
function __webRespondReadable(controller, first, written) {
  first.filled += written;
  if (first.reader === 'none') {
    __webQueueDetachedHead(controller, first);
    __webCommitAll(controller.stream, __webFillPending(controller));
    return;
  }
  if (first.filled < first.minimum) return;
  __webShiftPending(controller);
  const rest = first.filled % first.elementSize;
  if (rest > 0) __webQueueClone(controller, first.buffer, first.byteOffset + first.filled - rest, rest);
  first.filled -= rest;
  const others = __webFillPending(controller);
  __webCommit(controller.stream, first);
  __webCommitAll(controller.stream, others);
}
// ---- the operations both kinds of controller have ----
function __webBytesPull(controller, request) {
  if (controller.queue.total > 0) { __webFillReadRequest(controller, request); return; }
  const size = controller.autoAllocateChunkSize;
  if (size !== undefined) {
    let buffer;
    try { buffer = new ArrayBuffer(size); } catch (error) { request.error(error); return; }
    controller.pending.push({ buffer, size, byteOffset: 0, byteLength: size, filled: 0, minimum: 1, elementSize: 1, Type: Uint8Array, reader: 'default' });
  }
  controller.stream.reader.requests.push(request);
  __webPullIfNeeded(controller);
}
function __webBytesRelease(controller) {
  const [first] = controller.pending;
  if (first === undefined) return;
  first.reader = 'none';
  controller.pending = [first];
}
function __webBytesCancel(controller, reason) {
  __webClearPending(controller);
  return __webCancelAlgorithm(controller, reason);
}
const __webBytesKind = { cancel: __webBytesCancel, pull: __webBytesPull, release: __webBytesRelease, error: __webBytesError, close: __webBytesClose };
function __webByobRequest(controller) {
  const [first] = controller.pending;
  if (controller.byobRequest === undefined && first !== undefined) {
    const view = new Uint8Array(first.buffer, first.byteOffset + first.filled, first.byteLength - first.filled);
    controller.byobRequest = { object: undefined, controller, view };
    new __WebReadableStreamBYOBRequest(__webInternal, controller.byobRequest);
  }
  return controller.byobRequest;
}
const __WebReadableStreamBYOBRequest = class ReadableStreamBYOBRequest {
  #slots;
  static { __webByobRequestOf = (value) => (__webIsObject(value) && #slots in value ? value.#slots : undefined); }
  constructor(token, slots) { __webIllegalConstructor(token); this.#slots = slots; slots.object = this; }
  get view() { return __webSlots(__webByobRequestOf, this, 'ReadableStreamBYOBRequest').view; }
  respond(bytesWritten) {
    const request = __webSlots(__webByobRequestOf, this, 'ReadableStreamBYOBRequest');
    if (arguments.length === 0) throw __codecError(TypeError, 'ERR_MISSING_ARGS', 'The "bytesWritten" argument must be specified');
    const written = __webUnsigned(bytesWritten, 'bytesWritten');
    if (request.controller === undefined) throw __webStateError('This BYOB request has been invalidated');
    if (__webIsDetached(request.view.buffer)) throw __webStateError('Viewed ArrayBuffer is detached');
    __webRespond(request.controller, written);
  }
  respondWithNewView(view) {
    const request = __webSlots(__webByobRequestOf, this, 'ReadableStreamBYOBRequest');
    __webCheckView(view, 'view');
    if (request.controller === undefined) throw __webStateError('This BYOB request has been invalidated');
    if (__webIsDetached(view.buffer)) throw __webStateError('Viewed ArrayBuffer is detached');
    __webRespondView(request.controller, view);
  }
};
__webFinish(__WebReadableStreamBYOBRequest, ['view', 'respond', 'respondWithNewView'], (value) => {
  const request = __webByobRequestOf(value);
  return { view: request.view, controller: __webPublic(request.controller) };
});
const __WebReadableByteStreamController = class ReadableByteStreamController {
  #slots;
  static { __webBytesControllerOf = (value) => (__webIsObject(value) && #slots in value ? value.#slots : undefined); }
  constructor(token, slots) { __webIllegalConstructor(token); this.#slots = slots; slots.object = this; }
  get byobRequest() { return __webPublic(__webByobRequest(__webSlots(__webBytesControllerOf, this, 'ReadableByteStreamController'))) ?? null; }
  get desiredSize() { return __webDesiredSize(__webSlots(__webBytesControllerOf, this, 'ReadableByteStreamController')); }
  close() {
    const controller = __webSlots(__webBytesControllerOf, this, 'ReadableByteStreamController');
    if (!__webCanEnqueue(controller)) throw __webStateError('Controller is already closed');
    __webBytesClose(controller);
  }
  enqueue(chunk) {
    const controller = __webSlots(__webBytesControllerOf, this, 'ReadableByteStreamController');
    __webCheckView(chunk, 'chunk');
    __webCheckFilled(chunk, 'chunk ArrayBuffer is zero-length or detached');
    if (!__webCanEnqueue(controller)) throw __webStateError('Controller is already closed');
    __webBytesEnqueue(controller, chunk);
  }
  error(error = undefined) { __webBytesError(__webSlots(__webBytesControllerOf, this, 'ReadableByteStreamController'), error); }
};
__webFinish(__WebReadableByteStreamController, ['byobRequest', 'desiredSize', 'close', 'enqueue', 'error'], () => ({}));
function __webSetupBytes(stream, algorithms, highWaterMark, autoAllocateChunkSize) {
  const controller = __webControllerSlots(stream, __webBytesKind, algorithms, highWaterMark);
  Object.assign(controller, { pending: [], byobRequest: undefined, autoAllocateChunkSize });
  new __WebReadableByteStreamController(__webInternal, controller);
  stream.controller = controller;
  __webStartReadable(controller, algorithms.start);
}
// Close a stream from its source's side; a read into a view then ends without bytes.
function __webEndStream(controller) {
  controller.close();
  if (controller.byobRequest) controller.byobRequest.respond(0);
}
// The standard's CreateReadableByteStream, as slots.
function __webCreateBytes(algorithms) {
  const stream = __webReadableSlots();
  new __WebReadableStream(__webInternal, stream);
  __webSetupBytes(stream, { start: __webNoop, ...algorithms }, 0, undefined);
  return stream;
}
// read()'s `min`: how many elements the promise waits for.
function __webReadMinimum(view, options) {
  const { min } = __webDictionary(options, 'options');
  if (min === undefined) return 1;
  const count = __webUnsigned(min, 'options.min');
  if (count === 0) throw __webValueError('options.min', min, 'must be greater than 0');
  const [limit, name] = view instanceof DataView ? [view.byteLength, 'byteLength'] : [view.length, 'length'];
  if (count > limit) throw __codecError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "options.min" is out of range. It must be <= view.${name}. Received ${count}`);
  return count;
}
function __webByobRead(reader, view, minimum, request) {
  reader.stream.disturbed = true;
  if (reader.stream.state === 'errored') request.error(reader.stream.storedError);
  else __webPullInto(reader.stream.controller, view, minimum, request);
}
const __WebReadableStreamBYOBReader = class ReadableStreamBYOBReader {
  #slots;
  static { __webByobReaderOf = (value) => (__webIsObject(value) && #slots in value ? value.#slots : undefined); }
  constructor(stream) {
    const slots = __webReadableOf(stream);
    if (slots === undefined) throw __webTypeError('stream', 'an instance of ReadableStream', stream);
    if (__webReadableLocked(slots)) throw __webStateError('ReadableStream is locked');
    if (slots.controller.kind !== __webBytesKind) throw __webValueError('stream', stream, 'must be a byte stream');
    this.#slots = __webReaderAttach(slots, this, true);
  }
  get closed() {
    const reader = __webByobReaderOf(this);
    return reader === undefined ? __webRejected(__webThisError('ReadableStreamBYOBReader')) : reader.closed.promise;
  }
  cancel(reason = undefined) { return __webAttempt(() => __webReaderCancel(__webSlots(__webByobReaderOf, this, 'ReadableStreamBYOBReader'), reason)); }
  read(view, options = undefined) {
    try {
      const reader = __webSlots(__webByobReaderOf, this, 'ReadableStreamBYOBReader');
      __webCheckView(view, 'view');
      const minimum = __webReadMinimum(view, options);
      __webCheckFilled(view, 'View or Viewed ArrayBuffer is zero-length or detached');
      if (reader.stream === undefined) throw __webStateError('The reader is not attached to a stream');
      return __webReadPromise((request) => __webByobRead(reader, view, minimum, request));
    } catch (error) { return __webRejected(error); }
  }
  releaseLock() { __webReaderRelease(__webSlots(__webByobReaderOf, this, 'ReadableStreamBYOBReader')); }
};
__webFinish(__WebReadableStreamBYOBReader, ['closed', 'cancel', 'read', 'releaseLock'], (value) => __webShownReader(__webByobReaderOf(value), 'readIntoRequests'));
