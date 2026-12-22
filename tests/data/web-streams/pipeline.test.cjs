// finished(), pipeline() and addAbortSignal() of node:stream over web streams, and the steps of a
// pipeline that are no streams. The same file passes under `node --test`.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { Buffer } = require('node:buffer');
const { promisify } = require('node:util');
const { finished, pipeline, addAbortSignal, Readable, Writable, PassThrough, Transform, promises } = require('node:stream');

const sleep = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const failure = (promise) => promise.then(() => 'fulfilled', (error) => error);
const thrown = (run) => { try { run(); } catch (error) { return error; } return 'no error'; };
const sourceOf = (...texts) => new ReadableStream({ start(c) { for (const text of texts) c.enqueue(Buffer.from(text)); c.close(); } });
const upper = (chunk) => Buffer.from(Buffer.from(chunk).toString().toUpperCase());
const web = () => { let controller; const stream = new ReadableStream({ start(c) { controller = c; } }); return { stream, controller }; };
// A web and a Node destination that note what reaches them.
function webSink(events = []) {
  const stream = new WritableStream({ write(chunk) { events.push(Buffer.from(chunk).toString()); }, close() { events.push('closed'); }, abort(error) { events.push(`aborted ${error.message}`); } });
  return { stream, events };
}
function nodeSink(events = []) {
  const stream = new Writable({ write(chunk, encoding, callback) { events.push(chunk.toString()); setTimeout(callback, 1); }, final(callback) { events.push('closed'); callback(); } });
  return { stream, events };
}

test('finished() reports the end of a web stream, also one that came before', async () => {
  const seen = {};
  const note = (name) => (error) => { seen[name] = error; };
  const boom = new Error('boom');
  const first = web();
  finished(first.stream, note('close'));
  await sleep();
  assert.deepStrictEqual(seen, {});
  first.controller.close();
  await sleep();
  finished(first.stream, note('closed before'));
  const second = web();
  finished(second.stream, note('error'));
  second.controller.error(boom);
  await sleep();
  finished(second.stream, note('failed before'));
  await sleep();
  const cancelled = web().stream;
  finished(cancelled, note('cancel'));
  await cancelled.cancel(boom);
  await sleep();
  assert.deepStrictEqual(seen, { close: undefined, 'closed before': undefined, error: boom, 'failed before': boom, cancel: undefined });
});

test('finished() waits for unread data and for the sink of a writable', async () => {
  const stream = sourceOf('a');
  let done = false;
  finished(stream, () => { done = true; });
  await sleep();
  assert.strictEqual(done, false);
  await stream.getReader().read();
  await sleep();
  assert.strictEqual(done, true);
  let release;
  const slow = new WritableStream({ close() { return new Promise((resolve) => { release = resolve; }); } });
  let closed = false;
  promises.finished(slow).then(() => { closed = true; });
  slow.close();
  await sleep();
  assert.strictEqual(closed, false);
  release();
  await sleep();
  assert.strictEqual(closed, true);
  const boom = new Error('sink');
  assert.strictEqual(await failure(promises.finished(new WritableStream({ start(c) { c.error(boom); } }))), boom);
});

test('the cleanup of finished() keeps the callback for a web stream only', async () => {
  const calls = [];
  const { stream, controller } = web();
  finished(stream, () => calls.push('web'))();
  controller.close();
  const node = new PassThrough();
  finished(node, () => calls.push('node'))();
  node.destroy();
  await sleep();
  assert.deepStrictEqual(calls, ['web']);
});

test('finished() stops with its signal', async () => {
  for (const make of [() => web().stream, () => new WritableStream(), () => new PassThrough()]) {
    const controller = new AbortController();
    const calls = [];
    finished(make(), { signal: controller.signal }, (error) => calls.push([error.name, error.code, error.cause]));
    await sleep();
    controller.abort('why');
    await sleep();
    assert.deepStrictEqual(calls, [['AbortError', 'ABORT_ERR', 'why']]);
    const before = await failure(promises.finished(make(), { signal: AbortSignal.abort('early') }));
    assert.deepStrictEqual([before.name, before.code, before.cause], ['AbortError', 'ABORT_ERR', 'early']);
  }
});

