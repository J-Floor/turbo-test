// ---- deep equality of node:assert and util.isDeepStrictEqual ----
// The rules of Node's lib/internal/util/comparisons.js: what an object holds outside of its own
// keys (a Date's time, a URL's href, an error's cause, a key's bytes) counts as well as the keys.
const __isPrimOrNull = (x) => x === null || typeof x !== 'object';
const __eqEnumerable = (object, key) => Object.prototype.propertyIsEnumerable.call(object, key);
const __eqHasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
// whether `read` accepts the value: built-in methods refuse a receiver that lacks their slot
const __eqBrand = (read) => (value) => { try { read.call(value); return true; } catch { return false; } };
const __eqGetter = (prototype, key) => Object.getOwnPropertyDescriptor(prototype, key).get;
const __eqTypedName = __eqGetter(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag);
const __eqTime = Date.prototype.getTime;

function __eqBytes(value) {
  return ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);
}
function __fastByteComparison(a, b) { return globalThis.__ttFastBytesEnabled ? globalThis.__ttFastCompare(a, b) : 2; }
function __eqSameBytes(a, b) {
  const x = __eqBytes(a), y = __eqBytes(b);
  if (x.length !== y.length) return false;
  const comparison = __fastByteComparison(x, y);
  return comparison === 2 ? x.every((byte, i) => byte === y[i]) : comparison === 0;
}
// loosely, floats compare as numbers (0 is -0, NaN is nothing); all else compares as bytes
function __eqSameView(a, b, strict) {
  const name = __eqTypedName.call(a);
  if (name !== __eqTypedName.call(b)) return false;
  if (strict || !/^Float/.test(name)) return __eqSameBytes(a, b);
  return a.length === b.length && a.every((item, i) => item === b[i]);
}
const __eqSameRegExp = (a, b) => a.source === b.source && a.flags === b.flags && a.lastIndex === b.lastIndex;
// an enumerable part is left to the comparison of the keys
function __eqSameError(a, b, strict, seen) {
  const same = (key) => __eqEnumerable(b, key) || __deepEq(a[key], b[key], strict, seen);
  return ['message', 'name', 'cause', 'errors'].every(same) && __eqHasOwn(a, 'cause') === __eqHasOwn(b, 'cause');
}
// takes the first entry that matches out of the list, so that no two entries share a match
function __eqTake(list, matches) {
  const at = list.findIndex(matches);
  if (at >= 0) list.splice(at, 1);
  return at >= 0;
}
function __eqSameSet(a, b, strict, seen) {
  if (a.size !== b.size) return false;
  const left = [...b].filter((item) => !a.has(item));
  return [...a].every((item) => b.has(item) || __eqTake(left, (other) => __deepEq(item, other, strict, seen)));
}
function __eqSameMap(a, b, strict, seen) {
  if (a.size !== b.size) return false;
  const paired = new Set();
  for (const [key, value] of a) if (b.has(key) && __deepEq(value, b.get(key), strict, seen)) paired.add(key);
  const left = [...b].filter(([key]) => !paired.has(key));
  const matches = (key, value) => ([otherKey, other]) => __deepEq(key, otherKey, strict, seen) && __deepEq(value, other, strict, seen);
  return [...a].every(([key, value]) => paired.has(key) || __eqTake(left, matches(key, value)));
}
const __eqSameKey = (a, b) => a.type === b.type && a.equals(b);
const __eqSameCryptoKey = (a, b, strict, seen) => __deepEq(__subtleKeyMaterial.get(a), __subtleKeyMaterial.get(b), strict, seen);
// Node keeps these members under symbols: the strict comparison sees them, the loose one does not
const __eqMembers = (keys) => (a, b, strict) => !strict || keys.every((key) => Object.is(a[key], b[key]));
const __eqInstance = (name) => { const ctor = globalThis[name]; return (value) => typeof ctor === 'function' && value instanceof ctor; };
// Node's own test for a URL, which jsdom's passes too
const __isUrlLike = (value) => Boolean(value && value.href && value.protocol && value.auth === undefined && value.path === undefined);
const __eqNever = () => false;

