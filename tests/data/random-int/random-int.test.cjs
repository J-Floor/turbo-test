const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const test = globalThis.it ?? require('node:test').test;

test('randomInt', async () => {
  for (const range of [[6], [5, 6], [-3, 4], [0, 2 ** 48 - 1], [Number.MAX_SAFE_INTEGER - 5, Number.MAX_SAFE_INTEGER]]) {
    const [min, max] = range.length === 1 ? [0, range[0]] : range;
    for (let i = 0; i < 200; i++) { const n = crypto.randomInt(...range); assert.ok(Number.isSafeInteger(n) && n >= min && n < max, `${n}`); }
    let sync = true;
    const n = await new Promise((resolve, reject) => { crypto.randomInt(...range, (error, value) => { assert.equal(sync, false); if (error) reject(error); else resolve(value); }); sync = false; });
    assert.ok(n >= min && n < max);
  }
  assert.ok(Array.from({ length: 50 }, () => crypto.randomInt(2 ** 40)).some((n) => n > 2 ** 32));
  assert.equal(crypto.randomInt(4, 9, () => {}), undefined);
  assert.equal(crypto.randomInt.length, 3);
  const order = [];
  crypto.randomInt(5);
  await new Promise((resolve) => { setImmediate(() => { order.push('turn'); resolve(); }); crypto.randomInt(5, () => order.push('drawn')); });
  assert.deepEqual(order, ['drawn', 'turn']);
  const range = (name, rule, value) => ['RangeError', 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be ${rule}. Received ${value}`];
  const type = (name, value) => ['TypeError', 'ERR_INVALID_ARG_TYPE', `The "${name}" argument must be a safe integer. Received ${value}`];
  for (const [bad, expected] of [
    [['1'], type('max', "type string ('1')")], [[1.5], type('max', 'type number (1.5)')], [[NaN, 4], type('min', 'type number (NaN)')],
    [[0], range('max', 'greater than the value of "min" (0)', 0)], [[4, 2], range('max', 'greater than the value of "min" (4)', 2)],
    [[0, 2 ** 48], range('max - min', '<= 281474976710655', '281_474_976_710_656')],
  ]) {
    let error;
    try { crypto.randomInt(...bad); } catch (thrown) { error = thrown; }
    assert.deepEqual([error.name, error.code, error.message], expected);
  }
  assert.throws(() => crypto.randomInt(1, 2, 3), { code: 'ERR_INVALID_ARG_TYPE' });
});
