const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('a watcher names every file of a burst', async () => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'watch-burst-')));
  const seen = new Set();
  const errors = [];
  const watcher = fs.watch(folder, (event, name) => seen.add(name));
  watcher.on('error', (error) => errors.push(error));
  for (let i = 0; i < 2000; i++) fs.writeFileSync(path.join(folder, `file-${i}`), 'a');
  for (let i = 0; i < 400 && seen.size < 2000 && !errors.length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  watcher.close();
  fs.rmSync(folder, { recursive: true });
  assert.deepEqual(errors, []);
  assert.equal(seen.size, 2000);
});

test('what happened while the program was busy arrives in one turn', async () => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'watch-turn-')));
  const seen = new Set();
  const first = Promise.withResolvers();
  const watcher = fs.watch(folder, (event, name) => { seen.add(name); first.resolve(); });
  for (let i = 0; i < 1000; i++) fs.writeFileSync(path.join(folder, `file-${i}`), 'a');
  for (const until = Date.now() + 300; Date.now() < until; ) ;
  await first.promise;
  await new Promise((resolve) => setImmediate(resolve));
  watcher.close();
  fs.rmSync(folder, { recursive: true });
  assert.equal(seen.size, 1000);
});
