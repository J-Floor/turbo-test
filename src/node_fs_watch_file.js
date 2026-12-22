// ---- fs.watchFile / unwatchFile and fs.promises.watch ----
// A file is looked at every `interval` ms, as libuv's fs poll does: a listener hears the new
// status and the one before it, and zeros for a file that is not there.
const __statWatchers = new Map();
const __statZeros = Array(14).fill(0n);
// as libuv compares them: mode, uid, gid, dev, inode, size, and the times but the access time
const __statCompared = [0, 1, 3, 4, 7, 8, 11, 12, 13];
function __statLook(path) {
  try { return { values: globalThis.__fs_stat(path, false, true), missing: null }; }
  catch (error) { return { values: __statZeros, missing: error.code }; }
}
function __statOf(values, bigint) {
  if (bigint) return new BigIntStats(values);
  const ms = (time) => Number(time / 1000000n) + Number(time % 1000000n) / 1e6;
  return new Stats(values.map((value, at) => (at < 10 ? Number(value) : ms(value))));
}
const __StatWatcher = class StatWatcher extends __EventEmitter {
  #path; #bigint; #timer; #last; #missing;
  constructor(path, { bigint, interval }) {
    super();
    this.#path = path; this.#bigint = Boolean(bigint);
    const first = __statLook(path);
    this.#last = first.values; this.#missing = first.missing;
    this.#timer = __realTimers.setInterval(() => this.#check(), interval);
    // a file that is not there is told once, at the start
    if (first.missing) __realTimers.setImmediate(() => { if (this.#timer !== null) this.#tell(first.values, first.values); });
  }
  #tell(now, before) { this.emit('change', __statOf(now, this.#bigint), __statOf(before, this.#bigint)); }
  #check() {
    const { values, missing } = __statLook(this.#path), before = this.#last;
    const same = missing === this.#missing && (missing !== null || __statCompared.every((at) => values[at] === before[at]));
    this.#missing = missing;
    // while the file is away the last status it had stays the one before
    if (missing === null) this.#last = values;
    if (!same) this.#tell(values, before);
  }
  start() {}
  stop() {
    if (this.#timer === null) return;
    __realTimers.clearInterval(this.#timer);
    this.#timer = null;
    __realJobs.nextTick(() => this.emit('stop'));
  }
  // a run does not stay alive for a watcher the way a Node process does
  ref() { return this; }
  unref() { return this; }
};
const __statWatchPath = (path) => __path.resolve(__fsCheckedPath(path, 'path'));
function __watchFile(path, options, listener) {
  const file = __statWatchPath(path);
  if (options === null || typeof options !== 'object') { listener = options; options = {}; }
  __operatorFunction('listener', listener);
  let watcher = __statWatchers.get(file);
  if (!watcher) {
    const interval = __integerWithin('interval', options.interval === undefined ? 5007 : options.interval, 0, 4294967295);
    watcher = new __StatWatcher(file, { bigint: options.bigint, interval });
    __statWatchers.set(file, watcher);
  }
  watcher.on('change', listener);
  return watcher;
}
function __unwatchFile(path, listener) {
  const file = __statWatchPath(path), watcher = __statWatchers.get(file);
  if (!watcher) return;
  if (typeof listener === 'function') watcher.removeListener('change', listener);
  else watcher.removeAllListeners('change');
  if (watcher.listenerCount('change')) return;
  watcher.stop();
  __statWatchers.delete(file);
}
__runtimeBackendResets.push(() => { for (const watcher of __statWatchers.values()) watcher.stop(); __statWatchers.clear(); });
Object.assign(__fs, { watchFile: __watchFile, unwatchFile: __unwatchFile });
Object.defineProperty(__watchFile, 'name', { value: 'watchFile' });
Object.defineProperty(__unwatchFile, 'name', { value: 'unwatchFile' });

// fs.promises.watch: the events of fs.watch, one by one, until the signal or the caller ends it
async function* __watchEvents(filename, options = {}) {
  const { signal, overflow, maxQueue, ...watched } = __operatorOptions(options);
  if (overflow !== undefined || maxQueue !== undefined) throw __fsArgumentError('ERR_TURBO_UNSUPPORTED_FS_WATCH', 'The overflow and maxQueue options of fs.promises.watch are not supported', Error);
  if (signal?.aborted) throw __eventsAbortError(signal);
  const watcher = __watch(filename, watched);
  try {
    for await (const [eventType, name] of __eventsOn(watcher, 'change', { signal })) yield { eventType, filename: name };
  } finally { watcher.close(); }
}
__fs.promises.watch = __watchEvents;
Object.defineProperty(__watchEvents, 'name', { value: 'watch' });
