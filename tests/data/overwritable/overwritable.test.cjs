const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const fs = require('node:fs');

const owners = {
  fs: [fs, ['mkdtempDisposableSync', 'mkdtempSync', 'readFileSync']],
  'fs.promises': [fs.promises, ['mkdtempDisposable', 'mkdtemp', 'readFile']],
  process: [process, ['execPath', 'argv', 'execArgv']],
  buffer: [require('node:buffer'), ['Blob', 'File']],
  async_hooks: [require('node:async_hooks'), ['asyncWrapProviders']],
  inspector: [require('node:inspector'), ['console']],
};
for (const [title, [owner, names]] of Object.entries(owners)) for (const name of names) {
  test(`${title}.${name} can be replaced and put back`, () => {
    'use strict';
    const before = owner[name];
    assert.notStrictEqual(before, undefined);
    owner[name] = 'mine';
    assert.strictEqual(owner[name], 'mine');
    owner[name] = before;
    assert.strictEqual(owner[name], before);
    assert.strictEqual(Object.getOwnPropertyDescriptor(owner, name).writable, true);
  });
}

test('a replaced process.execPath is not what Workers run with', async () => {
  const { Worker } = require('node:worker_threads');
  const { globalPaths } = require('node:module');
  const real = process.execPath, paths = [...globalPaths];
  const code = "require('node:worker_threads').parentPort.postMessage(process.argv[0])";
  const answer = (options) => new Promise((resolve, reject) => {
    const worker = new Worker(code, { eval: true, ...options });
    worker.on('error', reject);
    worker.on('message', (message) => worker.terminate().then(() => resolve(message)));
  });
  try {
    for (const replaced of ['/nowhere/node', undefined]) {
      process.execPath = replaced;
      assert.strictEqual(await answer({}), real);
      assert.strictEqual(await answer({ workerData: new SharedArrayBuffer(8) }), real);
      assert.deepStrictEqual([...require('node:module').globalPaths], paths);
    }
  } finally { process.execPath = real; }
});
