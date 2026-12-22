const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const { Transform, pipeline } = require('node:stream');

const closed = (child) => new Promise((resolve) => child.on('close', resolve));

test('a stream put in the place of a child pipe reads what the child writes to it', async () => {
  const child = spawn('/bin/sh', ['-c', 'printf "started" >&3; printf out'], { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
  const pipe = child.stdio[3];
  let passed = '';
  let read = '';
  const tap = new Transform({ transform(chunk, encoding, callback) { passed += chunk; callback(null, chunk); } });
  const piped = new Promise((resolve) => pipeline(pipe, tap, resolve));
  child.stdio[3] = tap;
  assert.strictEqual(child.stdio[3], tap);
  tap.on('data', (chunk) => { read += chunk; });
  await closed(child);
  assert.strictEqual(await piped, undefined);
  assert.deepStrictEqual([passed, read], ['started', 'started']);
});

test('an entry taken out of stdio does not stop the child', async () => {
  const child = spawn('/bin/sh', ['-c', 'printf text; printf more >&3'], { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
  const pipe = child.stdio[3];
  child.stdio[3] = null;
  let read = '';
  pipe.on('data', (chunk) => { read += chunk; });
  child.stdout.resume();
  assert.strictEqual(await closed(child), 0);
  assert.strictEqual(read, 'more');
});
