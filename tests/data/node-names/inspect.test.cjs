const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { inspect, format, formatWithOptions } = require('node:util');

test('the order and the getters of what is printed', () => {
  const value = { b: 1, a: 'xy', get g() { return 5; }, set s(v) {}, get gs() { return { q: 1 }; }, set gs(v) {} };
  assert.deepStrictEqual([
    inspect({ b: 1, a: 2 }, { sorted: true }),
    inspect({ a: 1, b: 2 }, { sorted: (a, b) => (a < b ? 1 : -1) }),
    inspect(value, { getters: true, breakLength: Infinity, compact: true }),
    inspect(value, { getters: 'get', breakLength: Infinity, compact: true }),
    inspect(value, { getters: 'set', breakLength: Infinity, compact: true }),
  ], [
    '{ a: 2, b: 1 }',
    '{ b: 2, a: 1 }',
    "{ b: 1, a: 'xy', g: [Getter: 5], s: [Setter], gs: [Getter/Setter] { q: 1 } }",
    "{ b: 1, a: 'xy', g: [Getter: 5], s: [Setter], gs: [Getter/Setter] }",
    "{ b: 1, a: 'xy', g: [Getter], s: [Setter], gs: [Getter/Setter] { q: 1 } }",
  ]);
});

test('long numbers, strings and lists', () => {
  assert.strictEqual(inspect([1234567.12345, -1234, 12, 1e21, -0, 1234567n, 0.1234567], { numericSeparator: true }), '[ 1_234_567.123_45, -1_234, 12, 1e+21, -0, 1_234_567n, 0.123_456_7 ]');
  assert.deepStrictEqual([
    inspect('abcdef', { maxStringLength: 3 }), inspect([1, 2, 3], { maxArrayLength: 1 }), inspect(new Map([[1, 2], [3, 4]]), { maxArrayLength: 1 }),
    inspect(new Set([1, 2]), { maxArrayLength: 0 }), inspect(new Uint8Array(5), { maxArrayLength: 2 }), inspect('a'.repeat(10010), { maxStringLength: null }).length,
  ], ["'abc'... 3 more characters", '[ 1, ... 2 more items ]', 'Map(2) { 1 => 2, ... 1 more item }', 'Set(2) { ... 2 more items }', 'Uint8Array(5) [ 0, 0, ... 3 more items ]', 10012]);
});

test('the older arguments, own colours and own formatters', () => {
  assert.deepStrictEqual([inspect({ a: { b: { c: {} } } }, false, 0), inspect([1], true), inspect({ a: { b: { c: { d: 1 } } } }, false), inspect({ a: 1 }, false, undefined, true)],
    ['{ a: [Object] }', '[ 1, [length]: 1 ]', '{ a: { b: { c: [Object] } } }', '{ a: \u001b[33m1\u001b[39m }']);
  assert.strictEqual(inspect({ a: 1, s: 'q' }, { stylize: (text, style) => `<${style}:${text}>` }), "{ <name:a>: <number:1>, <name:s>: <string:'q'> }");
  const own = { [inspect.custom]: (depth, options, print) => [depth, print === inspect, options.foo, options.stylize('x', 'special')] };
  assert.strictEqual(inspect(own, { foo: 7, depth: 5 }), "[ 5, true, 7, 'x' ]");
  assert.strictEqual(formatWithOptions({ colors: true }, '%O', { c: 1 }), '{ c: \u001b[33m1\u001b[39m }');
  assert.strictEqual(formatWithOptions({ numericSeparator: true }, '%d %i', 1234567, 1234567), '1_234_567 1_234_567');
});

