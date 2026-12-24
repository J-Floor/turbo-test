const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { spawn } = require('node:child_process');

// The parent is busy while the child writes: from the spawn on, or from a later turn on.
async function order(script, later = true) {
  const child = spawn('/bin/sh', ['-c', `${later ? 'sleep 0.3; ' : ''}${script}`], { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
  const seen = [];
  const names = ['', 'out', 'err', 'third'];
  for (const at of [1, 2, 3]) child.stdio[at].on('data', () => { if (seen.at(-1) !== names[at]) seen.push(names[at]); });
  const closed = new Promise((resolve) => child.on('close', resolve));
  if (later) await new Promise((resolve) => setTimeout(resolve, 100));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  await closed;
  return seen;
}

test('gives stdout first when it was written first', async () => {
  assert.deepStrictEqual(await order('echo a; echo b >&2'), ['out', 'err']);
});

test('gives stderr first when it was written first', async () => {
  assert.deepStrictEqual(await order('echo b >&2; echo a'), ['err', 'out']);
});

test('keeps the order of every pipe', async () => {
  assert.deepStrictEqual(await order('echo c >&3; echo b >&2; echo a'), ['third', 'err', 'out']);
});

test('gives the order of the descriptors when the parent never left the turn of the spawn', async () => {
  assert.deepStrictEqual(await order('echo c >&3; echo b >&2; echo a', false), ['out', 'err', 'third']);
});

test('reads a full pipe to its end before the next one', async () => {
  assert.deepStrictEqual(await order('head -c 70000 /dev/zero; echo b >&2'), ['out', 'err']);
  assert.deepStrictEqual(await order('head -c 70000 /dev/zero >&3; echo b >&2'), ['third', 'err']);
});

test('a child may have many pipes', async () => {
  const child = spawn('/bin/true', [], { stdio: ['ignore', ...Array(300).fill('pipe')] });
  let ends = 0;
  for (const pipe of child.stdio.slice(1)) pipe.on('end', () => { ends += 1; }).resume();
  await new Promise((resolve) => child.on('close', resolve));
  assert.strictEqual(ends, 300);
});

test('everything that the child wrote is there when it exits', async () => {
  for (let run = 0; run < 30; run += 1) {
    const child = spawn('head', ['-c', '150000', '/dev/zero'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let size = 0;
    let atExit;
    child.stdout.on('data', (part) => { size += part.length; });
    child.on('exit', () => { atExit = size; });
    await new Promise((resolve) => child.on('close', resolve));
    assert.strictEqual(atExit, 150000);
  }
});
