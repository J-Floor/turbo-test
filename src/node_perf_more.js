// ---- the Performance class, performance.eventLoopUtilization and performance.timerify ----
const __Performance = class Performance extends globalThis.EventTarget {
  constructor() { throw __perfFail(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor'); }
};
// The time the loop spent waiting: the sleeps the host took, and the ones the clock jumped over.
let __idleAtStart = 0;
const __loopIdle = () => (globalThis.__ttLoopIdle?.() ?? 0) + __loop.waited - __idleAtStart;
const __runStart = globalThis.__ttRunStart;
globalThis.__ttRunStart = (started) => { __runStart(started); __idleAtStart = 0; __idleAtStart = __loopIdle(); };
const __loadBetween = (now, before) => {
  const idle = now.idle - before.idle, active = now.active - before.active;
  return { idle, active, utilization: active / (idle + active) };
};
function __eventLoopUtilization(later, earlier) {
  if (earlier) return __loadBetween(later, earlier);
  const idle = __loopIdle();
  return __loadBetween({ idle, active: __loop.elapsed() - __perfOrigin - idle }, later || { idle: 0, active: 0 });
}
// what a timerified function leaves for the observers of 'function' entries
const __PerformanceNodeEntry = class PerformanceNodeEntry extends __PerformanceEntry {
  #detail;
  constructor(token, name, type, startTime, duration, detail) {
    super(token, name, type, startTime, duration);
    this.#detail = detail;
    Object.assign(this, detail);
  }
  get detail() { return this.#detail; }
  toJSON() { return { ...super.toJSON(), detail: this.#detail }; }
};
function __timerifyDone(name, startTime, args) {
  const entry = new __PerformanceNodeEntry(__perfToken, name, 'function', startTime, globalThis.performance.now() - startTime, args);
  for (const observer of __perfObservers) observer.take(entry);
}
function __timerify(fn, options = {}) {
  __operatorFunction('fn', fn);
  if (options.histogram !== undefined) throw __perfFail(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.histogram" property must be an instance of RecordableHistogram.${__usageReceived(options.histogram)}`);
  function timerified(...args) {
    const start = globalThis.performance.now();
    const done = () => __timerifyDone(fn.name, start, args);
    const result = new.target ? Reflect.construct(fn, args, fn) : Reflect.apply(fn, this, args);
    if (!new.target && typeof result?.finally === 'function') return result.finally(done);
    done();
    return result;
  }
  return Object.defineProperties(timerified, { length: { value: fn.length, configurable: false, enumerable: true }, name: { value: `timerified ${fn.name}`, configurable: false, enumerable: true } });
}
for (const [name, value] of Object.entries({ eventLoopUtilization: __eventLoopUtilization, timerify: __timerify })) {
  Object.defineProperty(value, 'name', { value: name });
  Object.defineProperty(__Performance.prototype, name, { value, writable: true, enumerable: false, configurable: true });
  __perfHooks[name] = value;
}
Object.defineProperty(__Performance.prototype, Symbol.toStringTag, { value: 'Performance', configurable: true });
Object.setPrototypeOf(globalThis.performance, __Performance.prototype);
// what the EventTarget constructor sets
Object.defineProperty(globalThis.performance, '__listeners', { value: Object.create(null), writable: true, enumerable: false });
__perfHooks.Performance = __Performance;
if (!('Performance' in globalThis)) Object.defineProperty(globalThis, 'Performance', { value: __Performance, writable: true, configurable: true });
