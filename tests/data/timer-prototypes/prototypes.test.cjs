const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Runs `during` with other functions in the place of methods of a prototype.
async function replaced(prototype, methods, during) {
  const own = Object.keys(methods).map((name) => [name, Object.getOwnPropertyDescriptor(prototype, name)]);
  for (const [name, value] of Object.entries(methods)) Object.defineProperty(prototype, name, { value, writable: true, configurable: true });
  try { return await during(); } finally { for (const [name, descriptor] of own) Object.defineProperty(prototype, name, descriptor); }
}

test('to set and clear a timer calls no method of Map or Array', async () => {
  const calls = [];
  let seen;
  const counted = (prototype, names) => Object.fromEntries(names.map((name) => {
    const own = prototype[name];
    return [name, function (...args) { calls[calls.length] = name; return own.apply(this, args); }];
  }));
  const maps = counted(Map.prototype, ['get', 'set', 'has', 'delete', 'clear']);
  const lists = counted(Array.prototype, ['push', 'pop', 'shift', 'splice', 'sort']);
  await replaced(Map.prototype, maps, () => replaced(Array.prototype, lists, () => {
    calls.length = 0;
    clearTimeout(setTimeout(() => {}, 5));
    seen = calls.length;
  }));
  assert.strictEqual(seen, 0, calls.join());
});

for (const name of ['get', 'set', 'delete']) {
  test(`timers with Map.prototype.${name} that does nothing`, async () => {
    const ran = [];
    await replaced(Map.prototype, { [name]: () => undefined }, async () => {
      clearTimeout(setTimeout(() => ran.push('cleared'), 5));
      await new Promise((resolve) => setTimeout(() => { ran.push('once'); resolve(); }, 3));
      const interval = setInterval(() => { ran.push('interval'); if (ran.length === 3) clearInterval(interval); }, 1);
      await sleep(20);
    });
    await sleep(5);
    assert.deepStrictEqual(ran, ['once', 'interval', 'interval']);
  });
}

test('Map.prototype.set that throws', () => replaced(Map.prototype, { set() { throw new Error('full'); } }, () => {
  clearTimeout(setTimeout(() => {}, 5));
}));