test('finished() refuses what is no stream', () => {
  const message = (name) => `The "stream" argument must be an instance of ReadableStream, WritableStream, or Stream. Received an instance of ${name}`;
  for (const [value, name] of [[{}, 'Object'], [new TransformStream(), 'TransformStream']]) {
    const error = thrown(() => finished(value, () => {}));
    assert.deepStrictEqual([error.name, error.code, error.message], ['TypeError', 'ERR_INVALID_ARG_TYPE', message(name)]);
  }
  assert.strictEqual(thrown(() => finished(new PassThrough())).code, 'ERR_INVALID_ARG_TYPE');
  assert.strictEqual(thrown(() => finished(new PassThrough(), { signal: 1 }, () => {})).code, 'ERR_INVALID_ARG_TYPE');
});

test('addAbortSignal() fails a web stream', async () => {
  const controller = new AbortController();
  const readable = addAbortSignal(controller.signal, new ReadableStream());
  const writable = addAbortSignal(controller.signal, new WritableStream());
  const read = failure(readable.getReader().read());
  controller.abort('why');
  for (const error of [await read, await failure(writable.getWriter().closed)]) assert.deepStrictEqual([error.name, error.code, error.cause], ['AbortError', 'ABORT_ERR', 'why']);
  const early = addAbortSignal(AbortSignal.abort(), new ReadableStream());
  assert.strictEqual((await failure(early.getReader().read())).name, 'AbortError');
  assert.strictEqual(thrown(() => addAbortSignal(controller.signal, {})).code, 'ERR_INVALID_ARG_TYPE');
  assert.strictEqual(thrown(() => addAbortSignal({}, new ReadableStream())).code, 'ERR_INVALID_ARG_TYPE');
});

test('a pipeline runs from and to web and Node streams', async () => {
  for (const source of [() => sourceOf('a', 'b'), () => Readable.from([Buffer.from('a'), Buffer.from('b')])]) {
    for (const make of [webSink, nodeSink]) {
      const { stream, events } = make();
      assert.strictEqual(await promises.pipeline(source(), stream), undefined);
      assert.deepStrictEqual(events, ['a', 'b', 'closed']);
    }
  }
});

test('a pipeline runs through transforms of both kinds', async () => {
  const shout = () => new TransformStream({ transform(chunk, c) { c.enqueue(upper(chunk)); } });
  const mark = () => new Transform({ transform(chunk, encoding, callback) { callback(null, `${chunk}!`); } });
  for (const steps of [[shout()], [mark(), shout()], [shout(), mark()], [shout(), shout(), mark()]]) {
    const { stream, events } = webSink();
    await promises.pipeline(sourceOf('a', 'b'), ...steps, stream);
    // a Node stream may join its chunks
    assert.strictEqual(events.join(''), steps.length === 1 ? 'ABclosed' : 'A!B!closed');
  }
  const { stream, events } = nodeSink();
  const entry = new TransformStream();
  const writer = entry.writable.getWriter();
  writer.write(Buffer.from('in'));
  writer.close();
  await promises.pipeline(entry, stream);
  assert.deepStrictEqual(events, ['in', 'closed']);
});

test('functions, iterables and promises are steps', async () => {
  const mark = async function* (source, { signal }) { assert.strictEqual(signal.aborted, false); for await (const chunk of source) yield `${chunk}!`; };
  const run = async (...steps) => { const { stream, events } = nodeSink(); await promises.pipeline(...steps, stream); return events; };
  assert.deepStrictEqual(await run(['a', 'b'], mark), ['a!', 'b!', 'closed']);
  assert.deepStrictEqual(await run(sourceOf('a'), mark, new TransformStream({ transform(chunk, c) { c.enqueue(upper(chunk)); } }), mark), ['A!!', 'closed']);
  assert.deepStrictEqual(await run(async function* () { yield 'x'; yield 'y'; }), ['x', 'y', 'closed']);
  assert.deepStrictEqual(await run(() => ['s'], mark), ['s!', 'closed']);
  assert.deepStrictEqual(await run(Promise.resolve('later')), ['later', 'closed']);
  assert.deepStrictEqual(await run(new Blob(['blob']).stream()), ['blob', 'closed']);
  assert.deepStrictEqual(await run(Readable.from(['n']), (source) => mark(source, { signal: { aborted: false } })), ['n!', 'closed']);
});

