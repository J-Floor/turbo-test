const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { promisify } = require('node:util');
const names = ['dev', 'mode', 'nlink', 'uid', 'gid', 'rdev', 'blksize', 'ino', 'size', 'blocks', 'atimeMs', 'mtimeMs', 'ctimeMs', 'birthtimeMs', 'atimeNs', 'mtimeNs', 'ctimeNs', 'birthtimeNs'];
test('stats with bigint: true', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-')), file = path.join(dir, 'a'); fs.writeFileSync(file, 'abc'); fs.utimesSync(file, 1700000000.123, 1700000001.456);
  const fd = fs.openSync(file, 'r'), handle = await fs.promises.open(file, 'r'), plain = fs.statSync(file), bigint = true;
  const all = [fs.statSync(file, { bigint }), fs.lstatSync(file, { bigint }), fs.fstatSync(fd, { bigint }), await fs.promises.stat(file, { bigint }), await fs.promises.lstat(file, { bigint }), await handle.stat({ bigint }), await promisify(fs.stat)(file, { bigint }), await promisify(fs.fstat)(fd, { bigint })];
  for (const stats of all) {
    assert.deepEqual(Object.keys(stats), names); for (const name of names) assert.equal(typeof stats[name], 'bigint', name);
    for (const name of ['dev', 'mode', 'nlink', 'uid', 'gid', 'ino', 'size', 'blocks']) assert.equal(Number(stats[name]), plain[name], name);
    assert.equal(stats.size, 3n); assert.equal(stats.mtimeMs, 1700000001456n); assert.equal(stats.mtimeNs / 1000000n, stats.mtimeMs); assert.equal(stats.mtime.getTime(), 1700000001456);
    assert.deepEqual([stats.isFile(), stats.isDirectory(), stats.isSymbolicLink()], [true, false, false]); assert.equal(stats.constructor.name, 'BigIntStats');
  }
  assert.equal(typeof fs.fstatSync(fd, { bigint: false }).size, 'number'); assert.equal(fs.statSync(path.join(dir, 'no'), { bigint, throwIfNoEntry: false }), undefined); assert.throws(() => fs.statSync(path.join(dir, 'no'), { bigint }), { code: 'ENOENT', syscall: 'stat' });
  assert.ok(fs.statSync(dir, { bigint }).isDirectory()); fs.closeSync(fd); await handle.close(); fs.rmSync(dir, { recursive: true });
});
test('times before 1970', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-')), file = path.join(dir, 'a'); fs.writeFileSync(file, ''); fs.utimesSync(file, new Date(-5000), new Date(-315521754000)); const exact = fs.statSync(file, { bigint: true }), plain = fs.statSync(file);
  assert.equal(exact.mtimeMs, -315521754000n); assert.equal(exact.atimeNs, -5000000000n); assert.equal(Math.round(plain.mtimeMs), -315521754000); assert.equal(plain.atimeMs, -5000); assert.equal(plain.mtime.getTime(), -315521754000); fs.rmSync(dir, { recursive: true });
});
