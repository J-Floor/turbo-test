// Vitest's DOM environments have no layout engine. Under `jsdom` and `happy-dom` the runner keeps
// turbo-dom for the DOM itself but reports what those environments report wherever turbo-dom
// would answer from layout, so code takes the branches it takes under Vitest:
//   - element metrics (client*/offset*/scroll* sizes) are 0 and getBoundingClientRect is an
//     empty rect (jsdom 29 Element/HTMLElement; happy-dom 21 Element/HTMLElement);
//   - happy-dom's ResizeObserver and IntersectionObserver never call back (observe/unobserve/
//     disconnect do nothing; takeRecords returns []).
// `turbo-dom` (the runner's own environment name) keeps Chrome's behaviour.
globalThis.__ttApplyEnvProfile = (env) => {
  if (env !== 'jsdom' && env !== 'happy-dom') return;
  const g = globalThis;
  if (g.__nodeBuiltins?.util?.TextDecoder) {
    Object.defineProperty(g, 'TextDecoder', { value: g.__nodeBuiltins.util.TextDecoder, writable: true, configurable: true });
  }
  __ttInstallDOMRect(g);
  __ttInstallCssEscape(g);
  __ttVitestDomUrl(g);
  __ttWindowScrollProps(g);
  __ttPreserveRawViewTransitionName(g);
  // Document.currentScript is null (not undefined) in browsers, jsdom, and happy-dom.
  if (g.Document?.prototype && !Object.getOwnPropertyDescriptor(g.Document.prototype, 'currentScript')) {
    Object.defineProperty(g.Document.prototype, 'currentScript', { get() { return null; }, configurable: true, enumerable: true });
  }
  // Neither jsdom 29 nor happy-dom 21 implements View Transitions or Pointer Lock;
  // removing them from the prototypes matches Vitest's feature detection.
  if (g.Document?.prototype) {
    try { delete g.Document.prototype.startViewTransition; } catch {}
  }
  if (g.document && Object.prototype.hasOwnProperty.call(g.document, 'startViewTransition')) {
    try { delete g.document.startViewTransition; } catch {}
  }
  if (g.Element?.prototype) {
    try { delete g.Element.prototype.requestPointerLock; } catch {}
  }
  const zero = (proto, names) => {
    if (!proto) return;
    for (const name of names) {
      Object.defineProperty(proto, name, { get() { return 0; }, configurable: true, enumerable: true });
    }
  };
  zero(g.Element?.prototype, ['clientWidth', 'clientHeight', 'clientTop', 'clientLeft', 'scrollWidth', 'scrollHeight']);
  zero(g.HTMLElement?.prototype, ['offsetWidth', 'offsetHeight', 'offsetTop', 'offsetLeft']);
  // Mutable unclamped scrollTop/scrollLeft on Element.prototype (jsdom / happy-dom behaviour).
  if (g.Element?.prototype) {
    const scrollPositions = new WeakMap();
    const posOf = (el) => {
      let p = scrollPositions.get(el);
      if (!p) { p = { top: 0, left: 0 }; scrollPositions.set(el, p); }
      return p;
    };
    Object.defineProperty(g.Element.prototype, 'scrollTop', {
      get() { return posOf(this).top; },
      set(v) { const n = Number(v); posOf(this).top = Number.isFinite(n) ? n : 0; },
      configurable: true,
      enumerable: true,
    });
    Object.defineProperty(g.Element.prototype, 'scrollLeft', {
      get() { return posOf(this).left; },
      set(v) { const n = Number(v); posOf(this).left = Number.isFinite(n) ? n : 0; },
      configurable: true,
      enumerable: true,
    });
  }
  if (g.HTMLElement?.prototype) {
    Object.defineProperty(g.HTMLElement.prototype, 'offsetParent', { get() { return null; }, configurable: true, enumerable: true });
  }
  if (g.Element?.prototype && typeof g.DOMRect === 'function') {
    const rect = function getBoundingClientRect() { return new g.DOMRect(0, 0, 0, 0); };
    Object.defineProperty(g.Element.prototype, 'getBoundingClientRect', { value: rect, writable: true, configurable: true });
    // jsdom 29 returns an empty list (length 0); happy-dom 21 pushes this.getBoundingClientRect() (length 1).
    const rects = env === 'happy-dom'
      ? function getClientRects() {
          const r = this.getBoundingClientRect();
          return { 0: r, length: 1, item(i) { return i === 0 ? r : null; }, [Symbol.iterator]: function* () { yield r; } };
        }
      : function getClientRects() {
          return { length: 0, item() { return null; }, [Symbol.iterator]: function* () {} };
        };
    Object.defineProperty(g.Element.prototype, 'getClientRects', { value: rects, writable: true, configurable: true });
  }
  if (env === 'happy-dom') {
    class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    class IntersectionObserver {
      #callback;
      #options;
      constructor(callback, options) { this.#callback = callback; this.#options = options || {}; }
      observe(_target) {}
      disconnect() {}
      unobserve(_target) {}
      takeRecords() { return []; }
    }
    for (const [name, value] of [['ResizeObserver', ResizeObserver], ['IntersectionObserver', IntersectionObserver]]) {
      Object.defineProperty(g, name, { value, writable: true, configurable: true });
      if (g.window && g.window !== g) g.window[name] = value;
    }
    // happy-dom's requestAnimationFrame is an immediate (its TIMER.setImmediate), its id a number.
    // Note: Node Immediate has no Symbol.toPrimitive, so extract its numeric _id via __timerId().
    const perf = g.performance;
    Object.defineProperty(g, 'requestAnimationFrame', { value: (cb) => __timerId(__realTimers.setImmediate(() => cb(perf.now()))), writable: true, configurable: true, enumerable: true });
    Object.defineProperty(g, 'cancelAnimationFrame', { value: (id) => __realTimers.clearImmediate(id), writable: true, configurable: true, enumerable: true });
    __ttHappyDomResourceEvents(g);
    __ttHappyDomStorageBinding(g);
    __ttHappyDomInlineDisplay(g);
  }
};

// happy-dom 21's resource events (its HTMLImageElement / HTMLIFrameElement, default settings):
//   <img>: setting `src` dispatches `error` synchronously when the URL does not parse and `load`
//   synchronously for a data: URL; any other URL loads nothing (image file loading is off).
//   <iframe>: when connected, or when its srcdoc/src changes while connected, a srcdoc page
//   dispatches `load` in a real-clock immediate (happy-dom's requestAnimationFrame); a src page
//   dispatches `error` synchronously (iframe page loading is off). Nothing else fires.
function __ttHappyDomResourceEvents(g) {
  const img = g.HTMLImageElement?.prototype, frame = g.HTMLIFrameElement?.prototype, el = g.Element?.prototype, node = g.Node?.prototype;
  if (!img || !frame || !el || !node || el.__ttHappyResources) return;
  Object.defineProperty(el, '__ttHappyResources', { value: true });
  const fire = (target, type) => target.dispatchEvent(new g.Event(type));
  const base = () => String(g.document.URL);
  const parses = (value) => { try { new URL(value, base()); return true; } catch { return false; } };
  const loadedSrcdoc = new WeakMap();
  const loadPage = (iframe) => {
    if (!iframe.isConnected) { loadedSrcdoc.delete(iframe); return; }
    const srcdoc = iframe.getAttribute('srcdoc');
    if (srcdoc !== null) {
      if (loadedSrcdoc.get(iframe) === srcdoc) return;
      loadedSrcdoc.set(iframe, srcdoc);
      // through window.requestAnimationFrame: an immediate (happy-dom's), or the fake clock's
      // next frame while fake timers fake it, as under Vitest
      g.requestAnimationFrame(() => fire(iframe, 'load'));
      return;
    }
    loadedSrcdoc.delete(iframe);
    fire(iframe, 'error');
  };
  const onAttribute = (element, name, value, previous) => {
    if (element instanceof g.HTMLImageElement && name === 'src') {
      if (!parses(value)) fire(element, 'error');
      else if (/^\s*data:([^,]+)?,(.*)/.test(new URL(value, base()).href)) fire(element, 'load');
    } else if (element instanceof g.HTMLIFrameElement) {
      if (name === 'srcdoc' || (name === 'src' && value && element.getAttribute('srcdoc') === null && value !== previous)) loadPage(element);
    }
  };
  const setAttribute = el.setAttribute;
  el.setAttribute = function (name, value) {
    const key = String(name).toLowerCase();
    const previous = this.getAttribute(key);
    const result = setAttribute.call(this, name, value);
    onAttribute(this, key, String(value), previous);
    return result;
  };
  for (const [proto, prop] of [[img, 'src'], [frame, 'src'], [frame, 'srcdoc']]) {
    const desc = Object.getOwnPropertyDescriptor(proto, prop);
    if (!desc || !desc.set) continue;
    Object.defineProperty(proto, prop, {
      ...desc,
      set(value) { this.setAttribute(prop, value); },
    });
  }
  const connectedFrames = (root) => {
    if (!root || root.nodeType !== 1 && root.nodeType !== 11) return [];
    const list = root.nodeType === 1 && root.localName === 'iframe' ? [root] : [];
    return list.concat(Array.from(root.querySelectorAll ? root.querySelectorAll('iframe') : []));
  };
  const afterInsert = (nodes) => {
    for (const n of nodes) for (const iframe of connectedFrames(n)) if (iframe.isConnected) loadPage(iframe);
  };
  const wrap = (proto, name, nodesOf) => {
    const original = proto[name];
    if (typeof original !== 'function') return;
    proto[name] = function (...args) {
      const nodes = nodesOf(args).filter((n) => n && typeof n === 'object');
      const fragments = nodes.flatMap((n) => (n.nodeType === 11 ? Array.from(n.childNodes) : [n]));
      const result = original.apply(this, args);
      afterInsert(fragments);
      return result;
    };
  };
  wrap(node, 'appendChild', (a) => [a[0]]);
  wrap(node, 'insertBefore', (a) => [a[0]]);
  wrap(node, 'replaceChild', (a) => [a[0]]);
  for (const name of ['append', 'prepend', 'before', 'after', 'replaceWith', 'replaceChildren']) {
    wrap(el, name, (a) => a);
    if (g.DocumentFragment) wrap(g.DocumentFragment.prototype, name, (a) => a);
  }
}

// Vitest opens both DOM environments at http://localhost:3000/ (its jsdom `url` default and
// happy-dom's `url` default): the document URL, window.location and document.location.
function __ttVitestDomUrl(g) {
  const href = 'http://localhost:3000/';
  if (typeof g.__historyCommit === 'function') g.__historyCommit(href);
  const loc = g.location;
  if (loc && (loc === g.__ttDefaultLocation || String(loc.href) !== href)) {
    const url = new URL(href);
    for (const key of ['href', 'origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash']) {
      try { loc[key] = url[key]; } catch {}
    }
  }
  if (g.Document?.prototype && !Object.getOwnPropertyDescriptor(g.Document.prototype, 'location')?.get) {
    Object.defineProperty(g.Document.prototype, 'location', { get() { return this === g.document ? g.location : null; }, configurable: true, enumerable: true });
  }
}

// CSSOM CSS.escape (https://drafts.csswg.org/cssom/#serialize-an-identifier).
function __ttInstallCssEscape(g) {
  if (g.CSS && typeof g.CSS.escape === 'function') return;
  const cssEscape = function escape(value) {
    if (arguments.length === 0) throw new TypeError("Failed to execute 'escape' on 'CSS': 1 argument required, but only 0 present.");
    const string = String(value);
    const length = string.length;
    let index = -1;
    let result = '';
    const firstCodeUnit = string.charCodeAt(0);
    if (length === 1 && firstCodeUnit === 0x002d) return '\\' + string;
    while (++index < length) {
      const codeUnit = string.charCodeAt(index);
      if (codeUnit === 0x0000) { result += '\uFFFD'; continue; }
      if (
        (codeUnit >= 0x0001 && codeUnit <= 0x001f) ||
        codeUnit === 0x007f ||
        (index === 0 && codeUnit >= 0x0030 && codeUnit <= 0x0039) ||
        (index === 1 && codeUnit >= 0x0030 && codeUnit <= 0x0039 && firstCodeUnit === 0x002d)
      ) {
        result += '\\' + codeUnit.toString(16) + ' ';
        continue;
      }
      if (
        codeUnit >= 0x0080 ||
        codeUnit === 0x002d ||
        codeUnit === 0x005f ||
        (codeUnit >= 0x0030 && codeUnit <= 0x0039) ||
        (codeUnit >= 0x0041 && codeUnit <= 0x005a) ||
        (codeUnit >= 0x0061 && codeUnit <= 0x007a)
      ) {
        result += string.charAt(index);
        continue;
      }
      result += '\\' + string.charAt(index);
    }
    return result;
  };
  if (!g.CSS || typeof g.CSS !== 'object') {
    Object.defineProperty(g, 'CSS', { value: { escape: cssEscape }, writable: true, configurable: true });
  } else {
    Object.defineProperty(g.CSS, 'escape', { value: cssEscape, writable: true, configurable: true });
  }
}

// WebIDL DOMRectReadOnly & DOMRect (turbo-dom-browser-env ships generic stub constructors).
function __ttInstallDOMRect(g) {
  if (g.DOMRect && g.DOMRect.__ttReal) return;
  class DOMRectReadOnly {
    constructor(x = 0, y = 0, width = 0, height = 0) {
      this._x = Number(x);
      this._y = Number(y);
      this._width = Number(width);
      this._height = Number(height);
    }
    get x() { return this._x; }
    get y() { return this._y; }
    get width() { return this._width; }
    get height() { return this._height; }
    get top() { return Math.min(this._y, this._y + this._height); }
    get right() { return Math.max(this._x, this._x + this._width); }
    get bottom() { return Math.max(this._y, this._y + this._height); }
    get left() { return Math.min(this._x, this._x + this._width); }
    toJSON() {
      return { x: this.x, y: this.y, width: this.width, height: this.height, top: this.top, right: this.right, bottom: this.bottom, left: this.left };
    }
    static fromRect(other) {
      const r = other || {};
      return new this(r.x ?? 0, r.y ?? 0, r.width ?? 0, r.height ?? 0);
    }
  }
  class DOMRect extends DOMRectReadOnly {
    get x() { return this._x; }
    set x(v) { this._x = Number(v); }
    get y() { return this._y; }
    set y(v) { this._y = Number(v); }
    get width() { return this._width; }
    set width(v) { this._width = Number(v); }
    get height() { return this._height; }
    set height(v) { this._height = Number(v); }
  }
  DOMRect.__ttReal = true;
  Object.defineProperty(g, 'DOMRectReadOnly', { value: DOMRectReadOnly, writable: true, configurable: true });
  Object.defineProperty(g, 'DOMRect', { value: DOMRect, writable: true, configurable: true });
}

// Vitest's jsdom/happy-dom windows expose configurable scrollX/scrollY/pageXOffset/pageYOffset
// getters (default 0) so tests can read `window.scrollY` and `vi.spyOn(window, 'scrollY', 'get')`.
function __ttWindowScrollProps(g) {
  let sx = 0, sy = 0;
  for (const [name, get] of [
    ['scrollX', () => sx],
    ['scrollY', () => sy],
    ['pageXOffset', () => sx],
    ['pageYOffset', () => sy],
  ]) {
    if (!Object.getOwnPropertyDescriptor(g, name)) {
      Object.defineProperty(g, name, { get, configurable: true, enumerable: true });
    }
  }
  const scrollTo = (xOrOpts, y) => {
    if (xOrOpts && typeof xOrOpts === 'object') {
      if (typeof xOrOpts.left === 'number') sx = xOrOpts.left;
      if (typeof xOrOpts.top === 'number') sy = xOrOpts.top;
    } else {
      if (typeof xOrOpts === 'number') sx = xOrOpts;
      if (typeof y === 'number') sy = y;
    }
  };
  if (typeof g.scrollTo !== 'function') g.scrollTo = scrollTo;
  if (typeof g.scroll !== 'function') g.scroll = scrollTo;
  if (typeof g.scrollBy !== 'function') {
    g.scrollBy = (xOrOpts, y) => {
      if (xOrOpts && typeof xOrOpts === 'object') {
        if (typeof xOrOpts.left === 'number') sx += xOrOpts.left;
        if (typeof xOrOpts.top === 'number') sy += xOrOpts.top;
      } else {
        if (typeof xOrOpts === 'number') sx += xOrOpts;
        if (typeof y === 'number') sy += y;
      }
    };
  }
}

// jsdom 29 stores `view-transition-name` verbatim on inline CSSStyleDeclaration without
// unescaping CSS identifier escapes (e.g. `CSS.escape("2026-0-12")` -> `\\32 026-0-12`).
function __ttPreserveRawViewTransitionName(g) {
  const proto = g.CSSStyleDeclaration?.prototype;
  if (!proto || proto.__ttRawVtn) return;
  Object.defineProperty(proto, '__ttRawVtn', { value: true });
  const rawNames = new WeakMap();
  const origSet = proto.setProperty;
  const origGet = proto.getPropertyValue;
  const origRemove = proto.removeProperty;
  if (typeof origSet !== 'function' || typeof origGet !== 'function') return;
  proto.setProperty = function setProperty(prop, value, priority) {
    const res = origSet.call(this, prop, value, priority);
    if (String(prop).toLowerCase() === 'view-transition-name') {
      const trimmed = value == null ? '' : String(value).trim();
      if (trimmed && origGet.call(this, prop)) rawNames.set(this, trimmed);
      else rawNames.delete(this);
    }
    return res;
  };
  proto.getPropertyValue = function getPropertyValue(prop) {
    const val = origGet.call(this, prop);
    if (String(prop).toLowerCase() === 'view-transition-name') {
      if (!val) { rawNames.delete(this); return val; }
      const raw = rawNames.get(this);
      if (raw !== undefined) return raw;
    }
    return val;
  };
  if (typeof origRemove === 'function') {
    proto.removeProperty = function removeProperty(prop) {
      const lower = String(prop).toLowerCase();
      const prev = lower === 'view-transition-name' ? rawNames.get(this) : undefined;
      const res = origRemove.call(this, prop);
      if (lower === 'view-transition-name') {
        rawNames.delete(this);
        if (prev !== undefined && res) return prev;
      }
      return res;
    };
  }
}

// happy-dom 21 has no UA `display: inline` rule for inline tags (<span>, <a>, etc.), so
// getComputedStyle(span).display returns '' unless explicitly set (affecting dom-accessibility-api
// accessible name spacing between adjacent spans).
function __ttHappyDomInlineDisplay(g) {
  const orig = g.getComputedStyle;
  if (typeof orig !== 'function' || orig.__ttHappyInline) return;
  const wrapped = function getComputedStyle(el, pseudo) {
    const cs = orig.call(this, el, pseudo);
    if (!cs || pseudo || !el || el.nodeType !== 1) return cs;
    return new Proxy(cs, {
      get(target, prop) {
        if (prop === 'display') {
          const v = target.getPropertyValue('display');
          return v === 'inline' && !(el.style && el.style.display === 'inline') ? '' : v;
        }
        if (prop === 'getPropertyValue') {
          return (name) => {
            const v = target.getPropertyValue(name);
            if (String(name).toLowerCase() === 'display' && v === 'inline' && !(el.style && el.style.display === 'inline')) {
              return '';
            }
            return v;
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  };
  wrapped.__ttHappyInline = true;
  Object.defineProperty(g, 'getComputedStyle', { value: wrapped, writable: true, configurable: true });
  if (g.window && g.window !== g) g.window.getComputedStyle = wrapped;
}

// happy-dom 21's Storage binds each Storage.prototype method to the instance the first time it is
// read (ClassMethodBinder): a later spy on Storage.prototype no longer reaches localStorage.
function __ttHappyDomStorageBinding(g) {
  const proto = g.Storage?.prototype;
  if (!proto) return;
  for (const name of ['localStorage', 'sessionStorage']) {
    let storage;
    try { storage = g[name]; } catch { continue; }
    if (!storage || storage.__ttBound) continue;
    const bound = new Map();
    const view = new Proxy(storage, {
      get(target, prop) {
        if (prop === '__ttBound') return true;
        if (bound.has(prop)) return bound.get(prop);
        if (typeof prop === 'string' && prop !== 'constructor') {
          const descriptor = Object.getOwnPropertyDescriptor(proto, prop);
          if (descriptor && typeof descriptor.value === 'function') {
            const fn = descriptor.value.bind(target);
            bound.set(prop, fn);
            return fn;
          }
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
      set(target, prop, value) { return Reflect.set(target, prop, value, target); },
    });
    Object.defineProperty(g, name, { get() { return view; }, configurable: true, enumerable: true });
  }
}
