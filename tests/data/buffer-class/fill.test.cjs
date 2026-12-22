const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const hex = (buffer) => buffer.toString('hex');
const filled = (...args) => hex(Buffer.alloc(5, 7).fill(...args));

test('Buffer.alloc repeats the whole fill, in its encoding', () => {
  for (const [args, expected] of [
    [['ab'], '6162616261'], [['a'], '6161616161'], [['é'], 'c3a9c3a9c3'], [['€x'], 'e282ac78e2'], [['é', 'latin1'], 'e9e9e9e9e9'],
    [['ab', 'utf16le'], '6100620061'], [['0102', 'hex'], '0102010201'], [['AQID', 'base64'], '0102030102'], [[''], '0000000000'],
    [[Buffer.from('xyz')], '78797a7879'], [[new Uint8Array([1, 2])], '0102010201'], [[new Uint16Array([0x0201, 0x0403])], '0102030401'],
    [[257], '0101010101'], [[-1], 'ffffffffff'], [[1.9], '0101010101'], [[true], '0101010101'], [[null], '0000000000'], [[undefined], '0000000000'],
  ]) assert.equal(hex(Buffer.alloc(5, ...args)), expected, String(args));
  assert.equal(hex(Buffer.alloc(0, 'ab')), '');
});
test('fill takes a string, an encoding and a range', () => {
  assert.equal(filled('ab'), '6162616261');
  assert.equal(filled('ab', 1), '0761626162');
  assert.equal(filled('ab', 1, 4), '0761626107');
  assert.equal(filled('6162', 'hex'), '6162616261');
  assert.equal(filled('6162', 2, 'hex'), '0707616261');
  assert.equal(filled('6162', 1, 3, 'hex'), '0761620707');
  assert.equal(filled('', 1, 3), '0700000707');
  assert.equal(filled(Buffer.from('abc'), 1), '0761626361');
  assert.equal(filled(9, 2, 4), '0707090907');
  assert.equal(filled(9, 3, 3), '0707070707');
  assert.equal(filled(9, 4, 2), '0707070707');
  const buffer = Buffer.from('abcdef');
  assert.equal(buffer.subarray(2, 4).fill('z').buffer, buffer.buffer);
  assert.equal(buffer.toString(), 'abzzef');
});
test('a fill without bytes, an unknown encoding and a bad range are refused', () => {
  for (const value of [Buffer.alloc(0), new Uint8Array(0)]) assert.throws(() => filled(value), { code: 'ERR_INVALID_ARG_VALUE' });
  assert.throws(() => filled('zz', 'hex'), { code: 'ERR_INVALID_ARG_VALUE' });
  assert.throws(() => Buffer.alloc(5, 'a', 'hex'), { code: 'ERR_INVALID_ARG_VALUE' });
  assert.throws(() => filled('a', 'none'), { code: 'ERR_UNKNOWN_ENCODING' });
  assert.throws(() => filled('a', 0, 5, 5), { code: 'ERR_INVALID_ARG_TYPE' });
  for (const range of [[-1], [0, 6], [0, -1], [NaN], [0, 1.5]]) assert.throws(() => filled(1, ...range), { code: 'ERR_OUT_OF_RANGE' });
  assert.throws(() => filled(1, null), { code: 'ERR_INVALID_ARG_TYPE' });
});
test('the sizes of alloc, allocUnsafe and allocUnsafeSlow', () => {
  for (const name of ['alloc', 'allocUnsafe', 'allocUnsafeSlow']) {
    assert.equal(Buffer[name](3).length, 3);
    assert.ok(Buffer.isBuffer(Buffer[name](0)));
    for (const size of [-1, NaN, Infinity]) assert.throws(() => Buffer[name](size), { name: 'RangeError', code: 'ERR_OUT_OF_RANGE' });
    for (const size of ['3', null, undefined, {}]) assert.throws(() => Buffer[name](size), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
  }
  const whole = Buffer.allocUnsafeSlow(8192);
  assert.equal(whole.buffer.byteLength, 8192);
  assert.equal(require('node:crypto').randomFillSync(whole, 0, 8192), whole);
});
