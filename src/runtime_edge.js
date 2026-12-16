// Vitest's edge-runtime environment (vitest 5.1.2 + @edge-runtime/vm 5.0.0, non-VM pools) over the
// Node profile. Vitest builds an EdgeVM whose `extend` copies Node's value of every living-DOM key
// Node defines, then overlays the VM context onto Node's global (populateGlobal, bound
// functions): Node's own Web APIs stay, every other living-DOM key becomes an accessor that
// reads undefined, the VM's own additions appear, and window/self/top/parent alias the global.
// The name set is the one observed under Vitest (probe: globalThis own names, edge-runtime vs node).
(function installEdgeRuntime(g) {
  const undefinedKeys = ["AbstractRange","Attr","Audio","BarProp","CDATASection","CharacterData","Comment","CompositionEvent","CustomElementRegistry","DOMImplementation","DOMParser","DOMRect","DOMRectReadOnly","DOMStringMap","DOMTokenList","Document","DocumentFragment","DocumentType","Element","ErrorEvent","External","FileList","FileReader","FocusEvent","HTMLAnchorElement","HTMLAreaElement","HTMLAudioElement","HTMLBRElement","HTMLBaseElement","HTMLBodyElement","HTMLButtonElement","HTMLCanvasElement","HTMLCollection","HTMLDListElement","HTMLDataElement","HTMLDataListElement","HTMLDetailsElement","HTMLDialogElement","HTMLDirectoryElement","HTMLDivElement","HTMLElement","HTMLEmbedElement","HTMLFieldSetElement","HTMLFontElement","HTMLFormControlsCollection","HTMLFormElement","HTMLFrameElement","HTMLFrameSetElement","HTMLHRElement","HTMLHeadElement","HTMLHeadingElement","HTMLHtmlElement","HTMLIFrameElement","HTMLImageElement","HTMLInputElement","HTMLLIElement","HTMLLabelElement","HTMLLegendElement","HTMLLinkElement","HTMLMapElement","HTMLMarqueeElement","HTMLMediaElement","HTMLMenuElement","HTMLMetaElement","HTMLMeterElement","HTMLModElement","HTMLOListElement","HTMLObjectElement","HTMLOptGroupElement","HTMLOptionElement","HTMLOptionsCollection","HTMLOutputElement","HTMLParagraphElement","HTMLParamElement","HTMLPictureElement","HTMLPreElement","HTMLProgressElement","HTMLQuoteElement","HTMLScriptElement","HTMLSelectElement","HTMLSlotElement","HTMLSourceElement","HTMLSpanElement","HTMLStyleElement","HTMLTableCaptionElement","HTMLTableCellElement","HTMLTableColElement","HTMLTableElement","HTMLTableRowElement","HTMLTableSectionElement","HTMLTemplateElement","HTMLTextAreaElement","HTMLTimeElement","HTMLTitleElement","HTMLTrackElement","HTMLUListElement","HTMLUnknownElement","HTMLVideoElement","HashChangeEvent","History","Image","InputEvent","KeyboardEvent","Location","MimeType","MimeTypeArray","MouseEvent","MutationObserver","MutationRecord","NamedNodeMap","Node","NodeFilter","NodeIterator","NodeList","Option","PageTransitionEvent","Plugin","PluginArray","PopStateEvent","ProcessingInstruction","ProgressEvent","RadioNodeList","Range","SVGAnimatedString","SVGElement","SVGGraphicsElement","SVGNumber","SVGSVGElement","SVGStringList","SVGTitleElement","Screen","Selection","ShadowRoot","StaticRange","Storage","StorageEvent","StyleSheetList","SubmitEvent","Text","TouchEvent","TreeWalker","UIEvent","ValidityState","WheelEvent","Window","XMLDocument","XMLHttpRequest","XMLHttpRequestEventTarget","XMLHttpRequestUpload","XMLSerializer","alert","blur","cancelAnimationFrame","close","confirm","createPopup","dispatchEvent","document","focus","frames","getComputedStyle","history","innerHeight","innerWidth","length","localStorage","location","matchMedia","moveBy","moveTo","name","open","outerHeight","outerWidth","pageXOffset","pageYOffset","postMessage","print","prompt","requestAnimationFrame","resizeBy","resizeTo","screen","screenLeft","screenTop","screenX","screenY","scroll","scrollBy","scrollLeft","scrollTo","scrollTop","scrollX","scrollY","sessionStorage","stop"];
  const overrides = new Map();
  const accessor = (key, read) => ({
    get() { return overrides.has(key) ? overrides.get(key) : read(); },
    set(value) { overrides.set(key, value); },
    configurable: true,
  });
  for (const key of undefinedKeys) {
    if (!(key in g)) Object.defineProperty(g, key, accessor(key, () => undefined));
  }
  const listeners = {};
  const updateHandlers = () => {};
  Object.defineProperty(g, "__listeners", accessor("__listeners", () => listeners));
  Object.defineProperty(g, "__conditionallyUpdatesHandlerList", accessor("__conditionallyUpdatesHandlerList", () => updateHandlers));
  for (const key of ["__onErrorHandlers", "__onUnhandledRejectionHandlers"]) {
    Object.defineProperty(g, key, accessor(key, () => undefined));
  }
  function addEventListener(type, handler) {
    const eventType = type.toLowerCase();
    if (eventType === "fetch" && listeners.fetch) {
      throw new TypeError('You can register just one "fetch" event listener');
    }
    listeners[eventType] = listeners[eventType] || [];
    listeners[eventType].push(handler);
  }
  function removeEventListener(type, handler) {
    const eventType = type.toLowerCase();
    if (listeners[eventType]) {
      listeners[eventType] = listeners[eventType].filter((item) => item !== handler);
      if (listeners[eventType].length === 0) delete listeners[eventType];
    }
  }
  class PromiseRejectionEvent extends Event {
    constructor(type, init) {
      super(type, init);
      this.promise = init?.promise;
      this.reason = init?.reason;
    }
  }
  class FetchEvent extends Event {
    constructor(request) {
      super("fetch");
      this.request = request;
      this.response = null;
      this.awaiting = new Set();
    }
    respondWith(response) { this.response = response; }
    waitUntil(promise) { this.awaiting.add(promise); promise.finally(() => this.awaiting.delete(promise)); }
  }
  const values = { EdgeRuntime: "edge-runtime", FetchEvent, PromiseRejectionEvent, addEventListener, removeEventListener };
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(g, key, accessor(key, () => value));
  }
  for (const key of ["window", "self", "top", "parent"]) {
    Object.defineProperty(g, key, { value: g, writable: true, configurable: true, enumerable: true });
  }
  if (g.global) g.global = g;
})(globalThis);
