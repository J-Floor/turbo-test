const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('readdir gives names as bytes', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'readdir-buffer-'));
  fs.writeFileSync(path.join(folder, 'é'), '');
  fs.mkdirSync(path.join(folder, 'sub'));
  const names = [Buffer.from('sub'), Buffer.from('é')];
  assert.deepEqual(fs.readdirSync(folder, { encoding: 'buffer' }), names);
  assert.deepEqual(fs.readdirSync(Buffer.from(folder), 'buffer'), names);
  assert.deepEqual(await fs.promises.readdir(folder, { encoding: 'buffer' }), names);
  assert.deepEqual(await new Promise((resolve, reject) => fs.readdir(folder, 'buffer', (error, found) => (error ? reject(error) : resolve(found)))), names);
  assert.deepEqual(fs.readdirSync(folder, 'hex'), ['737562', 'c3a9']);
  assert.deepEqual(fs.readdirSync(folder, 'utf8'), ['sub', 'é']);
  const entries = await fs.promises.readdir(folder, { encoding: 'buffer', withFileTypes: true });
  assert.deepEqual(entries.map((entry) => [entry.name, entry.isDirectory()]), [[names[0], true], [names[1], false]]);
  fs.rmSync(folder, { recursive: true });
});
