// fs.watch receives the events of the system: an event ends the wait of the drive loop, which then
// hands over all there are, in their order. No watcher has a timer; a development server watches
// thousands of files.
function __watchNative(operation, args = {}, given = undefined) {
  const result = JSON.parse(globalThis.__ttFsWatch(operation, JSON.stringify(args)));
  if (!result.error) return result.value;
  const { code, errno, message } = result.error;
  const text = code === 'ENOSPC' ? 'System limit for number of file watchers reached' : message;
  throw Object.assign(new Error(`${code}: ${text}, watch '${given}'`), { errno, code, syscall: 'watch', path: given, filename: given });
}
// The open watchers by the key of their native watch. Those of one file share it.
const __fsWatchers = new Map();
// A path with a character for each byte, as the native half takes and gives names.
const __watchPath = (path) => Buffer.from(globalThis.__ttPathBytes(path)).toString('latin1');
// Node reports a name in the encoding asked for; 'path' is the form of the runtime's own paths.
function __watchedName(name, encoding) {
  if (name === null) return null;
  const bytes = Buffer.from(name, 'latin1');
  if (encoding === 'path') return globalThis.__ttPathOfBytes(bytes);
  return encoding === 'buffer' ? bytes : __hashOutput(bytes, encoding);
}
const __FSWatcher = class FSWatcher extends __EventEmitter {
  constructor(path, options) {
    super();
    this._encoding = options.encoding || 'utf8';
    this._ignored = options.ignored;
    this._key = this._open(path, options);
    if (this._key === null) return;
    // as for a timer: a test run does not wait for a watcher, so only the flag is kept
    this._refed = options.persistent !== false;
    if (!__fsWatchers.has(this._key)) __fsWatchers.set(this._key, new Set());
    __fsWatchers.get(this._key).add(this);
    this._hear = __captureAsyncContext((kind, name) => this._tell(kind, name));
  }
  // null for a file that need not be there; such a watcher has nothing to close
  _open(path, { recursive, throwIfNoEntry }) {
    // the system is asked for `path`, and events and errors name the path as it was given
    const args = { path: __watchPath(__fsPath(path)), given: __watchPath(path), recursive: Boolean(recursive) };
    try { return __watchNative('open', args, path); } catch (error) {
      if (error.code === 'ENOENT' && throwIfNoEntry !== undefined && !throwIfNoEntry) return null;
      throw error;
    }
  }
  _tell(kind, name) {
    if (kind !== 'error') return this._change(kind, __watchedName(name, this._encoding));
    this._release();
    __deliverHostEvent(() => this.emit('error', new Error(name)));
  }
  _change(kind, name) {
    __deliverHostEvent(() => { if (name === null || !this._ignored?.(name)) this.emit('change', kind, name); });
  }
  _release() {
    const key = this._key, sharing = __fsWatchers.get(key);
    this._key = null;
    sharing.delete(this);
    if (sharing.size) return;
    __fsWatchers.delete(key);
    __watchNative('close', { key });
  }
  close() {
    if (this._key === null) return;
    this._release();
    __realJobs.nextTick(() => this.emit('close'));
  }
  ref() { this._refed = true; return this; }
  unref() { this._refed = false; return this; }
};
globalThis.__ttFsWatchPump = () => {
  for (const [key, kind, name] of __watchNative('read')) {
    // a listener can close a watcher, and open one that hears only what comes later
    for (const watcher of [...(__fsWatchers.get(key) ?? [])]) if (watcher._key === key) watcher._hear(kind, name);
  }
  return true;
};
// The native watches of a file end with it: the next file finds none, and closing one later does
// nothing.
function __fsWatchReset() {
  for (const sharing of __fsWatchers.values()) for (const watcher of sharing) watcher._key = null;
  __fsWatchers.clear();
}
// `recursive` where the system watches single folders (Linux). As Node does it: a watcher for each
// folder and symbolic link, and a look at the file system to tell what an event is about.
const __FolderTreeWatcher = class FSWatcher extends __EventEmitter {
  #root; #persistent; #ignored; #signal; #closed = false; #watchers = new Map(); #links = new Set();
  #known = new Set(); // every path below the root that has been told, or was there at the start
  #inside = new Map(); // the known paths right in a folder
  constructor(path, options) {
    super();
    this.#root = __path.resolve(__fsPath(path));
    this.#persistent = options.persistent;
    this.#ignored = options.ignored;
    this.#signal = options.signal;
    try { this.#start(); } catch (error) {
      if (options.throwIfNoEntry === false && error.code === 'ENOENT') return;
      this.close();
      throw Object.assign(error, { filename: this.#root });
    }
  }
  #start() {
    if (__fs.statSync(this.#root).isDirectory()) this.#scan(this.#root, true);
    else this.#watchRootFile();
  }
  #tell(kind, file) { this.emit('change', kind, __fsNamed(__path.relative(this.#root, file))); }
  #gone(file) { return __fs.statSync(file, { throwIfNoEntry: false }) === undefined; }
  // false when there is nothing to watch any more
  #watch(file, listener) {
    if (this.#closed) return false;
    if (this.#watchers.has(file)) return true;
    try {
      const watcher = new __FSWatcher(file, { persistent: this.#persistent, encoding: 'path' });
      watcher.on('change', (kind, name) => { if (!this.#closed) listener(name); });
      this.#watchers.set(file, watcher);
      return true;
    } catch (error) {
      if (error.code === 'ENOENT' && file !== this.#root) return false;
      throw error;
    }
  }
  #learn(file) {
    this.#known.add(file);
    const folder = __path.dirname(file);
    if (!this.#inside.has(folder)) this.#inside.set(folder, new Set());
    this.#inside.get(folder).add(file);
  }
  // Drops `file` and all that is known below it.
  #forget(file) {
    this.#inside.get(__path.dirname(file))?.delete(file);
    const gone = [file];
    // the list grows as it is walked
    for (const path of gone) {
      for (const entry of this.#inside.get(path) ?? []) gone.push(entry);
      this.#watchers.get(path)?.close();
      for (const kept of [this.#watchers, this.#known, this.#links, this.#inside]) kept.delete(path);
    }
  }
  #skips(file) { return this.#known.has(file) || this.#ignored?.(__fsNamed(__path.relative(this.#root, file))); }
  #entriesOf(folder, first) {
    try { return __readdirEntries(folder).map(([name, type]) => new Dirent(name, type, folder)); } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') { this.emit('error', error); return []; }
      if (first && folder === this.#root) throw error;
      if (!first) this.#tell('rename', folder);
      this.#forget(folder);
      return [];
    }
  }
  // Watches `folder`, and tells of what is new in it, but for the first time.
  #scan(folder, first) {
    if (!this.#watch(folder, (name) => this.#folderEvent(folder, name))) return this.#forget(folder);
    for (const entry of this.#entriesOf(folder, first)) {
      if (this.#closed) return undefined;
      const file = __path.join(folder, entry.name);
      if (!this.#skips(file)) this.#add(file, entry, first);
    }
    return undefined;
  }
  // `entry` is a Dirent or the status of `file`.
  #add(file, entry, first) {
    this.#learn(file);
    if (!first) this.#tell('rename', file);
    if (entry.isDirectory()) return this.#scan(file, first);
    if (!entry.isSymbolicLink()) return undefined;
    // a change of what a link leads to is a 'rename' of the link
    this.#links.add(file);
    if (!this.#watch(file, () => this.#tell('rename', file))) this.#forget(file);
    return undefined;
  }
  #folderEvent(folder, name) {
    // an event of the folder itself has its own name, which leads to no entry
    const file = __path.join(folder, name);
    if (this.#known.has(file)) return this.#entryEvent(file);
    if (this.#skips(file)) return undefined;
    const entry = __fs.lstatSync(file, { throwIfNoEntry: false });
    if (entry) return this.#add(file, entry, false);
    if (folder !== this.#root || !this.#gone(folder)) return undefined;
    this.#tell('rename', folder);
    return this.#forget(folder);
  }
  #entryEvent(file) {
    const status = __fs.statSync(file, { throwIfNoEntry: false });
    if (!status) { this.#tell('rename', file); return this.#forget(file); }
    if (this.#links.has(file)) return this.#tell('rename', file);
    return status.isDirectory() ? this.#scan(file, false) : this.#tell('change', file);
  }
  #watchRootFile() {
    const file = this.#root;
    this.#learn(file);
    this.#watch(file, () => {
      if (!this.#gone(file)) return this.emit('change', 'change', __fsNamed(__path.basename(file)));
      this.#tell('rename', file);
      return this.#forget(file);
    });
  }
  close() {
    if (this.#closed) return;
    this.#closed = true;
    for (const watcher of this.#watchers.values()) watcher.close();
    for (const kept of [this.#watchers, this.#known, this.#links, this.#inside]) kept.clear();
    this.emit('close');
  }
  ref() { for (const watcher of this.#watchers.values()) watcher.ref(); return this; }
  unref() { for (const watcher of this.#watchers.values()) watcher.unref(); return this; }
  #nextEvent() {
    const signal = this.#signal;
    return new Promise((resolve, reject) => {
      const abort = () => { this.close(); reject(__eventsAbortError(signal)); };
      if (signal?.aborted) { abort(); return; }
      signal?.addEventListener('abort', abort, __abortListenOptions);
      this.once('change', (eventType, filename) => {
        signal?.removeEventListener('abort', abort);
        resolve({ __proto__: null, value: { eventType, filename } });
      });
    });
  }
  // the next event after each call; one that comes in between is lost, in Node too
  [Symbol.asyncIterator]() {
    const over = { __proto__: null, done: true };
    return {
      next: () => (this.#closed ? over : this.#nextEvent()),
      return: () => { this.close(); return over; },
      [Symbol.asyncIterator]() { return this; },
    };
  }
};
// The `ignore` option: glob patterns, regular expressions and functions of the name.
function __watchIgnores(ignore, name) {
  if (typeof ignore === 'function' || ignore instanceof RegExp) return;
  if (typeof ignore !== 'string') throw __fsArgumentError('ERR_INVALID_ARG_TYPE', `The "${name}" property must be one of type string or function or an instance of RegExp.${__usageReceived(ignore)}`);
  if (!ignore) throw __fsArgumentError('ERR_INVALID_ARG_VALUE', `The property '${name}' must be a non-empty string. Received ''`);
}
function __watchIgnored(ignore) {
  if (ignore == null) return undefined;
  if (Array.isArray(ignore)) ignore.forEach((one, at) => __watchIgnores(one, `options.ignore[${at}]`));
  else __watchIgnores(ignore, 'options.ignore');
  const tests = [ignore].flat().map((one) => {
    if (typeof one === 'function') return one;
    if (typeof one !== 'string') return (name) => one.exec(String(name)) !== null;
    // a pattern without a slash is for the last part of the name
    return (name) => __path.matchesGlob(one.includes('/') ? String(name) : __path.basename(String(name)), one);
  });
  return (name) => tests.some((matches) => matches(name));
}
// Node looks at the types of these only for a recursive watcher that is its own.
function __watchFlags(options) {
  if (!options.recursive) return;
  for (const name of ['recursive', 'persistent', 'throwIfNoEntry']) {
    const value = options[name];
    if (value != null && typeof value !== 'boolean') throw __usageTypeError(`options.${name}`, 'property', 'boolean', value);
  }
}
function __watchSignal(signal) {
  if (signal === undefined) return;
  if (signal === null || typeof signal !== 'object' || !('aborted' in signal)) {
    throw __fsArgumentError('ERR_INVALID_ARG_TYPE', 'The signal option must be an AbortSignal');
  }
}
function __watchEncoding({ encoding }) {
  if (!encoding || encoding === 'buffer' || (typeof encoding === 'string' && __hashEncoding(encoding))) return;
  throw __fsArgumentError('ERR_INVALID_ARG_VALUE', `The argument 'encoding' is invalid encoding. Received '${encoding}'`);
}
function __watchUntil(signal, watcher) {
  if (!signal) return;
  const abort = () => watcher.close();
  if (signal.aborted) { __realJobs.nextTick(abort); return; }
  signal.addEventListener('abort', abort, __abortListenOptions);
  watcher.once('close', () => signal.removeEventListener('abort', abort));
}
function __watchOptions(options) {
  if (options == null) return {};
  if (typeof options !== 'object') throw __fsArgumentError('ERR_INVALID_ARG_TYPE', 'options must be a string or object');
  __watchEncoding(options);
  __watchSignal(options.signal);
  __watchFlags(options);
  return { ...options, ignored: __watchIgnored(options.ignore) };
}
function __watch(path, options, listener) {
  if (typeof options === 'function') { listener = options; options = {}; }
  else if (typeof options === 'string') options = { encoding: options };
  options = __watchOptions(options);
  __fsCheckedPath(path, 'filename');
  const file = __fsPathValue(path);
  const Watcher = options.recursive && !__watchNative('recursive') ? __FolderTreeWatcher : __FSWatcher;
  const watcher = new Watcher(file, options);
  if (listener !== undefined) watcher.on('change', listener);
  __watchUntil(options.signal, watcher);
  return watcher;
}
Object.assign(__fs, { watch: __watch, FSWatcher: __FSWatcher });
