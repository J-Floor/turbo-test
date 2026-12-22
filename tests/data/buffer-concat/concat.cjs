const test = globalThis.test || require('node:test');
const assert = require('node:assert');

const parts = () => [Buffer.from('ab'), Buffer.from('cd')];

test('cuts and zero-fills to totalLength', () => {
  assert.deepStrictEqual([...Buffer.concat(parts(), 3)], [97, 98, 99]);
  assert.deepStrictEqual([...Buffer.concat(parts(), 6)], [97, 98, 99, 100, 0, 0]);
  assert.deepStrictEqual([...Buffer.concat(parts(), 0)], []);
  assert.deepStrictEqual([...Buffer.concat([], 5)], []);
  assert.deepStrictEqual([...Buffer.concat(parts(), undefined)], [97, 98, 99, 100]);
  assert.deepStrictEqual([...Buffer.concat([new Uint8Array([1, 2])])], [1, 2]);
});

test("refuses a totalLength with Node's errors", () => {
  const refuses = (length, code, message) => assert.throws(() => Buffer.concat(parts(), length), { code, message });
  const range = 'The value of "length" is out of range. It must be >= 0 && <= 9007199254740991. Received ';
  refuses(null, 'ERR_INVALID_ARG_TYPE', 'The "length" argument must be of type number. Received null');
  refuses('3', 'ERR_INVALID_ARG_TYPE', 'The "length" argument must be of type number. Received type string (\'3\')');
  refuses(1.5, 'ERR_OUT_OF_RANGE', 'The value of "length" is out of range. It must be an integer. Received 1.5');
  refuses(-1, 'ERR_OUT_OF_RANGE', range + '-1');
  refuses(2 ** 53, 'ERR_OUT_OF_RANGE', range + '9_007_199_254_740_992');
});

test('refuses a list or an item of another type', () => {
  assert.throws(() => Buffer.concat('ab'), { code: 'ERR_INVALID_ARG_TYPE', message: 'The "list" argument must be an instance of Array. Received type string (\'ab\')' });
  assert.throws(() => Buffer.concat([Buffer.from('a'), 1]), { code: 'ERR_INVALID_ARG_TYPE', message: 'The "list[1]" argument must be an instance of Buffer or Uint8Array. Received type number (1)' });
  assert.throws(() => Buffer.concat([new Uint16Array([1])]), { code: 'ERR_INVALID_ARG_TYPE' });
});
