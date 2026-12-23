// One view of every class, made and checked on both sides of a channel.
const assert = require('node:assert');

const numbers = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, Float16Array];
const bigs = [BigInt64Array, BigUint64Array];
const expected = () => [...numbers.map((View) => new View([1, 2, 3])), ...bigs.map((View) => new View([1n, 2n]))];
const words = () => new DataView(new Uint8Array([9, 1, 2, 3]).buffer, 1, 2);

exports.message = () => {
  const slice = Buffer.from('hello').subarray(1, 3);
  const message = {
    check: true,
    // a byte before each, so that none starts at a boundary in the message
    all: expected().flatMap((view) => [new Uint8Array(1), view]),
    parts: numbers.map((View) => new View([7, 8, 9]).subarray(1, 2)),
    empty: [new Uint8Array(0), new Float64Array(0), Buffer.alloc(0), new DataView(new ArrayBuffer(0))],
    data: words(), slice, nested: { map: new Map([['key', slice]]), set: new Set([slice]) }, twice: [slice, slice],
  };
  message.itself = message;
  return message;
};
function check(message) {
  message.all.forEach((view, index) => {
    const wanted = index % 2 ? expected()[(index - 1) / 2] : new Uint8Array(1);
    assert.strictEqual(view.constructor, wanted.constructor);
    assert.deepStrictEqual([...view], [...wanted]);
  });
  assert.deepStrictEqual(message.parts.map((view) => [view.constructor.name, ...view]), numbers.map((View) => [View.name, 8]));
  assert.deepStrictEqual(message.empty.map((view) => [view.constructor.name, view.byteLength]), [['Uint8Array', 0], ['Float64Array', 0], ['Buffer', 0], ['DataView', 0]]);
  assert.ok(message.data instanceof DataView);
  assert.deepStrictEqual([message.data.byteLength, message.data.getUint16(0)], [2, 258]);
  const { slice, nested } = message;
  assert.ok(Buffer.isBuffer(slice));
  assert.strictEqual(slice.toString(), 'el');
  for (const same of [nested.map.get('key'), [...nested.set][0], ...message.twice]) assert.strictEqual(same, slice);
  assert.strictEqual(message.itself, message);
}
// What is wrong with a message that has arrived, or 'nothing'.
exports.problem = (message) => {
  try { check(message); return 'nothing'; } catch (error) { return error.message; }
};
