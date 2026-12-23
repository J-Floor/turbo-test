const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { duplexPair } = require('node:stream');

test('a side that is destroyed ends the other, which may still have bytes to write', async () => {
  const [one, two] = duplexPair({ highWaterMark: 8 });
  assert.equal(two.write(Buffer.alloc(64)), false);
  two.resume();
  one.destroy();
  await once(two, 'end');
  assert.deepEqual([two.readableEnded, two.destroyed, two.writable], [true, false, true]);
  two.destroy();
});

test('an error destroys both, and only its own side reports it', async () => {
  const [one, two] = duplexPair();
  const errors = [];
  one.on('error', (error) => errors.push(['one', error.message]));
  two.on('error', (error) => errors.push(['two', error.message]));
  one.destroy(new Error('broken'));
  await once(two, 'close');
  assert.deepEqual([one.destroyed, two.destroyed, errors], [true, true, [['one', 'broken']]]);
});
