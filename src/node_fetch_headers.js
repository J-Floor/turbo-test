// Headers as Node 22's (undici): names are tokens, values are trimmed byte strings without NUL,
// CR or LF, repeated names combine with ", " except set-cookie (kept apart, read by
// getSetCookie), iteration is sorted by name, and the headers of Response.error(),
// Response.redirect() and of a fetch result refuse changes.
const __headerNamePattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const __headerGuards = new WeakMap();
const __headersInitError = 'Headers constructor: Argument 1 could not be converted to any of: sequence<sequence<ByteString>>, record<ByteString, ByteString>.';
function __headerRequireArgs(method, given, needed) {
  if (given < needed) throw new TypeError(`${method}: ${needed} argument${needed === 1 ? '' : 's'} required, but only ${given} present.`);
}
function __headerByteString(value) {
  const text = String(value);
  const bad = text.search(/[^\x00-\xff]/);
  if (bad >= 0) throw new TypeError(`Cannot convert argument to a ByteString because the character at index ${bad} has a value of ${text.charCodeAt(bad)} which is greater than 255.`);
  return text;
}
function __headerName(method, input) {
  const name = __headerByteString(input);
  if (!__headerNamePattern.test(name)) throw new TypeError(`${method}: "${name}" is an invalid header name.`);
  return name.toLowerCase();
}
function __headerValue(method, input) {
  const value = __headerByteString(input).replace(/^[\t\n\r ]+|[\t\n\r ]+$/g, '');
  if (/[\0\r\n]/.test(value)) throw new TypeError(`${method}: "${value}" is an invalid header value.`);
  return value;
}
function __headerPairOf(pair) {
  if (pair === null || typeof pair !== 'object' || typeof pair[Symbol.iterator] !== 'function') throw new TypeError(__headersInitError);
  const items = [...pair];
  if (items.length !== 2) throw new TypeError(`Headers constructor: expected name/value pair to be length 2, found ${items.length}.`);
  return items;
}
function __headersLock(headers) {
  __headerGuards.set(headers, 'immutable');
  return headers;
}
function __headersFill(target, init) {
  if (init === null || (typeof init !== 'object' && typeof init !== 'function')) throw new TypeError(__headersInitError);
  if (typeof init[Symbol.iterator] === 'function') for (const pair of init) target.append(...__headerPairOf(pair));
  else for (const key of Object.keys(init)) target.append(key, init[key]);
}
// The members of these interfaces are enumerable on their prototypes, as WebIDL defines them.
function __enumerable(proto, names) {
  for (const name of names) Object.defineProperty(proto, name, { ...Object.getOwnPropertyDescriptor(proto, name), enumerable: true });
}
var __headersShown; // what util.inspect prints, in the order the names came; `var`, as this file stands in a block
globalThis.Headers = class Headers {
  #map = new Map();
  static { __headersShown = (headers) => Object.fromEntries(Array.from(headers.#map, ([name, values]) => [name, values.join(', ')])); }
  constructor(init = undefined) {
    __headerGuards.set(this, 'none');
    __fetchMarkUncloneable(this);
    if (init !== undefined) __headersFill(this, init);
  }
  #mutable() {
    if (__headerGuards.get(this) === 'immutable') throw new TypeError('immutable');
  }
  append(name, value) {
    __headerRequireArgs('Headers.append', arguments.length, 2);
    const key = __headerName('Headers.append', name), text = __headerValue('Headers.append', value);
    this.#mutable();
    const values = this.#map.get(key);
    if (values) values.push(text);
    else this.#map.set(key, [text]);
  }
  set(name, value) {
    __headerRequireArgs('Headers.set', arguments.length, 2);
    const key = __headerName('Headers.set', name), text = __headerValue('Headers.set', value);
    this.#mutable();
    this.#map.set(key, [text]);
  }
  delete(name) {
    __headerRequireArgs('Headers.delete', arguments.length, 1);
    const key = __headerName('Headers.delete', name);
    this.#mutable();
    this.#map.delete(key);
  }
  get(name) {
    __headerRequireArgs('Headers.get', arguments.length, 1);
    const values = this.#map.get(__headerName('Headers.get', name));
    return values ? values.join(', ') : null;
  }
  has(name) {
    __headerRequireArgs('Headers.has', arguments.length, 1);
    return this.#map.has(__headerName('Headers.has', name));
  }
  getSetCookie() {
    const values = this.#map.get('set-cookie');
    return values ? [...values] : [];
  }
  *entries() {
    for (const key of [...this.#map.keys()].sort()) {
      const values = this.#map.get(key);
      if (key === 'set-cookie') for (const value of values) yield [key, value];
      else yield [key, values.join(', ')];
    }
  }
  *keys() { for (const [key] of this.entries()) yield key; }
  *values() { for (const [, value] of this.entries()) yield value; }
  forEach(callback, thisArg = undefined) {
    __headerRequireArgs('Headers.forEach', arguments.length, 1);
    if (typeof callback !== 'function') throw new TypeError("Headers.forEach: parameter 1 is not of type 'Function'.");
    for (const [key, value] of this.entries()) callback.call(thisArg, value, key, this);
  }
};
Object.defineProperty(globalThis.Headers.prototype, Symbol.iterator, { value: globalThis.Headers.prototype.entries, writable: true, configurable: true });
Object.defineProperty(globalThis.Headers.prototype, Symbol.toStringTag, { value: 'Headers', configurable: true });
__enumerable(globalThis.Headers.prototype, ['append', 'delete', 'entries', 'forEach', 'get', 'getSetCookie', 'has', 'keys', 'set', 'values']);
