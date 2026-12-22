// DOM-only fallback APIs; evaluate after the shared runtime and browser environment.
// ---- minimal Web Storage. A real `Storage` class (not an object literal) so the methods live on
// `Storage.prototype` — tests do `vi.spyOn(Storage.prototype, 'setItem')`, which only intercepts
// localStorage/sessionStorage calls when those are genuine Storage instances. ----
class __Storage {
  constructor() { this._m = new Map(); }
  getItem(k) { return this._m.has(String(k)) ? this._m.get(String(k)) : null; }
  setItem(k, v) { this._m.set(String(k), String(v)); }
  removeItem(k) { this._m.delete(String(k)); }
  clear() { this._m.clear(); }
  key(i) { return Array.from(this._m.keys())[i] ?? null; }
  get length() { return this._m.size; }
}
globalThis.Storage = __Storage;
globalThis.localStorage = new __Storage();
globalThis.sessionStorage = new __Storage();

// FileReader as jsdom's (turbo-test#132, #139): a read reads the Blob's bytes, sets readyState
// LOADING at once, then (asynchronously) fires loadstart, progress (a non-empty Blob), load and
// loadend; abort() while LOADING fires abort and loadend instead. Listeners are kept in order
// (addEventListener deduplicated, on<type> handlers holding the slot of their first set).
// reported, as jsdom's virtual console does; Vitest does not capture it under happy-dom, so
// there it fails the run
function __reportReaderError(error) {
  if (globalThis.__ttEnvName === 'happy-dom' && !globalThis.__ttJestProject) globalThis.reportError(error);
  else console.error(error);
}
if (typeof globalThis.FileReader === 'undefined') {
  const EVENTS = ['loadstart', 'progress', 'load', 'abort', 'error', 'loadend'];
  // Keep the full host codec before DOM or page globals replace it.
  const Decoder = globalThis.TextDecoder;
  const invalidState = () => {
    const e = new globalThis.DOMException('The object is in an invalid state.', 'InvalidStateError');
    Object.defineProperty(e, 'code', { value: 11, configurable: true });
    return e;
  };
  const BOMS = [
    [[0xef, 0xbb, 0xbf], 'utf-8'],
    [[0xff, 0xfe], 'utf-16le'],
    [[0xfe, 0xff], 'utf-16be'],
  ];
  const bomMatches = (b, bytes) => bytes.every((v, i) => b[i] === v);
  const bomEncoding = (b) => {
    for (const [bytes, enc] of BOMS) if (bomMatches(b, bytes)) return enc;
    return null;
  };
  const labelEncoding = (label) => {
    if (label === undefined) return 'utf-8';
    try { return new Decoder(String(label)).encoding; } catch { return 'utf-8'; }
  };
  // the encoding readAsText decodes with: a UTF-8 / UTF-16 BOM wins, then the label, then UTF-8
  const textOf = (b, label) => {
    const enc = bomEncoding(b) || labelEncoding(label);
    return new Decoder(enc).decode(b);
  };
  // bytes[] -> FileReader#result for the four read kinds
  const binaryString = (bytes) => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return s;
  };
  const decodeReadResult = (bytes, blob, kind, label) => {
    if (kind === 'readAsDataURL') return 'data:' + (blob.type || 'application/octet-stream') + ';base64,' + globalThis.__b64encodeBytes(bytes);
    if (kind === 'readAsArrayBuffer') return bytes.slice().buffer;
    if (kind === 'readAsBinaryString') return binaryString(bytes);
    return textOf(bytes, label);
  };
  globalThis.FileReader = class FileReader {
    #listeners = Object.create(null); // type -> [{ fn }] (an on<type> handler's entry has `on: true`)
    #gen = 0;                          // bumped by every read and abort; a stale read stops
    constructor() { this.result = null; this.error = null; this.readyState = 0; }
    addEventListener(type, fn) {
      if (fn == null) return;
      const list = this.#listeners[type] || (this.#listeners[type] = []);
      if (!list.some((l) => !l.on && l.fn === fn)) list.push({ fn });
    }
    removeEventListener(type, fn) {
      const list = this.#listeners[type];
      if (list) this.#listeners[type] = list.filter((l) => l.on || l.fn !== fn);
    }
    dispatchEvent(ev) {
      for (const l of (this.#listeners[ev.type] || []).slice()) {
        try {
          if (typeof l.fn === 'function') l.fn.call(this, ev);
          else if (l.fn && typeof l.fn.handleEvent === 'function') l.fn.handleEvent(ev);
        } catch (e) { __reportReaderError(e); }
      }
      return !ev.defaultPrevented;
    }
    #handler(type) { const l = (this.#listeners[type] || []).find((x) => x.on); return l ? l.fn : null; }
    #setHandler(type, fn) {
      const list = this.#listeners[type] || (this.#listeners[type] = []);
      const at = list.findIndex((x) => x.on);
      if (typeof fn !== 'function' && (fn === null || typeof fn !== 'object')) { if (at >= 0) list.splice(at, 1); return; }
      if (at >= 0) list[at].fn = fn; else list.push({ fn, on: true });
    }
    #fire(type, loaded = 0, total = 0, lengthComputable = false) {
      const ev = new globalThis.Event(type);
      for (const [k, v] of [['target', this], ['currentTarget', this], ['loaded', loaded], ['total', total], ['lengthComputable', lengthComputable]])
        Object.defineProperty(ev, k, { value: v, configurable: true, enumerable: true });
      this.dispatchEvent(ev);
    }
    async #readBytes(blob) {
      // the Blob's bytes, not char codes of its decoded text (turbo-test#132)
      return typeof blob.bytes === 'function' ? await blob.bytes() : new Uint8Array(await blob.arrayBuffer());
    }
    #onReadError(gen, e) {
      if (gen !== this.#gen) return;
      this.readyState = 2; this.error = e;
      this.#fire('loadstart'); this.#fire('error'); this.#fire('loadend');
    }
    #onReadSuccess(gen, bytes, blob, kind, label) {
      if (gen !== this.#gen) return;
      this.#fire('loadstart');
      if (gen !== this.#gen) return;
      if (bytes.length) { this.#fire('progress', bytes.length, bytes.length, true); if (gen !== this.#gen) return; }
      this.result = decodeReadResult(bytes, blob, kind, label);
      this.readyState = 2;
      this.#fire('load');
      this.#fire('loadend');
    }
    #read(blob, kind, label) {
      if (blob === null || typeof blob !== 'object' || typeof blob.arrayBuffer !== 'function')
        throw new TypeError(`Failed to execute '${kind}' on 'FileReader': parameter 1 is not of type 'Blob'.`);
      if (this.readyState === 1) throw invalidState();
      const gen = ++this.#gen;
      this.readyState = 1;
      this.result = null;
      this.error = null;
      Promise.resolve().then(async () => {
        let bytes;
        try { bytes = await this.#readBytes(blob); }
        catch (e) { this.#onReadError(gen, e); return; }
        this.#onReadSuccess(gen, bytes, blob, kind, label);
      });
    }
    readAsArrayBuffer(blob) { this.#read(blob, 'readAsArrayBuffer'); }
    readAsBinaryString(blob) { this.#read(blob, 'readAsBinaryString'); }
    readAsDataURL(blob) { this.#read(blob, 'readAsDataURL'); }
    readAsText(blob, encoding = undefined) { this.#read(blob, 'readAsText', encoding); }
    abort() {
      if (this.readyState === 0 || this.readyState === 2) { this.result = null; return; }
      this.#gen++;
      this.readyState = 2;
      this.result = null;
      this.#fire('abort');
      this.#fire('loadend');
    }
    static #accessors = (() => {
      for (const type of EVENTS) Object.defineProperty(FileReader.prototype, 'on' + type, {
        get() { return this.#handler(type); },
        set(fn) { this.#setHandler(type, fn); },
        configurable: true, enumerable: true,
      });
    })();
  };
  ['EMPTY', 'LOADING', 'DONE'].forEach((k, i) => {
    Object.defineProperty(globalThis.FileReader, k, { value: i, enumerable: true });
    Object.defineProperty(globalThis.FileReader.prototype, k, { value: i, enumerable: true });
  });
}
// Minimal DOMMatrix/DOMPoint (SVG transform math used by charting libs at module load).
if (typeof globalThis.DOMMatrix === 'undefined') {
  class DOMMatrix {
    constructor(init) {
      this.a = 1; this.b = 0; this.c = 0; this.d = 1; this.e = 0; this.f = 0;
      this.m11 = 1; this.m12 = 0; this.m13 = 0; this.m14 = 0;
      this.m21 = 0; this.m22 = 1; this.m23 = 0; this.m24 = 0;
      this.m31 = 0; this.m32 = 0; this.m33 = 1; this.m34 = 0;
      this.m41 = 0; this.m42 = 0; this.m43 = 0; this.m44 = 1;
      this.is2D = true; this.isIdentity = true;
      if (Array.isArray(init) && init.length >= 6) { [this.a, this.b, this.c, this.d, this.e, this.f] = init; this.m11 = this.a; this.m12 = this.b; this.m21 = this.c; this.m22 = this.d; this.m41 = this.e; this.m42 = this.f; }
    }
    multiply() { return new DOMMatrix(); }
    multiplySelf() { return this; }
    preMultiplySelf() { return this; }
    translate() { return new DOMMatrix(); }
    translateSelf() { return this; }
    scale() { return new DOMMatrix(); }
    scaleSelf() { return this; }
    scale3d() { return new DOMMatrix(); }
    rotate() { return new DOMMatrix(); }
    rotateSelf() { return this; }
    rotateFromVector() { return new DOMMatrix(); }
    skewX() { return new DOMMatrix(); }
    skewY() { return new DOMMatrix(); }
    inverse() { return new DOMMatrix(); }
    invertSelf() { return this; }
    flipX() { return new DOMMatrix(); }
    flipY() { return new DOMMatrix(); }
    transformPoint(p) { return new globalThis.DOMPoint(p && p.x, p && p.y, p && p.z, p && p.w); }
    toFloat32Array() { return new Float32Array(16); }
    toFloat64Array() { return new Float64Array(16); }
    toString() { return 'matrix(1, 0, 0, 1, 0, 0)'; }
    static fromMatrix() { return new DOMMatrix(); }
    static fromFloat32Array() { return new DOMMatrix(); }
    static fromFloat64Array() { return new DOMMatrix(); }
  }
  globalThis.DOMMatrix = DOMMatrix;
  globalThis.DOMMatrixReadOnly = DOMMatrix;
  globalThis.WebKitCSSMatrix = DOMMatrix;
  globalThis.SVGMatrix = DOMMatrix;
}
// Web Streams. This used to be a stub whose reader always resolved `{ done: true }` — the globals
// existed (so `class X extends TransformStream` loaded) but any code that actually CONSUMED a
// stream (fetch body / SSE parsing) silently saw an empty stream. This is a working implementation:
// chunk queue + pull backpressure, reader/writer locking, cancel/abort propagation, tee, async
// iteration, pipeTo/pipeThrough. Not spec-exhaustive (no BYOB readers, no queuing strategy `size`).
// A host that already provides native streams (napi/Node) still wins via the guard.
if (typeof globalThis.DOMPoint === 'undefined') {
  class DOMPoint {
    constructor(x, y, z, w) { this.x = x || 0; this.y = y || 0; this.z = z || 0; this.w = w == null ? 1 : w; }
    matrixTransform() { return this; }
    static fromPoint(p) { return new DOMPoint(p && p.x, p && p.y, p && p.z, p && p.w); }
  }
  globalThis.DOMPoint = DOMPoint;
  globalThis.DOMPointReadOnly = DOMPoint;
}
// FileReader is defined above EventTarget; make it one (turbo-test#139)
if (globalThis.FileReader && !(globalThis.FileReader.prototype instanceof globalThis.EventTarget)) {
  Object.setPrototypeOf(globalThis.FileReader.prototype, globalThis.EventTarget.prototype);
  Object.setPrototypeOf(globalThis.FileReader, globalThis.EventTarget);
}
if (typeof globalThis.MutationObserver === 'undefined') {
  globalThis.MutationObserver = class MutationObserver { constructor(cb) { this._cb = cb; } observe() {} disconnect() {} takeRecords() { return []; } };
}
if (typeof globalThis.requestAnimationFrame === 'undefined') {
  const frameClock = globalThis.performance.now.bind(globalThis.performance);
  const frameFakeClock = __fakeHrtime;
  const frameApply = Reflect.apply;
  const FrameTypeError = TypeError;
  const frameTimestamp = () => {
    if (__loop.fake && __loop.faked.has('performance')) {
      const [seconds, nanos] = frameFakeClock();
      return seconds * 1000 + nanos / 1e6;
    }
    return frameClock();
  };
  const frameDelay = () => {
    if (!__loop.fake || !__loop.faked.has('setTimeout')) return 16;
    const since = __loop.systemTime + __loop.fnow - __loop.epoch0;
    return 16 - (((since % 16) + 16) % 16);
  };
  globalThis.requestAnimationFrame = (cb) => {
    if (typeof cb !== 'function') throw new FrameTypeError('The callback must be a function');
    return Number(globalThis.setTimeout(() => frameApply(cb, globalThis, [frameTimestamp()]), frameDelay()));
  };
  globalThis.cancelAnimationFrame = (id) => globalThis.clearTimeout(id);
}

// The global `CSS` namespace of a DOM environment (CSSOM `CSS.escape`, CSS Conditional
// `CSS.supports`, Typed OM `CSS.px()`-style factories), built over the engine namespace of the
// DOM binding, which leaves it to its embedder: `cssSupports(text)` and
// `cssSupportsProperty(property, value)` answer with the grammar of the cascade and `@supports`,
// and `typedOmFactories()` lists the factories. The shape follows the file's environment, as
// Vitest 5.1.2 shows it (turbo-test#508):
//  - turbo-dom: Chrome's. A plain `[object CSS]` object, neither callable nor constructible, its
//    members in code-unit order of their names; the global is a data property. `highlights`,
//    `registerProperty` and `paintWorklet` are absent: the DOM has nothing behind them.
//  - jsdom (and the auto DOM): jsdom 31's. `escape`, `supports` and `registerProperty`, no unit
//    factories; the global is an accessor with a setter. `registerProperty` checks its
//    argument and the name and refuses a repeat, as jsdom does, but only records the name: a
//    registered property does not change how the DOM resolves a style.
//  - happy-dom: happy-dom 21's. A fresh object per read of the getter-only global, `supports`
//    always true, the unit factories as own members, `escape` over `String()`.
// Called by the runner for each DOM file, never in the node environment.
{
  const apply = Reflect.apply, charCodeAt = String.prototype.charCodeAt;
  const hexadecimal = Number.prototype.toString, fromCharCode = String.fromCharCode;
  const isDigit = (unit) => unit >= 0x30 && unit <= 0x39;
  const isLetter = (unit) => (unit >= 0x41 && unit <= 0x5a) || (unit >= 0x61 && unit <= 0x7a);
  const isControl = (unit) => (unit >= 1 && unit <= 0x1f) || unit === 0x7f;
  const isNameUnit = (unit) => unit >= 0x80 || unit === 0x2d || unit === 0x5f || isDigit(unit) || isLetter(unit);
  // "-" alone is escaped; a digit is escaped first, or second after a leading "-".
  const isLoneDash = (unit, length) => unit === 0x2d && length === 1;
  const isLeadingDigit = (unit, index, first) => isDigit(unit) && (index === 0 || (index === 1 && first === 0x2d));
  const codePointEscape = (unit) => '\\' + apply(hexadecimal, unit, [16]) + ' ';
  const escapeUnit = (unit, index, length, first) => {
    if (unit === 0) return '\uFFFD';
    if (isControl(unit) || isLeadingDigit(unit, index, first)) return codePointEscape(unit);
    return isNameUnit(unit) && !isLoneDash(unit, length) ? fromCharCode(unit) : '\\' + fromCharCode(unit);
  };
  // CSSOM "serialize an identifier" over UTF-16 code units: every unit that needs an escape is
  // ASCII, and a surrogate (>= 0x80) is written as it is, so a pair stays a pair.
  const serializeIdentifier = (value) => {
    const first = apply(charCodeAt, value, [0]);
    let out = '';
    for (let index = 0; index < value.length; index++) {
      out += escapeUnit(apply(charCodeAt, value, [index]), index, value.length, first);
    }
    return out;
  };
  const arity = (name) => new TypeError(`Failed to execute '${name}' on 'CSS': 1 argument required, but only 0 present.`);
  const insertSorted = (members, item) => {
    let at = members.length;
    while (at > 0 && members[at - 1][0] > item[0]) { members[at] = members[at - 1]; at--; }
    members[at] = item;
  };
  const sortedMembers = (items) => {
    const members = [];
    for (let index = 0; index < items.length; index++) insertSorted(members, items[index]);
    return members;
  };
  const defineMember = (target, name, value) => Object.defineProperty(target, name, { __proto__: null, value, writable: true, enumerable: true, configurable: true });
  const makeEscape = (ns) => ns.makeNativeFunction(function () {
    if (arguments.length < 1) throw arity('escape');
    return serializeIdentifier(`${arguments[0]}`);
  }, 'escape', 1);
  // One argument is a <supports-condition>; two or more are a property and a value.
  const makeSupports = (ns) => ns.makeNativeFunction(function () {
    if (arguments.length < 1) throw arity('supports');
    const first = `${arguments[0]}`;
    return arguments.length > 1 ? ns.cssSupportsProperty(first, `${arguments[1]}`) : ns.cssSupports(first);
  }, 'supports', 1);
  const isObject = (value) => value !== null && (typeof value === 'object' || typeof value === 'function');
  const registrationError = (ns, name, message) => new ns.DOMException(message, name);
  const checkRegistration = (ns, registered, definition) => {
    if (!isObject(definition)) throw new TypeError("Failed to execute 'registerProperty' on 'CSS': parameter 1 is not of type 'PropertyDefinition'.");
    if (definition.name === undefined) throw new TypeError("Failed to execute 'registerProperty' on 'CSS': required member name is undefined.");
    const name = `${definition.name}`;
    if (!name.startsWith('--') || name === '--') throw registrationError(ns, 'SyntaxError', `Custom property name "${name}" must start with "--" and contain at least one more character.`);
    if (registered.has(name)) throw registrationError(ns, 'InvalidModificationError', `Custom property "${name}" is already registered.`);
    return name;
  };
  const makeRegisterProperty = (ns) => {
    const registered = new Set();
    return ns.makeNativeFunction(function () {
      if (arguments.length < 1) throw arity('registerProperty');
      registered.add(checkRegistration(ns, registered, arguments[0]));
    }, 'registerProperty', 1);
  };
  const tag = (target) => Object.defineProperty(target, Symbol.toStringTag, { __proto__: null, value: 'CSS', configurable: true });
  const buildNamespace = (items) => {
    const namespace = {};
    for (const [name, member] of sortedMembers(items)) defineMember(namespace, name, member);
    return tag(namespace);
  };
  const chromeNamespace = (ns) => buildNamespace([['escape', makeEscape(ns)], ['supports', makeSupports(ns)], ...ns.typedOmFactories()]);
  const jsdomNamespace = (ns) => buildNamespace([['escape', makeEscape(ns)], ['supports', makeSupports(ns)], ['registerProperty', makeRegisterProperty(ns)]]);
  // happy-dom 21's CSS class: the unit factories are own members, `supports` and `escape` are
  // prototype methods, and `supports` answers true to anything (its own TODO).
  const HAPPY_UNITS = ['Hz', 'Q', 'ch', 'cm', 'deg', 'dpcm', 'dpi', 'dppx', 'em', 'ex', 'fr', 'grad', 'in', 'kHz', 'mm', 'ms', 'number', 'pc', 'percent', 'pt', 'px', 'rad', 'rem', 's', 'turn', 'vh', 'vmax', 'vmin', 'vw'];
  const toText = String;
  class CSSUnitValue {
    unit;
    value;
    constructor(value, unit) {
      if (typeof value !== 'number') throw new TypeError('The provided double value is non-finite');
      this.value = value;
      this.unit = unit;
    }
  }
  class CSS {
    constructor() {
      for (const unit of HAPPY_UNITS) this[unit] = (value) => new CSSUnitValue(value, unit);
    }
    supports(_condition, _value) { return true; }
    escape(value) { return serializeIdentifier(toText(value)); }
  }
  const defineGlobal = (descriptor) => {
    Object.defineProperty(globalThis, 'CSS', { __proto__: null, enumerable: false, configurable: true, ...descriptor });
    const view = globalThis.window;
    if (isObject(view) && view !== globalThis) Object.defineProperty(view, 'CSS', { __proto__: null, enumerable: false, configurable: true, ...descriptor });
  };
  const installChrome = (ns) => defineGlobal({ value: chromeNamespace(ns), writable: true });
  // jsdom's window property: an accessor whose setter replaces the value.
  const installJsdom = (ns) => {
    let current = jsdomNamespace(ns);
    defineGlobal({ get: function get() { return current; }, set: function set(value) { current = value; } });
  };
  const installHappyDom = () => defineGlobal({ get: function get() { return new CSS(); }, set: undefined });
  const INSTALLERS = { 'turbo-dom': installChrome, 'happy-dom': installHappyDom, jsdom: installJsdom };
  globalThis.__ttInstallCssNamespace = (ns, environment) => INSTALLERS[environment](ns);
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
