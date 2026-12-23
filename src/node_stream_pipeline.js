// stream.pipeline and stream/promises' pipeline for every kind of step, after Node v24's
// lib/internal/streams/pipeline.js (MIT): Node streams, web streams, functions, iterables and
// promises. Node streams alone, without options, go through __pipelineRun of node_streams.js.
const __pipelineHas = (value, name) => typeof value?.[name] === 'function';
const __isAnyNodeStream = (value) => Boolean(value) && (__isNodeStream(value) || (__pipelineHas(value, 'on') && (__pipelineHas(value, 'pipe') || __pipelineHas(value, 'write'))));
const __pipelineReads = (value) => __isAnyNodeStream(value) && Boolean(value._rs || !value._ws);
// By their methods, as Node tells them: a CompressionStream, a TextDecoderStream or any object with
// a readable and a writable side is a transform, and a polyfill's stream is a stream.
const __isWebReadable = (value) => !__isAnyNodeStream(value) && ['pipeThrough', 'getReader', 'cancel'].every((name) => __pipelineHas(value, name));
const __isWebWritable = (value) => !__isAnyNodeStream(value) && ['getWriter', 'abort'].every((name) => __pipelineHas(value, name));
const __isWebTransform = (value) => Boolean(value) && !__isAnyNodeStream(value) && typeof value.readable === 'object' && typeof value.writable === 'object';
const __isWebStream = (value) => __isWebReadable(value) || __isWebWritable(value) || __isWebTransform(value);
const __isAsyncIterable = (value) => __pipelineHas(value, Symbol.asyncIterator);
const __isAnyIterable = (value) => __isAsyncIterable(value) || __pipelineHas(value, Symbol.iterator);
const __pipelineReturnError = (expected, name, value) => __codecError(TypeError, 'ERR_INVALID_RETURN_VALUE', `Expected ${expected} to be returned from the "${name}" function but got ${__bufferReceived(value)}.`);
const __pipelineDestroyed = () => __streamError('ERR_STREAM_DESTROYED', 'Cannot call pipe after a stream was destroyed');
// ---- the end of a pipeline ----
function __pipelineNewRun(callback, options) {
  const controller = new globalThis.AbortController();
  return { callback, end: options.end !== false, controller, signal: controller.signal, outer: options.signal, pending: 0, error: undefined, value: undefined, destroys: [], cleanups: [], release: __streamNoop, called: false };
}
// A premature close or an abort gives way to the error that explains it.
const __pipelineVague = (error) => !error || error.code === 'ERR_STREAM_PREMATURE_CLOSE' || error.name === 'AbortError';
function __pipelineSettle(run, error, final) {
  if (error && __pipelineVague(run.error)) run.error = error;
  if (!run.error && !final) return;
  while (run.destroys.length) run.destroys.shift()(run.error);
  run.release();
  run.controller.abort();
  if (final) __pipelineReport(run);
}
function __pipelineReport(run) {
  if (run.called) return;
  run.called = true;
  if (!run.error) run.cleanups.forEach((cleanup) => cleanup());
  // the values of now: the close of a destroyed stream may still replace the error
  const { callback, error, value } = run;
  __streamTick(() => callback(error, value));
}
const __pipelineFinish = (run, error) => __pipelineSettle(run, error, --run.pending === 0);
// ---- moving chunks ----
// Waits for 'drain' or the end of a Node stream, whichever comes; its error rejects.
function __pipelineGate(stream) {
  let failure, wake;
  const resume = (error) => {
    if (error) failure = error;
    const waiting = wake;
    wake = undefined;
    if (waiting) waiting();
  };
  const drain = () => resume();
  stream.on('drain', drain);
  const cleanup = __finished(stream, { readable: false }, resume);
  const settle = (resolve, reject) => (failure ? reject(failure) : resolve());
  return {
    wait: () => new Promise((resolve, reject) => { if (failure) reject(failure); else wake = () => settle(resolve, reject); }),
    failure: () => failure,
    close() { cleanup(); stream.off('drain', drain); },
  };
}
function __pipelineBoth(inner, outer) {
  if (!inner || inner === outer) return outer;
  return Object.assign(new AggregateError([outer, inner], outer.message), { code: outer.code });
}
async function __pipelineToNode(run, iterable, stream) {
  const gate = __pipelineGate(stream);
  try {
    if (stream.writableNeedDrain) await gate.wait();
    for await (const chunk of iterable) if (!stream.write(chunk)) await gate.wait();
    if (run.end) { stream.end(); await gate.wait(); }
    __pipelineFinish(run);
  } catch (error) { __pipelineFinish(run, __pipelineBoth(gate.failure(), error)); } finally { gate.close(); }
}
async function __pipelineToWeb(run, iterable, stream) {
  try {
    for await (const chunk of iterable) {
      await stream.ready;
      stream.write(chunk).catch(__streamNoop);
    }
    await stream.ready;
    if (run.end) await stream.close();
    __pipelineFinish(run);
  } catch (error) {
    const failure = await stream.abort(error).then(() => error, (abortError) => abortError);
    __pipelineFinish(run, failure);
  }
}
// Node stream to Node stream: both ends are waited for.
function __pipelinePipe(run, source, target) {
  let ended = false;
  target.on('close', () => { if (!ended) __pipelineSettle(run, __streamError('ERR_STREAM_PREMATURE_CLOSE', 'Premature close'), false); });
  source.pipe(target, { end: false });
  const end = () => { ended = true; target.end(); };
  if (!run.end) __pipelineFinish(run);
  else if (source.readableEnded) __streamTick(end);
  else source.once('end', end);
  __finished(source, { readable: true, writable: false }, (error) => __pipelineFinish(run, error));
  return __finished(target, { readable: false, writable: true }, (error) => __pipelineFinish(run, error));
}
// ---- steps ----
// What a step reads: the readable side of a transform, or the value itself.
const __pipelineOutput = (value) => (__isWebTransform(value) ? value.readable : value);
function __pipelineIterable(value) {
  const output = __pipelineOutput(value);
  if (!__isAnyIterable(output)) throw __webTypeError('val', 'an instance of Readable, Iterable, AsyncIterable, ReadableStream, or TransformStream', value);
  return output;
}
// The value of a promise as the one chunk of a stream, which has then ended, read or not.
function __pipelineLater(promise) {
  const stream = new __Readable({ objectMode: true, read() {} });
  // a push can run the next step at once, and what that throws is the stream's error
  promise.then((value) => {
    if (value !== null && value !== undefined) stream.push(value);
    stream.push(null);
  }).catch((error) => __destroyStream(stream, error));
  return stream;
}
const __pipelineIsSource = (value) => __isAnyIterable(value) || __pipelineReads(value) || __isWebTransform(value);
// A pair with one side: what its readable side gives, which is nothing for a writable side alone.
function __pipelineHalf(readable) {
  if (!readable) return [];
  return __pipelineIsSource(readable) ? readable : __pipelineBody(readable);
}
// The other things that can stand for a stream, as Node's Duplex.from takes them.
function __pipelineBody(body) {
  if (body instanceof globalThis.Blob) return __pipelineLater(body.arrayBuffer());
  if (__isWebWritable(body)) { __writableFromWeb(body); return []; }
  if ([body?.readable, body?.writable].some((side) => typeof side === 'object')) return __pipelineHalf(body.readable);
  if (__pipelineHas(body, 'then')) return __pipelineLater(body);
  throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "body" argument must be of type function or an instance of Blob, ReadableStream, WritableStream, Stream, Iterable, AsyncIterable, or Promise or { readable, writable } pair. Received ${__bufferReceived(body)}`);
}
function __pipelineFirst(run, step) {
  if (typeof step === 'function') {
    const value = step({ signal: run.signal });
    if (!__isAnyIterable(value)) throw __pipelineReturnError('Iterable, AsyncIterable or Stream', 'source', value);
    return value;
  }
  return __pipelineIsSource(step) ? step : __pipelineBody(step);
}
// The value of a final function that returned a promise is the result, and the one chunk of the
// stream that pipeline() returns.
function __pipelineResult(run, then, promise, output) {
  run.pending++;
  Reflect.apply(then, promise, [(value) => {
    run.value = value;
    if (value !== null && value !== undefined) output.write(value);
    if (run.end) output.end();
    __streamTick(() => __pipelineFinish(run));
  }, (error) => {
    output.destroy(error);
    __streamTick(() => __pipelineFinish(run, error));
  }]);
}
function __pipelineLast(run, value) {
  const output = new __PassThrough({ objectMode: true });
  const then = value?.then;
  const iterable = __pipelineOutput(value);
  if (typeof then === 'function') __pipelineResult(run, then, value, output);
  else if (__isAsyncIterable(iterable)) { run.pending++; __pipelineToNode(run, iterable, output); }
  else throw __pipelineReturnError('AsyncIterable or Promise', 'destination', value);
  run.cleanups.push(__pipelineOwn(run, output, false, true));
  return output;
}
function __pipelineCall(run, step, input, place) {
  const value = step(__pipelineIterable(input), { signal: run.signal });
  if (place.last) return __pipelineLast(run, value);
  if (!__isAsyncIterable(value)) throw __pipelineReturnError('AsyncIterable', `transform[${place.index - 1}]`, value);
  return value;
}
// The pipeline destroys this Node stream when it fails, unless it has ended by itself.
function __pipelineOwn(run, stream, readable, writable) {
  let finished = false;
  stream.on('close', () => { finished = true; });
  const cleanup = __finished(stream, { readable, writable }, (error) => { finished = !error; });
  run.destroys.push((error) => {
    if (finished) return;
    finished = true;
    __destroyStream(stream, error || __pipelineDestroyed());
  });
  return cleanup;
}
function __pipelineGuard(run, stream, place) {
  const open = place.last && __isStreamReadable(stream);
  if (!place.last || run.end) {
    const cleanup = __pipelineOwn(run, stream, !place.last, place.index > 0);
    if (open) run.cleanups.push(cleanup);
  }
  // an error after the chunks have moved
  const onError = (error) => { if (error && !__pipelineVague(error)) __pipelineSettle(run, error, false); };
  stream.on('error', onError);
  if (open) run.cleanups.push(() => stream.off('error', onError));
}
function __pipelineIntoNode(run, input, stream, place) {
  if (!__pipelineReads(input)) {
    const iterable = __pipelineIterable(input);
    run.pending++;
    __pipelineToNode(run, iterable, stream);
    return stream;
  }
  run.pending += 2;
  const cleanup = __pipelinePipe(run, input, stream);
  if (place.last && __isStreamReadable(stream)) run.cleanups.push(cleanup);
  return stream;
}
function __pipelineIntoWeb(run, input, stream) {
  const iterable = __pipelineIterable(input);
  const target = __isWebTransform(stream) ? stream.writable : stream;
  const writer = target.getWriter();
  run.pending++;
  __pipelineToWeb(run, iterable, writer);
  return stream;
}
function __pipelineStep(run, input, step, place) {
  const node = __isAnyNodeStream(step);
  if (node) __pipelineGuard(run, step, place);
  if (place.index === 0) return __pipelineFirst(run, step);
  if (typeof step === 'function') return __pipelineCall(run, step, input, place);
  if (node) return __pipelineIntoNode(run, input, step, place);
  return __isWebStream(step) ? __pipelineIntoWeb(run, input, step) : __pipelineBody(step);
}
function __pipelineSteps(steps, callback, options) {
  const run = __pipelineNewRun(callback, options);
  const abort = () => __pipelineSettle(run, __abortError(run.outer), false);
  // a signal that is aborted already is heard in the next microtask, before a chunk has moved
  if (run.outer !== undefined) {
    const listening = __addAbortListener(run.outer, abort);
    run.release = () => listening[Symbol.dispose]();
  }
  let value;
  steps.forEach((step, index) => {
    if (__isAnyNodeStream(step)) __pipelineCheckNext(steps[index + 1]);
    value = __pipelineStep(run, value, step, { index, last: index === steps.length - 1 });
  });
  if (run.outer?.aborted) __streamTick(abort);
  return value;
}
function __pipelineCheckNext(next) {
  if (next?.closed === true || next?.destroyed === true) throw __streamError('ERR_STREAM_UNABLE_TO_PIPE', 'Cannot pipe to a closed or destroyed stream');
}
function __pipelineStart(args, callback, options) {
  const steps = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
  if (steps.length < 2) throw __codecError(TypeError, 'ERR_MISSING_ARGS', 'The "streams" argument must be specified');
  __validateAbortSignal(options.signal, 'options.signal');
  const plain = options.signal === undefined && options.end !== false && steps.every(__isAnyNodeStream);
  if (!plain) return __pipelineSteps(steps, callback, options);
  steps.slice(1).forEach(__pipelineCheckNext);
  return __pipelineRun(steps, callback);
}
function __pipeline(...args) {
  const callback = args.pop();
  if (typeof callback !== 'function') throw __webTypeError('streams[stream.length - 1]', 'of type function', callback);
  return __pipelineStart(args, callback, {});
}
const __pipelineIsOptions = (value) => value !== null && typeof value === 'object' && !__isAnyNodeStream(value) && !__isAnyIterable(value) && !__isWebStream(value);
function __pipelinePromise(...args) {
  return new Promise((resolve, reject) => {
    const { signal, end } = __pipelineIsOptions(args.at(-1)) ? args.pop() : {};
    __pipelineStart(args, (error, value) => (error ? reject(error) : resolve(value)), { signal, end });
  });
}
for (const [callbackForm, promiseForm, name] of [[__pipeline, __pipelinePromise, 'pipeline'], [__finished, __finishedPromise, 'finished']]) {
  for (const form of [callbackForm, promiseForm]) Object.defineProperty(form, 'name', { value: name, configurable: true });
  Object.defineProperty(callbackForm, Symbol.for('nodejs.util.promisify.custom'), { value: promiseForm, enumerable: true, configurable: true });
}
