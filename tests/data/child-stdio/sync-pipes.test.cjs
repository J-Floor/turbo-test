const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');

const run = (script, stdio, options) => spawnSync('sh', ['-c', script], { stdio, encoding: 'utf8', ...options });

test('spawnSync collects the pipes beyond stderr', () => {
  const { output, status } = run('echo three >&3; echo out; echo five >&5', ['ignore', 'pipe', 'pipe', 'pipe', 'ignore', 'pipe']);
  assert.deepEqual([status, output], [0, [null, 'out\n', '', 'three\n', null, 'five\n']]);
});

test('they hold more than a pipe does, up to maxBuffer', () => {
  const stdio = ['ignore', 'pipe', 'pipe', 'pipe'];
  assert.equal(run('head -c 300000 /dev/zero >&3', stdio).output[3].length, 300000);
  const { error } = run('head -c 300000 /dev/zero >&3', stdio, { maxBuffer: 1000 });
  assert.equal(error.code, 'ENOBUFS');
});

test('without an encoding they are Buffers', () => {
  const { output } = spawnSync('sh', ['-c', 'printf x >&3'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
  assert.deepEqual(output, [null, null, null, Buffer.from('x')]);
  assert.equal(String(execFileSync('sh', ['-c', 'echo a; echo b >&3'], { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] })), 'a\n');
});
