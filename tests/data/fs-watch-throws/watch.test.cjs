// What a listener of fs.watch throws is an uncaught exception; the watcher and its events go on.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = globalThis.it ?? require('node:test').test;

// the errors of `run`, with the listeners of Node's own test runner out of the way
async function uncaughtOf(run) {
  const errors = [];
  const kept = process.listeners('uncaughtException');
  const listener = (error) => errors.push(error.message);
  process.removeAllListeners('uncaughtException');
  process.on('uncaughtException', listener);
  try { await run(); } finally {
    process.removeListener('uncaughtException', listener);
    for (const one of kept) process.on('uncaughtException', one);
  }
  return errors;
}
const until = async (done) => {
  for (let turn = 0; turn < 400 && !done(); turn++) await new Promise((resolve) => setTimeout(resolve, 5));
};

test('a throwing listener loses no event and closes nothing', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-throws-'));
  const seen = new Set();
  const others = new Set();
  let closed = false;
  const watcher = fs.watch(folder, (event, name) => {
    seen.add(name);
    if (name === 'file0' || name === 'late') throw new Error(`boom ${name}`);
  });
  watcher.on('close', () => { closed = true; });
  watcher.on('error', () => assert.fail('an error of a listener is not the watcher\'s'));
  const other = fs.watch(folder, (event, name) => others.add(name));
  const errors = await uncaughtOf(async () => {
    for (let index = 0; index < 5; index++) fs.writeFileSync(path.join(folder, `file${index}`), '');
    await until(() => seen.has('file4') && others.has('file4'));
    fs.writeFileSync(path.join(folder, 'late'), '');
    await until(() => seen.has('late') && others.has('late'));
  });
  assert.deepEqual([...seen], ['file0', 'file1', 'file2', 'file3', 'file4', 'late']);
  assert.deepEqual([...others], [...seen]);
  assert.deepEqual([...new Set(errors)], ['boom file0', 'boom late']);
  assert.equal(closed, false);
  watcher.close();
  other.close();
  fs.rmSync(folder, { recursive: true });
});
test('microtasks run between two events', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-ticks-'));
  const order = [];
  const watcher = fs.watch(folder, () => {
    order.push('event');
    Promise.resolve().then(() => order.push('microtask'));
  });
  for (let index = 0; index < 3; index++) fs.mkdirSync(path.join(folder, `folder${index}`));
  await until(() => order.length >= 6);
  watcher.close();
  fs.rmSync(folder, { recursive: true });
  assert.deepEqual(order.slice(0, 6), ['event', 'microtask', 'event', 'microtask', 'event', 'microtask']);
});
