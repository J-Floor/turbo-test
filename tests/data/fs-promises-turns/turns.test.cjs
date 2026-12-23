const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

test('a loop over fs.promises lets timers and immediates have their turn', async () => {
  let immediates = 0, timers = 0, running = true;
  const next = () => { immediates++; if (running) setImmediate(next); };
  setImmediate(next);
  const timer = setInterval(() => timers++, 1);
  for (let index = 0; index < 1000; index++) await fs.lstat(__filename);
  running = false;
  clearInterval(timer);
  assert.ok(immediates > 10, `${immediates} immediates`);
  assert.ok(timers > 0, `${timers} timers`);
});
test('an operation settles after the jobs of this turn, also when it fails', async () => {
  const order = [];
  const read = fs.readFile(__filename, 'utf8').then((text) => order.push(typeof text));
  const missing = fs.stat(path.join(__dirname, 'missing')).catch((error) => order.push(error.code));
  process.nextTick(() => order.push('tick'));
  Promise.resolve().then(() => order.push('job')).then(() => order.push('next job'));
  await Promise.all([read, missing]);
  assert.deepEqual(order.slice(0, 3).sort(), ['job', 'next job', 'tick']);
  assert.deepEqual(order.slice(3).sort(), ['ENOENT', 'string']);
});
test('a file handle too: a write in pieces can be stopped in between', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'turns-'));
  const handle = await fs.open(path.join(folder, 'file'), 'w');
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 1);
  let pieces = 0;
  while (!stop.signal.aborted && pieces < 100000) pieces += (await handle.write(Buffer.alloc(16))).bytesWritten / 16;
  assert.ok(stop.signal.aborted);
  assert.equal((await handle.stat()).size, pieces * 16);
  await handle.close();
  await fs.rm(folder, { recursive: true });
});
test('many operations at once keep their results', async () => {
  const sizes = await Promise.all(Array.from({ length: 3000 }, async (_, index) => ((await fs.stat(__filename)).isFile() ? index : -1)));
  assert.deepEqual(sizes.slice(0, 3), [0, 1, 2]);
  assert.equal(sizes.length, new Set(sizes).size);
});
test('a program that sets one immediate after the other does not hold up its file operations', async () => {
  let turns = 0;
  let spinning = true;
  const spin = () => { turns += 1; if (spinning) setImmediate(spin); };
  setImmediate(spin);
  const started = performance.now();
  for (let i = 0; i < 3000; i++) await fs.stat(__filename);
  spinning = false;
  assert.ok(turns > 100, `${turns} turns`);
  assert.ok(performance.now() - started < 2500, `${performance.now() - started} ms`);
});
