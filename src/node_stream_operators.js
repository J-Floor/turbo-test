// ---- Readable's map, filter, forEach, toArray, some, find, every, flatMap, drop, take, reduce ----
// Node's semantics (lib/internal/streams/operators.js): the results keep the source's order, up
// to `concurrency` calls run at once, and the ones that return a stream return it lazily.
const __operatorSkip = Symbol('skip');
const __operatorEnd = Symbol('end');
const __operatorAbort = (signal) => { if (signal?.aborted) throw __eventsAbortError(); };
function __operatorFunction(name, value) {
  if (typeof value !== 'function') throw __usageTypeError(name, 'argument', 'function', value);
}
function __operatorOptions(options) {
  if (options == null) return {};
  if (typeof options !== 'object' || Array.isArray(options)) throw __usageTypeError('options', 'argument', 'object', options);
  __validateAbortSignal(options.signal ?? undefined, 'options.signal');
  return options;
}
// long whole numbers as Node writes them: 4_294_967_297
function __rangeReceived(value) {
  const whole = typeof value === 'bigint' || Number.isInteger(value);
  if (!whole || (value <= 4294967296 && value >= -4294967296)) return __util.inspect(value);
  return String(value).replace(/\B(?=(\d{3})+$)/g, '_') + (typeof value === 'bigint' ? 'n' : '');
}
const __outOfRange = (name, wanted, value) => __codecError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be ${wanted}. Received ${__rangeReceived(value)}`);
function __integerWithin(name, value, min, max) {
  if (typeof value !== 'number') throw __usageTypeError(name, name.includes('.') ? 'property' : 'argument', 'number', value);
  const whole = Number.isInteger(value);
  if (whole && value >= min && value <= max) return value;
  throw __outOfRange(name, whole ? `>= ${min} && <= ${max}` : 'an integer', value);
}
function __mapPlan(fn, options) {
  __operatorFunction('fn', fn);
  const { signal, concurrency: calls, highWaterMark: ahead } = __operatorOptions(options);
  const concurrency = __integerWithin('options.concurrency', calls == null ? 1 : Math.floor(calls), 1, Number.MAX_SAFE_INTEGER);
  const waiting = __integerWithin('options.highWaterMark', ahead == null ? concurrency - 1 : Math.floor(ahead), 0, Number.MAX_SAFE_INTEGER);
  return { fn, concurrency, room: waiting + concurrency, signal: __abortSignalAny(signal ? [signal] : []) };
}
// One map(): `pump` reads the source and calls `fn`, `values` gives the results in order.
class __MapRun {
  constructor(source, plan) {
    Object.assign(this, plan, { source, queue: [], running: 0, done: false, next: null, resume: null });
  }
  wake(name) { const wake = this[name]; this[name] = null; if (wake) wake(); }
  sleep(name) { return new Promise((resolve) => { this[name] = resolve; }); }
  full() { return this.queue.length >= this.room || this.running >= this.concurrency; }
  settle(failed) {
    this.running--;
    if (failed) this.done = true;
    this.proceed();
  }
  proceed() { if (!this.done && !this.full()) this.wake('resume'); }
  async call(value) { return this.fn(value, { signal: this.signal }); }
  add(result) {
    this.running++;
    result.then(() => this.settle(false), () => this.settle(true));
    this.queue.push(result);
    this.wake('next');
  }
  async pump() {
    try {
      for await (const value of this.source) {
        if (this.done) return;
        __operatorAbort(this.signal);
        this.add(this.call(value));
        if (!this.done && this.full()) await this.sleep('resume');
      }
      this.queue.push(__operatorEnd);
    } catch (error) { this.add(Promise.reject(error)); }
    finally { this.done = true; this.wake('next'); }
  }
  async* values() {
    this.pump();
    try {
      while (true) {
        if (!this.queue.length) await this.sleep('next');
        const value = await this.queue[0];
        if (value === __operatorEnd) return;
        __operatorAbort(this.signal);
        if (value !== __operatorSkip) yield value;
        this.queue.shift();
        this.proceed();
      }
    } finally { this.done = true; this.wake('resume'); }
  }
}
const __mapValues = (source, fn, options) => new __MapRun(source, __mapPlan(fn, options)).values();
function __filterValues(source, fn, options) {
  __operatorFunction('fn', fn);
  return __mapValues(source, async (value, given) => ((await fn(value, given)) ? value : __operatorSkip), options);
}
async function* __flatten(lists) { for await (const list of lists) yield* list; }
function __operatorCount(value) {
  const count = Number(value);
  if (count < 0) throw __outOfRange('number', '>= 0', count);
  return count || 0;
}
async function* __dropValues(source, count, signal) {
  __operatorAbort(signal);
  for await (const value of source) {
    __operatorAbort(signal);
    if (count-- <= 0) yield value;
  }
}
async function* __takeValues(source, count, signal) {
  __operatorAbort(signal);
  for await (const value of source) {
    __operatorAbort(signal);
    if (count-- > 0) yield value;
    // no further item is asked of a source whose last one is taken
    if (count <= 0) return;
  }
}
function __counted(values) {
  return function (number, options) {
    const { signal } = __operatorOptions(options);
    return values(this, __operatorCount(number), signal);
  };
}
async function __toArray(source, options) {
  const { signal } = __operatorOptions(options), values = [];
  for await (const value of source) {
    if (signal?.aborted) throw __eventsAbortError(signal);
    values.push(value);
  }
  return values;
}
async function __findValue(source, fn, options) {
  for await (const value of __filterValues(source, fn, options)) return { value };
  return undefined;
}
function __everyValue(source, fn, options) {
  __operatorFunction('fn', fn);
  return __findValue(source, async (...args) => !(await fn(...args)), options).then((found) => !found);
}
async function __forEachValue(source, fn, options) {
  __operatorFunction('fn', fn);
  const skipped = __mapValues(source, async (...args) => { await fn(...args); return __operatorSkip; }, options);
  for await (const none of skipped) void none;
}
async function __reduceStart(source, signal) {
  if (!signal?.aborted) return;
  const error = __eventsAbortError(signal);
  source.once('error', () => {}); // the caller gets it
  await __finishedPromise(source.destroy(error)).catch((failure) => { if (failure !== error) throw failure; });
  throw error;
}
async function __reduceValues(source, reducer, options, state) {
  const signal = options.signal, controller = new globalThis.AbortController();
  if (signal) signal.addEventListener('abort', () => controller.abort(), __abortListenOptions);
  try {
    for await (const value of source) {
      __operatorAbort(signal);
      state.value = state.any ? await reducer(state.value, value, { signal: controller.signal }) : value;
      state.any = true;
    }
  } finally { controller.abort(); }
  if (!state.any) throw __codecError(TypeError, 'ERR_MISSING_ARGS', 'Reduce of an empty stream requires an initial value');
  return state.value;
}
async function __reduceStream(source, args) {
  __operatorFunction('reducer', args[0]);
  const options = __operatorOptions(args[2]);
  await __reduceStart(source, options.signal);
  return __reduceValues(source, args[0], options, { any: args.length > 1, value: args[1] });
}
const __streamOperators = {
  drop: __counted(__dropValues),
  filter(fn, options) { return __filterValues(this, fn, options); },
  flatMap(fn, options) { return __flatten(__mapValues(this, fn, options)); },
  map(fn, options) { return __mapValues(this, fn, options); },
  take: __counted(__takeValues),
};
const __promiseOperators = {
  every(fn, options) { return __everyValue(this, fn, options); },
  forEach(fn, options) { return __forEachValue(this, fn, options); },
  reduce(...args) { return __reduceStream(this, args); },
  toArray(options) { return __toArray(this, options); },
  some(fn, options) { return __findValue(this, fn, options).then(Boolean); },
  find(fn, options) { return __findValue(this, fn, options).then((found) => found?.value); },
};
function __installOperators(operators, finish) {
  for (const [name, operator] of Object.entries(operators)) {
    const method = function (...args) {
      if (new.target) throw __codecError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor');
      return finish(operator, this, args);
    };
    Object.defineProperties(method, { name: { value: name }, length: { value: name === 'toArray' ? 1 : 2 } });
    Object.defineProperty(__Readable.prototype, name, { value: method, writable: true, enumerable: false, configurable: true });
  }
}
__installOperators(__streamOperators, (operator, stream, args) => __readableFrom(operator.apply(stream, args), { highWaterMark: 1 }));
// a bad argument rejects, as every other failure
__installOperators(__promiseOperators, async (operator, stream, args) => operator.apply(stream, args));
