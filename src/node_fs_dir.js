// ---- fs.opendir (Node 12.12) ----
// fs.opendirSync / fs.opendir / fs.promises.opendir and fs.Dir: a directory read once, at the
// first entry asked for, then handed out entry by entry as Dirents (in readdir's order). Dir has readSync /
// read([cb]) / closeSync / close([cb]) / path / entries / [Symbol.asyncIterator] / [Symbol.dispose] /
// [Symbol.asyncDispose]; a closed Dir throws ERR_DIR_CLOSED.
const __dirClosed = () => Object.assign(new Error('Directory handle was closed'), { code: 'ERR_DIR_CLOSED' });
// call `operation` as a promise, or as a callback form (callback after the current tick)
const __dirCall = (operation, callback, shape) => {
  if (callback === undefined) return __promised(operation)();
  __fsLater(__fsCallbackArg([callback]), __fsSettle(operation, shape));
};
class Dir {
  #path;
  #list;
  #entries;
  #next = 0;
  #closed = false;
  constructor(path, list) { this.#path = path; this.#list = list; }
  get path() { return this.#path; }
  readSync() {
    if (this.#closed) throw __dirClosed();
    this.#entries ??= this.#list();
    return this.#next < this.#entries.length ? this.#entries[this.#next++] : null;
  }
  read(callback) { return __dirCall(() => this.readSync(), callback, __cbValue); }
  closeSync() {
    if (this.#closed) throw __dirClosed();
    this.#closed = true;
  }
  close(callback) {
    if (this.#closed && typeof callback === 'function') __fsLater(callback, [__dirClosed()]);
    else return __dirCall(() => this.closeSync(), callback, __cbNone);
  }
  // `using` (Node 22.17) closes one that is still open
  [Symbol.dispose]() { if (!this.#closed) this.closeSync(); }
  async [Symbol.asyncDispose]() { if (!this.#closed) await this.close(); }
  async *entries() {
    try {
      for (let entry = await this.read(); entry !== null; entry = await this.read()) yield entry;
    } finally {
      this.closeSync();
    }
  }
}
// one function under both names, as in Node
Object.defineProperty(Dir.prototype, Symbol.asyncIterator, { value: Dir.prototype.entries, writable: true, configurable: true });
const __dirBufferSize = (size) => {
  if (size === undefined) return;
  if (typeof size !== 'number') throw __fsArgumentError('ERR_INVALID_ARG_TYPE', 'The "options.bufferSize" property must be of type number.' + __usageReceived(size));
  if (!Number.isInteger(size) || size < 1 || size > 4294967295) throw __fsArgumentError('ERR_OUT_OF_RANGE', `The value of "options.bufferSize" is out of range. It must be >= 1 && <= 4294967295. Received ${size}`, RangeError);
};
// The folder as it is at the first read. Node holds a descriptor and this the path, so of a folder that is
// not at the path any more it is what the folder held at the opening. A recursive Dir reads the path then.
const __dirIdentity = (path) => { const { dev, ino } = __fs.statSync(path); return `${dev}:${ino}`; };
const __dirIsStill = (path, identity) => { try { return __dirIdentity(path) === identity; } catch { return false; } };
function __dirReader(path, recursive, named) {
  const names = globalThis.__fs_readdir(path, 'opendir', named), identity = __dirIdentity(path);
  if (recursive) return () => __dirWalk(path);
  return () => (__dirIsStill(path, identity) ? globalThis.__fs_readdir(path, 'opendir') : names).map(([name, type]) => new Dirent(name, type, path));
}
// every folder below `path` too, but not what a link leads to
function __dirWalk(path) {
  const entries = [], folders = [path];
  for (const folder of folders) {
    for (const [name, type] of globalThis.__fs_readdir(folder, 'opendir', true)) {
      const entry = new Dirent(name, type, folder);
      entries.push(entry);
      if (entry.isDirectory()) folders.push(__path.join(folder, name));
    }
  }
  return entries;
}
const __opendir = (p, options, named) => {
  const path = __fsCheckedPath(p, 'path');
  const opts = typeof options === 'object' && options !== null ? options : {};
  __dirBufferSize(opts.bufferSize);
  return new Dir(path, __dirReader(path, opts.recursive === true, named));
};
const __opendirSync = (p, options) => __opendir(p, options, false);
const __opendirNamed = (p, options) => __opendir(p, options, true); // for the async forms
Object.assign(__fs, { Dir, opendirSync: __opendirSync });
__fs.promises.opendir = __promised(__opendirNamed);
