// fs.watch receives real OS events from a context-owned native watcher.
function __watchNative(operation, args) {
  const result = JSON.parse(globalThis.__ttFsWatch(operation, JSON.stringify(args)));
  if (result.error) throw Object.assign(new Error(result.error.message), result.error);
  return result.value;
}
// the open watchers, for process.getActiveResourcesInfo
const __fsWatchers = new Set();
class __FSWatcher extends __EventEmitter {
  constructor(path, options) {
    super();
    this._path = path;
    this._encoding = options.encoding || 'utf8';
    if (!['utf8', 'utf-8', 'buffer'].includes(this._encoding)) throw __fsArgumentError('ERR_INVALID_ARG_VALUE', 'Unsupported fs.watch encoding');
    this._id = __watchNative('open', { path, recursive: !!options.recursive });
    // as for a timer: a test run does not wait for a watcher, so only the flag is kept
    this._refed = options.persistent !== false;
    __fsWatchers.add(this);
    this._look = __captureAsyncContext(() => this._poll());
    this._timer = __realTimers.setInterval(this._look, 10);
    const signal = options.signal;
    if (signal) {
      if (signal.aborted) this.close();
      else {
        const abort = () => this.close();
        signal.addEventListener('abort', abort, __abortListenOptions);
        this.once('close', () => signal.removeEventListener('abort', abort));
      }
    }
  }
  _poll() {
    let items;
    try { items = __watchNative('poll', { id: this._id }); }
    catch (error) {
      this.close();
      __deliverHostEvent(() => this.emit('error', error));
      return;
    }
    for (const item of items) {
      if (this._id === null) return;
      const name = item.filename === null || this._encoding !== 'buffer' ? item.filename : Buffer.from(item.filename);
      __deliverHostEvent(() => this.emit('change', item.event, name));
    }
  }
  close() {
    if (this._id === null) return;
    __realTimers.clearInterval(this._timer);
    __watchNative('close', { id: this._id });
    this._id = null;
    __fsWatchers.delete(this);
    __realJobs.queueMicrotask(() => this.emit('close'));
  }
  ref() { this._refed = true; return this; }
  unref() { this._refed = false; return this; }
}
// An event has come in while the drive loop waited.
globalThis.__ttFsWatchPump = () => {
  for (const watcher of [...__fsWatchers]) watcher._look();
  return true;
};
// The native watchers of a file end with it: the next file finds none, and closing one later does
// nothing.
function __fsWatchReset() {
  for (const watcher of __fsWatchers) watcher._id = null;
  __fsWatchers.clear();
}
function __watchSignal(signal) {
  if (signal === undefined) return;
  if (signal === null || typeof signal !== 'object' || !('aborted' in signal)) {
    throw __fsArgumentError('ERR_INVALID_ARG_TYPE', 'The signal option must be an AbortSignal');
  }
}
function __watchOptions(options) {
  if (options == null) return {};
  if (typeof options !== 'object') throw __fsArgumentError('ERR_INVALID_ARG_TYPE', 'options must be a string or object');
  __watchSignal(options.signal);
  return options;
}
function __watch(path, options, listener) {
  if (typeof options === 'function') { listener = options; options = {}; }
  else if (typeof options === 'string') options = { encoding: options };
  options = __watchOptions(options);
  const file = __fsCheckedPath(path, 'filename');
  __fs.statSync(file);
  const watcher = new __FSWatcher(file, options);
  if (listener !== undefined) watcher.on('change', listener);
  return watcher;
}
Object.assign(__fs, { watch: __watch, FSWatcher: __FSWatcher });
