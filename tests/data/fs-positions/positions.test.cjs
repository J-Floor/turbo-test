const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const file = join(fs.mkdtempSync(join(tmpdir(), 'positions-')), 'file');
process.on('exit', () => fs.rmSync(join(file, '..'), { recursive: true, force: true }));

const called = (method, ...args) => new Promise((resolve, reject) => {
  fs[method](...args, (error, count) => (error ? reject(error) : resolve(count)));
});
// `use` gets a descriptor and a FileHandle, both at the position 4 of the file
const at4 = async (use) => {
  fs.writeFileSync(file, '0123456789');
  const handle = await fs.promises.open(file, 'r+');
  await handle.read(Buffer.alloc(4), 0, 4, null);
  try { return await use(handle.fd, handle); } finally { await handle.close(); }
};
const shown = (value) => (typeof value === 'bigint' ? `${value}n` : JSON.stringify(value) ?? String(value));

const bytes = () => Buffer.from('ab');
const writes = {
  writeSync: (fd, handle, at) => fs.writeSync(fd, bytes(), 0, 2, at),
  'writeSync with options': (fd, handle, at) => fs.writeSync(fd, bytes(), { position: at }),
  'writeSync of text': (fd, handle, at) => fs.writeSync(fd, 'ab', at),
  'writeSync of encoded text': (fd, handle, at) => fs.writeSync(fd, '6162', at, 'hex'),
  write: (fd, handle, at) => called('write', fd, bytes(), 0, 2, at),
  'write with options': (fd, handle, at) => called('write', fd, bytes(), { position: at }),
  'write of text': (fd, handle, at) => called('write', fd, 'ab', at),
  'write of encoded text': (fd, handle, at) => called('write', fd, '6162', at, 'hex'),
  'FileHandle.write': (fd, handle, at) => handle.write(bytes(), 0, 2, at),
  'FileHandle.write with options': (fd, handle, at) => handle.write(bytes(), { position: at }),
  'FileHandle.write of text': (fd, handle, at) => handle.write('ab', at),
  'FileHandle.write of encoded text': (fd, handle, at) => handle.write('6162', at, 'hex'),
  writevSync: (fd, handle, at) => fs.writevSync(fd, [Buffer.from('a'), Buffer.from('b')], at),
  writev: (fd, handle, at) => called('writev', fd, [Buffer.from('a'), Buffer.from('b')], at),
};
const noPlaces = [null, undefined, NaN, -1, -2, 1.5, Infinity, 2 ** 53, 2n, -1n, '2', 'utf8', 'hex', true, {}];
for (const [name, write] of Object.entries(writes)) test(`${name} goes to a whole number, and else to the current position`, async () => {
  const written = (at) => at4(async (fd, handle) => { await write(fd, handle, at); return fs.readFileSync(file, 'utf8'); });
  assert.strictEqual(await written(0), 'ab23456789');
  assert.strictEqual(await written(2), '01ab456789');
  for (const at of noPlaces) assert.strictEqual(await written(at), '0123ab6789', shown(at));
});

const into = (run) => async (fd, handle, at) => {
  const buffer = Buffer.alloc(2);
  await run(fd, handle, at, buffer);
  return buffer.toString();
};
const vectors = {
  readvSync: into((fd, handle, at, buffer) => fs.readvSync(fd, [buffer.subarray(0, 1), buffer.subarray(1)], at)),
  readv: into((fd, handle, at, buffer) => called('readv', fd, [buffer.subarray(0, 1), buffer.subarray(1)], at)),
};
for (const [name, read] of Object.entries(vectors)) test(`${name} reads at a whole number, and else at the current position`, async () => {
  const found = (at) => at4((fd, handle) => read(fd, handle, at));
  assert.strictEqual(await found(2), '23');
  for (const at of noPlaces) assert.strictEqual(await found(at), '45', shown(at));
});

const reads = {
  readSync: into((fd, handle, at, buffer) => fs.readSync(fd, buffer, 0, 2, at)),
  'readSync with options': into((fd, handle, at, buffer) => fs.readSync(fd, buffer, { position: at })),
  read: into((fd, handle, at, buffer) => called('read', fd, buffer, 0, 2, at)),
  'read with options': into((fd, handle, at, buffer) => called('read', fd, { buffer, position: at })),
  'FileHandle.read': into((fd, handle, at, buffer) => handle.read(buffer, 0, 2, at)),
  'FileHandle.read with options': into((fd, handle, at, buffer) => handle.read({ buffer, position: at })),
};
const refused = [
  [NaN, 'It must be an integer. Received NaN'],
  [1.5, 'It must be an integer. Received 1.5'],
  [Infinity, 'It must be an integer. Received Infinity'],
  [-2, 'It must be >= -1 && <= 9007199254740991. Received -2'],
  [2 ** 53, 'It must be >= -1 && <= 9007199254740991. Received 9_007_199_254_740_992'],
  [-2n, 'It must be >= -1 && <= 9223372036854775805. Received -2n'],
  [2n ** 63n, 'It must be >= -1 && <= 9223372036854775805. Received 9_223_372_036_854_775_808n'],
];
const wrongTypes = [['2', "type string ('2')"], ['utf8', "type string ('utf8')"], [true, 'type boolean (true)'], [{}, 'an instance of Object']];
for (const [name, read] of Object.entries(reads)) test(`${name} refuses what is no position`, async () => {
  const found = (at) => at4((fd, handle) => read(fd, handle, at));
  for (const at of [2, 2n]) assert.strictEqual(await found(at), '23');
  for (const at of [null, undefined, -1, -1n]) assert.strictEqual(await found(at), '45', shown(at));
  for (const [at, why] of refused) {
    await assert.rejects(found(at), { name: 'RangeError', code: 'ERR_OUT_OF_RANGE', message: `The value of "position" is out of range. ${why}` });
  }
  for (const [at, received] of wrongTypes) {
    await assert.rejects(found(at), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: `The "position" argument must be of type bigint or integer. Received ${received}` });
  }
});

test('an encoding in the place of the position is not one', async () => {
  const written = (write) => at4(async (fd, handle) => { await write(fd, handle); return fs.readFileSync(file, 'utf8'); });
  assert.strictEqual(await written((fd) => fs.writeSync(fd, 'z', 'utf8')), '0123z56789');
  assert.strictEqual(await written((fd) => called('write', fd, 'text', 'utf8')), '0123text89');
  assert.strictEqual(await written((fd, handle) => handle.write('z', 'utf8')), '0123z56789');
});
