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
  assert.deepStrictEqual([inspect({ a: { b: { c: {} } } }, false, 0), inspect([1], true)], ['{ a: [Object] }', '[ 1, [length]: 1 ]']);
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
