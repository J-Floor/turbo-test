const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const fs = require('node:fs');
const { mkdtempSync, rmSync } = fs;
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const inFolder = (work) => async () => {
  const folder = mkdtempSync(join(tmpdir(), 'fs-abort-'));
  try { await work(join(folder, 'file')); } finally { rmSync(folder, { recursive: true }); }
};
const aborted = { name: 'AbortError', code: 'ABORT_ERR', message: 'The operation was aborted' };
const size = 3 * 1024 * 1024 + 5;

test('an aborted signal stops a call before it opens the file', inFolder(async (file) => {
  const signal = AbortSignal.abort(new Error('why'));
  for (const call of [
    () => fs.promises.writeFile(file, 'text', { signal }),
    () => fs.promises.appendFile(file, 'text', { signal }),
    () => fs.promises.readFile(file, { signal }),
  ]) {
    await assert.rejects(call, (error) => {
      assert.deepStrictEqual({ name: error.name, code: error.code, message: error.message }, aborted);
      assert.strictEqual(error.cause, signal.reason);
      return true;
    });
  }
  assert.ok(!fs.existsSync(file));
}));

test('an abort during a call stops it between two pieces', inFolder(async (file) => {
  const writer = new AbortController();
  const writing = fs.promises.writeFile(file, Buffer.alloc(size, 1), { signal: writer.signal });
  writer.abort();
  await assert.rejects(writing, aborted);
  assert.ok(fs.statSync(file).size < size);
  fs.writeFileSync(file, Buffer.alloc(size, 1));
  const reader = new AbortController();
  const reading = fs.promises.readFile(file, { signal: reader.signal });
  reader.abort();
  await assert.rejects(reading, aborted);
}));

test('a watcher hears of a write before the write is over', inFolder(async (file) => {
  fs.writeFileSync(file, 'a');
  const controller = new AbortController();
  const watcher = fs.watch(file, () => controller.abort());
  try {
    await fs.promises.writeFile(file, Buffer.alloc(size, 1), { flag: 'a', signal: controller.signal }).then(
      () => assert.ok(controller.signal.aborted), (error) => assert.strictEqual(error.name, 'AbortError'));
  } finally { watcher.close(); }
}));

test('a signal that stays quiet changes nothing', inFolder(async (file) => {
  const { signal } = new AbortController();
  const bytes = Buffer.alloc(size, 'abcdefg');
  await fs.promises.writeFile(file, bytes, { signal });
  assert.ok(bytes.equals(await fs.promises.readFile(file, { signal })));
  await fs.promises.writeFile(file, 'é', { signal, encoding: 'latin1' });
  await fs.promises.appendFile(file, '!', { signal, flush: true });
  assert.strictEqual(await fs.promises.readFile(file, { signal, encoding: 'latin1' }), 'é!');
  await fs.promises.writeFile(file, '', { signal });
  assert.strictEqual(await fs.promises.readFile(file, { signal, encoding: 'utf8' }), '');
  await assert.rejects(fs.promises.readFile(file + '-none', { signal }), { code: 'ENOENT' });
}));

test('the callback forms take a signal', inFolder(async (file) => {
  const run = (name, ...args) => new Promise((done) => fs[name](...args, (...result) => done(result)));
  const { signal } = new AbortController();
  assert.deepStrictEqual(await run('writeFile', file, 'one', { signal }), [null]);
  assert.deepStrictEqual(await run('appendFile', file, ' two', { signal }), [null]);
  assert.deepStrictEqual(await run('readFile', file, { signal, encoding: 'utf8' }), [null, 'one two']);
  const fd = fs.openSync(file, 'r');
  assert.deepStrictEqual(await run('readFile', fd, { signal, encoding: 'utf8' }), [null, 'one two']);
  fs.closeSync(fd);
  const controller = new AbortController();
  const reading = run('readFile', file, { signal: controller.signal });
  controller.abort();
  const [error, data] = await reading;
  assert.strictEqual(error.name, 'AbortError');
  assert.strictEqual(data, undefined);
}));

test('a promised write takes the pieces of an iterable', inFolder(async (file) => {
  async function* pieces() { yield 'a'; yield Buffer.from('b'); yield new Uint8Array([99]); }
  await fs.promises.writeFile(file, pieces());
  await fs.promises.appendFile(file, ['d', 'e']);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'abcde');
  const controller = new AbortController();
  async function* endless() { for (;;) { yield 'x'; controller.abort(); } }
  await assert.rejects(fs.promises.writeFile(file, endless(), { signal: controller.signal }), aborted);
}));
