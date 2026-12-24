const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { compose, Duplex, PassThrough, pipeline, Readable, Stream, Transform, Writable } = require('node:stream');
const { EventEmitter, once } = require('node:events');

const upper = () => new Transform({ transform(chunk, encoding, callback) { callback(null, String(chunk).toUpperCase()); } });
const text = async (stream) => { let all = ''; for await (const chunk of stream) all += chunk; return all; };
const failure = (promise) => promise.then(() => 'none', (error) => error.code ?? error.message);

test('what a stream tells of its life is on the prototype', () => {
  const names = ['destroyed', 'closed', 'errored', 'readable', 'readableEnded', 'readableDidRead', 'readableAborted', 'writable', 'writableEnded', 'writableFinished'];
  for (const stream of [new Readable({ read() {} }), new Writable({ write() {} }), new PassThrough()]) {
    assert.deepStrictEqual(Object.keys(stream).filter((key) => names.includes(key)), []);
    assert.deepStrictEqual(names.filter((name) => Object.hasOwn(stream, name)), []);
  }
  for (const [type, name] of [[Readable, 'destroyed'], [Readable, 'readableEnded'], [Writable, 'writableFinished'], [Duplex, 'writableEnded'], [Writable, 'errored']]) {
    const { get, enumerable } = Object.getOwnPropertyDescriptor(type.prototype, name);
    assert.strictEqual(typeof get, 'function', name);
    assert.strictEqual(enumerable, false, name);
  }
});

test('the getters follow the life of a stream', async () => {
  const stream = new PassThrough();
  const now = () => [stream.readable, stream.readableDidRead, stream.readableEnded, stream.readableAborted, stream.writable, stream.writableEnded, stream.writableFinished, stream.destroyed, stream.closed, stream.errored];
  assert.deepStrictEqual(now(), [true, false, false, false, true, false, false, false, false, null]);
  stream.end('one');
  assert.deepStrictEqual(now(), [true, false, false, false, false, true, false, false, false, null]);
  assert.strictEqual(await text(stream), 'one');
  assert.deepStrictEqual(now(), [false, true, true, false, false, true, true, true, true, null]);

  const failed = new Readable({ read() {} }), error = new Error('no');
  failed.on('error', () => {});
  failed.destroy(error);
  assert.deepStrictEqual([failed.readable, failed.readableAborted, failed.destroyed, failed.errored, failed.closed], [false, true, true, error, true]);

  const cut = new Writable({ write() {} });
  cut.destroy();
  assert.deepStrictEqual([cut.writable, cut.writableAborted, cut.writableEnded], [false, true, false]);
  assert.strictEqual(new Readable({ readable: false }).readable, true);
  assert.strictEqual(new Duplex({ readable: false }).readable, false);
});

test('buffers, object mode and the class of a duplex', () => {
  const writer = new Writable({ objectMode: true, write() {} });
  for (const item of [1, 2, 3]) writer.write(item);
  assert.deepStrictEqual(writer.writableBuffer.map(({ chunk }) => chunk), [2, 3]);
  assert.strictEqual(writer.writableObjectMode, true);
  const reader = new Readable({ read() {} });
  reader.push('ab');
  assert.deepStrictEqual(reader.readableBuffer.map(String), ['ab']);
  assert.ok(new PassThrough() instanceof Writable && !(reader instanceof Writable));
  class Own extends Writable {}
  assert.ok(!(new PassThrough() instanceof Own) && new Own() instanceof Writable);
  assert.deepStrictEqual(new Stream().on('a', () => {}).eventNames(), ['a']);
});

test('a writable cannot be piped', async () => {
  const writer = new Writable({ write() {} });
  writer.pipe(new PassThrough());
  const [error] = await once(writer, 'error');
  assert.deepStrictEqual([error.code, error.message], ['ERR_STREAM_CANNOT_PIPE', 'Cannot pipe, not readable']);
});

test('compose makes one stream of several', async () => {
  const both = compose(upper(), async function* (source) { for await (const chunk of source) yield `<${chunk}>`; });
  both.end('one');
  assert.strictEqual(await text(both), '<ONE>');
  assert.strictEqual(await text(compose(Readable.from(['a', 'b']), upper())), 'AB');
  assert.strictEqual(await text(Readable.from(['x']).compose(upper())), 'X');
  assert.strictEqual(await text(compose(async function* () { yield 'g'; yield 'h'; })), 'gh');
  assert.throws(() => compose(), { code: 'ERR_MISSING_ARGS' });
  assert.throws(() => compose(new Writable({ write() {} }), upper()), { code: 'ERR_INVALID_ARG_VALUE' });
});

