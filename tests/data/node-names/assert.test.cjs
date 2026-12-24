const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const util = require('node:util');
const { EventEmitterAsyncResource, kMaxEventTargetListeners, setMaxListeners } = require('node:events');
const { AsyncLocalStorage } = require('node:async_hooks');
const caught = (run) => { try { run(); } catch (error) { return error; } return undefined; };

test('partialDeepStrictEqual takes what holds more', () => {
  const day = new Date(5);
  for (const [actual, expected] of [
    [{ a: 1, b: { c: 2, d: 3 } }, { b: { d: 3 } }],
    [[1, 2, 3, 4], [1, 3]],
    [new Set([1, { a: 1, b: 2 }, 3]), new Set([{ b: 2 }])],
    [new Map([['a', { x: 1, y: 2 }], ['b', 2]]), new Map([['a', { y: 2 }]])],
    [Uint8Array.of(1, 2, 3), Uint8Array.of(1, 3)],
    [Object.assign(new Error('no', { cause: { a: 1, b: 2 } }), { code: 'X' }), new Error('no', { cause: { a: 1 } })],
    [{ day, more: 1 }, { day: new Date(5) }],
  ]) assert.partialDeepStrictEqual(actual, expected);
  for (const [actual, expected] of [[{ a: 1 }, { a: 1, b: 2 }], [[1, 2], [2, 1]], [{ a: 1 }, { a: '1' }], [new Set([1]), new Set([2])], [new Map([['a', 1]]), new Map([['a', 2]])], [day, new Date(6)], [[1], { 0: 1 }]]) {
    const error = caught(() => assert.partialDeepStrictEqual(actual, expected));
    assert.deepStrictEqual([error?.code, error.operator, error.generatedMessage, error.message.split('\n')[0]], ['ERR_ASSERTION', 'partialDeepStrictEqual', true, 'Expected values to be partially and strictly deep-equal:']);
  }
  assert.strictEqual(caught(() => assert.partialDeepStrictEqual({}, { a: 1 }, 'own words')).message.split('\n')[0], 'own words');
  assert.strictEqual(caught(() => assert.partialDeepStrictEqual({})).code, 'ERR_MISSING_ARGS');
  assert.strictEqual(typeof assert.strict.partialDeepStrictEqual, 'function');
});

test('Assert has assertions with options of its own', () => {
  class Point { constructor() { this.x = 1; } }
  const own = new assert.Assert({ skipPrototype: true });
  own.deepStrictEqual(new Point(), { x: 1 });
  assert.ok(caught(() => own.notDeepStrictEqual(new Point(), { x: 1 })) instanceof own.AssertionError);
  assert.strictEqual(caught(() => assert.deepStrictEqual(new Point(), { x: 1 })).code, 'ERR_ASSERTION');
  assert.strictEqual(caught(() => own.equal(1, '1')).operator, 'strictEqual');
  new assert.Assert({ strict: false }).equal(1, '1');
  const { deepStrictEqual } = own;
  assert.strictEqual(caught(() => deepStrictEqual(new Point(), { x: 1 })).operator, 'deepStrictEqual');
  assert.strictEqual(caught(() => assert.Assert()).code, 'ERR_CONSTRUCT_CALL_REQUIRED');
  assert.strictEqual(caught(() => new assert.Assert({ diff: 'x' })).code, 'ERR_INVALID_ARG_VALUE');
});

test('an AssertionError prints itself', () => {
  const error = new assert.AssertionError({ actual: { a: { b: 1 } }, expected: 'x\n'.repeat(12), operator: 'mine', message: 'words' });
  assert.strictEqual(error.toString(), 'AssertionError [ERR_ASSERTION]: words');
  assert.deepStrictEqual(Object.keys(assert.AssertionError.prototype), []);
  const shown = util.inspect(error);
  assert.match(shown, /actual: \[Object\]/);
  assert.match(shown, /expected: '(x\\n('\s\+\s')?){10}\.\.\.'/);
  assert.strictEqual(error.expected.length, 24);
});

test('an emitter with an async resource calls its listeners in its own context', () => {
  const storage = new AsyncLocalStorage();
  const emitter = storage.run('made here', () => new EventEmitterAsyncResource({ name: 'Mine' }));
  let seen;
  emitter.on('go', function (value) { seen = [storage.getStore(), value, this === emitter]; });
  storage.run('elsewhere', () => assert.strictEqual(emitter.emit('go', 7), true));
  assert.deepStrictEqual(seen, ['made here', 7, true]);
  assert.strictEqual(emitter.asyncResource.eventEmitter, emitter);
  assert.strictEqual(typeof emitter.triggerAsyncId, 'number');
  class Own extends EventEmitterAsyncResource {}
  assert.strictEqual(new Own().emit('none'), false);
  assert.strictEqual(caught(() => new EventEmitterAsyncResource()).message, 'The "options.name" property must be of type string. Received undefined');
  const target = new EventTarget();
  setMaxListeners(3, target);
  assert.strictEqual(target[kMaxEventTargetListeners], 3);
});

test('withScope sets a value until it is disposed', () => {
  const storage = new AsyncLocalStorage();
  storage.run('outer', () => {
    const scope = storage.withScope('inner');
    assert.strictEqual(storage.getStore(), 'inner');
    scope[Symbol.dispose]();
    assert.strictEqual(storage.getStore(), 'outer');
    scope.dispose();
    assert.strictEqual(storage.getStore(), 'outer');
  });
  assert.strictEqual(new AsyncLocalStorage({ name: 'mine', defaultValue: 4 }).name, 'mine');
  assert.strictEqual(new AsyncLocalStorage({ defaultValue: 4 }).getStore(), 4);
});