test('the value of a final function is the result', async () => {
  const join = async (source) => { let text = ''; for await (const chunk of source) text += chunk; return text; };
  assert.strictEqual(await promises.pipeline(Readable.from(['a', 'b']), join), 'ab');
  assert.strictEqual(await promises.pipeline([['c', 'd'], join]), 'cd');
  assert.strictEqual(await promisify(pipeline)(['e'], join), 'e');
  let output;
  const result = await new Promise((resolve) => { output = pipeline(['f', 'g'], join, (error, value) => resolve([error, value])); });
  assert.deepStrictEqual(result, [undefined, 'fg']);
  assert.ok(output instanceof PassThrough);
  assert.strictEqual(output.read(), 'fg');
  const seen = [];
  const values = pipeline(['h'], async function* (source) { for await (const chunk of source) yield `${chunk}?`; }, () => {});
  for await (const chunk of values) seen.push(chunk);
  assert.deepStrictEqual(seen, ['h?']);
});

test('the error of any step ends the whole pipeline', async () => {
  const boom = new Error('boom');
  const target = webSink();
  assert.strictEqual(await failure(promises.pipeline(new ReadableStream({ pull(c) { c.error(boom); } }), target.stream)), boom);
  assert.deepStrictEqual(target.events, ['aborted boom']);
  let cancelled = 0;
  const endless = () => new ReadableStream({ pull(c) { c.enqueue(Buffer.from('z')); }, cancel() { cancelled++; } });
  assert.strictEqual(await failure(promises.pipeline(endless(), new WritableStream({ write() { throw boom; } }))), boom);
  assert.strictEqual(await failure(promises.pipeline(endless(), new Writable({ write(chunk, encoding, callback) { callback(boom); } }))), boom);
  await sleep();
  assert.strictEqual(cancelled, 2);
  const source = new PassThrough();
  source.write('x');
  assert.strictEqual(await failure(promises.pipeline(source, async function* () { yield 'y'; throw boom; }, nodeSink().stream)), boom);
  assert.strictEqual(source.destroyed, true);
  assert.strictEqual(await failure(promises.pipeline(['a'], async () => { throw boom; })), boom);
  const failed = webSink();
  const node = new Readable({ read() { this.destroy(boom); } });
  assert.strictEqual(await failure(promises.pipeline(node, failed.stream)), boom);
  assert.deepStrictEqual(failed.events, ['aborted boom']);
});

test('a pipeline stops with its signal', async () => {
  const stop = async (source, target, early) => {
    const controller = new AbortController();
    if (early) controller.abort('why');
    else setTimeout(() => controller.abort('why'), 5);
    const error = await failure(promises.pipeline(source, target, { signal: controller.signal }));
    return [error.name, error.code, error.cause];
  };
  const expected = ['AbortError', 'ABORT_ERR', 'why'];
  for (const early of [false, true]) {
    const source = new PassThrough();
    const sink = nodeSink().stream;
    assert.deepStrictEqual(await stop(source, sink, early), expected);
    assert.deepStrictEqual([source.destroyed, sink.destroyed], [true, true]);
    assert.deepStrictEqual(await stop(new PassThrough(), new WritableStream(), early), expected);
  }
  let seen;
  const waiting = async function* ({ signal }) { yield 'a'; await new Promise((resolve) => signal.addEventListener('abort', resolve)); seen = signal.aborted; };
  assert.deepStrictEqual(await stop(waiting, nodeSink().stream, false), expected);
  assert.strictEqual(seen, true);
});

