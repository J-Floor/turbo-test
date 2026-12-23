const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const v8 = require('node:v8');
const vm = require('node:vm');

test('the heap statistics are numbers of this heap', () => {
  const before = v8.getHeapStatistics();
  assert.deepEqual(Object.keys(before).slice(0, 6), ['total_heap_size', 'total_heap_size_executable', 'total_physical_size', 'total_available_size', 'used_heap_size', 'heap_size_limit']);
  assert.ok(before.used_heap_size > 1e6 && before.used_heap_size <= before.total_heap_size);
  assert.ok(before.heap_size_limit > before.total_heap_size);
  const held = Array.from({ length: 200000 }, (_, index) => ({ index }));
  assert.ok(v8.getHeapStatistics().used_heap_size > before.used_heap_size + 2e6);
  assert.equal(held.length, 200000);
});

test('gc comes with --expose-gc in a new context, and collects', async () => {
  assert.throws(() => vm.runInNewContext('gc'), /gc is not defined/);
  v8.setFlagsFromString('--expose-gc');
  const gc = vm.runInNewContext('gc');
  assert.equal(typeof gc, 'function');
  const weak = (() => new WeakRef({ big: new Array(1000).fill(0) }))();
  await new Promise((resolve) => setTimeout(resolve, 5));
  gc();
  assert.equal(weak.deref(), undefined);
  assert.throws(() => v8.setFlagsFromString(1), { code: 'ERR_INVALID_ARG_TYPE' });
});
