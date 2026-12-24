// What util.inspect prints of each kind of object, adapted from formatRaw and its helpers in Node's
// lib/internal/util/inspect.js. V8 says what an object is (inspect_kinds.rs): its prototype and its
// tag can say anything.
const __inspectKinds = [undefined, 'Proxy', 'Array', 'Set', 'Map', 'TypedArray', 'Map Iterator', 'Set Iterator', 'Arguments', 'RegExp', 'Date', 'Error', 'ArrayBuffer', 'SharedArrayBuffer', 'DataView',
  'Promise', 'WeakSet', 'WeakMap', 'Module', 'Number', 'String', 'Boolean', 'BigInt', 'Symbol', 'AsyncGeneratorFunction', 'AsyncFunction', 'GeneratorFunction'];
const __inspectTooDeep = (ctx, depth) => ctx.depth !== null && depth > ctx.depth;
// runs `print` two columns further in
function __inspectIndented(ctx, print) {
  ctx.indentationLvl += 2;
  try { return print(); } finally { ctx.indentationLvl -= 2; }
}

// ---- the name of its class, and what its own classes give it ----
const __inspectGetter = (prototype, name) => Object.getOwnPropertyDescriptor(prototype, name).get;
const __typedArrayFacts = Object.getPrototypeOf(Uint8Array.prototype);
const __typedArrayLength = __inspectGetter(__typedArrayFacts, 'length'), __typedArrayName = __inspectGetter(__typedArrayFacts, Symbol.toStringTag);
const __mapSize = __inspectGetter(Map.prototype, 'size'), __setSize = __inspectGetter(Set.prototype, 'size');
// the prototypes whose class is known, also when a test changes their `constructor`
const __knownPrototypes = new Map([Array, ArrayBuffer, Function, Map, Set, Object, RegExp, Date, DataView, Error, AggregateError, RangeError, TypeError, Boolean, Number, String, Promise, WeakMap, WeakSet]
  .map((Class) => [Class.prototype, Class]));
__knownPrototypes.set(__typedArrayFacts, Object.getPrototypeOf(Uint8Array));
function __isInstance(obj, fn) {
  try { return obj instanceof fn; } catch { return false; }
}
// only a constructor that `obj` is an instance of names it (`foo.prototype` is `{}`)
function __ctorNameAt(obj, prototype) {
  const known = __knownPrototypes.get(prototype);
  if (known !== undefined && Function.prototype[Symbol.hasInstance].call(known, obj)) return known.name;
  const own = Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value;
  return typeof own === 'function' && own.name !== '' && __isInstance(obj, own) ? String(own.name) : undefined;
}
// Null for an object without a prototype. `inherited`, where it is given, gets what the classes of
// a test add on their prototypes.
function __ctorName(ctx, obj, depth, inherited) {
  const first = Object.getPrototypeOf(obj);
  let at = obj, name = __ctorNameAt(obj, obj);
  while (name === undefined) {
    at = Object.getPrototypeOf(at);
    if (at === null) return first === null ? null : __complexName(ctx, obj, depth, inherited);
    name = __ctorNameAt(obj, at);
  }
  if (inherited && __addsToBuiltIn(at, first, name)) __inheritedEntries(ctx, obj, at === obj ? obj : first, depth, inherited);
  return name;
}
const __addsToBuiltIn = (at, first, name) => at !== first || !__builtInNames.has(name);
function __complexName(ctx, obj, depth, inherited) {
  const name = globalThis.__ttInspectParts(obj, true);
  if (__inspectTooDeep(ctx, depth)) return `${name} <Complex prototype>`;
  const first = Object.getPrototypeOf(obj);
  return `${name} <${__ctorName(ctx, first, depth + 1, inherited) ?? __nodeInspect(first, { ...ctx.options, customInspect: false, depth: -1 })}>`;
}
const __isBuiltInPrototype = (prototype) => {
  const own = Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value;
  return typeof own === 'function' && __builtInNames.has(own.name);
};
// up to three prototypes, each without what the ones before it have
function __inheritedEntries(ctx, main, from, depth, output) {
  const seen = new Set(['constructor', ...Reflect.ownKeys(main)]);
  ctx.seen.push(main);
  let at = from === main ? __ownPrototypeOf(main) : from;
  for (let layer = 0; layer < 3 && at !== null; layer++, at = __ownPrototypeOf(at)) {
    const keys = Reflect.ownKeys(at);
    for (const key of keys) __inheritedEntry(ctx, main, at, key, depth, seen, output);
    keys.forEach((key) => seen.add(key));
  }
  ctx.seen.pop();
}
// the next prototype, or null when that is one of the language
function __ownPrototypeOf(object) {
  const prototype = Object.getPrototypeOf(object);
  return prototype === null || __isBuiltInPrototype(prototype) ? null : prototype;
}
function __inheritedEntry(ctx, main, prototype, key, depth, seen, output) {
  const desc = Object.getOwnPropertyDescriptor(prototype, key);
  if (seen.has(key) || typeof desc.value === 'function') return;
  const text = __formatProperty(ctx, main, depth, key, 0, desc);
  output.push(ctx.colors ? `\x1b[2m${text}\x1b[22m` : text); // faint
}
function __rawPrefix(ctor, tag, fallback, size = '') {
  const other = tag === '' || (ctor ?? fallback) === tag ? '' : `[${tag}] `;
  if (ctor === null) return `[${fallback}${size}: null prototype] ${other}`;
  // (`Temporal.Instant` is the tag of an Instant)
  return tag.endsWith(`.${ctor}`) ? `${tag}${size} ` : `${ctor}${size} ${other}`;
}
function __rawTag(ctx, value) {
  let tag;
  try { tag = value[Symbol.toStringTag]; } catch { return ''; }
  if (typeof tag !== 'string') return '';
  // one that is printed as a key is not printed here
  return (ctx.showHidden ? Object.hasOwn(value, Symbol.toStringTag) : Object.prototype.propertyIsEnumerable.call(value, Symbol.toStringTag)) ? '' : tag;
}
function __plainPrefix(value, { ctor, tag }) {
  if (ctor !== null) return __rawPrefix(ctor, tag);
  if (__ttNodeNamespaces.has(value)) return __rawPrefix(ctor, tag, 'Module');
  const name = globalThis.__ttInspectParts(value, true);
  return __rawPrefix(ctor, tag, name === tag ? 'Object' : name);
}

