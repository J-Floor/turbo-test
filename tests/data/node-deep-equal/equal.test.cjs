// assert.deepStrictEqual, assert.deepEqual, their opposites and util.isDeepStrictEqual on objects
// that hold more than their own keys. The same file passes under `node --test` and turbo-test.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const crypto = require('node:crypto');
const { inspect, isDeepStrictEqual } = require('node:util');

const passes = (run) => {
  try { run(); return true; } catch (error) { if (error.code !== 'ERR_ASSERTION') throw error; return false; }
};
const wraps = [(value) => value, (value) => ({ list: [value] }), (value) => new Map([['key', value]]), (value) => new Set([value])];
// every way to ask, both ways round and nested: [strictly equal, loosely equal]
function compare(a, b) {
  const strict = new Set(), loose = new Set();
  for (const wrap of wraps) {
    for (const [x, y] of [[a, b], [b, a]].map((pair) => pair.map(wrap))) {
      strict.add(isDeepStrictEqual(x, y));
      strict.add(passes(() => assert.deepStrictEqual(x, y)));
      strict.add(!passes(() => assert.notDeepStrictEqual(x, y)));
      loose.add(passes(() => assert.deepEqual(x, y)));
      loose.add(!passes(() => assert.notDeepEqual(x, y)));
    }
  }
  return [[...strict].join('/'), [...loose].join('/')];
}
function check(name, expected, pairs) {
  test(name, async () => {
    const wrong = [];
    for (const [label, [a, b]] of Object.entries(await pairs())) {
      const got = compare(a, b);
      if (got.join() !== expected.join()) wrong.push(`${label}: ${got}`);
    }
    assert.deepEqual(wrong, []);
  });
}
const same = [true, true], different = [false, false], strictOnly = [false, true];

