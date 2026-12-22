// ---- Event, EventTarget and what builds on them (Node 24's lib/internal/event_target.js) ----
// The symbols carry Node's names and stay enumerable: a printed event, a snapshot and an equality
// check of two events see them. A DOM environment gets a pair of its own to take over
// (__detachNodeEvents), so Node's objects (performance, ports, chai's plugin events) keep these.
const __kEvents = Symbol('kEvents'), __kHandlers = Symbol('kHandlers');
const __kMaxListeners = Symbol('events.maxEventTargetListeners'), __kMaxListenersWarned = Symbol('events.maxEventTargetListenersWarned');
const __kIsTarget = Symbol.for('nodejs.event_target'), __kIsNodeTarget = Symbol('kIsNodeEventTarget');
const __kEventType = Symbol('type'), __kDetail = Symbol('detail'), __kTarget = Symbol('kTarget'), __kStop = Symbol('kStop');
const __kDispatched = Symbol('kIsBeingDispatched'), __kPassive = Symbol('kInPassiveListener'), __kTrust = Symbol('kTrustEvent');
const __kNodeStyle = Symbol('kIsNodeStyleListener'), __kWeak = Symbol('kWeak'), __kResistStop = Symbol('kResistStopPropagation');
const __kHybridDispatch = Symbol.for('nodejs.internal.kHybridDispatch'), __kCreateEvent = Symbol('kCreateEvent');
const __kNewListener = Symbol('kNewListener'), __kRemoveListener = Symbol('kRemoveListener'), __kDropWeak = Symbol('kRemoveWeakListenerHelper');
const __kInspect = Symbol.for('nodejs.util.inspect.custom');
// How the runtime itself waits for a signal: a listener that calls stopImmediatePropagation does
// not keep it from hearing the abort.
const __abortListenOptions = { __proto__: null, once: true, [__kResistStop]: true };

const __targetThisError = (name) => __codecError(TypeError, 'ERR_INVALID_THIS', `Value of "this" must be of type ${name}`);
function __targetMissing(...names) {
  const list = names.map((name) => `"${name}"`).join(' and ');
  return __codecError(TypeError, 'ERR_MISSING_ARGS', `The ${list} argument${names.length > 1 ? 's' : ''} must be specified`);
}
const __targetTypeError = (name, kind, value) => __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" argument must be ${kind}. Received ${__bufferReceived(value)}`);
function __targetTypeName(type) {
  if (typeof type === 'symbol') throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', 'Value is a Symbol and cannot be converted to a string.');
  return String(type);
}
function __targetEnumerable(prototype, tag, names) {
  for (const name of names) Object.defineProperty(prototype, name, { enumerable: true });
  Object.defineProperty(prototype, Symbol.toStringTag, { value: tag, configurable: true });
}
// the inner inspect of an event or a target: one level less is left for its fields
function __targetInspect(self, fields, depth, options) {
  const name = self.constructor.name;
  if (depth < 0) return name;
  const left = options?.depth;
  return `${name} ${__util.inspect(fields, { ...options, depth: Number.isInteger(left) ? left - 1 : left })}`;
}

