const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const path = require('node:path');
const root = (name) => path.join(__dirname, 'node_modules', name);

test('each file of a CommonJS package has its own __filename and __dirname', () => {
  const seen = require('paths-cjs');
  assert.deepEqual(seen.entry, [path.join(root('paths-cjs'), 'index.js'), root('paths-cjs')]);
  assert.deepEqual(seen.inner, [path.join(root('paths-cjs'), 'lib/inner.js'), path.join(root('paths-cjs'), 'lib')]);
  assert.deepEqual(seen.deep, { __dirname: path.join(root('paths-cjs'), 'lib/deep'), __filename: path.join(root('paths-cjs'), 'lib/deep/index.js') });
  assert.equal(seen.name, 'paths-cjs');
});
test('its require and require.resolve start from its own folder', () => {
  const seen = require('paths-cjs');
  assert.equal(seen.resolved, path.join(root('paths-cjs'), 'lib/data.json'));
  assert.equal(seen.computed.from, 'lib');
});
test('a file that declares the names itself keeps its own', () => {
  assert.deepEqual(require('paths-cjs').own, ['mine', 'also mine']);
});
test('a file may assign the names, for itself only', () => {
  const lib = path.join(root('paths-cjs'), 'lib');
  const { before, after } = require('paths-cjs').assigned;
  assert.deepEqual(before, [lib, path.join(lib, 'assigns.js')]);
  assert.deepEqual(after, { __dirname: 'given', __filename: path.join(lib, 'assigns.js!') });
});
test('each file of an ES module package has its own import.meta, also behind import()', async () => {
  const { entry, inner, lazy } = await import('paths-esm');
  assert.equal(entry, root('paths-esm'));
  assert.deepEqual(inner, [path.join(root('paths-esm'), 'lib'), path.join(root('paths-esm'), 'lib/inner.js'), 'inner.js']);
  assert.equal((await lazy()).where, path.join(root('paths-esm'), 'lib'));
});