const own = (object, key, value) => Object.defineProperty(object, key, { value, configurable: true, writable: true });
const tagged = (object, tag = 'Tag') => own(object, Symbol.toStringTag, tag);
const failure = (message, options, extra) => Object.assign(new Error(message, options), extra);
const url = (text) => new URL(text);
const bytes = (...list) => Uint8Array.from(list);
class Hidden { #value; constructor(value) { this.#value = value; } get value() { return this.#value; } }
class Point { constructor(x) { this.x = x; } }

check('URLs that differ', different, () => ({
  href: [url('http://a/'), url('http://b/')],
  ownKey: [Object.assign(url('http://a/'), { z: 1 }), url('http://a/')],
  object: [url('http://a/'), {}],
}));
check('what holds the same', same, () => ({
  url: [url('http://a/'), url('http://a/')],
  date: [new Date(1), new Date(1)],
  invalidDate: [new Date(NaN), new Date(NaN)],
  dateWithItsOwnGetTime: [own(new Date(1), 'getTime', () => 5), new Date(1)],
  numberWithItsOwnValueOf: [own(new Number(1), 'valueOf', () => 5), new Number(1)],
  boxedNaN: [new Number(NaN), new Number(NaN)],
  boxedString: [new String('ab'), new String('ab')],
  boxedBigInt: [Object(1n), Object(1n)],
  regExp: [/a/g, /a/g],
  error: [failure('a'), failure('a')],
  cause: [failure('a', { cause: { x: 1 } }), failure('a', { cause: { x: 1 } })],
  errors: [new AggregateError([failure('q')], 'a'), new AggregateError([failure('q')], 'a')],
  view: [bytes(1, 2), bytes(1, 2)],
  dataView: [new DataView(bytes(1).buffer), new DataView(bytes(1).buffer)],
  buffer: [bytes(1).buffer, bytes(1).buffer],
  blobBytes: [new Blob(['a']), new Blob(['b'])], // Node cannot see them without a wait
  params: [new URLSearchParams('a=1'), new URLSearchParams('a=2')], // nor these
  headers: [new Headers({ a: '1' }), new Headers({ a: '2' })],
  privateFields: [new Hidden(1), new Hidden(2)],
  generators: [(function* () {})(), (function* () {})()],
  sets: [new Set([1, { a: 1 }]), new Set([{ a: 1 }, 1])],
  mapsByKey: [new Map([[{ a: 1 }, 1]]), new Map([[{ a: 1 }, 1]])],
}));
check('boxed primitives, dates and patterns that differ', different, () => ({
  number: [new Number(1), new Number(2)],
  zero: [new Number(0), new Number(-0)],
  taggedNumber: [tagged(new Number(1)), tagged(new Number(2))],
  string: [new String('ab'), new String('ac')],
  boolean: [new Boolean(true), new Boolean(false)],
  bigint: [Object(1n), Object(2n)],
  symbol: [Object(Symbol('s')), Object(Symbol('s'))],
  date: [new Date(1), new Date(2)],
  taggedDate: [tagged(new Date(1)), tagged(new Date(2))],
  notADate: [new Date(1), tagged(Object.create(Date.prototype), 'Date')],
  flags: [/a/g, /a/i],
  lastIndex: [Object.assign(/a/g, { lastIndex: 1 }), /a/g],
}));
check('errors that differ', different, () => ({
  message: [failure('a'), failure('b')],
  name: [own(failure('a'), 'name', 'Q'), failure('a')],
  code: [failure('a', {}, { code: 1 }), failure('a', {}, { code: 2 })],
  cause: [failure('a', { cause: 1 }), failure('a', { cause: 2 })],
  noCause: [failure('a', { cause: 1 }), failure('a')],
  undefinedCause: [failure('a'), failure('a', { cause: undefined })],
  errors: [new AggregateError([1], 'a'), new AggregateError([2], 'a')],
}));
check('bytes that differ', different, () => ({
  view: [bytes(1), bytes(2)],
  length: [bytes(1), bytes(1, 0)],
  ownKey: [Object.assign(bytes(1), { z: 1 }), bytes(1)],
  bigints: [BigInt64Array.of(1n), BigInt64Array.of(2n)],
  dataView: [new DataView(bytes(1).buffer), new DataView(bytes(2).buffer)],
  buffer: [bytes(1).buffer, bytes(2).buffer],
  bufferLength: [new ArrayBuffer(1), new ArrayBuffer(2)],
  kind: [bytes(1), Int8Array.of(1)],
}));
check('what only the strict comparison tells apart', strictOnly, () => ({
  floatZero: [Float64Array.of(0), Float64Array.of(-0)],
  blobSize: [new Blob(['a']), new Blob(['bb'])],
  blobType: [new Blob(['a'], { type: 'x/y' }), new Blob(['a'])],
  fileName: [new File(['a'], 'a', { lastModified: 1 }), new File(['a'], 'b', { lastModified: 1 })],
  fileTime: [new File(['a'], 'a', { lastModified: 1 }), new File(['a'], 'a', { lastModified: 2 })],
  encoding: [new TextDecoder('utf-8'), new TextDecoder('latin1')],
  classes: [new Point(1), { x: 1 }],
}));
check('objects that are only equal to themselves', different, () => ({
  weakMap: [new WeakMap(), new WeakMap()],
  weakSet: [new WeakSet(), new WeakSet()],
  promise: [Promise.resolve(1), Promise.resolve(1)],
}));
check('no entry of a Set or Map matches twice, and lengths count', different, () => ({
  set: [new Set([{ a: 1 }, { a: 1 }]), new Set([{ a: 1 }, { a: 2 }])],
  urls: [new Set([url('http://a/')]), new Set([url('http://b/')])],
  map: [new Map([[{}, 1], [{}, 1]]), new Map([[{}, 1], [{}, 2]])],
  arrayLength: [[1], [1, , ]],
}));
check('cycles close at the same place', same, () => {
  const ring = () => { const item = { n: 1 }; item.self = item; return item; };
  return { ring: [ring(), ring()] };
});
check('cycles that close elsewhere', different, () => {
  const near = {}, far = {};
  near.a = near;
  far.a = { a: far };
  return { ring: [near, far] };
});

const secret = (text) => crypto.createSecretKey(Buffer.from(text));
const pair = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const hmac = (text, extractable = true, usages = ['sign']) =>
  crypto.subtle.importKey('raw', Buffer.from(text), { name: 'HMAC', hash: 'SHA-256' }, extractable, usages);
check('keys that hold the same', same, async () => {
  const { publicKey } = pair();
  return {
    secret: [secret('a'), secret('a')],
    public: [publicKey, crypto.createPublicKey(publicKey.export({ type: 'spki', format: 'pem' }))],
    crypto: [await hmac('aaaa'), await hmac('aaaa')],
  };
});
check('keys that differ', different, async () => ({
  secret: [secret('a'), secret('b')],
  public: [pair().publicKey, pair().publicKey],
  crypto: [await hmac('aaaa'), await hmac('bbbb')],
  extractable: [await hmac('aaaa'), await hmac('aaaa', false)],
  usages: [await hmac('aaaa'), await hmac('aaaa', true, ['verify'])],
}));

test('a failed comparison and inspect print what only looks like a built-in', () => {
  const shown = [
    [tagged(Object.create(Date.prototype), 'Date'), 'Date {}'],
    [Object.create(Date.prototype), 'Date {}'],
    [Object.create(RegExp.prototype), 'RegExp {}'],
    [Object.create(Map.prototype), 'Map {}'],
    [Object.create(Set.prototype), 'Set {}'],
    [Object.create(Number.prototype), 'Number {}'],
    [Object.create(String.prototype), 'String {}'],
    [Object.create(Boolean.prototype), 'Boolean {}'],
  ];
  const ring = {};
  ring.a = ring;
  for (const [value, text] of [...shown, [ring, '<ref *1> { a: [Circular *1] }']]) {
    assert.equal(inspect(value), text);
    for (const compared of [assert.deepStrictEqual, assert.deepEqual, assert.strictEqual]) {
      assert.throws(() => compared(value, 1), { code: 'ERR_ASSERTION' });
    }
  }
  const odd = { toJSON() { throw new Error('toJSON'); }, toString() { throw new Error('toString'); } };
  assert.throws(() => assert.deepStrictEqual(odd, {}), { code: 'ERR_ASSERTION' });
});
