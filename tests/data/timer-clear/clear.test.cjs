const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('refresh starts a timer that ran, and none that was cleared', async () => {
  const ran = [];
  const cleared = setTimeout(() => ran.push('cleared'), 2);
  clearTimeout(cleared);
  cleared.refresh();
  const closed = setTimeout(() => ran.push('closed'), 2);
  closed.close();
  closed.refresh();
  const byId = setTimeout(() => ran.push('by id'), 2);
  clearTimeout(Number(byId));
  byId.refresh();
  const interval = setInterval(() => ran.push('interval'), 2);
  clearInterval(interval);
  interval.refresh();
  const again = setTimeout(() => ran.push('again'), 2);
  await sleep(15);
  again.refresh();
  await sleep(15);
  assert.deepStrictEqual(ran, ['again', 'again']);
});

test('an id is a number or a string', async () => {
  const ran = [];
  clearTimeout(Number(setTimeout(() => ran.push('number'), 2)));
  clearTimeout(String(Number(setTimeout(() => ran.push('string'), 2))));
  setTimeout(() => ran.push('kept'), 2);
  for (const nothing of [undefined, null, {}, 'at', '__proto__', NaN, -1, Symbol('x'), { toString() { throw new Error('asked'); } }]) clearTimeout(nothing);
  await sleep(15);
  assert.deepStrictEqual(ran, ['kept']);
});
test('a callback has its timer as this', async () => {
  const seen = [];
  const interval = setInterval(function () { seen.push(this === interval); clearInterval(this); }, 1);
  await new Promise((resolve) => { const timeout = setTimeout(function (a) { seen.push(this === timeout, a); resolve(); }, 20, 'a'); });
  await new Promise((resolve) => { const immediate = setImmediate(function () { seen.push(this === immediate); resolve(); }); });
  assert.deepStrictEqual(seen, [true, true, 'a', true]);
});
test('util.promisify of the timers', async () => {
  const { promisify } = require('node:util');
  const timers = require('node:timers');
  assert.strictEqual(await promisify(setTimeout)(1, 'a'), 'a');
  assert.strictEqual(await promisify(setImmediate)('b'), 'b');
  assert.strictEqual(await promisify(timers.setTimeout)(1, 'c'), 'c');
});