// [tag of the built-in, whether a value is one, whether two of them hold the same]
const __EQ_KINDS = [
  ['Set', __eqBrand(__eqGetter(Set.prototype, 'size')), __eqSameSet],
  ['Map', __eqBrand(__eqGetter(Map.prototype, 'size')), __eqSameMap],
  ['Uint8Array', ArrayBuffer.isView, __eqSameView],
  ['Date', __eqBrand(__eqTime), (a, b) => Object.is(__eqTime.call(a), __eqTime.call(b))],
  ['RegExp', __eqBrand(__eqGetter(RegExp.prototype, 'source')), __eqSameRegExp],
  ['ArrayBuffer', __eqBrand(__eqGetter(ArrayBuffer.prototype, 'byteLength')), __eqSameBytes],
  ['Error', (value) => value instanceof Error || Error.isError?.(value), __eqSameError],
  ...[Number, String, Boolean, BigInt, Symbol].map(({ name, prototype: { valueOf } }) => [
    name, __eqBrand(valueOf), (a, b) => Object.is(valueOf.call(a), valueOf.call(b)),
  ]),
  ['URL', __isUrlLike, (a, b) => a.href === b.href],
  ['KeyObject', (value) => __keyRecords.has(value), __eqSameKey],
  ['CryptoKey', (value) => __cryptoKeys.has(value), __eqSameCryptoKey],
  ['Blob', __eqInstance('Blob'), __eqMembers(['size', 'type', 'name', 'lastModified'])],
  ['TextDecoder', __eqInstance('TextDecoder'), __eqMembers(['encoding', 'fatal', 'ignoreBOM'])],
  ['Promise', __eqInstance('Promise'), __eqNever],
  ['WeakMap', __eqInstance('WeakMap'), __eqNever],
  ['WeakSet', __eqInstance('WeakSet'), __eqNever],
].map(([tag, accepts, same]) => ({ tag: `[object ${tag}]`, accepts, same }));
if (typeof SharedArrayBuffer === 'function') {
  __EQ_KINDS.push({ tag: '[object SharedArrayBuffer]', accepts: __eqBrand(__eqGetter(SharedArrayBuffer.prototype, 'byteLength')), same: __eqSameBytes });
}
const __EQ_KIND_BY_TAG = new Map(__EQ_KINDS.map((kind) => [kind.tag, kind]));
// `instanceof` for util.inspect, which must not read the date of an Object.create(Date.prototype)
const __isReal = (name, value) => value instanceof globalThis[name] && __EQ_KIND_BY_TAG.get(`[object ${name}]`).accepts(value);

// Undefined for an object that is nothing but its keys. A tag of the object's own can hide what
// the object is, so the tag is only the first guess.
function __eqKindOf(value, tag) {
  if (tag === '[object Object]' || Array.isArray(value)) return undefined;
  const guess = __EQ_KIND_BY_TAG.get(tag);
  return guess && guess.accepts(value) ? guess : __EQ_KINDS.find((kind) => kind.accepts(value));
}
function __eqSameClass(a, b) {
  if (a.constructor === undefined || __eqHasOwn(a, 'constructor')) return Object.getPrototypeOf(a) === Object.getPrototypeOf(b);
  return a.constructor === b.constructor;
}
// the own enumerable keys; the bytes of a view are compared apart
function __eqKeysOf(value, strict) {
  const keys = Object.keys(value).slice(ArrayBuffer.isView(value) ? value.length : 0);
  return strict ? keys.concat(Object.getOwnPropertySymbols(value).filter((key) => __eqEnumerable(value, key))) : keys;
}
function __eqSameKeys(a, b, strict, seen) {
  const keys = __eqKeysOf(a, strict);
  if (keys.length !== __eqKeysOf(b, strict).length) return false;
  return keys.every((key) => __eqEnumerable(b, key) && __deepEq(a[key], b[key], strict, seen));
}
function __eqSameShape(a, b, tag) {
  if (tag !== Object.prototype.toString.call(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  return !Array.isArray(a) || a.length === b.length;
}
// `seen` pairs the objects that are being compared: a cycle must close at the same place in both
function __eqObjects(a, b, strict, seen) {
  const tag = Object.prototype.toString.call(a);
  if (!__eqSameShape(a, b, tag)) return false;
  const kind = __eqKindOf(a, tag);
  if (kind !== __eqKindOf(b, tag)) return false;
  if (seen.pairs.has(a) || seen.others.has(b)) return seen.pairs.get(a) === b;
  seen.pairs.set(a, b);
  seen.others.add(b);
  const same = (!kind || kind.same(a, b, strict, seen)) && __eqSameKeys(a, b, strict, seen);
  seen.pairs.delete(a);
  seen.others.delete(b);
  return same;
}
function __eqPrimitives(a, b, strict) {
  if (!__isPrimOrNull(a) || !__isPrimOrNull(b)) return false;
  return Object.is(a, b) || (!strict && a == b);
}
// `strict` is a boolean, or 'shape': strict, but for the class (assert.Assert's skipPrototype)
function __deepEq(a, b, strict, seen = { pairs: new Map(), others: new Set() }) {
  if (__isPrimOrNull(a) || __isPrimOrNull(b)) return __eqPrimitives(a, b, strict);
  if (a === b) return true;
  return (strict !== true || __eqSameClass(a, b)) && __eqObjects(a, b, strict, seen);
}
