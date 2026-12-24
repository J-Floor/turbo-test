// stream.compose, Duplex.from and Readable.wrap, after lib/internal/streams/compose.js, duplexify.js
// and readable.js: a part (see runtime_parts.rs).
(() => {
  const call = (slots, name, ...args) => {
    const callback = slots[name];
    slots[name] = null;
    if (callback) callback(...args);
  };
  const abortUnless = (error, slots) => error || (slots.close === null ? error : __abortError());
  const isTransform = (value) => !__isAnyNodeStream(value) && __isWebTransform(value);
  const reads = (value) => (__isAnyNodeStream(value) ? __isStreamReadable(value) : __isWebReadable(value) || isTransform(value));
  const writes = (value) => (__isAnyNodeStream(value) ? __isStreamWritable(value) : __isWebWritable(value) || isTransform(value));

  // the writing side of `stream` is `head`; the callbacks that wait are in `slots`
  function writeInto(stream, head, slots) {
    if (!__isAnyNodeStream(head)) { writeIntoWeb(stream, isTransform(head) ? head.writable : head, slots); return; }
    stream._write = (chunk, encoding, callback) => { if (head.write(chunk, encoding)) callback(); else slots.drain = callback; };
    stream._final = (callback) => { slots.finish = callback; head.end(); };
    head.on('drain', () => call(slots, 'drain'));
  }
  function writeIntoWeb(stream, head, slots) {
    const writer = head.getWriter();
    const whenReady = (callback, run) => writer.ready.then(() => run(), callback);
    stream._write = (chunk, encoding, callback) => { whenReady(callback, () => { writer.write(chunk).catch(__streamNoop); callback(); }); };
    stream._final = (callback) => { whenReady(callback, () => { slots.finish = callback; writer.close().catch(__streamNoop); }); };
  }
  function readFrom(stream, tail) {
    if (!__isAnyNodeStream(tail)) { readFromWeb(stream, isTransform(tail) ? tail.readable : tail); return; }
    stream._read = () => { tail.resume(); };
    tail.on('data', (chunk) => { if (!stream.push(chunk)) tail.pause(); });
    tail.on('end', () => stream.push(null));
  }
  function readFromWeb(stream, tail) {
    const reader = tail.getReader();
    stream._read = async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) { stream.push(null); return; }
          if (!stream.push(value)) return;
        }
      } catch { /* the pipeline reports it */ }
    };
  }
  function checkPlaces(streams, given) {
    const refuse = (at, reason) => { throw __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'streams[${at}]' ${reason}. Received ${__util.inspect(given[at])}`); };
    streams.forEach((stream, at) => {
      if (!__isAnyNodeStream(stream) && !__isWebStream(stream)) return;
      if (at < streams.length - 1 && !reads(stream)) refuse(at, 'must be readable');
      if (at > 0 && !writes(stream)) refuse(at, 'must be writable');
    });
  }
  function compose(...given) {
    if (given.length === 0) throw __codecError(TypeError, 'ERR_MISSING_ARGS', 'The "streams" argument must be specified');
    if (given.length === 1) return from(given[0], 'body');
    const last = given.length - 1;
    const streams = given.map((stream, at) => ((at === 0 || at === last) && typeof stream === 'function' ? from(stream, 'body') : stream));
    checkPlaces(streams, given);
    return joined(streams);
  }
  function joined(streams) {
    const slots = { drain: null, finish: null, close: undefined };
    const head = streams[0];
    let stream, readable = false, writable = false;
    const tail = __pipeline(...streams, (error) => {
      const waiting = slots.close;
      slots.close = null;
      if (waiting) waiting(error);
      else if (error || (!readable && !writable)) stream.destroy(error);
    });
    writable = Boolean(writes(head));
    readable = Boolean(reads(tail));
    stream = new __Duplex({ writableObjectMode: Boolean(head?.writableObjectMode), readableObjectMode: Boolean(tail?.readableObjectMode), writable, readable });
    if (writable) {
      writeInto(stream, head, slots);
      __finished(isTransform(tail) ? tail.readable : tail, () => call(slots, 'finish'));
    }
    if (readable) readFrom(stream, tail);
    stream._destroy = (error, callback) => {
      const failure = abortUnless(error, slots);
      slots.drain = slots.finish = null;
      if (__isAnyNodeStream(tail)) __destroyStream(tail, failure);
      if (slots.close === null) callback(failure);
      else slots.close = callback;
    };
    return stream;
  }

  // A stream of two others: what is written goes to one, and what is read comes from the other.
  function pair({ readable: source, writable: target }) {
    const input = source && typeof source.read !== 'function' ? wrapped(source) : source;
    const readable = Boolean(__isStreamReadable(input)), writable = Boolean(__isStreamWritable(target));
    const slots = { drain: null, finish: null, close: undefined, readable: null };
    const stream = new __Duplex({ readableObjectMode: Boolean(input?.readableObjectMode), writableObjectMode: Boolean(target?.writableObjectMode), readable, writable });
    const ended = (other) => (error) => {
      if (error) __destroyStream(other, error);
      const waiting = slots.close;
      slots.close = null;
      if (waiting) waiting(error);
      else if (error) stream.destroy(error);
    };
    if (writable) {
      __finished(target, ended(input));
      writeInto(stream, target, slots);
      target.on('finish', () => call(slots, 'finish'));
    }
    if (readable) {
      __finished(input, ended(target));
      input.on('readable', () => call(slots, 'readable'));
      input.on('end', () => stream.push(null));
      stream._read = () => {
        for (let chunk = input.read(); chunk !== null; chunk = input.read()) if (!stream.push(chunk)) return;
        slots.readable = stream._read;
      };
    }
    stream._destroy = (error, callback) => {
      const failure = abortUnless(error, slots);
      slots.drain = slots.finish = slots.readable = null;
      if (slots.close === null) { callback(failure); return; }
      slots.close = callback;
      __destroyStream(target, failure);
      __destroyStream(input, failure);
    };
    return stream;
  }

  // the chunks that are written, as the argument of an async function or generator
  function chunksFor(body) {
    const controller = new globalThis.AbortController();
    let next = Promise.withResolvers();
    const give = (item) => { const { resolve } = next; next.resolve = null; resolve(item); };
    async function* chunks() {
      for (;;) {
        const { chunk, done, callback } = await next.promise;
        __realJobs.nextTick(callback);
        if (done) return;
        if (controller.signal.aborted) throw __abortError(controller.signal);
        next = Promise.withResolvers();
        yield chunk;
      }
    }
    return {
      value: body(chunks(), { signal: controller.signal }),
      write: (chunk, encoding, callback) => give({ chunk, done: false, callback }),
      final: (callback) => give({ done: true, callback }),
      destroy(error, callback) {
        controller.abort(error);
        if (next.resolve) give({ done: true, callback: __streamNoop });
        callback(error);
      },
    };
  }
  const returned = (expected, value) => __codecError(TypeError, 'ERR_INVALID_RETURN_VALUE', `Expected ${expected} to be returned from the "body" function but got ${value === undefined ? 'undefined' : `an instance of ${value?.constructor?.name ?? 'Object'}`}.`);
  function fromFunction(body) {
    const { value, write, final, destroy } = chunksFor(body);
    if (__isAnyNodeStream(value) && value._rs && value._ws) return value;
    if (__isAnyIterable(value)) return fromIterable(value, { write, final, destroy });
    if (typeof value?.then !== 'function') throw returned('Iterable, AsyncIterable or AsyncFunction', value);
    let finalized = false;
    const result = Promise.resolve(value).then((given) => {
      if (given != null) throw returned('nully', given);
      if (!finalized) __destroyStream(stream);
    });
    result.catch((error) => __destroyStream(stream, error));
    const stream = new __Duplex({
      objectMode: true, readable: false, write, destroy,
      final(callback) {
        finalized = true;
        final(() => result.then(() => __realJobs.nextTick(callback, null), (error) => __realJobs.nextTick(callback, error)));
      },
    });
    return stream;
  }
  function fromPromise(promise) {
    const stream = new __Duplex({ objectMode: true, writable: false, read() {} });
    promise.then((value) => {
      if (value != null) stream.push(value);
      stream.push(null);
    }, (error) => __destroyStream(stream, error));
    return stream;
  }
  const fromIterable = (iterable, options) => __readableFrom(iterable, options, __Duplex);
  function fromNode(body) {
    if (body._rs && body._ws) return body;
    return pair(__pipelineReads(body) ? { readable: body } : { writable: body });
  }
  const isObject = (value) => typeof value === 'object' && value !== null;
  function fromHalves({ readable, writable }) {
    if (__isWebReadable(readable) && __isWebWritable(writable)) return __Duplex.fromWeb({ readable, writable });
    const half = (side) => (side ? (__isAnyNodeStream(side) ? side : from(side, 'body')) : undefined);
    return pair({ readable: half(readable), writable: half(writable) });
  }
  const FORMS = [
    [__isAnyNodeStream, fromNode],
    [__isWebReadable, (body) => pair({ readable: __Readable.fromWeb(body) })],
    [__isWebWritable, (body) => pair({ writable: __Writable.fromWeb(body) })],
    [(body) => typeof body === 'function', fromFunction],
    [(body) => body instanceof globalThis.Blob, (body) => fromPromise(body.arrayBuffer())],
    [__isAnyIterable, (body) => fromIterable(body, { writable: false })],
    [(body) => isObject(body?.writable) || isObject(body?.readable), fromHalves],
    [(body) => typeof body?.then === 'function', fromPromise],
  ];
  function from(body, name) {
    const form = FORMS.find(([accepts]) => accepts(body));
    if (form) return form[1](body);
    throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" argument must be of type function or an instance of Blob, ReadableStream, WritableStream, Stream, Iterable, AsyncIterable, or Promise or { readable, writable } pair.${__usageReceived(body)}`);
  }

  // The chunks of a stream of the old kind, which has events and perhaps pause() and resume().
  function wrap(stream) {
    let paused = false;
    stream.on('data', (chunk) => {
      if (this.push(chunk) || !stream.pause) return;
      paused = true;
      stream.pause();
    });
    stream.on('end', () => this.push(null));
    stream.on('error', (error) => __streamErrorOrDestroy(this, error));
    for (const event of ['close', 'destroy']) stream.on(event, () => this.destroy());
    this._read = () => {
      if (!paused || !stream.resume) return;
      paused = false;
      stream.resume();
    };
    for (const name of Object.keys(stream)) if (this[name] === undefined && typeof stream[name] === 'function') this[name] = stream[name].bind(stream);
    return this;
  }
  const wrapped = (source, options) => new __Readable({
    objectMode: source.readableObjectMode ?? source.objectMode ?? true, ...options,
    destroy(error, callback) { __destroyStream(source, error); callback(error); },
  }).wrap(source);
  return { compose, from: (body) => from(body, 'body'), wrap, wrapped };
})()