// ---- keys ----
function __rawKeys(value, showHidden) {
  // (the runner's mark on a module is nothing of the module's)
  if (showHidden) return Reflect.ownKeys(value).filter((key) => key !== __ttEsmMark);
  let keys;
  // (a module that has not run yet has names without values)
  try { keys = Object.keys(value); } catch { keys = Object.getOwnPropertyNames(value); }
  return keys.concat(Object.getOwnPropertySymbols(value).filter((s) => Object.prototype.propertyIsEnumerable.call(value, s)));
}
const __isIndexKey = (key) => typeof key === 'string' && /^(0|[1-9][0-9]*)$/.test(key) && Number(key) < 2 ** 32 - 1;
// the indices come first
function __extraKeys(keys) {
  let at = keys.length;
  while (at > 0 && !__isIndexKey(keys[at - 1])) at--;
  return keys.slice(at);
}

// ---- the kinds: each gives the text itself, or what is around and between the entries ----
// `is`: what is known of the value: its class, its tag, its keys, the entries it inherits
const __isBare = ({ keys, inherited }) => keys.length === 0 && inherited === undefined;
// the keys still to print, the braces, the entries' formatter (given their depth), the base (a
// function's, regexp's, date's ... text) and the extras type (2: array-like)
const __rawSpec = (keys, braces, formatter = () => [], base = '', extrasType = 0) => ({ keys, braces, formatter, base, extrasType });
const __moreItems = (n) => `... ${n} more item${n > 1 ? 's' : ''}`;
const __emptyItems = (ctx, holes) => __sty(ctx, `<${holes} empty item${holes > 1 ? 's' : ''}>`, 'undefined');
const __shownLength = (ctx, length) => Math.min(Math.max(0, ctx.maxArrayLength), length);
// the first of `length` entries, each through `print`
function __rawEntries(ctx, entries, length, print) {
  const shown = __shownLength(ctx, length), out = [];
  if (shown > 0) for (const entry of entries) if (out.push(print(entry)) >= shown) break;
  if (length > shown) out.push(__moreItems(length - shown));
  return out;
}
function __rawArrayItems(ctx, value, depth) {
  const shown = __shownLength(ctx, value.length), out = [];
  for (let i = 0; i < shown; i++) {
    const desc = Object.getOwnPropertyDescriptor(value, i);
    if (desc === undefined) return __rawSparseItems(ctx, value, depth, out, i);
    out.push(__formatProperty(ctx, value, depth, i, 1, desc));
  }
  if (value.length > shown) out.push(__moreItems(value.length - shown));
  return out;
}
// a run of holes counts as one entry
function __rawSparseItems(ctx, value, depth, out, from) {
  const shown = __shownLength(ctx, value.length);
  let index = from;
  const skipTo = (next) => { if (next > index && out.length < shown) { out.push(__emptyItems(ctx, next - index)); index = next; } };
  for (const key of Object.keys(value).slice(from).filter(__isIndexKey)) {
    skipTo(Number(key));
    if (out.length >= shown) break;
    out.push(__formatProperty(ctx, value, depth, key, 1));
    index++;
  }
  skipTo(value.length);
  return value.length > index ? [...out, __moreItems(value.length - index)] : out;
}
function __rawArray(ctx, value, is) {
  const prefix = is.ctor !== 'Array' || is.tag !== '' ? __rawPrefix(is.ctor, is.tag, 'Array', `(${value.length})`) : '';
  is.keys = __extraKeys(is.keys);
  if (value.length === 0 && __isBare(is)) return `${prefix}[]`;
  return __rawSpec(is.keys, [`${prefix}[`, ']'], (depth) => __rawArrayItems(ctx, value, depth), '', 2);
}
function __rawCollection(ctx, value, is, name, size, print) {
  const prefix = __rawPrefix(is.ctor, is.tag, name, `(${size})`);
  if (size === 0 && __isBare(is)) return `${prefix}{}`;
  // without its prototype it cannot say what is in it
  const entries = () => (is.ctor === null ? globalThis[name].prototype.entries.call(value) : value);
  return __rawSpec(is.keys, [`${prefix}{`, '}'], (depth) => __inspectIndented(ctx, () => __rawEntries(ctx, entries(), size, (entry) => print(entry, depth))));
}
const __rawMap = (ctx, value, is) => __rawCollection(ctx, value, is, 'Map', __mapSize.call(value), ([key, item], depth) => `${__formatValue(ctx, key, depth)} => ${__formatValue(ctx, item, depth)}`);
const __rawSet = (ctx, value, is) => __rawCollection(ctx, value, is, 'Set', __setSize.call(value), (item, depth) => __formatValue(ctx, is.ctor === null ? item[0] : item, depth));
// Node's Buffer inspect: `<Buffer de ad be ef ... N more bytes>`, the first 50 bytes in hex, then
// the keys that it has besides
function __rawBuffer(value, ctor, ctx = {}) {
  const bytes = Array.from(Uint8Array.prototype.subarray.call(value, 0, 50), (b) => b.toString(16).padStart(2, '0')).join(' '), left = value.length - 50;
  let text = bytes + (left > 0 ? ` ... ${left} more byte${left > 1 ? 's' : ''}` : '');
  const keys = __extraKeys(__rawKeys(value, ctx.showHidden));
  if (keys.length > 0) {
    const extra = Object.assign(Object.create(null), Object.fromEntries(keys.map((key) => [key, value[key]])));
    text += (text && ', ') + __nodeInspect(extra, { ...ctx, breakLength: Infinity, compact: true }).slice('[Object: null prototype] { '.length, -2);
  }
  return `<${ctor || 'Buffer'} ${text}>`;
}
function __rawTyped(ctx, value, is) {
  const size = __typedArrayLength.call(value), prefix = __rawPrefix(is.ctor, is.tag, __typedArrayName.call(value), `(${size})`);
  is.keys = __extraKeys(is.keys);
  if (size === 0 && is.keys.length === 0 && !ctx.showHidden) return `${prefix}[]`;
  const items = () => {
    const shown = __shownLength(ctx, size), out = Array.from({ length: shown }, (_, i) => __inspectPrimitive(value[i], ctx));
    if (size > shown) out.push(__moreItems(size - shown));
    return out;
  };
  const facts = ctx.showHidden ? ['BYTES_PER_ELEMENT', 'length', 'byteLength', 'byteOffset', 'buffer'] : [];
  return __rawSpec(is.keys, [`${prefix}[`, ']'], (depth) => [...items(), ...__rawFacts(ctx, value, facts, depth, true)], '', 2);
}
// what a buffer or a view has, though none of it is a key of its own. `ofView`: a buffer that is
// printed with a view does not show its bytes again
function __rawFacts(ctx, value, names, depth, ofView) {
  return names.map((name) => `${__sty(ctx, `[${name}]`, 'string')}: ${__inspectIndented(ctx, () => __formatValue(ctx, value[name], depth, ofView))}`);
}
function __bytesText(ctx, value) {
  let bytes;
  try { bytes = new Uint8Array(value); } catch { return __sty(ctx, '(detached)', 'special'); }
  const shown = Array.from(bytes.subarray(0, ctx.maxArrayLength), (byte) => byte.toString(16).padStart(2, '0')).join(' '), more = bytes.length - ctx.maxArrayLength;
  return `${__sty(ctx, '[Uint8Contents]', 'special')}: <${shown}${more > 0 ? ` ... ${more} more byte${more > 1 ? 's' : ''}` : ''}>`;
}
function __rawBytes(ctx, value, is, kind) {
  const prefix = __rawPrefix(is.ctor, is.tag, kind);
  if (is.ofView && __isBare(is)) return `${prefix}{ [byteLength]: ${__inspectPrimitive(value.byteLength, ctx)} }`;
  return __rawSpec(is.keys, [`${prefix}{`, '}'], (depth) => [...(is.ofView ? [] : [__bytesText(ctx, value)]), ...__rawFacts(ctx, value, ['byteLength'], depth, is.ofView)]);
}
const __rawDataView = (ctx, value, is, kind) => __rawSpec(is.keys, [`${__rawPrefix(is.ctor, is.tag, kind)}{`, '}'], (depth) => __rawFacts(ctx, value, ['byteLength', 'byteOffset', 'buffer'], depth));
function __rawPromise(ctx, value, is, kind) {
  return __rawSpec(is.keys, [`${__rawPrefix(is.ctor, is.tag, kind)}{`, '}'], (depth) => {
    const [state, result] = globalThis.__ttInspectParts(value);
    if (state === 0) return [__sty(ctx, '<pending>', 'special')];
    const text = __inspectIndented(ctx, () => __formatValue(ctx, result, depth));
    return [state === 2 ? `${__sty(ctx, '<rejected>', 'special')} ${text}` : text];
  });
}
const __pairsOf = (list) => Array.from({ length: list.length / 2 }, (_, i) => [list[2 * i], list[2 * i + 1]]);
function __rawWeak(ctx, value, is, kind) {
  const print = kind === 'WeakMap' ? ([key, item], depth) => `${__formatValue(ctx, key, depth)} => ${__formatValue(ctx, item, depth)}` : (item, depth) => __formatValue(ctx, item, depth);
  return __rawSpec(is.keys, [`${__rawPrefix(is.ctor, is.tag, kind)}{`, '}'], (depth) => {
    if (!ctx.showHidden) return [__sty(ctx, '<items unknown>', 'special')];
    const [list] = globalThis.__ttInspectParts(value), entries = kind === 'WeakMap' ? __pairsOf(list) : list;
    const out = __inspectIndented(ctx, () => entries.slice(0, __shownLength(ctx, entries.length)).map((entry) => print(entry, depth)));
    // V8 gives them in no order that a test can count on
    if (!ctx.sorted) out.sort();
    return entries.length > out.length ? [...out, __moreItems(entries.length - out.length)] : out;
  });
}
function __rawIterator(ctx, value, is, kind) {
  const [list, pairs] = globalThis.__ttInspectParts(value), entries = pairs ? __pairsOf(list) : list;
  const name = pairs ? kind.replace('Iterator', 'Entries') : kind, tag = is.tag === '' || is.tag === kind ? '' : `${is.tag}] [`;
  const pair = ([key, item], depth) => __reduceToSingleString(ctx, [__formatValue(ctx, key, depth), __formatValue(ctx, item, depth)], '', ['[', ']'], 2, depth);
  const print = (entry, depth) => (pairs ? pair(entry, depth) : __formatValue(ctx, entry, depth));
  return __rawSpec(is.keys, [`[${tag}${name}] {`, '}'], (depth) => __inspectIndented(ctx, () => __rawEntries(ctx, entries, entries.length, (entry) => print(entry, depth))));
}
// a module that has not run yet has no values
function __rawModule(ctx, value, is, kind) {
  const uninitialized = (key, depth) => `${__formatProperty(ctx, value, depth, key, 0, { value: 0, enumerable: true }).slice(0, -__inspectPrimitive(0, ctx).length)}${__sty(ctx, '<uninitialized>', 'special')}`;
  return __rawSpec([], [`${__rawPrefix(is.ctor, is.tag, kind)}{`, '}'], (depth) => is.keys.map((key) => {
    try { return __formatProperty(ctx, value, depth, key, 0); } catch { return uninitialized(key, depth); }
  }));
}
// a text of its own: alone when there is nothing else to print
const __rawBased = (is, base, alone = base) => (__isBare(is) ? alone : __rawSpec(is.keys, ['{', '}'], undefined, base));
function __rawBoxed(ctx, value, is, kind) {
  if (kind === 'String') is.keys = is.keys.slice(value.length);
  const other = is.ctor === null ? ' (null prototype)' : ` (${is.ctor})`;
  const base = `[${kind}${is.ctor === kind ? '' : other}: ${__inspectPrimitive(globalThis[kind].prototype.valueOf.call(value), ctx, true)}]${is.tag !== '' && is.tag !== is.ctor ? ` [${is.tag}]` : ''}`;
  return __rawBased(is, base, __sty(ctx, base, kind.toLowerCase()));
}
function __rawFn(ctx, value, is, kind = 'Function') {
  const source = Function.prototype.toString.call(value);
  const base = source.startsWith('class') && /^class\s*[\s{A-Za-z_$]/.test(source) ? __classBase(value, is) : __fnBase(ctx, value, is, kind);
  return __rawBased(is, base, __sty(ctx, base, 'special'));
}
const __otherTag = ({ ctor, tag }) => (tag !== '' && ctor !== tag ? ` [${tag}]` : '');
function __classBase(fn, is) {
  const name = (Object.hasOwn(fn, 'name') && fn.name) || '(anonymous)';
  const other = is.ctor !== 'Function' && is.ctor !== null ? ` [${is.ctor}]` : '';
  const parent = is.ctor === null ? '[null prototype]' : Object.getPrototypeOf(fn).name;
  return `[class ${name}${other}${__otherTag(is)}${parent ? ` extends ${parent}` : ''}]`;
}
function __fnBase(ctx, fn, is, kind) {
  const { name } = fn, shown = typeof name === 'string' ? name : __formatValue(ctx, name, 0);
  const other = is.ctor !== kind && is.ctor !== null ? ` ${is.ctor}` : '';
  return `[${kind}${is.ctor === null ? ' (null prototype)' : ''}${name === '' ? ' (anonymous)' : `: ${shown}`}]${other}${__otherTag(is)}`;
}
const __ownPrefix = (is, kind) => (is.ctor === kind && __otherTag(is) === '' ? '' : __rawPrefix(is.ctor, is.tag, kind));
function __rawRegExp(ctx, value, is, kind) {
  const base = __ownPrefix(is, kind) + RegExp.prototype.toString.call(is.ctor === null ? new RegExp(value) : value);
  return __inspectTooDeep(ctx, is.depth) ? __sty(ctx, base, 'regexp') : __rawBased(is, base, __sty(ctx, base, 'regexp'));
}
function __rawDate(ctx, value, is, kind) {
  const invalid = Number.isNaN(Date.prototype.getTime.call(value));
  const base = __ownPrefix(is, kind) + (invalid ? 'Invalid Date' : Date.prototype.toISOString.call(value));
  return __rawBased(is, base, __sty(ctx, base, 'date'));
}
// Node's formatError (#437): the stack (read lazily, so a later name shows in its header),
// improveStack's `Ctor [name]` for a stack-header name ending in "Error" that differs from the
// constructor, brackets for an error without frames, and name / message keys hidden only when
// the stack already shows them.
function __errStack(value) {
  let stack;
  try { stack = value.stack; } catch { stack = undefined; }
  return stack ? String(stack) : Error.prototype.toString.call(value);
}
function __errKeyShown(stack, value, key) {
  let v;
  try { v = value[key]; } catch { return true; }
  return typeof v === 'string' && !stack.includes(v);
}
function __errHeaderName(stack, name) {
  const len = name.length;
  return name.endsWith('Error') && stack.startsWith(name) && (stack.length === len || stack[len] === ':' || stack[len] === '\n');
}
function __improveStack(stack, ctor, name) {
  if (ctor === null || name === ctor || !__errHeaderName(stack, name)) return stack;
  if (!ctor.includes(name)) return `${ctor} [${name}]${stack.slice(name.length)}`;
  return name.length === 0 ? `${ctor}: ${stack}` : ctor + stack.slice(name.length);
}
function __bracketStack(stack, message) {
  let pos = (message && stack.indexOf(message)) || -1;
  if (pos !== -1) pos += message.length;
  return stack.indexOf('\n    at', pos) === -1 ? `[${stack}]` : stack;
}
// a cause and the errors of an AggregateError are printed too, which no list of keys has
function __errHidden(value, keys) {
  const hidden = ['cause', 'errors'].filter((key) => Object.hasOwn(value, key) && !keys.includes(key));
  return hidden.filter((key) => { try { return key === 'cause' || Array.isArray(value.errors); } catch { return false; } });
}
function __sameFrames(frames, others, from) {
  const at = others.indexOf(frames[from]);
  let length = 0;
  while (at >= 0 && from + length < frames.length && frames[from + length] === others[at + length] && at + length < others.length) length++;
  return length;
}
// The frames that the cause has as well are told once, with the cause.
function __errFrames(value, stack) {
  let cause;
  try { ({ cause } = value); } catch { return stack; }
  const others = cause instanceof Error ? __errStack(cause) : '', first = others.indexOf('\n    at');
  if (first < 0) return stack;
  const lines = stack.split('\n'), frames = others.slice(first + 1).split('\n');
  for (let at = 1; at < lines.length - 3; at++) {
    const same = __sameFrames(lines, frames, at);
    if (same > 3) { lines.splice(at + 1, same - 2, `    ... ${same - 2} lines matching cause stack trace ...`); break; }
  }
  return lines.join('\n');
}
const __errKeys = ({ keys }, stack, value) => keys.filter((k) => k !== 'stack' && ((k !== 'message' && k !== 'name') || __errKeyShown(stack, value, k)));
function __rawErr(ctx, value, is) {
  const stack = __errStack(value);
  const name = value.name == null ? 'Error' : String(value.name);
  if (!ctx.showHidden) is.keys = __errKeys(is, stack, value);
  is.keys.push(...__errHidden(value, is.keys));
  const base = __errFrames(value, __bracketStack(__improveStack(stack, is.ctor, name), value.message)).replaceAll('\n', `\n${' '.repeat(ctx.indentationLvl)}`);
  return __rawBased(is, base);
}
function __rawPlain(ctx, value, is) {
  if (value instanceof __nodeURL && !__inspectTooDeep(ctx, is.depth)) return __rawBased(is, value.href);
  const prefix = is.ctor === 'Object' && is.tag === '' ? '' : __plainPrefix(value, is);
  return __isBare(is) ? `${prefix}{}` : __rawSpec(is.keys, [`${prefix}{`, '}']);
}
function __rawArguments(ctx, value, is) {
  return __isBare(is) ? '[Arguments] {}' : __rawSpec(is.keys, ['[Arguments] {', '}']);
}
const __iterableKinds = { Array: __rawArray, Set: __rawSet, Map: __rawMap, TypedArray: __rawTyped, 'Map Iterator': __rawIterator, 'Set Iterator': __rawIterator };
const __otherKinds = { RegExp: __rawRegExp, Date: __rawDate, Error: __rawErr, ArrayBuffer: __rawBytes, SharedArrayBuffer: __rawBytes, DataView: __rawDataView,
  Promise: __rawPromise, WeakSet: __rawWeak, WeakMap: __rawWeak, Module: __rawModule };
for (const name of ['Number', 'String', 'Boolean', 'BigInt', 'Symbol']) __otherKinds[name] = __rawBoxed;
// formatRaw's order: what can be iterated, functions, what says it is an Object, the rest
function __rawKind(ctx, value, is, kind) {
  const iterable = __iterableKinds[kind];
  if (iterable && (is.ctor === null || Symbol.iterator in value)) return iterable(ctx, value, is, kind);
  if (typeof value === 'function') return __rawFn(ctx, value, is, kind);
  return __printerOf(value, is, kind)(ctx, value, is, kind);
}
function __printerOf(value, { ctor }, kind) {
  if (ctor === 'Object') return kind === 'Arguments' ? __rawArguments : __rawPlain;
  return __otherKinds[kind] ?? (value instanceof Error ? __rawErr : __rawPlain);
}
function __formatProxy(ctx, [target, handler], depth) {
  if (__inspectTooDeep(ctx, depth)) return __sty(ctx, 'Proxy [Array]', 'special');
  const parts = __inspectIndented(ctx, () => [target, handler].map((part) => __formatValue(ctx, part, depth + 1)));
  return __reduceToSingleString(ctx, parts, '', ['Proxy [', ']'], 2, depth + 1);
}

// `sorted`: the entries by their text, an array's own only its extra keys
function __inspectSort(sorted, output, { extrasType, keys }) {
  if (sorted) output.push(...output.splice(extrasType === 0 ? 0 : output.length - keys.length).sort(sorted === true ? undefined : sorted));
}
// an object that contains itself is marked where it begins
function __markCircular(ctx, value, sp) {
  const index = ctx.circular?.get(value);
  if (index === undefined) return;
  const mark = __sty(ctx, `<ref *${index}>`, 'special');
  if (ctx.compact === true) sp.braces[0] = `${mark} ${sp.braces[0]}`;
  else sp.base = sp.base === '' ? mark : `${mark} ${sp.base}`;
}
const __isStackOverflow = (error) => error instanceof RangeError && error.message === 'Maximum call stack size exceeded';
function __rawContent(ctx, value, sp, is) {
  const depth = is.depth + 1, level = ctx.indentationLvl;
  ctx.seen.push(value);
  ctx.currentDepth = depth;
  try {
    const output = sp.formatter(depth);
    for (const key of sp.keys) output.push(__formatProperty(ctx, value, depth, key, sp.extrasType));
    if (is.inherited) output.push(...is.inherited);
    return output;
  } catch (error) {
    if (!__isStackOverflow(error)) throw error;
    ctx.indentationLvl = level;
    return __sty(ctx, `[${__plainPrefix(value, is).slice(0, -1)}: Inspection interrupted prematurely. Maximum call stack size exceeded.]`, 'special');
  } finally { ctx.seen.pop(); }
}
function __rawIs(ctx, value, depth, ofView) {
  const inherited = [], hidden = ctx.showHidden && !__inspectTooDeep(ctx, depth);
  const ctor = __ctorName(ctx, value, depth, hidden ? inherited : undefined);
  return { ctor, tag: __rawTag(ctx, value), depth, ofView, keys: __rawKeys(value, ctx.showHidden), inherited: inherited.length ? inherited : undefined };
}
function __rawTooDeep(ctx, value, is) {
  const name = __plainPrefix(value, is).slice(0, -1);
  return __sty(ctx, is.ctor === null ? name : `[${name}]`, 'special');
}
function __formatRaw(ctx, value, depth, kind, ofView) {
  const is = __rawIs(ctx, value, depth, ofView), sp = __rawKind(ctx, value, is, kind);
  if (typeof sp === 'string') return sp;
  if (__inspectTooDeep(ctx, depth)) return __rawTooDeep(ctx, value, is);
  // the entries are formatted one level down
  const output = __rawContent(ctx, value, sp, is);
  if (typeof output === 'string') return output;
  __markCircular(ctx, value, sp);
  __inspectSort(ctx.sorted, output, sp);
  return __reduceToSingleString(ctx, output, sp.base, sp.braces, sp.extrasType, depth + 1, value);
}