const __isEvent = (value) => typeof value?.[__kEventType] === 'string';
function __checkEvent(value) { if (!__isEvent(value)) throw __targetThisError('Event'); }
function __checkEventOptions(options) {
  if (options == null || (typeof options === 'object' && !Array.isArray(options))) return;
  throw __targetTypeError('options', 'of type object', options);
}
const __NodeEvent = class Event {
  #cancelable; #bubbles; #composed; #trusted;
  #defaultPrevented = false;
  #stopped = false;
  #timeStamp = __loop.elapsed() - __perfOrigin;
  constructor(type, options = undefined) {
    if (arguments.length === 0) throw __targetMissing('type');
    __checkEventOptions(options);
    const init = options ?? {};
    this.#bubbles = !!init.bubbles;
    this.#cancelable = !!init.cancelable;
    this.#composed = !!init.composed;
    this.#trusted = !!init[__kTrust];
    this[__kEventType] = `${type}`;
    this[__kTarget] = null;
    this[__kDispatched] = false;
    this[__kPassive] = false;
  }
  static trusted(event) { return typeof event === 'object' && event !== null && #trusted in event && event.#trusted; }
  initEvent(type, bubbles = false, cancelable = false) {
    if (arguments.length === 0) throw __targetMissing('type');
    if (this[__kDispatched]) return;
    this[__kEventType] = `${type}`;
    this.#bubbles = !!bubbles;
    this.#cancelable = !!cancelable;
  }
  [__kInspect](depth, options) {
    __checkEvent(this);
    return __targetInspect(this, { type: this[__kEventType], defaultPrevented: this.#defaultPrevented, cancelable: this.#cancelable, timeStamp: this.#timeStamp }, depth, options);
  }
  stopImmediatePropagation() { this.stopPropagation(); this[__kStop] = true; }
  preventDefault() {
    __checkEvent(this);
    if (this.#cancelable && !this[__kPassive]) this.#defaultPrevented = true;
  }
  get target() { __checkEvent(this); return this[__kTarget]; }
  get currentTarget() { __checkEvent(this); return this[__kDispatched] ? this[__kTarget] : null; }
  get srcElement() { __checkEvent(this); return this[__kTarget]; }
  get type() { __checkEvent(this); return this[__kEventType]; }
  get cancelable() { __checkEvent(this); return this.#cancelable; }
  get defaultPrevented() { __checkEvent(this); return this.#cancelable && this.#defaultPrevented; }
  get timeStamp() { __checkEvent(this); return this.#timeStamp; }
  composedPath() { __checkEvent(this); return this[__kDispatched] ? [this[__kTarget]] : []; }
  get returnValue() { __checkEvent(this); return !this.#cancelable || !this.#defaultPrevented; }
  set returnValue(value) { __checkEvent(this); if (!value) this.preventDefault(); }
  get bubbles() { __checkEvent(this); return this.#bubbles; }
  get composed() { __checkEvent(this); return this.#composed; }
  get eventPhase() { __checkEvent(this); return this[__kDispatched] ? 2 : 0; }
  get cancelBubble() { __checkEvent(this); return this.#stopped; }
  set cancelBubble(value) { __checkEvent(this); if (value) this.#stopped = true; }
  stopPropagation() { __checkEvent(this); this.#stopped = true; }
};
const __eventTrusted = __NodeEvent.trusted;
delete __NodeEvent.trusted;
__targetEnumerable(__NodeEvent.prototype, 'Event', ['initEvent', 'stopImmediatePropagation', 'preventDefault', 'target', 'currentTarget', 'srcElement', 'type', 'cancelable',
  'defaultPrevented', 'timeStamp', 'composedPath', 'returnValue', 'bubbles', 'composed', 'eventPhase', 'cancelBubble', 'stopPropagation']);
Object.defineProperty(__NodeEvent.prototype, 'isTrusted', { get: Object.getOwnPropertyDescriptor({ get isTrusted() { return __eventTrusted(this); } }, 'isTrusted').get, enumerable: true, configurable: false });
['NONE', 'CAPTURING_PHASE', 'AT_TARGET', 'BUBBLING_PHASE'].forEach((name, value) => Object.defineProperty(__NodeEvent, name, { value, enumerable: true }));

const __NodeCustomEvent = class CustomEvent extends __NodeEvent {
  constructor(type, options = {}) {
    if (arguments.length === 0) throw __targetMissing('type');
    super(type, options);
    this[__kDetail] = options?.detail ?? null;
  }
  get detail() {
    if (this?.[__kDetail] === undefined) throw __targetThisError('CustomEvent');
    return this[__kDetail];
  }
};
__targetEnumerable(__NodeCustomEvent.prototype, 'CustomEvent', ['detail']);

const __messagePortsOf = (ports) => {
  if (ports === undefined) return [];
  if (typeof ports?.[Symbol.iterator] === 'function') return Array.from(ports);
  throw new TypeError(`MessageEvent constructor: eventInitDict.ports (${__util.inspect(ports)}) is not iterable.`);
};
const __messageInit = ({ data = null, origin = '', lastEventId = '', source = null, ports }) => ({ data, origin: `${origin}`, lastEventId: `${lastEventId}`, source, ports: Object.freeze(__messagePortsOf(ports)) });
const __NodeMessageEvent = class MessageEvent extends __NodeEvent {
  #init;
  constructor(type, init = {}) {
    if (arguments.length === 0) throw new TypeError('MessageEvent constructor: 1 argument required, but only 0 present.');
    super(type, init);
    this.#init = __messageInit(init ?? {});
  }
  get data() { return this.#init.data; }
  get origin() { return this.#init.origin; }
  get lastEventId() { return this.#init.lastEventId; }
  get source() { return this.#init.source; }
  get ports() { return this.#init.ports; }
};
__targetEnumerable(__NodeMessageEvent.prototype, 'MessageEvent', ['data', 'origin', 'lastEventId', 'source', 'ports']);

const __onceFlag = 1, __captureFlag = 2, __passiveFlag = 4, __nodeStyleFlag = 8, __weakFlag = 16, __removedFlag = 32, __resistFlag = 64;
// A weak listener lives as long as the object it belongs to (the target a `signal` option was
// given to), so a long-lived signal does not keep that target. Made on first use: a startup
// snapshot cannot hold a FinalizationRegistry.
let __weakListenerRegistry = null, __weakListenerOwners = null;
function __holdWeakListener(target, type, entry, listener, owner) {
  __weakListenerRegistry ??= new FinalizationRegistry((held) => held.target.deref()?.[__kDropWeak](held.type, held.entry));
  __weakListenerOwners ??= new WeakMap();
  __weakListenerRegistry.register(listener, { target: new WeakRef(target), type, entry }, entry);
  let held = __weakListenerOwners.get(owner);
  if (!held) __weakListenerOwners.set(owner, held = new Set());
  held.add(listener);
  entry.owner = new WeakRef(owner);
  return new WeakRef(listener);
}
function __releaseWeakListener(entry) {
  __weakListenerRegistry.unregister(entry);
  const owner = entry.owner.deref();
  if (owner) __weakListenerOwners.get(owner)?.delete(entry.callback.deref());
}
// One listener of a target, in a linked list. The list order and the cached `next` of a dispatch
// decide what a listener sees that was added or removed meanwhile.
class __TargetListener {
  constructor(previous, flags) {
    this.next = undefined;
    this.previous = previous;
    this.listener = undefined;
    this.callback = undefined;
    this.owner = undefined;
    this.flags = flags;
    previous.next = this;
  }
  hold(target, type, listener, owner) {
    if (owner) { this.callback = this.listener = __holdWeakListener(target, type, this, listener, owner); return; }
    this.listener = listener;
    this.callback = typeof listener === 'function' ? listener : async (...args) => { if (listener.handleEvent) await Reflect.apply(listener.handleEvent, listener, args); };
  }
  get original() { return this.flags & __weakFlag ? this.listener.deref() : this.listener; }
  get capture() { return (this.flags & __captureFlag) !== 0; }
  same(listener, capture) { return this.original === listener && this.capture === capture; }
  remove() {
    this.previous.next = this.next;
    if (this.next !== undefined) this.next.previous = this.previous;
    this.flags |= __removedFlag;
    if (this.flags & __weakFlag) __releaseWeakListener(this);
  }
}
function __targetWarning(target, name, type, message, fields) {
  process.emitWarning(Object.assign(new Error(message), { name, target, type, ...fields }));
}
// whether `listener` can be added: null and undefined are allowed and do nothing
function __validListener(listener) {
  if (listener == null) return false;
  if (typeof listener === 'function' || typeof listener === 'object' || typeof listener.handleEvent === 'function') return true;
  throw __targetTypeError('listener', 'an instance of EventListener', listener);
}
const __noListenerOptions = Object.freeze({ flags: 0, signal: undefined, owner: undefined });
const __listenerFlagNames = [['once', __onceFlag], ['capture', __captureFlag], ['passive', __passiveFlag], [__kWeak, __weakFlag], [__kResistStop, __resistFlag], [__kNodeStyle, __nodeStyleFlag]];
function __listenerFlags(options) {
  let flags = 0;
  for (const [name, flag] of __listenerFlagNames) if (options[name]) flags |= flag;
  return flags;
}
function __readListenerOptions(options) {
  if (options == null) return __noListenerOptions;
  if (typeof options === 'boolean') return { flags: options ? __captureFlag : 0 };
  if (typeof options !== 'object' && typeof options !== 'function') throw __targetTypeError('options', 'of type object', options);
  const flags = __listenerFlags(options);
  const signal = options.signal;
  __validateAbortSignal(signal, 'options.signal');
  return { flags, signal, owner: options[__kWeak] };
}
// Node 26 takes the boolean form here as addEventListener does; Node 24 ignores it
function __removalCapture(options) {
  if (typeof options === 'boolean') return options && globalThis.__ttNodeFeatures >= 26;
  return options?.capture === true;
}
// false when the signal has aborted already
function __removeOnAbort(target, type, listener, { flags, signal }) {
  if (signal.aborted) return false;
  const options = { capture: (flags & __captureFlag) !== 0 };
  signal.addEventListener('abort', () => target.removeEventListener(type, listener, options), { __proto__: null, once: true, [__kWeak]: target, [__kResistStop]: true });
  return true;
}
function __addTargetListener(target, type, listener, { flags, owner }) {
  const events = target[__kEvents] ??= new Map();
  const root = events.get(type) ?? { size: 0, next: undefined, resist: false };
  const capture = (flags & __captureFlag) !== 0;
  let last = root;
  while (last.next !== undefined) {
    last = last.next;
    if (last.same(listener, capture)) return;
  }
  new __TargetListener(last, flags).hold(target, type, listener, owner);
  root.size++;
  if (flags & __resistFlag) root.resist = true;
  target[__kNewListener](root.size, type, listener, flags);
  events.set(type, root);
}
// removes the first listener `matches` accepts; `listener` is what the removal is told about
function __removeTargetListener(target, type, listener, matches) {
  const root = target[__kEvents]?.get(type);
  let entry = root?.next;
  while (entry !== undefined && !matches(entry)) entry = entry.next;
  if (entry === undefined) return;
  entry.remove();
  if (--root.size === 0) target[__kEvents].delete(type);
  target[__kRemoveListener](root.size, type, listener, entry.capture);
}

// What a listener returns may be a promise; its rejection is reported like a throw.
function __catchListenerResult(result) {
  if (result === undefined || result === null) return;
  const then = result.then;
  if (typeof then === 'function') Reflect.apply(then, result, [undefined, __throwLater]);
}
const __noListeners = Object.freeze({ next: undefined });
const __listenersOf = (target, type) => target[__kEvents]?.get(type) ?? __noListeners;
function __markDispatch(event, target) { event[__kTarget] = target; event[__kDispatched] = true; }
function __dispatchGoesOn(root, entry, event) { return root.resist || (entry.flags & __passiveFlag) !== 0 || event?.[__kStop] !== true; }
function __dispatchSkips(entry, event) { return (entry.flags & __removedFlag) !== 0 || (event?.[__kStop] === true && !(entry.flags & __resistFlag)); }
function __callEventListener(target, entry, event) {
  const callback = entry.flags & __weakFlag ? entry.callback.deref() : entry.callback;
  if (!callback) return;
  if (entry.flags & __passiveFlag) event[__kPassive] = true;
  try {
    const result = Reflect.apply(callback, target, [event]);
    event[__kDispatched] = false;
    __catchListenerResult(result);
  } catch (error) { __throwLater(error); } finally { event[__kPassive] = false; }
}
function __callNodeListener(target, entry, value) {
  try { __catchListenerResult(Reflect.apply(entry.callback, target, [value])); } catch (error) { __throwLater(error); }
}
// one listener's turn; returns the event, which is made when the first listener needs one
function __visitListener(target, root, entry, value, type, event) {
  if (entry.flags & __onceFlag) {
    entry.remove();
    root.size--;
    target[__kRemoveListener](root.size, type, entry.listener, entry.capture);
  }
  if (entry.flags & __nodeStyleFlag) { __callNodeListener(target, entry, value); return event; }
  if (event === undefined) {
    event = target[__kCreateEvent](value, type);
    __markDispatch(event, target);
  }
  __callEventListener(target, entry, event);
  return event;
}
function __initEventTarget(self) {
  self[__kEvents] = undefined;
  self[__kMaxListeners] = __EventEmitter.defaultMaxListeners ?? 10;
  self[__kMaxListenersWarned] = false;
  self[__kHandlers] = undefined;
}
const __isTarget = (value) => Boolean(value?.constructor?.[__kIsTarget]);
function __checkTarget(value) { if (!__isTarget(value)) throw __targetThisError('EventTarget'); }
const __NodeEventTarget = class EventTarget {
  static [__kIsTarget] = true;
  constructor() { __initEventTarget(this); }
  [__kNewListener](size, type) {
    const max = this[__kMaxListeners];
    if (max <= 0 || size <= max || this[__kMaxListenersWarned]) return;
    this[__kMaxListenersWarned] = true;
    __targetWarning(this, 'MaxListenersExceededWarning', type, `Possible EventTarget memory leak detected. ${size} ${type} listeners added to ${__util.inspect(this, { depth: -1 })}. MaxListeners is ${max}. Use events.setMaxListeners() to increase limit`, { count: size });
  }
  [__kRemoveListener]() {}
  addEventListener(type, listener, options = undefined) {
    __checkTarget(this);
    if (arguments.length < 2) throw __targetMissing('type', 'listener');
    const read = __readListenerOptions(options);
    if (read.signal !== undefined && !__removeOnAbort(this, type, listener, read)) return;
    if (!__validListener(listener)) { __targetWarning(this, 'AddEventListenerArgumentTypeWarning', type, `addEventListener called with ${listener} which has no effect.`); return; }
    __addTargetListener(this, __targetTypeName(type), listener, read);
  }
  removeEventListener(type, listener, options = undefined) {
    __checkTarget(this);
    if (arguments.length < 2) throw __targetMissing('type', 'listener');
    if (!__validListener(listener)) return;
    const capture = __removalCapture(options);
    __removeTargetListener(this, __targetTypeName(type), listener, (entry) => entry.same(listener, capture));
  }
  [__kDropWeak](type, collected) { __removeTargetListener(this, type, undefined, (entry) => entry === collected); }
  dispatchEvent(event) {
    __checkTarget(this);
    if (arguments.length < 1) throw __targetMissing('event');
    if (!(event instanceof __NodeEvent)) throw __targetTypeError('event', 'an instance of Event', event);
    if (event[__kDispatched]) throw __codecError(Error, 'ERR_EVENT_RECURSION', `The event "${event.type}" is already being dispatched`);
    this[__kHybridDispatch](event, event.type, event);
    return event.defaultPrevented !== true;
  }
  // listeners added with on() get `value`, the others get `event`
  [__kHybridDispatch](value, type, event) {
    if (event !== undefined) __markDispatch(event, this);
    const root = __listenersOf(this, type);
    let entry = root.next;
    while (entry !== undefined && __dispatchGoesOn(root, entry, event)) {
      const next = entry.next;
      if (!__dispatchSkips(entry, event)) event = __visitListener(this, root, entry, value, type, event);
      entry = next;
    }
    if (event !== undefined) event[__kDispatched] = false;
  }
  [__kCreateEvent](value, type) { return new __NodeCustomEvent(type, { detail: value }); }
  [__kInspect](depth, options) { return __targetInspect(this, {}, depth, options); }
};
__targetEnumerable(__NodeEventTarget.prototype, 'EventTarget', ['addEventListener', 'removeEventListener', 'dispatchEvent']);

function __checkNodeTarget(value) { if (!value?.constructor?.[__kIsNodeTarget]) throw __targetThisError('NodeEventTarget'); }
// The EventTarget with an EventEmitter's methods that a MessagePort is.
const __NodeEventTargetWithEmitter = class NodeEventTarget extends __NodeEventTarget {
  static [__kIsNodeTarget] = true;
  static defaultMaxListeners = 10;
  setMaxListeners(n) { __checkNodeTarget(this); __eventsSetMaxListeners(n, this); }
  getMaxListeners() { __checkNodeTarget(this); return this[__kMaxListeners]; }
  eventNames() { __checkNodeTarget(this); return Array.from(this[__kEvents]?.keys() ?? []); }
  listenerCount(type) { __checkNodeTarget(this); return this[__kEvents]?.get(String(type))?.size ?? 0; }
  off(type, listener, options) { __checkNodeTarget(this); this.removeEventListener(type, listener, options); return this; }
  removeListener(type, listener, options) { __checkNodeTarget(this); this.removeEventListener(type, listener, options); return this; }
  on(type, listener) { __checkNodeTarget(this); this.addEventListener(type, listener, { [__kNodeStyle]: true }); return this; }
  addListener(type, listener) { __checkNodeTarget(this); this.addEventListener(type, listener, { [__kNodeStyle]: true }); return this; }
  emit(type, value) {
    __checkNodeTarget(this);
    if (typeof type !== 'string') throw __targetTypeError('type', 'of type string', type);
    const heard = this.listenerCount(type) > 0;
    this[__kHybridDispatch](value, type);
    return heard;
  }
  once(type, listener) { __checkNodeTarget(this); this.addEventListener(type, listener, { once: true, [__kNodeStyle]: true }); return this; }
  removeAllListeners(type) {
    __checkNodeTarget(this);
    if (type !== undefined) this[__kEvents]?.delete(String(type));
    else this[__kEvents]?.clear();
    return this;
  }
};
for (const name of ['setMaxListeners', 'getMaxListeners', 'eventNames', 'listenerCount', 'off', 'removeListener', 'on', 'addListener', 'once', 'emit', 'removeAllListeners']) {
  Object.defineProperty(__NodeEventTargetWithEmitter.prototype, name, { enumerable: true });
}

// ---- on<event> attributes: a handler keeps the place it was first set at ----
function __checkHandlers(value) {
  if (typeof value !== 'object' || value === null || !Object.hasOwn(value, __kHandlers)) throw __targetThisError('EventTarget');
}
// Node 26 treats a value that is no object as null; Node 24 keeps it
const __handlerValue = (value) => (globalThis.__ttNodeFeatures >= 26 && (typeof value !== 'object' && typeof value !== 'function') ? null : value);
function __replaceHandler(target, type, wrapper, value) {
  const root = target[__kEvents]?.get(type);
  if (typeof wrapper.handler === 'function' && root) target[__kRemoveListener](--root.size, type, wrapper.handler, false);
  wrapper.handler = value;
  if (typeof value !== 'function') return;
  if (root) target[__kNewListener](++root.size, type, value, 0);
  else target.addEventListener(type, wrapper);
}
function __newHandler(value) {
  function eventHandler(...args) { return typeof eventHandler.handler === 'function' ? Reflect.apply(eventHandler.handler, this, args) : undefined; }
  eventHandler.handler = value;
  return eventHandler;
}
function __defineEventHandler(prototype, type) {
  const accessor = {
    get() { __checkHandlers(this); return this[__kHandlers]?.get(type)?.handler ?? null; },
    set(value) {
      __checkHandlers(this);
      const handlers = this[__kHandlers] ??= new Map();
      const wrapper = handlers.get(type);
      if (wrapper) { __replaceHandler(this, type, wrapper, __handlerValue(value)); return; }
      const added = __newHandler(__handlerValue(value));
      this.addEventListener(type, added);
      handlers.set(type, added);
    },
  };
  Object.defineProperty(accessor.get, 'name', { value: `get on${type}` });
  Object.defineProperty(accessor.set, 'name', { value: `set on${type}` });
  Object.defineProperty(prototype, `on${type}`, { ...accessor, enumerable: true, configurable: true });
}
for (const [name, value] of Object.entries({ EventTarget: __NodeEventTarget, Event: __NodeEvent, CustomEvent: __NodeCustomEvent, MessageEvent: __NodeMessageEvent })) {
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
}

// ---- AbortSignal and AbortController ----
const __kAborted = Symbol('kAborted'), __kReason = Symbol('kReason'), __kComposite = Symbol('kComposite');
const __kSources = Symbol('kSourceSignals'), __kDependants = Symbol('kDependantSignals'), __kMakeSignal = Symbol('kDontThrowSymbol');
const __illegalConstructor = () => __codecError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor');
function __checkSignal(value) { if (value?.[__kAborted] === undefined) throw __targetThisError('AbortSignal'); }
const __abortReason = () => new DOMException('This operation was aborted', 'AbortError');
const __fireAbort = (signal) => signal.dispatchEvent(new __NodeEvent('abort', { [__kTrust]: true }));
// every signal that follows this one is aborted before the first listener runs
function __abortNodeSignal(signal, reason) {
  if (signal[__kAborted]) return;
  const aborted = [signal, ...signal[__kDependants] ?? []].filter((one) => !one[__kAborted]);
  signal[__kDependants]?.clear();
  for (const one of aborted) {
    one[__kAborted] = true;
    one[__kReason] = reason;
    // the other signals it followed let go of it
    one[__kSources]?.forEach((source) => source[__kDependants]?.delete(one));
  }
  aborted.forEach(__fireAbort);
}
function __checkAbortDelay(delay) {
  if (typeof delay !== 'number') throw __targetTypeError('delay', 'of type number', delay);
  const range = Number.isInteger(delay) ? '>= 0 && <= 4294967295' : 'an integer';
  if (range === 'an integer' || delay < 0 || delay > 4294967295) throw __codecError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "delay" is out of range. It must be ${range}. Received ${delay}`);
}
const __NodeAbortSignal = class AbortSignal extends __NodeEventTarget {
  constructor(token = undefined, { aborted = false, reason = undefined, composite = false } = {}) {
    if (token !== __kMakeSignal) throw __illegalConstructor();
    super();
    this[__kMaxListeners] = 0;
    this[__kAborted] = aborted;
    this[__kReason] = reason;
    this[__kComposite] = composite;
  }
  get aborted() { __checkSignal(this); return this[__kAborted]; }
  get reason() { __checkSignal(this); return this[__kReason]; }
  throwIfAborted() { __checkSignal(this); if (this[__kAborted]) throw this[__kReason]; }
  [__kInspect](depth, options) { return depth < 0 ? this : __targetInspect(this, { aborted: this.aborted }, depth, options); }
  static abort(reason = __abortReason()) { return new __NodeAbortSignal(__kMakeSignal, { aborted: true, reason }); }
  static timeout(delay) {
    __checkAbortDelay(delay);
    const signal = new __NodeAbortSignal(__kMakeSignal);
    __realTimers.setTimeout(() => __abortNodeSignal(signal, new DOMException('The operation was aborted due to timeout', 'TimeoutError')), delay);
    return signal;
  }
};
__targetEnumerable(__NodeAbortSignal.prototype, 'AbortSignal', ['aborted']);
__defineEventHandler(__NodeAbortSignal.prototype, 'abort');
const __NodeAbortController = class AbortController {
  #signal = new __NodeAbortSignal(__kMakeSignal);
  get signal() { return this.#signal; }
  abort(reason = __abortReason()) { __abortNodeSignal(this.#signal, reason); }
  [__kInspect](depth, options) { return depth < 0 ? this : __targetInspect(this, { signal: this.signal }, depth, options); }
};
__targetEnumerable(__NodeAbortController.prototype, 'AbortController', ['signal', 'abort']);
for (const [name, value] of Object.entries({ AbortSignal: __NodeAbortSignal, AbortController: __NodeAbortController })) {
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
}

// ---- a DOM environment's own pair ----
// The DOM rewrites the prototype of the global EventTarget and brings its own AbortSignal when it
// finds an empty one. It gets empty classes for that. `__DomEventTarget` constructs what the
// global is by then, for the DOM classes defined before the DOM is built (FileReader).
function __DomEventTarget() { return Reflect.construct(globalThis.EventTarget, [], new.target); }
function __detachNodeEvents() {
  const empty = { EventTarget: class EventTarget {}, Event: class Event { constructor(type) { this.type = `${type}`; } }, AbortSignal: class AbortSignal {}, AbortController: class AbortController {} };
  for (const [name, value] of Object.entries(empty)) Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  __DomEventTarget.prototype = empty.EventTarget.prototype;
}
