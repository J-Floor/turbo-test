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
  __ttVitestDomUrl(g);
  const zero = (proto, names) => {
    if (!proto) return;
    for (const name of names) {
      Object.defineProperty(proto, name, { get() { return 0; }, configurable: true, enumerable: true });
    }
  };
  zero(g.Element?.prototype, ['clientWidth', 'clientHeight', 'clientTop', 'clientLeft', 'scrollWidth', 'scrollHeight']);
  zero(g.HTMLElement?.prototype, ['offsetWidth', 'offsetHeight', 'offsetTop', 'offsetLeft']);
  if (g.HTMLElement?.prototype) {
    Object.defineProperty(g.HTMLElement.prototype, 'offsetParent', { get() { return null; }, configurable: true, enumerable: true });
  }
  if (g.Element?.prototype && typeof g.DOMRect === 'function') {
    const rect = function getBoundingClientRect() { return new g.DOMRect(0, 0, 0, 0); };
    Object.defineProperty(g.Element.prototype, 'getBoundingClientRect', { value: rect, writable: true, configurable: true });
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
    // happy-dom's requestAnimationFrame is an immediate (its TIMER.setImmediate), its id a number
    const perf = g.performance;
    Object.defineProperty(g, 'requestAnimationFrame', { value: (cb) => Number(__realTimers.setImmediate(() => cb(perf.now()))), writable: true, configurable: true, enumerable: true });
    Object.defineProperty(g, 'cancelAnimationFrame', { value: (id) => __realTimers.clearImmediate(id), writable: true, configurable: true, enumerable: true });
    __ttHappyDomResourceEvents(g);
    __ttHappyDomStorageBinding(g);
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