test('end: false leaves the last stream open', async () => {
  for (const source of [() => Readable.from(['a']), () => sourceOf('a'), () => ['a']]) {
    const { stream, events } = nodeSink();
    await promises.pipeline(source(), stream, { end: false });
    await sleep();
    assert.deepStrictEqual([events, stream.writableEnded, stream.destroyed], [['a'], false, false]);
  }
  const target = webSink();
  await promises.pipeline(sourceOf('b'), target.stream, { end: false });
  await sleep();
  assert.deepStrictEqual(target.events, ['b']);
});

test('a pipeline respects backpressure', async () => {
  let pulled = 0;
  const source = () => new ReadableStream({ pull(c) { if (++pulled > 50) c.close(); else c.enqueue(Buffer.alloc(10)); } }, { highWaterMark: 0 });
  const held = [];
  const sink = new Writable({ highWaterMark: 20, write(chunk, encoding, callback) { held.push(callback); } });
  const done = promises.pipeline(source(), sink);
  await sleep();
  assert.ok(pulled <= 3, `${pulled} chunks pulled`);
  const timer = setInterval(() => { while (held.length) held.shift()(); }, 1);
  await done;
  clearInterval(timer);
  assert.strictEqual(pulled, 51);
});

test('pipeline() returns its last step and calls back once', async () => {
  const calls = [];
  const target = webSink().stream;
  assert.strictEqual(pipeline(sourceOf('a'), target, (...args) => calls.push(args)), target);
  const node = nodeSink().stream;
  assert.strictEqual(pipeline(sourceOf('a'), node, (...args) => calls.push(args)), node);
  await sleep(20);
  assert.deepStrictEqual(calls, [[undefined, undefined], [undefined, undefined]]);
});

test('the arguments of a pipeline are checked', async () => {
  const info = (error) => [error.name, error.code, error.message];
  assert.deepStrictEqual(info(thrown(() => pipeline(new PassThrough(), new PassThrough()))).slice(0, 2), ['TypeError', 'ERR_INVALID_ARG_TYPE']);
  assert.deepStrictEqual(info(thrown(() => pipeline(new PassThrough(), () => {}))), ['TypeError', 'ERR_MISSING_ARGS', 'The "streams" argument must be specified']);
  assert.deepStrictEqual(info(thrown(() => pipeline({}, new WritableStream(), () => {}))), ['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "body" argument must be of type function or an instance of Blob, ReadableStream, WritableStream, Stream, Iterable, AsyncIterable, or Promise or { readable, writable } pair. Received an instance of Object']);
  assert.deepStrictEqual(info(await failure(promises.pipeline(() => 5, new PassThrough()))), ['TypeError', 'ERR_INVALID_RETURN_VALUE', 'Expected Iterable, AsyncIterable or Stream to be returned from the "source" function but got type number (5).']);
  assert.deepStrictEqual(info(await failure(promises.pipeline(['a'], () => 5, new PassThrough()))), ['TypeError', 'ERR_INVALID_RETURN_VALUE', 'Expected AsyncIterable to be returned from the "transform[0]" function but got type number (5).']);
  assert.deepStrictEqual(info(await failure(promises.pipeline(['a'], () => undefined))), ['TypeError', 'ERR_INVALID_RETURN_VALUE', 'Expected AsyncIterable or Promise to be returned from the "destination" function but got undefined.']);
  assert.strictEqual((await failure(promises.pipeline(['a'], new PassThrough(), { signal: 'no' }))).code, 'ERR_INVALID_ARG_TYPE');
  const gone = new PassThrough();
  gone.destroy();
  assert.strictEqual((await failure(promises.pipeline(new PassThrough(), gone))).code, 'ERR_STREAM_UNABLE_TO_PIPE');
});

test('a Node source that closes early fails the pipeline', async () => {
  for (const make of [webSink, nodeSink]) {
    const source = new PassThrough();
    const done = failure(promises.pipeline(source, make().stream));
    source.write('a');
    await sleep();
    source.destroy();
    assert.strictEqual((await done).code, 'ERR_STREAM_PREMATURE_CLOSE');
  }
});
