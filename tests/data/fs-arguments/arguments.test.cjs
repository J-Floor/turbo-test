const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { inspect, promisify } = require('node:util');

const folder = fs.mkdtempSync(join(tmpdir(), 'arguments-'));
const file = join(folder, 'file');
process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true }));

const called = (method, ...args) => new Promise((resolve, reject) => {
  fs[method](...args, (error, value) => (error ? reject(error) : resolve(value)));
});
const withHandle = async (use) => {
  const handle = await fs.promises.open(file, 'r+');
  try { return await use(handle); } finally { await handle.close(); }
};
const refuses = (code, run, message) => assert.rejects(async () => run(), { code }, message);

const writes = {
  writeFileSync: (data) => fs.writeFileSync(file, data),
  appendFileSync: (data) => fs.appendFileSync(file, data),
  writeFile: (data) => called('writeFile', file, data),
  'writeFile with a signal': (data) => called('writeFile', file, data, { signal: new AbortController().signal }),
  'appendFile with a signal': (data) => called('appendFile', file, data, { signal: new AbortController().signal }),
  'promises.writeFile': (data) => fs.promises.writeFile(file, data),
  writeSync: (data) => withHandle(({ fd }) => fs.writeSync(fd, data)),
  'FileHandle.write': (data) => withHandle((handle) => handle.write(data)),
  'FileHandle.writeFile': (data) => withHandle((handle) => handle.writeFile(data)),
};
for (const [name, write] of Object.entries(writes)) test(`${name} makes no string of other values`, async () => {
  fs.writeFileSync(file, 'before');
  for (const data of [1, 1n, true, null, undefined, Symbol('s'), { a: 1 }, { toString: () => 'text' }]) {
    await refuses('ERR_INVALID_ARG_TYPE', () => write(data), inspect(data));
  }
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'before');
});

test('only the promised forms take an iterable', async () => {
  fs.writeFileSync(file, 'before');
  for (const options of [{}, { signal: new AbortController().signal }]) {
    assert.throws(() => fs.writeFile(file, ['a', 'b'], options, () => {}), { code: 'ERR_INVALID_ARG_TYPE' });
  }
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'before');
});

test('a closed FileHandle says so before anything about the data', async () => {
  const handle = await fs.promises.open(file, 'r+');
  await handle.close();
  for (const data of [5, [], 'text']) await refuses('EBADF', () => handle.writeFile(data));
});

test('a write has its own flag for one that is not given, and touches no file for an encoding it cannot use', () => {
  for (const flag of [undefined, null, 0, '']) {
    fs.writeFileSync(file, 'old');
    fs.writeFileSync(file, 'a', { flag, flush: null });
    fs.appendFileSync(file, 'b', { flag });
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'ab');
  }
  assert.throws(() => fs.writeFileSync(file, 'new', 'buffer'), { code: 'ERR_UNKNOWN_ENCODING' });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'ab');
});

test('the promised readFile reads for any flag that is empty', async () => {
  fs.writeFileSync(file, 'text');
  for (const flag of ['', 0, NaN, null]) assert.strictEqual(await fs.promises.readFile(file, { flag, encoding: 'utf8' }), 'text');
});

test('FileHandle.read takes options that are inherited, and rejects for one that throws', async () => {
  fs.writeFileSync(file, 'text');
  await withHandle(async (handle) => {
    const buffer = Buffer.alloc(3);
    assert.strictEqual((await handle.read(Object.create({ buffer, length: 2, position: 1 }))).buffer, buffer);
    assert.strictEqual(buffer.toString(), 'ex\0');
    await handle.read(buffer, Object.create({ length: 2, position: 2 }));
    assert.strictEqual(buffer.toString(), 'xt\0');
    const read = handle.read({ get buffer() { throw new Error('mine'); } });
    await assert.rejects(read, { message: 'mine' });
  });
});

test('FileHandle.writeFile takes the pieces of an iterable', async () => {
  fs.writeFileSync(file, '');
  await withHandle((handle) => handle.writeFile(['a', Buffer.from('b'), 'c']));
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'abc');
});

const reads = {
  readFileSync: (options) => fs.readFileSync(file, options),
  readFile: (options) => called('readFile', file, options),
  'promises.readFile': (options) => fs.promises.readFile(file, options),
};
for (const [name, read] of Object.entries(reads)) test(`${name} opens with its flag`, async () => {
  fs.writeFileSync(file, 'text');
  for (const flag of ['bad', 'rx', {}]) await refuses('ERR_INVALID_ARG_VALUE', () => read({ flag }), inspect(flag));
  await refuses('ERR_OUT_OF_RANGE', () => read({ flag: 1.5 }));
  for (const flag of [undefined, null, 'r', 'r+', fs.constants.O_RDONLY]) assert.strictEqual(await read({ flag, encoding: 'utf8' }), 'text');
  assert.strictEqual(String(await read({ flag: 'w+' })), '');
});

test('an encoding that there is not is refused at the call', async () => {
  fs.writeFileSync(file, 'text');
  const calls = [...Object.values(reads), (options) => fs.writeFileSync(file, 'new', options), (options) => fs.promises.writeFile(file, 'new', options), (options) => fs.readdirSync(folder, options)];
  for (const call of calls) {
    await refuses('ERR_INVALID_ARG_VALUE', () => call('nope'));
    await refuses('ERR_INVALID_ARG_VALUE', () => call({ encoding: 'nope' }));
    await refuses('ERR_INVALID_ARG_TYPE', () => call(5));
  }
  assert.throws(() => fs.readFile(file, 'nope', () => {}), { code: 'ERR_INVALID_ARG_VALUE' });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'text');
  for (const read of Object.values(reads)) await refuses('ERR_UNKNOWN_ENCODING', () => read('buffer'));
});

test('FileHandle.read takes null for a length that is not given', async () => {
  fs.writeFileSync(file, 'text');
  const three = () => Buffer.alloc(3);
  for (const args of [[three(), 0, null, 0], [three(), { length: null, position: 0 }], [{ buffer: three(), length: null, position: 0 }]]) {
    const { bytesRead, buffer } = await withHandle((handle) => handle.read(...args));
    assert.deepStrictEqual([bytesRead, buffer.toString()], [3, 'tex']);
  }
  assert.strictEqual(await withHandle(({ fd }) => called('read', fd, three(), 0, null, 0)), 0);
});

test('util.promisify names what the calls give', async () => {
  fs.writeFileSync(file, 'text');
  const buffer = Buffer.from('ab');
  await withHandle(async ({ fd }) => {
    const run = (name, ...args) => promisify(fs[name])(fd, ...args);
    assert.deepStrictEqual(await run('write', buffer, 0, 2, 0), { bytesWritten: 2, buffer });
    assert.deepStrictEqual(await run('read', buffer, 0, 2, 2), { bytesRead: 2, buffer });
    assert.deepStrictEqual(await run('writev', [buffer], 0), { bytesWritten: 2, buffer: [buffer] });
    assert.deepStrictEqual(await run('readv', [buffer], 0), { bytesRead: 2, buffers: [buffer] });
  });
});
