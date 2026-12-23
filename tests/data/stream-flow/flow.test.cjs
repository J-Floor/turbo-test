const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const { PassThrough, Readable, Writable } = require('node:stream');

const pause = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
const text = async (stream) => { let all = ''; for await (const chunk of stream) all += chunk; return all; };

test('a data listener and an iterator both get every chunk of a child', async () => {
  const echo = 'process.stdin.on("data", (d) => process.stdout.write("got " + d)).on("end", () => process.exit(0))';
  const child = spawn(process.execPath, ['-e', echo]);
  let heard = '';
  child.stdout.on('data', (chunk) => { heard += chunk; });
  await pause();
  const chunks = child.stdout[Symbol.asyncIterator]();
  for (const word of ['one', 'two']) {
    const next = chunks.next();
    child.stdin.write(word);
    assert.strictEqual(String((await next).value), 'got ' + word);
  }
  child.stdin.end();
  assert.strictEqual((await chunks.next()).done, true);
  assert.strictEqual(heard, 'got onegot two');
});

test('a data listener and an iterator share a stream in the process', async () => {
  const stream = new PassThrough();
  let heard = '';
  stream.on('data', (chunk) => { heard += chunk; });
  const all = text(stream);
  stream.write('a');
  await pause();
  stream.write('b');
  stream.end();
  assert.strictEqual(await all, 'ab');
  assert.strictEqual(heard, 'ab');
});

test('readableFlowing goes from null to true and false', async () => {
  const stream = new PassThrough();
  const seen = [stream.readableFlowing, stream.isPaused()];
  const listen = () => {};
  stream.on('data', listen);
  seen.push(stream.readableFlowing);
  stream.pause();
  seen.push(stream.readableFlowing, stream.isPaused());
  stream.resume();
  seen.push(stream.readableFlowing, stream.isPaused());
  stream.on('readable', listen);
  seen.push(stream.readableFlowing);
  stream.off('readable', listen);
  await pause();
  seen.push(stream.readableFlowing);
  assert.deepStrictEqual(seen, [null, false, true, false, true, true, false, false, true]);
});

test('a data listener does not wake a paused stream', async () => {
  const stream = new PassThrough();
  stream.pause();
  const heard = [];
  stream.on('data', (chunk) => heard.push(String(chunk)));
  stream.write('a');
  await pause();
  assert.deepStrictEqual(heard, []);
  stream.resume();
  await pause();
  assert.deepStrictEqual(heard, ['a']);
});

test('without its readable listener a stream flows again for its data listener', async () => {
  const stream = new PassThrough();
  const heard = [];
  stream.on('readable', () => {});
  stream.on('data', (chunk) => heard.push(String(chunk)));
  stream.write('a');
  await pause();
  assert.deepStrictEqual(heard, []);
  stream.removeAllListeners('readable');
  await pause();
  assert.deepStrictEqual(heard, ['a']);
});

test('a pipe wakes a paused stream', async () => {
  const source = Readable.from(['a', 'b']);
  source.pause();
  const got = [];
  source.pipe(new Writable({ objectMode: true, write(chunk, _, done) { got.push(chunk); done(); } }));
  await pause();
  assert.deepStrictEqual(got, ['a', 'b']);
});
