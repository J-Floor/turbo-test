const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const code = (expected) => (error) => { assert.equal(error.code, expected, error.message); return true; };
const later = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

test('map, filter, flatMap, drop and take give streams', async () => {
  const numbers = () => Readable.from([1, 2, 3, 4]);
  const mapped = numbers().map(async (value) => value * 2);
  assert.ok(mapped instanceof Readable && mapped.readableObjectMode);
  assert.deepEqual(await mapped.toArray(), [2, 4, 6, 8]);
  assert.deepEqual(await numbers().filter((value) => value % 2).toArray(), [1, 3]);
  assert.deepEqual(await numbers().flatMap((value) => [value, -value]).take(3).toArray(), [1, -1, 2]);
  assert.deepEqual(await numbers().drop(3).toArray(), [4]);
  assert.deepEqual(await numbers().take(0).toArray(), []);
  assert.deepEqual(await new Readable({ read() { this.push('ab'); this.push(null); } }).map(String).toArray(), ['ab']);
});

test('forEach, some, every, find and reduce', async () => {
  const numbers = () => Readable.from([1, 2, 3]), seen = [];
  assert.equal(await numbers().forEach(async (value, { signal }) => { seen.push(value, signal.aborted); }), undefined);
  assert.deepEqual(seen, [1, false, 2, false, 3, false]);
  assert.deepEqual([await numbers().some((value) => value > 2), await numbers().some((value) => value > 3)], [true, false]);
  assert.deepEqual([await numbers().every((value) => value > 0), await numbers().every((value) => value > 1)], [true, false]);
  assert.deepEqual([await numbers().find((value) => value > 1), await numbers().find((value) => value > 3)], [2, undefined]);
  assert.deepEqual([await numbers().reduce((sum, value) => sum + value), await numbers().reduce(async (sum, value) => sum + value, 10)], [6, 16]);
  assert.equal(await Readable.from([]).reduce((sum) => sum, undefined), undefined);
  await assert.rejects(Readable.from([]).reduce((sum) => sum), code('ERR_MISSING_ARGS'));
});

test('concurrency runs calls together and keeps the order', async () => {
  let running = 0, most = 0;
  const work = async (value) => { most = Math.max(most, ++running); await later(value === 1 ? 30 : 5); running--; return value; };
  assert.deepEqual(await Readable.from([1, 2, 3, 4, 5]).map(work, { concurrency: 2 }).toArray(), [1, 2, 3, 4, 5]);
  assert.equal(most, 2);
});

test('an endless source is closed once enough is taken', async () => {
  let closed = false, made = 0;
  async function* endless() { try { while (true) yield ++made; } finally { closed = true; } }
  assert.deepEqual(await Readable.from(endless()).filter((value) => value % 2 === 0).take(2).toArray(), [2, 4]);
  await later(5);
  assert.equal(closed, true);
});

test('failures and aborts end the stream', async () => {
  await assert.rejects(Readable.from([1, 2]).map((value) => { if (value === 2) throw new Error('two'); return value; }).toArray(), { message: 'two' });
  const source = new Readable({ read() {} });
  setTimeout(() => source.destroy(new Error('gone')), 5);
  await assert.rejects(source.toArray(), { message: 'gone' });
  const controller = new AbortController();
  const slow = Readable.from([1, 2, 3]).map((value) => later(5, value), { signal: controller.signal });
  controller.abort();
  await assert.rejects(slow.toArray(), { name: 'AbortError' });
  await assert.rejects(Readable.from([1]).reduce((a) => a, 0, { signal: AbortSignal.abort() }), { name: 'AbortError', code: 'ABORT_ERR' });
  await assert.rejects(Readable.from([1]).toArray({ signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('bad arguments', async () => {
  const one = () => Readable.from([1]);
  assert.throws(() => one().map(1), code('ERR_INVALID_ARG_TYPE'));
  assert.throws(() => one().filter(), code('ERR_INVALID_ARG_TYPE'));
  assert.throws(() => one().map(String, 1), code('ERR_INVALID_ARG_TYPE'));
  assert.throws(() => one().map(String, { concurrency: 0 }), code('ERR_OUT_OF_RANGE'));
  assert.throws(() => one().map(String, { concurrency: 'a' }), code('ERR_OUT_OF_RANGE'));
  assert.throws(() => one().take(-1), code('ERR_OUT_OF_RANGE'));
  assert.throws(() => one().take(1, { signal: 1 }), code('ERR_INVALID_ARG_TYPE'));
  await assert.rejects(one().forEach(1), code('ERR_INVALID_ARG_TYPE'));
  await assert.rejects(one().toArray(1), code('ERR_INVALID_ARG_TYPE'));
  assert.throws(() => new Readable.prototype.map(String), code('ERR_ILLEGAL_CONSTRUCTOR'));
  assert.deepEqual([Readable.prototype.map.name, Readable.prototype.map.length, Object.keys(Readable.prototype).includes('map')], ['map', 2, false]);
});
