const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');

test('the loop turns as often as a test needs', async () => {
  let turns = 0;
  await new Promise((resolve) => {
    const turn = () => (++turns === 2100000 ? resolve() : setImmediate(turn));
    turn();
  });
  assert.equal(turns, 2100000);
});
