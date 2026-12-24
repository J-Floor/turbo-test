// ---- the Performance class, performance.eventLoopUtilization and performance.timerify ----
const __Performance = class Performance extends __NodeEventTarget {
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
  return __loadBetween({ idle, active: __preciseNow() - idle }, later || { idle: 0, active: 0 });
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
// perf_hooks.createHistogram's: values of the caller's own
const __RecordableHistogram = class RecordableHistogram extends __Histogram {
  #last = 0;
  record(value) {
    if (typeof value === 'bigint') {
      if (value < 1n || value > __histogramInt64Max) throw __perfFail(RangeError, 'ERR_OUT_OF_RANGE', 'value is out of range');
      value = Number(value);
    } else __integerWithin('val', value, 1, Number.MAX_SAFE_INTEGER);
    this[__histogramRecord](value);
  }
  // the nanoseconds since the last call
  recordDelta() {
    const now = Math.trunc(__preciseNow() * 1e6);
    if (this.#last > 0 && now > this.#last) this[__histogramRecord](now - this.#last);
    this.#last = now;
  }
  add(other) {
    if (!(other instanceof RecordableHistogram)) throw __perfFail(TypeError, 'ERR_INVALID_ARG_TYPE', `The "other" argument must be an instance of RecordableHistogram.${__usageReceived(other)}`);
    this[__histogramAdd](other);
  }
};
function __histogramBound(name, value) {
  if (typeof value !== 'bigint') return __integerWithin(name, value, 1, Number.MAX_SAFE_INTEGER);
  if (value < 1n || value > __histogramInt64Max) throw __outOfRange(name, `>= 1n && <= ${__histogramInt64Max}n`, value);
  return Number(value);
}
__perfHooks.createHistogram = function createHistogram(options = {}) {
  if (options === null || typeof options !== 'object') throw __usageTypeError('options', 'argument', 'object', options);
  const given = { lowest: 1, highest: Number.MAX_SAFE_INTEGER, figures: 3, ...options };
  const lowest = __histogramBound('options.lowest', given.lowest), highest = __histogramBound('options.highest', given.highest);
  if (highest < 2 * lowest) throw __outOfRange('options.highest', `>= 2 * options.lowest (${2 * lowest}n)`, given.highest);
  return new __RecordableHistogram(__histogramToken, { lowest, highest, figures: __integerWithin('options.figures', given.figures, 1, 5) });
};
function __timerify(fn, options = {}) {
  __operatorFunction('fn', fn);
  const { histogram } = options;
  if (histogram !== undefined && !(histogram instanceof __RecordableHistogram)) throw __perfFail(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.histogram" property must be an instance of RecordableHistogram.${__usageReceived(histogram)}`);
  function timerified(...args) {
    const start = globalThis.performance.now();
    const done = () => {
      histogram?.record(Math.max(1, Math.ceil((globalThis.performance.now() - start) * 1e6)));
      __timerifyDone(fn.name, start, args);
    };
    const result = new.target ? Reflect.construct(fn, args, fn) : Reflect.apply(fn, this, args);
    if (!new.target && typeof result?.finally === 'function') return result.finally(done);
    done();
    return result;
  }
  return Object.defineProperties(timerified, { length: { value: fn.length, configurable: false, enumerable: true }, name: { value: `timerified ${fn.name}`, configurable: false, enumerable: true } });
}
for (const [name, value] of Object.entries(__perfMethods(() => globalThis.performance.now()))) {
  Object.defineProperty(__Performance.prototype, name, { value, writable: true, enumerable: true, configurable: true });
}
Object.defineProperty(__Performance.prototype, 'timeOrigin', { get: () => __perfOrigin, enumerable: true, configurable: true });
__defineEventHandler(__Performance.prototype, 'resourcetimingbufferfull');
// (the milestones of a Node process, its `nodeTiming`, are not there)
Object.defineProperty(__Performance.prototype, 'toJSON', { value: function toJSON() { return { timeOrigin: this.timeOrigin, eventLoopUtilization: this.eventLoopUtilization() }; }, writable: true, enumerable: true, configurable: true });
for (const [name, value] of Object.entries({ eventLoopUtilization: __eventLoopUtilization, timerify: __timerify, markResourceTiming: __perfMarkResource })) {
  Object.defineProperty(value, 'name', { value: name });
  Object.defineProperty(__Performance.prototype, name, { value, writable: true, enumerable: false, configurable: true });
}
Object.assign(__perfHooks, { eventLoopUtilization: __eventLoopUtilization, timerify: __timerify });
Object.defineProperty(__Performance.prototype, Symbol.toStringTag, { value: 'Performance', configurable: true });
Object.setPrototypeOf(globalThis.performance, __Performance.prototype);
__initEventTarget(globalThis.performance);
__perfHooks.Performance = __Performance;
if (!('Performance' in globalThis)) Object.defineProperty(globalThis, 'Performance', { value: __Performance, writable: true, configurable: true });
for (const type of [__PerformanceMark, __PerformanceMeasure, __PerformanceResourceTiming, __PerformanceObserver, __PerformanceObserverEntryList]) {
  Object.defineProperty(type.prototype, Symbol.toStringTag, { value: type.name, configurable: true });
}
