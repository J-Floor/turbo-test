// A development server watches each file and folder of a project, each with a watcher of its own.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const COUNT = 600;
const MB = 1024 * 1024;

function withFiles(run) {
  return async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-many-'));
    const files = Array.from({ length: COUNT }, (_, at) => path.join(folder, `file-${at}.txt`));
    for (const file of files) fs.writeFileSync(file, 'one');
    const watchers = [];
    try { await run(files, watchers); } finally {
      for (const watcher of watchers) watcher.close();
      fs.rmSync(folder, { recursive: true });
    }
  };
}

test('hundreds of open watchers take little memory', withFiles((files, watchers) => {
  const before = process.memoryUsage.rss();
  for (const file of files) watchers.push(fs.watch(file, () => {}));
  const grown = process.memoryUsage.rss() - before;
  assert.ok(grown < 200 * MB, `${Math.round(grown / MB)} MB for ${COUNT} watchers`);
}));

test('an open watcher is no timer', withFiles((files, watchers) => {
  const timers = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
  const before = timers();
  for (const file of files) watchers.push(fs.watch(file, () => {}));
  assert.equal(timers(), before);
}));

test('each watcher hears of its own file alone', withFiles(async (files, watchers) => {
  const heard = new Set();
  const changed = [3, 77, COUNT - 1].map((at) => files[at]);
  await new Promise((resolve) => {
    for (const file of files) {
      watchers.push(fs.watch(file, (kind, name) => {
        assert.equal(name, path.basename(file));
        heard.add(file);
        if (heard.size >= changed.length) resolve();
      }));
    }
    for (const file of changed) fs.writeFileSync(file, 'two');
  });
  assert.deepEqual([...heard].sort(), [...changed].sort());
}));

test('a listener closes a watcher that has an event too', withFiles(async (files, watchers) => {
  const heard = [];
  const errors = [];
  const uncaught = (error) => errors.push(error.message);
  process.on('uncaughtException', uncaught);
  await new Promise((resolve) => {
    for (const file of files.slice(0, 2)) {
      const watcher = fs.watch(file, () => {
        heard.push(file);
        for (const other of watchers) if (other !== watcher) other.close();
        setTimeout(resolve, 50);
      });
      watcher.on('error', uncaught);
      watchers.push(watcher);
    }
    fs.writeFileSync(files[0], 'two');
    fs.writeFileSync(files[1], 'two');
  });
  process.off('uncaughtException', uncaught);
  assert.equal(new Set(heard).size, 1);
  assert.deepEqual(errors, []);
}));
