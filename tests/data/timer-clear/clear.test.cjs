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
test('one that is cleared in its own callback does not start again', async () => {
  const ran = [];
  for (const [name, clear] of Object.entries({ handle: clearTimeout, id: (timer) => clearTimeout(Number(timer)) })) {
    const timer = setTimeout(() => { ran.push(name); if (ran.length < 9) { clear(timer); timer.refresh(); } }, 2);
  }
  await sleep(40);
  assert.deepStrictEqual(ran.sort(), ['handle', 'id']);
});
test('no two handles are equal', () => {
  for (const [set, clear] of [[setTimeout, clearTimeout], [setInterval, clearInterval], [setImmediate, clearImmediate]]) {
    const [a, b] = [set(() => {}, 1000), set(() => {}, 1000)];
    assert.notDeepStrictEqual(a, b);
    clear(a);
    clear(b);
  }
});
// what the hooks see of the timers that `body` makes or refreshes in `mine`
const hooked = async (body) => {
  const events = [], ids = new Map();
  let ours = false;
  const seen = (name) => (id) => { if (ids.has(id)) events.push(name + ids.get(id)); };
  const init = (id, type) => { if (ours && type === 'Timeout') { ids.set(id, ids.size + 1); events.push('init' + ids.size); } };
  const hook = require('node:async_hooks').createHook({ init, before: seen('before'), after: seen('after'), destroy: seen('destroy') }).enable();
  const mine = (run) => { ours = true; try { return run(); } finally { ours = false; } };
  try { await body(mine, () => events.push('ran')); await sleep(15); } finally { hook.disable(); }
  return events.join(' ');
};
test('a refresh in the callback keeps the async resource', async () => {
  let count = 0;
  const events = await hooked(async (mine, ran) => {
    const timer = mine(() => setTimeout(() => { ran(); if (++count < 2) mine(() => timer.refresh()); }, 5));
    await sleep(40);
  });
  assert.strictEqual(events, 'init1 before1 ran after1 before1 ran after1 destroy1');
});
test('a refresh after the end makes a new async resource', async () => {
  const first = 'init1 before1 ran after1 destroy1';
  const again = (after) => hooked(async (mine, ran) => {
    const timer = mine(() => setTimeout(ran, 5));
    await sleep(20);
    mine(() => timer.refresh());
    after(timer);
    await sleep(20);
  });
  assert.strictEqual(await again(() => {}), first + ' init2 before2 ran after2 destroy2');
  assert.strictEqual(await again(clearTimeout), first + ' init2 destroy2');
});
