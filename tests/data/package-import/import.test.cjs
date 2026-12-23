const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { registerHooks } = require('node:module');
const both = require('both');

test('import() in a CommonJS package follows the import condition, require() the other', async () => {
  assert.strictEqual((await both.load()).kind, 'import');
  assert.strictEqual(both.get().kind, 'require');
  assert.strictEqual((await both.load()).kind, 'import');
});
test('a specifier that is computed', async () => {
  assert.strictEqual((await both.loadAny('two')).kind, 'import');
  assert.strictEqual(both.getAny('two').kind, 'require');
});
test('the imports of the package itself, from a file in a folder', async () => {
  assert.strictEqual((await both.deep.load()).kind, 'own import');
  assert.strictEqual(both.deep.get().kind, 'own require');
  assert.strictEqual((await both.deep.near()).default, 'near');
});
test('a CommonJS module has its exports as default', async () => {
  const loaded = await both.loadAny('./plain.js');
  assert.strictEqual(loaded.default, both.getAny('./plain.js'));
  assert.strictEqual(loaded.a, 1);
});
test('a compiled module has its exports as default, as Node gives it', async () => {
  const loaded = await both.loadAny('./compiled.js');
  assert.strictEqual(loaded.default, both.getAny('./compiled.js'));
  assert.strictEqual(loaded.default.default, 'inner');
});
test('a package that a bundler built, with an interop helper of its own', async () => {
  const built = require('built');
  assert.strictEqual(await built.call(), 'called');
  assert.strictEqual(await built.events(), require('node:events'));
  assert.strictEqual(await built.own(), 'own');
});
test('a module with a top-level await', async () => {
  assert.strictEqual((await both.loadAny('./waits.mjs')).value, 'waited');
});
test('the module runs after the code that imports it', async () => {
  const cycle = require('cycle');
  assert.strictEqual((await cycle.self).default, cycle);
  assert.strictEqual((await cycle.plug).index, cycle);
  assert.deepStrictEqual([cycle.names, (await cycle.plug).ready, globalThis.cycleRuns], [['plug'], 5, 1]);
  const chunks = await both.loadAny('chunks');
  assert.strictEqual((await chunks.a).o, chunks.o);
  const order = [];
  globalThis.packageOrder = order;
  const loaded = both.loadAny('./ordered.js');
  order.push('caller');
  await loaded;
  assert.deepStrictEqual(order, ['caller', 'module']);
});
test('a promise as the exports', async () => {
  const { default: promise } = await both.loadAny('./promise.js');
  assert.strictEqual(await promise, 'kept');
  assert.strictEqual(promise, both.getAny('./promise.js'));
});
test('names that the function has itself', async () => {
  assert.strictEqual((await both.shadowed(null, null)).kind, 'import');
});
test('a specifier that throws rejects', async () => {
  await assert.rejects(both.loadAny({ toString() { throw new Error('no name'); } }), /no name/);
  await assert.rejects(both.loadAny(Symbol('x')), TypeError);
});
test('one instance of an ES module, however it is asked for', async () => {
  const es = await both.loadAny('es');
  assert.strictEqual(es.state, (await es.again()).state);
  assert.strictEqual(es.state, (await both.loadAny('es')).state);
  assert.strictEqual(es.dep, (await es.near()).dep);
  assert.strictEqual((await es.compiled()).default.default, 'inner');
});
test('a package that is not there', async () => {
  await assert.rejects(both.loadAny('not-there'), { code: 'ERR_MODULE_NOT_FOUND' });
  assert.throws(() => both.getAny('not-there'), { code: 'MODULE_NOT_FOUND' });
});
test('module hooks are told which one asks', async () => {
  const seen = [];
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      seen.push([specifier, context.conditions.includes('import')]);
      return next(specifier, context);
    },
  });
  await both.loadAny('three');
  both.getAny('three');
  hooks.deregister();
  assert.deepStrictEqual(seen, [['three', true], ['three', false]]);
});
