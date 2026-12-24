// assert.partialDeepStrictEqual and assert.Assert, after lib/internal/util/comparisons.js and
// lib/assert.js: a part (see runtime_parts.rs).
(() => {
  // Everything in `expected` is in `actual`, which may hold more: keys, items of a set or a map, and
  // items of an array or bytes between those that match, which keep their order.
  function follows(length, wanted, matches) {
    let at = 0;
    for (let next = 0; next < wanted; next++, at++) {
      while (at <= length - wanted + next && !matches(at, next)) at++;
      if (at > length - wanted + next) return false;
    }
    return true;
  }
  const partBytes = (a, b) => follows(a.length, b.length, (at, next) => a[at] === b[next]);
  const isSparse = (list) => !list.every(() => true) || Object.keys(list).filter((key) => /^\d+$/.test(key)).length !== list.length;
  function partArray(a, b, seen) {
    if (!isSparse(a) && !isSparse(b)) return follows(a.length, b.length, (at, next) => part(a[at], b[next], seen));
    const [left, right] = [Object.keys(a), Object.keys(b)];
    return follows(left.length, right.length, (at, next) => part(a[left[at]], b[right[next]], seen));
  }
  const isObject = (value) => typeof value === 'object' && value !== null;
  function partSet(a, b, seen) {
    if (a.size < b.size) return false;
    const left = [...b].filter((item) => !a.has(item));
    if (!left.every(isObject)) return false;
    const own = [...a].filter((item) => !b.has(item));
    return left.every((item) => __eqTake(own, (other) => part(other, item, seen)));
  }
  function partMap(a, b, seen) {
    if (a.size < b.size) return false;
    const own = [...a].filter(([key]) => isObject(key));
    return [...b].every(([key, value]) => (isObject(key)
      ? __eqTake(own, ([otherKey, other]) => part(otherKey, key, seen) && part(other, value, seen))
      : a.has(key) && part(a.get(key), value, seen)));
  }
  function partView(a, b) {
    return __eqTypedName.call(a) === __eqTypedName.call(b) && partBytes(__eqBytes(a), __eqBytes(b));
  }
  function partError(a, b, seen) {
    const same = (key) => __eqEnumerable(b, key) || b[key] === undefined || (key === 'message' && b[key] === '') || part(a[key], b[key], seen);
    return ['message', 'name', 'cause', 'errors'].every(same) && (__eqHasOwn(a, 'cause') || !__eqHasOwn(b, 'cause'));
  }
  const PARTS = {
    '[object Set]': partSet, '[object Map]': partMap, '[object Uint8Array]': partView, '[object Error]': partError,
    '[object ArrayBuffer]': (a, b) => partBytes(__eqBytes(a), __eqBytes(b)),
    '[object SharedArrayBuffer]': (a, b) => partBytes(__eqBytes(a), __eqBytes(b)),
  };
  const sameTag = (tag, a, b) => tag === Object.prototype.toString.call(b) && Array.isArray(a) === Array.isArray(b);
  function sameKind(a, b, seen) {
    const tag = Object.prototype.toString.call(a);
    if (!sameTag(tag, a, b)) return false;
    const kind = __eqKindOf(a, tag);
    if (kind !== __eqKindOf(b, tag)) return false;
    if (kind === undefined) return !Array.isArray(a) || (a.length >= b.length && partArray(a, b, seen));
    return Object.hasOwn(PARTS, kind.tag) ? PARTS[kind.tag](a, b, seen) : kind.same(a, b, true, seen);
  }
  // the keys of `b` but the indexes of a list, which are compared apart
  function keysOf(b) {
    const keys = __eqKeysOf(b, true);
    return Array.isArray(b) ? keys.filter((key) => typeof key === 'symbol' || !/^(0|[1-9]\d*)$/.test(key)) : keys;
  }
  function partObject(a, b, seen) {
    if (seen.pairs.has(a) || seen.others.has(b)) return seen.pairs.get(a) === b;
    seen.pairs.set(a, b);
    seen.others.add(b);
    const same = sameKind(a, b, seen) && keysOf(b).every((key) => __eqEnumerable(a, key) && part(a[key], b[key], seen));
    seen.pairs.delete(a);
    seen.others.delete(b);
    return same;
  }
  function part(a, b, seen) {
    if (Object.is(a, b)) return true;
    return isObject(a) && isObject(b) && partObject(a, b, seen);
  }
  const contains = (actual, expected) => part(actual, expected, { pairs: new Map(), others: new Set() });

  function fail(actual, expected, message, operator, text) {
    if (message instanceof Error) throw message;
    const error = new __AssertionError({ actual, expected, operator, message: message ?? `${text}\n${__fmtv(actual)} vs ${__fmtv(expected)}\n` });
    error.generatedMessage = message === undefined;
    throw error;
  }
  const bothGiven = (args) => { if (args.length < 2) throw __codecError(TypeError, 'ERR_MISSING_ARGS', 'The "actual" and "expected" arguments must be specified'); };
  function partialDeepStrictEqual(actual, expected, message) {
    bothGiven(arguments);
    if (!contains(actual, expected)) fail(actual, expected, message, 'partialDeepStrictEqual', 'Expected values to be partially and strictly deep-equal:');
  }

  // Assertions with options of their own. As in Node a method that is taken from its object takes
  // the defaults.
  const kOptions = Symbol('options');
  function Assert(options) {
    if (!new.target) throw __codecError(TypeError, 'ERR_CONSTRUCT_CALL_REQUIRED', 'Class constructor Assert cannot be invoked without `new`');
    const all = { strict: true, skipPrototype: false, ...options };
    if (![undefined, 'simple', 'full'].includes(all.diff)) {
      throw __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.diff' must be one of: 'simple', 'full'. Received ${__util.inspect(all.diff)}`);
    }
    this.AssertionError = __AssertionError;
    Object.defineProperty(this, kOptions, { value: all });
    if (!all.strict) return;
    this.equal = this.strictEqual;
    this.deepEqual = this.deepStrictEqual;
    this.notEqual = this.notStrictEqual;
    this.notDeepEqual = this.notDeepStrictEqual;
  }
  // `shape`: strict, but for the class
  const strictness = (assertion) => (assertion?.[kOptions]?.skipPrototype ? 'shape' : true);
  const own = {
    deepStrictEqual(actual, expected, message) {
      bothGiven(arguments);
      if (!__deepEq(actual, expected, strictness(this))) fail(actual, expected, message, 'deepStrictEqual', 'Expected values to be strictly deep-equal:');
    },
    notDeepStrictEqual(actual, expected, message) {
      bothGiven(arguments);
      if (__deepEq(actual, expected, strictness(this))) fail(actual, expected, message, 'notDeepStrictEqual', 'Expected "actual" not to be strictly deep-equal to:');
    },
    partialDeepStrictEqual,
  };
  const names = 'fail ok equal notEqual deepEqual notDeepEqual deepStrictEqual notDeepStrictEqual strictEqual notStrictEqual partialDeepStrictEqual throws rejects doesNotThrow doesNotReject ifError match doesNotMatch';
  for (const name of names.split(' ')) Assert.prototype[name] = own[name] ?? __assert[name];
  return { partialDeepStrictEqual, Assert };
})()
