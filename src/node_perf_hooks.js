// The performance timeline (mark / measure since Node 16.0.0, getEntries* since 16.7.0) and
// perf_hooks.monitorEventLoopDelay (Node 11.10.0); all in 22, 24 and 26, so baseline 22 and no
// flag. performance.mark / measure record entries that
// getEntries / getEntriesByName / getEntriesByType / clearMarks / clearMeasures read, and
// perf_hooks.monitorEventLoopDelay's IntervalHistogram. Entries are sorted by start time as
// Node's are, a mark's `detail` is a structured clone, and a missing argument or a bad
// timestamp throws Node's error.
const __perfEntries = { mark: [], measure: [], resource: [] };
const __perfMarkTimes = new Map();
const __perfFail = (Type, code, message) => __codecError(Type, code, message);
const __perfMissing = (name) => __perfFail(TypeError, 'ERR_MISSING_ARGS', `The "${name}" argument must be specified`);
const __perfBadTimestamp = (value) => __perfFail(TypeError, 'ERR_PERFORMANCE_INVALID_TIMESTAMP', `${value} is not a valid timestamp`);
const __perfBadType = (name, type, value) => __perfFail(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" argument must be of type ${type}. Received ${__bufferReceived(value)}`);
const __inspectCustom = Symbol.for('nodejs.util.inspect.custom');
// the entries, histogram and their kin are class expressions so no global binding is declared
const __resourceTimingKeys = ['initiatorType', 'nextHopProtocol', 'workerStart', 'redirectStart', 'redirectEnd', 'fetchStart', 'domainLookupStart', 'domainLookupEnd',
  'connectStart', 'connectEnd', 'secureConnectionStart', 'requestStart', 'responseStart', 'responseEnd', 'transferSize', 'encodedBodySize', 'decodedBodySize', 'deliveryType', 'responseStatus'];
// only a PerformanceMark is made with `new` by the caller
const __perfToken = Symbol('performance entry');
const __PerformanceEntry = class PerformanceEntry {
  #fields;
  constructor(token, name, entryType, startTime, duration) {
    if (token !== __perfToken) throw __perfFail(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor');
    this.#fields = { name, entryType, startTime, duration };
  }
  get name() { return this.#fields.name; }
  get entryType() { return this.#fields.entryType; }
  get startTime() { return this.#fields.startTime; }
  get duration() { return this.#fields.duration; }
  get [Symbol.toStringTag]() { return this.constructor.name; }
  toJSON() { return { ...this.#fields }; }
  [__inspectCustom](depth, options) { return `${this.constructor.name} ${__util.inspect(this.toJSON(), options)}`; }
};
const __PerformanceMark = class PerformanceMark extends __PerformanceEntry {
  #detail;
  constructor(name, options) {
    if (!arguments.length) throw __perfMissing('name');
    super(__perfToken, `${name}`, 'mark', __perfMarkStart(options, () => globalThis.performance.now()), 0);
    this.#detail = __perfDetail(options);
  }
  get detail() { return this.#detail; }
  toJSON() { return { ...super.toJSON(), detail: this.#detail }; }
};
const __PerformanceMeasure = class PerformanceMeasure extends __PerformanceEntry {
  #detail;
  constructor(token, name, startTime, duration, detail) { super(token, name, 'measure', startTime, duration); this.#detail = detail; }
  get detail() { return this.#detail; }
  toJSON() { return { ...super.toJSON(), detail: this.#detail }; }
};
// what a fetch learned about its timing (the Fetch specification's timing info), under the names
// of the Resource Timing specification
const __PerformanceResourceTiming = class PerformanceResourceTiming extends __PerformanceEntry {
  #timing;
  constructor(token, name, startTime, duration, timing) { super(token, name, 'resource', startTime, duration); this.#timing = timing; }
  toJSON() { return { ...super.toJSON(), ...this.#timing }; }
  static { for (const key of __resourceTimingKeys) Object.defineProperty(this.prototype, key, { get() { return this.#timing[key]; }, enumerable: true, configurable: true }); }
};
function __resourceTiming(info, initiatorType, cacheMode, responseStatus, deliveryType) {
  const connection = info.finalConnectionTimingInfo || {};
  return {
    initiatorType, nextHopProtocol: connection.ALPNNegotiatedProtocol, workerStart: info.finalServiceWorkerStartTime,
    redirectStart: info.redirectStartTime, redirectEnd: info.redirectEndTime, fetchStart: info.postRedirectStartTime,
    domainLookupStart: connection.domainLookupStartTime, domainLookupEnd: connection.domainLookupEndTime,
    connectStart: connection.connectionStartTime, connectEnd: connection.connectionEndTime, secureConnectionStart: connection.secureConnectionStartTime,
    requestStart: info.finalNetworkRequestStartTime, responseStart: info.finalNetworkResponseStartTime, responseEnd: info.endTime,
    // the headers count as 300 bytes; a response of the cache sent nothing
    transferSize: cacheMode === 'local' ? 0 : info.encodedBodySize + 300,
    encodedBodySize: info.encodedBodySize, decodedBodySize: info.decodedBodySize, deliveryType, responseStatus,
  };
}
function __perfMarkResource(info, url, initiatorType, global, cacheMode, bodyInfo, responseStatus, deliveryType = '') {
  if (cacheMode !== '' && cacheMode !== 'local') throw __perfFail(TypeError, 'ERR_INTERNAL_ASSERTION', 'cache must be an empty string or \'local\'');
  return __perfRecord(new __PerformanceResourceTiming(__perfToken, url, info.startTime, info.endTime - info.startTime, __resourceTiming(info, initiatorType, cacheMode, responseStatus, deliveryType)));
}
// ---- PerformanceObserver: each observer gets the entries of its types, batched per turn ----
const __perfObservers = new Set();
// a 'function' entry (timerify) goes to the observers only, not on the timeline
const __perfObservable = ['function', 'mark', 'measure', 'resource'];
function __perfRecord(entry) {
  __perfEntries[entry.entryType].push(entry);
  for (const observer of __perfObservers) observer.take(entry);
  return entry;
}
const __PerformanceObserverEntryList = class PerformanceObserverEntryList {
  #entries;
  constructor(entries) { this.#entries = entries.sort((a, b) => a.startTime - b.startTime); }
  getEntries() { return [...this.#entries]; }
  getEntriesByType(type) { return this.#entries.filter((entry) => entry.entryType === type); }
  getEntriesByName(name, type) { return this.#entries.filter((entry) => entry.name === name && (type === undefined || entry.entryType === type)); }
};
function __perfObservedTypes({ entryTypes, type } = {}) {
  if (entryTypes === undefined && type === undefined) throw __perfFail(TypeError, 'ERR_MISSING_ARGS', 'The "options.entryTypes" or "options.type" argument must be specified');
  if (entryTypes !== undefined && type !== undefined) throw __perfFail(TypeError, 'ERR_INVALID_ARG_VALUE', "The property 'options.entryTypes' options.entryTypes can not set with options.type together");
  if (entryTypes !== undefined && !Array.isArray(entryTypes)) throw __perfFail(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.entryTypes" property must be string[]. Received ${__bufferReceived(entryTypes)}`);
  return (entryTypes || [type]).filter((name) => __perfObservable.includes(name));
}
const __PerformanceObserver = class PerformanceObserver {
  #callback; #buffer = []; #types = new Set(); #due = false; #mode;
  #state = { take: (entry) => { if (this.#types.has(entry.entryType)) this.#push(entry); } };
  constructor(callback) {
    if (typeof callback !== 'function') throw __perfBadType('callback', 'function', callback);
    this.#callback = callback;
  }
  static get supportedEntryTypes() { return [...__perfObservable]; }
  #push(entry) {
    this.#buffer.push(entry);
    if (this.#due) return;
    this.#due = true;
    __realTimers.setImmediate(() => { this.#due = false; this.#deliver(); });
  }
  #deliver() {
    const entries = this.takeRecords();
    if (entries.length) this.#callback.call(this, new __PerformanceObserverEntryList(entries), this);
  }
  observe(options) {
    const types = __perfObservedTypes(options);
    const mode = options.entryTypes ? 'multiple' : 'single';
    if ((this.#mode ??= mode) !== mode) throw new globalThis.DOMException(`PerformanceObserver can not change to ${mode} observation${mode === 'single' ? '' : 's'}`, 'InvalidModificationError');
    if (options.entryTypes) this.#types.clear();
    for (const type of types) this.#types.add(type);
    if (this.#types.size) __perfObservers.add(this.#state);
    if (options.buffered && options.type) this.#replay(options.type);
  }
  #replay(type) { for (const entry of __perfEntries[type] || []) this.#push(entry); }
  disconnect() { __perfObservers.delete(this.#state); this.#types.clear(); this.#buffer = []; this.#mode = undefined; }
  takeRecords() { return this.#buffer.splice(0); }
};
const __perfDetail = (options) => (options != null && options.detail != null ? globalThis.structuredClone(options.detail) : null);
// a mark's start time from the options: `startTime` or the clock
function __perfMarkStart(options, now) {
  if (options != null && typeof options !== 'object') throw __perfBadType('options', 'object', options);
  const startTime = options == null || options.startTime == null ? now() : options.startTime;
  if (typeof startTime !== 'number') throw __perfBadType('startTime', 'number', startTime);
  if (startTime < 0) throw __perfBadTimestamp(startTime);
  return startTime;
}
// Node's getMark: a number is a time, a string names a mark
function __perfMarkTime(name) {
  if (name === undefined) return undefined;
  if (typeof name === 'number') {
    if (name < 0) throw __perfBadTimestamp(name);
    return name;
  }
  const time = __perfMarkTimes.get(`${name}`);
  if (time === undefined) throw new globalThis.DOMException(`The "${name}" performance mark has not been set`, 'SyntaxError');
  return time;
}
const __perfOptionsError = (message) => __perfFail(TypeError, 'ERR_PERFORMANCE_MEASURE_INVALID_OPTIONS', message);
function __perfCheckMeasureOptions({ start, end, duration }, endMark) {
  if (endMark !== undefined) throw __perfOptionsError('endMark must not be specified');
  if (start === undefined && end === undefined) throw __perfOptionsError('One of options.start or options.end is required');
  if (start !== undefined && end !== undefined && duration !== undefined) throw __perfOptionsError('Must not have options.start, options.end, and options.duration specified');
}
// Node's calculateStartDuration
function __perfMeasureEnd(options, valid, endMark, now) {
  if (endMark !== undefined) return __perfMarkTime(endMark);
  if (valid && options.end !== undefined) return __perfMarkTime(options.end);
  if (valid && options.start !== undefined && options.duration !== undefined) return __perfMarkTime(options.start) + __perfMarkTime(options.duration);
  return now();
}
function __perfMeasureStart(given, options, valid, end) {
  if (typeof given === 'string') return __perfMarkTime(given);
  if (valid && options.start !== undefined) return __perfMarkTime(options.start);
  if (valid && options.duration !== undefined) return end - __perfMarkTime(options.duration);
  return 0;
}
// Node's calculateStartDuration
function __perfMeasureSpan(startOrOptions, endMark, now) {
  const given = startOrOptions === undefined || startOrOptions === null ? 0 : startOrOptions;
  const options = typeof given === 'object' ? given : {};
  const valid = options.start !== undefined || options.end !== undefined;
  if (valid) __perfCheckMeasureOptions(options, endMark);
  const end = __perfMeasureEnd(options, valid, endMark, now);
  const start = __perfMeasureStart(given, options, valid, end);
  return { start, duration: end - start };
}
function __perfMark(now, name, options) {
  name = `${name}`;
  const startTime = __perfMarkStart(options, now);
  __perfMarkTimes.set(name, startTime);
  const entry = new __PerformanceMark(name, { startTime, detail: options?.detail });
  return __perfRecord(entry);
}
function __perfMeasure(now, name, startOrOptions, endMark) {
  if (typeof name !== 'string') throw __perfBadType('name', 'string', name);
  const { start, duration } = __perfMeasureSpan(startOrOptions, endMark, now);
  const entry = new __PerformanceMeasure(__perfToken, name, start, duration, __perfDetail(startOrOptions));
  return __perfRecord(entry);
}
// Node's filterBufferMapByNameAndType: a type picks one buffer (an unknown type none), a name
// filters, and the result is in start-time order
function __perfSelect(name, type) {
  let list = Object.values(__perfEntries).flat();
  if (type !== undefined) list = Object.hasOwn(__perfEntries, type) ? [...__perfEntries[type]] : [];
  if (name !== undefined) list = list.filter((entry) => entry.name === name);
  return list.sort((a, b) => a.startTime - b.startTime);
}
function __perfClear(type, name) {
  if (name === undefined) __perfEntries[type] = [];
  else __perfEntries[type] = __perfEntries[type].filter((entry) => entry.name !== name);
}
function __perfClearMarks(name) {
  if (name !== undefined) name = `${name}`;
  if (name === undefined) __perfMarkTimes.clear();
  else __perfMarkTimes.delete(name);
  __perfClear('mark', name);
}
// a new run starts with an empty timeline
function __perfReset() {
  __perfEntries.mark = [];
  __perfEntries.measure = [];
  __perfEntries.resource = [];
  __perfObservers.clear();
  __perfMarkTimes.clear();
}
function __perfMethods(now) {
  return {
    mark(...args) { if (!args.length) throw __perfMissing('name'); return __perfMark(now, args[0], args[1]); },
    measure(...args) { if (!args.length) throw __perfMissing('name'); return __perfMeasure(now, ...args); },
    getEntries() { return __perfSelect(); },
    getEntriesByName(...args) {
      if (!args.length) throw __perfMissing('name');
      return __perfSelect(`${args[0]}`, args[1] === undefined ? undefined : `${args[1]}`);
    },
    getEntriesByType(...args) { if (!args.length) throw __perfMissing('type'); return __perfSelect(undefined, `${args[0]}`); },
    clearMarks(name) { __perfClearMarks(name); },
    markResourceTiming(...args) { return __perfMarkResource(...args); },
    clearResourceTimings(name) { __perfClear('resource', name === undefined ? undefined : `${name}`); },
    setResourceTimingBufferSize() {},
    clearMeasures(name) { __perfClear('measure', name === undefined ? undefined : `${name}`); },
  };
}
// adds the timeline methods `perf` lacks
function __perfInstall(perf) {
  const methods = __perfMethods(() => perf.now());
  for (const key of Object.keys(methods)) {
    if (typeof perf[key] !== 'function') Object.defineProperty(perf, key, { value: methods[key], writable: true, enumerable: false, configurable: true });
  }
}

// ---- perf_hooks.monitorEventLoopDelay ----
// The delays are the gaps between consecutive ticks of a timer on the loop's clock, in
// nanoseconds: the resolution plus whatever held the loop up. The timer is an internal one, as
// Node's is unref'd: it is no pending Timeout and never keeps a run waiting. The statistics come from the
// recorded values themselves, where Node's are an HDR histogram's (3 significant digits).
const __histogramMax = 3.6e12;
const __histogramInt64Max = 9223372036854775807n;
const __histogramToken = Symbol('histogram');
const __histogramRecord = Symbol('record');
const __histogramClear = Symbol('clear');
const __histogramGroups = (values) => {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  return [...counts].sort((a, b) => a[0] - b[0]);
};
// HDR's next percentile to report after `target`
const __histogramNextTarget = (target) => target + 100 / 2 ** (Math.trunc(Math.log2(100 / (100 - target))) + 1);
// HDR's percentile iteration: a (percentile, value) pair per step, then 100 and the maximum
function __histogramTicks(values) {
  const groups = __histogramGroups(values);
  const ticks = [];
  let seen = 0;
  let target = 0;
  for (const [value, count] of groups) {
    seen += count;
    const done = (seen / values.length) * 100;
    if (seen === values.length && target <= done) { ticks.push([target, value]); break; }
    for (; target <= done; target = __histogramNextTarget(target)) ticks.push([target, value]);
  }
  ticks.push([100, groups.length ? groups[groups.length - 1][0] : 0]);
  return ticks;
}
// HDR's value at a percentile: the first value reaching Math.max(1, round(p% of the count))
function __histogramValueAt(values, percentile) {
  const wanted = Math.max(1, Math.trunc((percentile / 100) * values.length + 0.5));
  let seen = 0;
  for (const [value, count] of __histogramGroups(values)) {
    seen += count;
    if (seen >= wanted) return value;
  }
  return 0;
}
function __histogramCheckPercentile(percentile) {
  if (typeof percentile !== 'number') throw __perfBadType('percentile', 'number', percentile);
  if (Number.isNaN(percentile) || percentile <= 0 || percentile > 100) {
    throw __perfFail(RangeError, 'ERR_OUT_OF_RANGE', `The value of "percentile" is out of range. It must be > 0 && <= 100. Received ${percentile}`);
  }
}
const __histogramBig = (value) => BigInt(Math.round(value));
const __Histogram = class Histogram {
  #values = [];
  #exceeds = 0;
  constructor(token) {
    if (token !== __histogramToken) throw __perfFail(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor');
  }
  [__histogramRecord](value) {
    if (value > __histogramMax) this.#exceeds++;
    else this.#values.push(value);
  }
  [__histogramClear]() { this.#values = []; this.#exceeds = 0; }
  get count() { return this.#values.length; }
  get countBigInt() { return BigInt(this.#values.length); }
  get min() { return this.#values.length ? Math.min(...this.#values) : Number(__histogramInt64Max); }
  get minBigInt() { return this.#values.length ? __histogramBig(this.min) : __histogramInt64Max; }
  get max() { return this.#values.length ? Math.max(...this.#values) : 0; }
  get maxBigInt() { return __histogramBig(this.max); }
  get mean() { return this.#values.length ? this.#values.reduce((sum, value) => sum + value, 0) / this.#values.length : NaN; }
  get stddev() {
    const mean = this.mean;
    return this.#values.length ? Math.sqrt(this.#values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / this.#values.length) : NaN;
  }
  get exceeds() { return this.#exceeds; }
  get exceedsBigInt() { return BigInt(this.#exceeds); }
  percentile(percentile) {
    __histogramCheckPercentile(percentile);
    return __histogramValueAt(this.#values, percentile);
  }
  percentileBigInt(percentile) { return __histogramBig(this.percentile(percentile)); }
  get percentiles() { return new Map(__histogramTicks(this.#values)); }
  get percentilesBigInt() { return new Map(__histogramTicks(this.#values).map(([key, value]) => [key, __histogramBig(value)])); }
  reset() { this[__histogramClear](); }
  toJSON() {
    const { count, min, max, mean, exceeds, stddev } = this;
    return { count, min, max, mean, exceeds, stddev, percentiles: Object.fromEntries(this.percentiles) };
  }
  [__inspectCustom](depth, options) {
    if (depth < 0) return this;
    const { min, max, mean, exceeds, stddev, count, percentiles } = this;
    return `Histogram ${__util.inspect({ min, max, mean, exceeds, stddev, count, percentiles }, { ...options, depth: options.depth == null ? null : options.depth - 1 })}`;
  }
};
const __ELDHistogram = class ELDHistogram extends __Histogram {
  #timer = null;
  #last = 0;
  #resolution;
  constructor(token, resolution) { super(token); this.#resolution = resolution; }
  #tick() {
    const now = __loop.elapsed();
    if (this.#last > 0) this[__histogramRecord]((now - this.#last) * 1e6);
    this.#last = now;
    this.#timer = __scheduleInternal(() => this.#tick(), this.#resolution);
  }
  enable() {
    if (this.#timer !== null) return false;
    this.#timer = __scheduleInternal(() => this.#tick(), this.#resolution);
    return true;
  }
  disable() {
    if (this.#timer === null) return false;
    __clearInternal(this.#timer);
    this.#timer = null;
    this.#last = 0;
    return true;
  }
  reset() { super.reset(); this.#last = 0; }
};
function __eldResolution(options) {
  const resolution = options.resolution === undefined ? 10 : options.resolution;
  if (typeof resolution !== 'number') {
    throw __perfFail(TypeError, 'ERR_INVALID_ARG_TYPE', `The "options.resolution" property must be of type number. Received ${__bufferReceived(resolution)}`);
  }
  if (!Number.isInteger(resolution) || resolution < 1 || resolution > Number.MAX_SAFE_INTEGER) {
    throw __perfFail(RangeError, 'ERR_OUT_OF_RANGE', `The value of "options.resolution" is out of range. It must be >= 1 && <= ${Number.MAX_SAFE_INTEGER}. Received ${resolution}`);
  }
  return resolution;
}
function __monitorEventLoopDelay(options = {}) {
  if (options === null || Array.isArray(options) || typeof options !== 'object') throw __perfBadType('options', 'object', options);
  return new __ELDHistogram(__histogramToken, __eldResolution(options));
}
if (typeof globalThis.performance === 'undefined') {
  // now(): ms on the real clock since timeOrigin, the runtime's start (turbo-test#178; it was a
  // constant 0)
  globalThis.performance = { now: () => __loop.elapsed() - __perfOrigin, timeOrigin: __perfOrigin };
}
__perfInstall(globalThis.performance);
for (const type of [__PerformanceEntry, __PerformanceMark, __PerformanceMeasure, __PerformanceResourceTiming, __PerformanceObserver, __PerformanceObserverEntryList]) {
  if (!(type.name in globalThis)) Object.defineProperty(globalThis, type.name, { value: type, writable: true, configurable: true });
}
