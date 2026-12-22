const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const hex = (buffer) => buffer.toString('hex');

test('slice shares the memory, as subarray', () => {
  const buffer = Buffer.from('abcdef');
  buffer.slice(1, 3)[0] = 65;
  buffer.slice(-2).write('YZ');
  assert.equal(buffer.toString(), 'aAcdYZ');
  assert.ok(Buffer.isBuffer(buffer.slice()));
});
test('the old constructor, with and without new', () => {
  for (const made of [Buffer('é'), new Buffer('é')]) assert.equal(hex(made), 'c3a9');
  assert.equal(hex(new Buffer('6162', 'hex')), '6162');
  assert.equal(hex(new Buffer(3)), '000000');
  assert.equal(hex(new Buffer([1, 257])), '0101');
  const memory = new Uint8Array([1, 2, 3, 4]).buffer;
  assert.equal(new Buffer(memory, 1, 2).buffer, memory);
  assert.throws(() => new Buffer(), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => new Buffer(5, 'utf8'), { code: 'ERR_INVALID_ARG_TYPE' });
});
test('derived arrays are Buffers', () => {
  const buffer = Buffer.from('abc');
  for (const made of [buffer.map((byte) => byte), buffer.filter(() => true), buffer.subarray(1), Buffer.of(1, 2)]) assert.ok(Buffer.isBuffer(made));
  assert.equal(buffer.constructor, Buffer);
  assert.equal(Object.getPrototypeOf(Buffer.prototype), Uint8Array.prototype);
  assert.equal(buffer.parent, buffer.buffer);
  assert.equal(buffer.offset, buffer.byteOffset);
});
test('copyBytesFrom copies items of any typed array', () => {
  const view = new Uint16Array([0x0201, 0x0403, 0x0605]);
  assert.equal(hex(Buffer.copyBytesFrom(view)), '010203040506');
  assert.equal(hex(Buffer.copyBytesFrom(view, 1)), '03040506');
  assert.equal(hex(Buffer.copyBytesFrom(view, 1, 1)), '0304');
  assert.equal(hex(Buffer.copyBytesFrom(view, 9)), '');
  const copy = Buffer.copyBytesFrom(view); copy[0] = 9;
  assert.equal(view[0], 0x0201);
  assert.throws(() => Buffer.copyBytesFrom([1]), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => Buffer.copyBytesFrom(view, -1), { code: 'ERR_OUT_OF_RANGE' });
});
test('a search in UTF-16 stays on its two-byte units', () => {
  const units = Buffer.from([0, 97, 0, 98, 0]);
  assert.equal(units.indexOf('a', 0, 'utf16le'), -1);
  assert.equal(units.includes('\u6100', 0, 'ucs2'), true);
  const text = Buffer.from('abab', 'utf16le');
  assert.equal(text.indexOf('a', 2, 'utf16le'), 4);
  assert.equal(text.indexOf('b', 4, 'ucs2'), 6);
  assert.equal(text.lastIndexOf('a', -1, 'ucs2'), 4);
  assert.equal(text.indexOf(Buffer.from('ba', 'utf16le'), 0, 'utf16le'), 2);
  assert.throws(() => text.indexOf('a', 0, ''), { code: 'ERR_UNKNOWN_ENCODING' });
});
test('ranges of toString and of the encoding methods', () => {
  const buffer = Buffer.from('abcde');
  for (const [args, expected] of [[[1, 3], 'bc'], [[-3, 2], 'ab'], [[3, 1], ''], [[5, Symbol('end')], ''], [[1.9, 3.9], 'bc'], [[undefined, 99], 'abcde']]) {
    assert.equal(buffer.toString('latin1', ...args), expected);
  }
  assert.equal(buffer.latin1Slice(6, 6), '');
  assert.throws(() => buffer.latin1Slice(0, 6), { code: 'ERR_OUT_OF_RANGE' });
  assert.equal(Buffer.from('é').toLocaleString(), 'é');
  assert.equal(hex(Buffer.from(new Uint8Array([1, 2, 3, 4]).buffer, 1.5)), '020304');
  assert.equal(require('node:util').inspect(Buffer.alloc(0)), '<Buffer >');
});
test('arguments that are not bytes are named in the error', () => {
  assert.throws(() => Buffer.compare('a', buffer()), /"buf1" argument must be an instance of Buffer or Uint8Array\. Received type string/);
  assert.throws(() => buffer().equals('a'), /"otherBuffer" argument/);
  assert.throws(() => Buffer.byteLength(5), /"string" argument must be of type string/);
  function buffer() { return Buffer.from('a'); }
});
