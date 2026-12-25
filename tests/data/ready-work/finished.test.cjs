const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { createHook, executionAsyncId } = require('node:async_hooks');
const { randomBytes, randomFill } = require('node:crypto');
const fs = require('node:fs');
const zlib = require('node:zlib');

const stream = (event) => (tell) => { const file = fs.createReadStream(__filename); file.once(event, tell); file.resume(); };
const works = {
  'fs.stat': (tell) => fs.stat(__filename, tell),
  randomBytes: (tell) => randomBytes(4, tell),
  randomFill: (tell) => randomFill(Buffer.alloc(4), tell),
  gzip: (tell) => zlib.gzip('x', tell),
  'the opening of a file stream': stream('open'),
  'a piece of a file stream': stream('data'),
  'the end of a file stream': stream('end'),
};

for (const [name, work] of Object.entries(works)) test(`async_hooks lead from ${name} back to its caller`, async () => {
  const store = new Map();
  const hook = createHook({ init(id) { store.set(id, store.get(executionAsyncId())); } }).enable();
  const found = await new Promise((resolve) => {
    setTimeout(() => {
      store.set(executionAsyncId(), 'request');
      work(() => resolve(store.get(executionAsyncId())));
    }, 1);
  });
  hook.disable();
  assert.strictEqual(found, 'request');
});

for (const name of ['fs.stat', 'randomBytes', 'gzip']) test(`an error in the callback of ${name} is told before its ticks`, async () => {
  const listeners = process.listeners('uncaughtException');
  process.removeAllListeners('uncaughtException');
  const seen = [];
  await new Promise((resolve) => {
    process.once('uncaughtException', (error) => seen.push(error.message));
    works[name](() => {
      process.nextTick(() => seen.push('tick'));
      Promise.resolve().then(() => seen.push('promise'));
      setTimeout(resolve, 20);
      throw new Error('error');
    });
  });
  for (const listener of listeners) process.on('uncaughtException', listener);
  assert.deepStrictEqual(seen, ['error', 'tick', 'promise']);
});