test('the styles and the defaults can be changed', () => {
  assert.strictEqual(inspect.styles.number, 'yellow');
  inspect.styles.number = 'red';
  try { assert.strictEqual(inspect(5, { colors: true }), '\u001b[31m5\u001b[39m'); } finally { inspect.styles.number = 'yellow'; }
  assert.deepStrictEqual([inspect.defaultOptions.depth, inspect.defaultOptions.breakLength, inspect.defaultOptions.sorted], [2, 80, false]);
  inspect.defaultOptions = { depth: 0 };
  try { assert.strictEqual(format(inspect({ a: { b: 1 } })), '{ a: [Object] }'); } finally { inspect.defaultOptions = { depth: 2 }; }
  assert.throws(() => { inspect.defaultOptions = null; }, { code: 'ERR_INVALID_ARG_TYPE' });
});

test('causes, buffers and boxed values', () => {
  const without = (error) => inspect(error).split('\n').filter((line) => !/^ +(at|\.\.\.) /.test(line));
  assert.deepStrictEqual(without(new Error('a', { cause: 3 })).slice(1), ['  [cause]: 3', '}']);
  assert.ok(without(new Error('a', { cause: new TypeError('b') })).includes('  [cause]: TypeError: b'));
  const many = without(new AggregateError([1, 2], 'many'));
  assert.deepStrictEqual(many.slice(1), ['  [errors]: [ 1, 2 ]', '}']);
  const bare = Object.assign(new Error('q', { cause: 3 }), { stack: 'text' });
  assert.strictEqual(inspect(bare), '[text] { [cause]: 3 }');
  const { buffer } = new Uint8Array([1, 2, 3]);
  assert.match(inspect(buffer, { maxArrayLength: 2 }), /^ArrayBuffer \{\s+\[Uint8Contents\]: <01 02 \.\.\. 1 more byte>,\s+\[?byteLength\]?: 3\s+\}$/);
  assert.match(inspect(new DataView(buffer, 1, 2)), /^DataView \{\n {2}\[?byteLength\]?: 2,\n {2}\[?byteOffset\]?: 1,\n {2}\[?buffer\]?: ArrayBuffer \{/);
  assert.deepStrictEqual([Object(5n), Object(Symbol('a')), Object('b')].map((value) => inspect(value)), ['[BigInt: 5n]', '[Symbol: Symbol(a)]', "[String: 'b']"]);
});

test('objects that only inherit from a class of the language', () => {
  class Window extends DataView { get size() { return 1; } }
  const made = [Symbol, BigInt, DataView, ArrayBuffer, Map, Date, RegExp, Promise, Window].map(({ prototype }) => Object.create(prototype));
  const names = ['Symbol', 'BigInt', 'DataView', 'ArrayBuffer', 'Map', 'Date', 'RegExp', 'Promise', 'Window'];
  // some have a tag, which is printed where it is not the name
  made.forEach((value, at) => assert.match(inspect(value), new RegExp(`^${names[at]} (\\[\\w+\\] )?\\{\\}$`)));
  assert.strictEqual(format('%s %O', made[1], [made[0]]), 'BigInt {} [ Symbol {} ]');
  assert.strictEqual(inspect(new Window(new ArrayBuffer(1))).split(' ')[0], 'Window');
  assert.deepStrictEqual([inspect(Object.setPrototypeOf(new Map([[1, 2]]), null)), inspect(Object.setPrototypeOf([1], null))], ['[Map(1): null prototype] { 1 => 2 }', '[Array(1): null prototype] [ 1 ]']);
});

test('proxies, whose traps do not run', () => {
  const traps = new Proxy({}, { get() { throw new Error('a trap ran'); } });
  const proxy = new Proxy({ a: 1 }, traps), { proxy: revoked, revoke } = Proxy.revocable({}, {});
  revoke();
  // (Node 26 says that it is a proxy)
  assert.match(inspect(proxy), /^(Proxy\()?\{ a: 1 \}\)?$/);
  assert.ok(format('%s', proxy).includes('{ a: 1 }'));
  assert.deepStrictEqual([inspect(new Proxy({ a: 1 }, { b: 2 }), { showProxy: true }), inspect(new Proxy(proxy, {}), { showProxy: 1, depth: 0 }), inspect(revoked)], ['Proxy [ { a: 1 }, { b: 2 } ]', 'Proxy [ Proxy [Array], {} ]', '<Revoked Proxy>']);
  assert.strictEqual(inspect(new Proxy(function f() {}, {}), { showProxy: true }), 'Proxy [ [Function: f], {} ]');
});

test('what showHidden adds', () => {
  class Shape { constructor() { this.a = 1; } get area() { return 2; } move() {} }
  assert.strictEqual(inspect(new Shape(), { showHidden: true }), 'Shape { a: 1, [area]: [Getter] }');
  assert.strictEqual(inspect(new Shape(), { showHidden: true, getters: true }), 'Shape { a: 1, [area]: [Getter: 2] }');
  const error = inspect(Object.assign(new Error('m'), { stack: 'Error: m\n    at x' }), { showHidden: true });
  assert.match(error, /\[stack\]: /);
  assert.match(error, /\[message\]: 'm'/);
  const bytes = inspect(new Uint8Array([7]), { showHidden: true });
  for (const name of ['BYTES_PER_ELEMENT', 'length', 'byteLength', 'byteOffset', 'buffer']) assert.match(bytes, new RegExp(`\\[${name}\\]: `));
  const key = { k: 1 };
  assert.strictEqual(inspect(new WeakSet([key]), { showHidden: true }), 'WeakSet { { k: 1 } }');
  assert.strictEqual(inspect(new WeakMap([[key, 2]]), { showHidden: true }), 'WeakMap { { k: 1 } => 2 }');
});

test('promises, iterators, arguments and tags', async () => {
  const failed = Promise.reject(5);
  failed.catch(() => {});
  // (Node's own symbols are on a promise while node:test runs)
  const texts = [Promise.resolve(4), failed, new Promise(() => {})].map((value) => inspect(value));
  [/^Promise \{\s+4\b/, /^Promise \{\s+<rejected> 5\b/, /^Promise \{\s+<pending>/].forEach((wanted, at) => assert.match(texts[at], wanted));
  assert.deepStrictEqual([new Map([[1, 2]]).entries(), new Map([[1, 2]]).keys(), new Set([3]).values()].map((value) => inspect(value)), ['[Map Entries] { [ 1, 2 ] }', '[Map Iterator] { 1 }', '[Set Iterator] { 3 }']);
  assert.match(inspect((function () { return arguments; })(1)), /^\[Arguments\] [[{] ('0': )?1 [\]}]$/);
  assert.match(inspect({ [Symbol.toStringTag]: 'Tag', a: 1 }), /^\{ a: 1, \[?Symbol\(Symbol.toStringTag\)\]?: 'Tag' \}$/);
  assert.strictEqual(inspect([1, , , 4]), '[ 1, <2 empty items>, 4 ]');
  assert.strictEqual(inspect(new Array(3), { maxArrayLength: 2 }), '[ <3 empty items> ]');
  assert.strictEqual(inspect(Object.assign(Buffer.from('a'), { x: 1 })), '<Buffer 61, x: 1>');
  assert.deepStrictEqual([inspect('\ud800'), inspect(new TextEncoder(), { depth: 0 }).includes('utf-8'), inspect([1, 2], { breakLength: undefined })], ["'\\ud800'", true, '[ 1, 2 ]']);
});

test('what %s and %j make of an object', () => {
  assert.strictEqual(format('%s %s %s', Buffer.from('hello'), new Uint8Array(2), new URL('http://a.example/b')), 'hello 0,0 http://a.example/b');
  class Own { toString() { return 'own'; } }
  assert.strictEqual(format('%s %s', new Own(), { a: { b: 1 } }), 'own { a: [Object] }');
  const circle = {};
  circle.circle = circle;
  assert.strictEqual(format('%j', circle), '[Circular]');
  assert.throws(() => format('%j', { a: 1n }), TypeError);
});
