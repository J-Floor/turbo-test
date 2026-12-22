// The operations on whole readable streams: tee, pipeTo, ReadableStream.from and async iteration.
// ---- tee ----
// What the two branches of a tee share: who cancelled, and the one cancel of the source.
function __webTeeState(stream) {
  return { stream, reader: undefined, reading: false, again: [false, false], cancelled: [false, false], reasons: [undefined, undefined], branches: [], done: __webDeferred() };
}
function __webTeeCancel(tee, index, reason) {
  tee.cancelled[index] = true;
  tee.reasons[index] = reason;
  if (tee.cancelled[1 - index]) tee.done.resolve(__webReadableCancel(tee.stream, [...tee.reasons]));
  return tee.done.promise;
}
const __webTeeFinish = (tee) => { if (!tee.cancelled[0] || !tee.cancelled[1]) tee.done.resolve(undefined); };
const __webTeeOpen = (tee) => [0, 1].filter((index) => !tee.cancelled[index]).map((index) => tee.branches[index].controller);
// An error of the source reaches both branches while `reader` is still the one in use.
function __webTeeForwardError(tee, reader) {
  __webReact(reader.closed.promise, undefined, (error) => {
    if (tee.reader !== reader) return;
    for (const branch of tee.branches) branch.controller.kind.error(branch.controller, error);
    __webTeeFinish(tee);
  });
}
function __webTeeAgain(tee, pull) {
  tee.reading = false;
  const index = tee.again.indexOf(true);
  if (index >= 0) pull(index);
}
function __webTeeDefault(stream) {
  const tee = __webTeeState(stream);
  const pull = () => {
    if (tee.reading) { tee.again[0] = true; return __webResolved(undefined); }
    tee.reading = true;
    __webReaderRead(tee.reader, {
      // a microtask later, as the standard says: the branches may pull again from inside enqueue
      chunk: (chunk) => __webMicrotask(() => {
        tee.again[0] = false;
        for (const controller of __webTeeOpen(tee)) __webDefaultEnqueue(controller, chunk);
        __webTeeAgain(tee, pull);
      }),
      close: () => {
        tee.reading = false;
        for (const controller of __webTeeOpen(tee)) __webDefaultClose(controller);
        __webTeeFinish(tee);
      },
      error: () => { tee.reading = false; },
    });
    return __webResolved(undefined);
  };
  tee.reader = __webReaderOf(new __WebReadableStreamDefaultReader(stream.object));
  tee.branches = [0, 1].map((index) => __webCreateReadable({ pull, cancel: (reason) => __webTeeCancel(tee, index, reason) }));
  __webTeeForwardError(tee, tee.reader);
  return tee.branches;
}
// A byte tee reads into the view of the branch that asked, and with a default reader without one.
function __webTeeReader(tee, byob) {
  if (tee.reader !== undefined && tee.reader.byob === byob) return tee.reader;
  if (tee.reader !== undefined) __webReaderRelease(tee.reader);
  tee.reader = byob ? __webByobReaderOf(new __WebReadableStreamBYOBReader(tee.stream.object)) : __webReaderOf(new __WebReadableStreamDefaultReader(tee.stream.object));
  __webTeeForwardError(tee, tee.reader);
  return tee.reader;
}
// The copy for the second branch; without memory for it both branches fail and the source is cancelled.
function __webTeeClone(tee, chunk) {
  try { return __webCloneBytes(chunk); } catch (error) {
    for (const branch of tee.branches) __webBytesError(branch.controller, error);
    tee.done.resolve(__webReadableCancel(tee.stream, error));
    return undefined;
  }
}
const __webTeeAnswerEmpty = (controller) => { if (controller.pending.length) __webRespond(controller, 0); };
function __webTeeReadDefault(tee, pull) {
  __webReaderRead(__webTeeReader(tee, false), {
    chunk: (chunk) => __webMicrotask(() => {
      tee.again = [false, false];
      const open = __webTeeOpen(tee);
      const second = open.length === 2 ? __webTeeClone(tee, chunk) : chunk;
      if (second === undefined) return;
      open.forEach((controller, index) => __webBytesEnqueue(controller, index === 1 ? second : chunk));
      __webTeeAgain(tee, pull);
    }),
    close: () => {
      tee.reading = false;
      for (const controller of __webTeeOpen(tee)) __webBytesClose(controller);
      for (const branch of tee.branches) __webTeeAnswerEmpty(branch.controller);
      __webTeeFinish(tee);
    },
    error: () => { tee.reading = false; },
  });
}
function __webTeeReadInto(tee, pull, view, index) {
  const asked = tee.branches[index].controller;
  const other = tee.branches[1 - index].controller;
  __webByobRead(__webTeeReader(tee, true), view, 1, {
    chunk: (chunk) => __webMicrotask(() => {
      tee.again = [false, false];
      const copy = tee.cancelled[1 - index] ? null : __webTeeClone(tee, chunk);
      if (copy === undefined) return;
      if (!tee.cancelled[index]) __webRespondView(asked, chunk);
      if (copy !== null) __webBytesEnqueue(other, copy);
      __webTeeAgain(tee, pull);
    }),
    close: (chunk) => {
      tee.reading = false;
      if (!tee.cancelled[index]) __webBytesClose(asked);
      if (!tee.cancelled[1 - index]) __webBytesClose(other);
      if (chunk !== undefined) __webTeeCloseViews(tee, index, chunk);
      __webTeeFinish(tee);
    },
    error: () => { tee.reading = false; },
  });
}
function __webTeeCloseViews(tee, index, chunk) {
  if (!tee.cancelled[index]) __webRespondView(tee.branches[index].controller, chunk);
  if (!tee.cancelled[1 - index]) __webTeeAnswerEmpty(tee.branches[1 - index].controller);
}
function __webTeeBytes(stream) {
  const tee = __webTeeState(stream);
  const pull = (index) => {
    if (tee.reading) { tee.again[index] = true; return __webResolved(undefined); }
    tee.reading = true;
    const request = __webByobRequest(tee.branches[index].controller);
    if (request === undefined) __webTeeReadDefault(tee, pull);
    else __webTeeReadInto(tee, pull, request.view, index);
    return __webResolved(undefined);
  };
  __webTeeReader(tee, false);
  tee.branches = [0, 1].map((index) => __webCreateBytes({ pull: () => pull(index), cancel: (reason) => __webTeeCancel(tee, index, reason) }));
  return tee.branches;
}
const __webTee = (stream) => (stream.controller.kind === __webBytesKind ? __webTeeBytes(stream) : __webTeeDefault(stream));
// ---- pipeTo ----
// The writes that the destination has not finished, including one that a chunk just started.
function __webPipeSettled(pipe) {
  const { write } = pipe;
  return __webReact(write, () => (pipe.write === write ? undefined : __webPipeSettled(pipe)));
}
function __webPipeFinish(pipe, failure) {
  __webWriterRelease(pipe.writer);
  __webReaderRelease(pipe.reader);
  if (pipe.signal !== undefined) pipe.signal.removeEventListener('abort', pipe.abort);
  if (failure === undefined) pipe.done.resolve(undefined);
  else pipe.done.reject(failure.error);
}
// `failure` is { error } or undefined; `action` runs once every chunk already read is written.
function __webPipeShutdown(pipe, failure, action) {
  if (pipe.stopping) return;
  pipe.stopping = true;
  const act = () => {
    if (action === undefined) { __webPipeFinish(pipe, failure); return; }
    __webReact(action(), () => __webPipeFinish(pipe, failure), (error) => __webPipeFinish(pipe, { error }));
  };
  if (pipe.destination.state !== 'writable' || __webClosing(pipe.destination)) act();
  else __webReact(__webPipeSettled(pipe), act);
}
function __webPipeAbort(pipe) {
  const { source, destination, signal, options } = pipe;
  const error = signal.reason;
  const actions = [];
  if (!options.preventAbort) actions.push(() => (destination.state === 'writable' ? __webWritableAbort(destination, error) : undefined));
  if (!options.preventCancel) actions.push(() => (source.state === 'readable' ? __webReadableCancel(source, error) : undefined));
  __webPipeShutdown(pipe, { error }, () => __WebPromise.all(actions.map((action) => action())));
}
function __webPipeSourceFailed(pipe, error) {
  const abort = () => __webWritableAbort(pipe.destination, error);
  __webPipeShutdown(pipe, { error }, pipe.options.preventAbort ? undefined : abort);
}
function __webPipeDestinationFailed(pipe, error) {
  const cancel = () => __webReadableCancel(pipe.source, error);
  __webPipeShutdown(pipe, { error }, pipe.options.preventCancel ? undefined : cancel);
}
function __webPipeSourceClosed(pipe) {
  const close = () => __webWriterCloseOnce(pipe.writer);
  __webPipeShutdown(pipe, undefined, pipe.options.preventClose ? undefined : close);
}
// One turn: wait until the destination wants a chunk, read it and start its write. The write runs
// a microtask after the read, so that enqueue() never calls the sink itself.
function __webPipeStep(pipe) {
  if (pipe.stopping) return __webResolved(true);
  return __webReact(pipe.writer.ready.promise, () => (pipe.stopping ? true : new __WebPromise((resolve, reject) => __webReaderRead(pipe.reader, {
    chunk: (chunk) => {
      pipe.write = __webReact(__webResolved(undefined), () => {
        const written = __webWriterWrite(pipe.writer, chunk);
        resolve(false);
        return written;
      });
      __webHandled(pipe.write);
      pipe.write = __webReact(pipe.write, undefined, __webNoop);
    },
    close: () => resolve(true),
    error: reject,
  }))));
}
function __webPipeLoop(pipe) {
  __webReact(__webPipeStep(pipe), (done) => { if (!done) __webPipeLoop(pipe); }, __webNoop);
}
// The states the standard checks first, in its order; false when the pipe is already stopping.
function __webPipeCheck(pipe) {
  const { source, destination } = pipe;
  if (source.state === 'errored') __webPipeSourceFailed(pipe, source.storedError);
  else __webHandled(__webReact(pipe.reader.closed.promise, undefined, (error) => __webPipeSourceFailed(pipe, error)));
  if (destination.state === 'errored') __webPipeDestinationFailed(pipe, destination.storedError);
  else __webHandled(__webReact(pipe.writer.closed.promise, undefined, (error) => __webPipeDestinationFailed(pipe, error)));
  if (source.state === 'closed') __webPipeSourceClosed(pipe);
  else __webReact(pipe.reader.closed.promise, () => __webPipeSourceClosed(pipe), __webNoop);
  if (__webClosing(destination) || destination.state === 'closed') __webPipeDestinationFailed(pipe, __webStateError('Destination WritableStream is closed'));
}
function __webPipe(source, destination, options) {
  const { signal } = options;
  const reader = __webReaderOf(new __WebReadableStreamDefaultReader(source.object));
  const writer = __webWriterOf(new __WebWritableStreamDefaultWriter(destination.object));
  source.disturbed = true;
  const pipe = { source, destination, options, signal, reader, writer, stopping: false, write: __webResolved(undefined), done: __webDeferred(), abort: undefined };
  if (signal !== undefined) {
    pipe.abort = () => __webPipeAbort(pipe);
    if (signal.aborted) { pipe.abort(); return pipe.done.promise; }
    signal.addEventListener('abort', pipe.abort);
  }
  __webPipeCheck(pipe);
  __webPipeLoop(pipe);
  return pipe.done.promise;
}
// ---- ReadableStream.from ----
function __webIteratorObject(iterator) {
  if (!__webIsObject(iterator)) throw __webStateError('The iterator method must return an object');
  return iterator;
}
const __webNotIterable = (value) => __codecError(TypeError, 'ERR_ARG_NOT_ITERABLE', `${__webShown(value)} must be iterable`);
// The async iterator of a value; a sync one is wrapped so that its values are awaited.
function __webAsyncIterator(value) {
  if (value === undefined || value === null) throw __webNotIterable(value);
  const asyncMethod = value[Symbol.asyncIterator];
  if (asyncMethod !== undefined && asyncMethod !== null) return __webBoundIterator(value, asyncMethod);
  const method = value[Symbol.iterator];
  if (typeof method !== 'function') throw __webNotIterable(value);
  return __webFromSync(__webBoundIterator(value, method));
}
function __webBoundIterator(value, method) {
  if (typeof method !== 'function') throw __webNotIterable(value);
  const iterator = __webIteratorObject(__webApply(method, value, []));
  const { next } = iterator;
  return { next: () => __webApply(next, iterator, []), getReturn: () => iterator.return, iterator };
}
function __webSyncResult(result) {
  if (!__webIsObject(result)) throw __webStateError('The iterator result must be an object');
  const { done, value } = result;
  return __webReact(__webResolved(value), (settled) => ({ done, value: settled }));
}
function __webFromSync(source) {
  return {
    next: () => __webSyncResult(source.next()),
    getReturn: () => {
      const method = source.getReturn();
      if (method === undefined || method === null) return undefined;
      return (reason) => __webSyncResult(__webApply(method, source.iterator, [reason]));
    },
    iterator: undefined,
  };
}
function __webFromCancel(source, reason) {
  return __webAttempt(() => {
    const method = source.getReturn();
    if (method === undefined || method === null) return undefined;
    return __webReact(__webResolved(__webApply(method, source.iterator, [reason])), (result) => {
      if (!__webIsObject(result)) throw __webStateError('The promise returned by the iterator.return() method must fulfill with an object');
    });
  });
}
function __webReadableFrom(iterable) {
  const source = __webAsyncIterator(iterable);
  const stream = __webCreateReadable({
    pull: () => __webReact(__webAttempt(source.next), (result) => {
      if (!__webIsObject(result)) throw __webStateError('The promise returned by the iterator.next() method must fulfill with an object');
      if (result.done) __webDefaultClose(stream.controller);
      else __webDefaultEnqueue(stream.controller, result.value);
    }),
    cancel: (reason) => __webFromCancel(source, reason),
  }, 0);
  return stream;
}
// ---- async iteration ----
function __webIteratorNext(state) {
  if (state.finished) return __webResolved({ value: undefined, done: true });
  const end = () => { state.finished = true; __webReaderRelease(state.reader); };
  const read = new __WebPromise((resolve, reject) => __webReaderRead(state.reader, {
    chunk: (value) => resolve({ value, done: false }),
    close: () => { end(); resolve({ value: undefined, done: true }); },
    error: (error) => { end(); reject(error); },
  }));
  // WebIDL settles next() one reaction after the read, which gives the source its turn to pull
  return __webReact(read, (result) => result);
}
function __webIteratorReturn(state, value) {
  const result = { value, done: true };
  if (state.finished) return __webResolved(result);
  state.finished = true;
  const cancelled = state.preventCancel ? __webResolved(undefined) : __webReaderCancel(state.reader, value);
  __webReaderRelease(state.reader);
  return __webReact(cancelled, () => result);
}
// next() and return() run one after the other, whatever the earlier ones came to.
function __webIteratorQueue(state, step) {
  state.ongoing = state.ongoing === undefined ? step() : __webReact(state.ongoing, step, step);
  return state.ongoing;
}
const __webIterators = new WeakMap();
const __webIteratorMethod = (iterator, step) => {
  const state = __webIterators.get(iterator);
  return state === undefined ? __webRejected(__webThisError('ReadableStreamAsyncIterator')) : __webIteratorQueue(state, () => step(state));
};
const __webIteratorPrototype = Object.setPrototypeOf({
  next() { return __webIteratorMethod(this, __webIteratorNext); },
  return(value) { return __webIteratorMethod(this, (state) => __webIteratorReturn(state, value)); },
}, Object.getPrototypeOf(Object.getPrototypeOf(async function* () {}).prototype));
function __webIterator(stream, preventCancel) {
  const reader = __webReaderOf(new __WebReadableStreamDefaultReader(stream.object));
  const iterator = Object.create(__webIteratorPrototype);
  __webMarkUncloneable(iterator);
  __webIterators.set(iterator, { reader, preventCancel, finished: false, ongoing: undefined });
  return iterator;
}