test('a composed stream passes an error and an abort on', async () => {
  const bad = compose(upper(), async function* (source) { for await (const chunk of source) throw new Error(`no ${chunk}`); });
  bad.end('one');
  assert.strictEqual(await failure(text(bad)), 'no ONE');
  const controller = new AbortController();
  const stopped = new Readable({ read() {} }).compose(upper(), { signal: controller.signal });
  controller.abort();
  assert.strictEqual(await failure(text(stopped)), 'ABORT_ERR');
  assert.throws(() => new Readable().compose(upper(), { signal: 1 }), { code: 'ERR_INVALID_ARG_TYPE' });
});

test('Duplex.from takes a stream, a pair, a function, an iterable and a promise', async () => {
  const through = new PassThrough();
  assert.strictEqual(Duplex.from(through), through);
  const chunks = [];
  const pair = Duplex.from({ readable: Readable.from(['r']), writable: new Writable({ write(chunk, encoding, callback) { chunks.push(String(chunk)); callback(); } }) });
  pair.end('w');
  assert.strictEqual(await text(pair), 'r');
  assert.deepStrictEqual(chunks, ['w']);
  const each = Duplex.from(async function* (source) { for await (const chunk of source) yield String(chunk).length; });
  each.end('four');
  assert.strictEqual(await text(each), '4');
  const sink = [];
  const last = Duplex.from(async (source) => { for await (const chunk of source) sink.push(String(chunk)); });
  last.end('sunk');
  await once(last, 'finish');
  assert.deepStrictEqual([sink, last.readable, last.writable], [['sunk'], false, false]);
  assert.strictEqual(await text(Duplex.from(['i', 'j'])), 'ij');
  assert.strictEqual(await text(Duplex.from(Promise.resolve('p'))), 'p');
  assert.strictEqual(await failure(text(Duplex.from(Promise.reject(new Error('refused'))))), 'refused');
  assert.strictEqual(await text(Duplex.from(new Blob(['blob']))).then((all) => all.length), 20);
  const readable = Duplex.from(Readable.from(['only']));
  assert.strictEqual(readable.writable, false);
  assert.strictEqual(await text(readable), 'only');
  assert.throws(() => Duplex.from(1), { code: 'ERR_INVALID_ARG_TYPE' });
});

test('wrap reads a stream of the old kind', async () => {
  const old = new EventEmitter();
  const calls = [];
  Object.assign(old, { pause: () => calls.push('pause'), resume: () => calls.push('resume'), extra() { return this === old; } });
  const stream = new Readable({ highWaterMark: 2 }).wrap(old);
  assert.strictEqual(stream.extra(), true);
  old.emit('data', Buffer.from('abc'));
  assert.deepStrictEqual(calls, ['pause']);
  assert.strictEqual(String(stream.read()), 'abc');
  await new Promise(setImmediate);
  assert.deepStrictEqual(calls, ['pause', 'resume']);
  old.emit('end');
  assert.strictEqual(await text(stream), '');
  const other = new EventEmitter(), wrapped = Readable.wrap(other);
  setImmediate(() => { other.emit('data', { a: 1 }); other.emit('end'); });
  assert.deepStrictEqual(await wrapped.toArray(), [{ a: 1 }]);
});

test('await using ends a stream, and a rejected listener destroys it', async () => {
  const stream = new Readable({ read() {} });
  stream.on('error', () => {});
  assert.strictEqual(await stream[Symbol.asyncDispose](), undefined);
  assert.deepStrictEqual([stream.destroyed, stream.errored.code], [true, 'ABORT_ERR']);
  const writer = new Writable({ write(chunk, encoding, callback) { callback(); } });
  writer.end();
  await once(writer, 'finish');
  assert.strictEqual(await writer[Symbol.asyncDispose](), undefined);
  const refused = new Writable({ write() {} });
  refused[Symbol.for('nodejs.rejection')](new Error('later'));
  assert.strictEqual((await once(refused, 'error'))[0].message, 'later');
});
