// ---- fs.readlink / statfs / utimes / chown, mkdtempDisposable and the async cp ----
// readlink and cp's walk reuse the natives that already exist; statfs, utimes and chown are real
// syscalls (src/fs_handles.rs). Argument checks and error messages follow Node 22.
// mkdtempDisposable (Node 24.4) is only visible with `--node-features 24` (turbo-test#453).
const __fsReceivedNumber = (value) => {
  if (!Number.isInteger(value) || Math.abs(value) <= 2 ** 32) return String(value);
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '_');
};
// Node's validateInteger(value, name, min, max)
const __fsInteger = (value, name, min, max) => {
  if (typeof value !== 'number') throw __fsArgumentError('ERR_INVALID_ARG_TYPE', `The "${name}" argument must be of type number.` + __usageReceived(value));
  if (!Number.isInteger(value)) throw __fsArgumentError('ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be an integer. Received ${value}`, RangeError);
  if (value < min || value > max) throw __fsArgumentError('ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be >= ${min} && <= ${max}. Received ${__fsReceivedNumber(value)}`, RangeError);
  return value;
};
// Node's toUnixTimestamp: seconds, numeric strings and Dates; a negative number is now, an
// Invalid Date is NaN (which the native layer reports as EINVAL)
const __fsTime = (time, name = 'time') => {
  if (typeof time === 'string' && +time == time) return +time;
  if (Number.isFinite(time)) return time < 0 ? Date.now() / 1000 : time;
  if (time instanceof Date) return time.getTime() / 1000;
  throw __fsArgumentError('ERR_INVALID_ARG_TYPE', `The "${name}" argument must be an instance of Date or an Time in seconds.` + __usageReceived(time));
};
const __fsOwner = (value, name) => __fsInteger(value, name, -1, 4294967295);
const __utimesWith = (nofollow) => (p, atime, mtime) => {
  const path = __fsCheckedPath(p, 'path');
  __fsNative('__fs_utimes', 'utimes')(path, __fsTime(atime), __fsTime(mtime), nofollow);
};
const __futimesSync = (fd, atime, mtime) => {
  const checked = __fdChecked(fd);
  __fsNative('__fs_futimes', 'futimes')(checked, __fsTime(atime, 'atime'), __fsTime(mtime, 'mtime'));
};
const __chownWith = (nofollow) => (p, uid, gid) => {
  const path = __fsCheckedPath(p, 'path');
  __fsNative('__fs_chown', 'chown')(path, __fsOwner(uid, 'uid'), __fsOwner(gid, 'gid'), nofollow);
};
const __fchownSync = (fd, uid, gid) => {
  const checked = __fdChecked(fd);
  __fsNative('__fs_fchown', 'fchown')(checked, __fsOwner(uid, 'uid'), __fsOwner(gid, 'gid'));
};
const __utimesSync = __utimesWith(false), __lutimesSync = __utimesWith(true);
const __chownSync = __chownWith(false), __lchownSync = __chownWith(true);

const __readlinkEncoding = (options) => {
  __tempOptions(options);
  const encoding = __encodingOf(options) || 'utf8';
  if (encoding === 'buffer' || (typeof encoding === 'string' && __hashEncoding(encoding))) return encoding;
  throw __fsArgumentError('ERR_INVALID_ARG_VALUE', `The argument 'encoding' is invalid encoding. Received '${encoding}'`);
};
// fs.promises.readlink names its path argument 'oldPath', as Node does
const __readlinkNamed = (name) => (p, options) => {
  const path = __fsCheckedPath(p, name), encoding = __readlinkEncoding(options);
  const target = globalThis.__fs_readlink(path);
  if (encoding === 'utf8' || encoding === 'utf-8') return target;
  return encoding === 'buffer' ? Buffer.from(target) : __hashOutput(Buffer.from(target), encoding);
};
const __readlinkSync = __readlinkNamed('path'), __readlinkPromised = __readlinkNamed('oldPath');

// fs.statfs: the seven fields of Node 22's StatFs, numbers or (with { bigint: true }) BigInts
const __statFsFields = ['type', 'bsize', 'blocks', 'bfree', 'bavail', 'files', 'ffree'];
class StatFs {
  constructor(values, bigint) {
    __statFsFields.forEach((name, index) => { this[name] = bigint ? BigInt(values[index]) : values[index]; });
  }
}
const __statfsSync = (p, options) => {
  const values = __fsNative('__fs_statfs', 'statfs')(__fsCheckedPath(p, 'path'));
  return new StatFs(values, !!(options && options.bigint));
};

// FileHandle.utimes / chown over the descriptor calls
const __handleFd = (handle, syscall) => {
  if (handle.fd < 0) throw __fileClosed(syscall);
  return handle.fd;
};
Object.assign(FileHandle.prototype, {
  async utimes(atime, mtime) { __futimesSync(__handleFd(this, 'futime'), atime, mtime); },
  async chown(uid, gid) { __fchownSync(__handleFd(this, 'fchown'), uid, gid); },
});

// mkdtempDisposable (Node 24.4): { path, remove, [Symbol.dispose] }; remove is idempotent
const __mkdtempDisposableSync = (prefix, options) => {
  const path = __mkdtempSync(prefix, options);
  // Node resolves against the working directory; the prefix is normally absolute already
  const full = /^(?:[A-Za-z]:)?[\\/]/.test(String(path)) ? String(path) : __path.join(process.cwd(), String(path));
  let removed = false;
  const remove = () => {
    if (removed) return;
    __rm(full, { recursive: true, force: true });
    removed = true;
  };
  return { path, remove, [Symbol.dispose]: remove };
};
const __mkdtempDisposable = async (prefix, options) => {
  const { path, remove } = __mkdtempDisposableSync(prefix, options);
  const removeLater = async () => remove();
  return { path, remove: removeLater, [Symbol.asyncDispose]: removeLater };
};
const __sinceNode = (version, value) => ({ enumerable: true, configurable: true, get: () => (globalThis.__ttNodeFeatures >= version ? value : undefined) });

// the async cp: its own walker, so the filter runs per entry while the copy goes on (the parent
// exists and the earlier siblings are copied before a child's filter is called), as in Node
async function __cpEntryAsync(source, destination, options, ancestors, top) {
  if (options.filter !== undefined && !(await options.filter(source, destination))) return;
  const stats = __cpCheckPaths(source, destination, options);
  if (top) __cpCheckParents(source, stats.srcStat, destination);
  await __cpDispatch(source, destination, options, ancestors, stats, __cpCheckedDirectoryAsync);
}
async function __cpDirectoryAsync(source, destination, options, ancestors, stats) {
  const created = __cpPrepareDirectory(source, destination, options, stats.destStat);
  for (const name of __readdir(source)) await __cpEntryAsync(__path.join(source, name), __path.join(destination, name), options, ancestors, false);
  __cpFinishDirectory(destination, stats.srcStat, created);
}
async function __cpCheckedDirectoryAsync(source, destination, options, ancestors, stats) {
  const real = __cpEnter(source, destination, ancestors);
  try { await __cpDirectoryAsync(source, destination, options, ancestors, stats); } finally { ancestors.delete(real); }
}
async function __cpRun({ src, dest, opts }) {
  await __cpEntryAsync(src, dest, opts, new Set(), true);
}
// Node validates the options and paths in the call: they throw, only the copy is asynchronous
async function __cpAsync(source, destination, options) { await __cpRun(__cpArguments(source, destination, options)); }
function __cpCallback(source, destination, options, callback) {
  if (typeof options === 'function') { callback = options; options = undefined; }
  const done = __fsCallbackArg([callback]);
  const args = __cpArguments(source, destination, options);
  __cpRun(args).then(() => __fsLater(done, [null, undefined]), (error) => __fsLater(done, [error]));
}

Object.assign(__fs, {
  readlinkSync: __readlinkSync, statfsSync: __statfsSync, utimesSync: __utimesSync, lutimesSync: __lutimesSync,
  futimesSync: __futimesSync, chownSync: __chownSync, lchownSync: __lchownSync, fchownSync: __fchownSync, cp: __cpCallback,
});
Object.assign(__fs.promises, {
  readlink: __promised(__readlinkPromised), statfs: __promised(__statfsSync), utimes: __promised(__utimesSync),
  lutimes: __promised(__lutimesSync), chown: __promised(__chownSync), lchown: __promised(__lchownSync), cp: __cpAsync,
});
Object.defineProperty(__fs, 'mkdtempDisposableSync', __sinceNode(24, __mkdtempDisposableSync));
Object.defineProperty(__fs.promises, 'mkdtempDisposable', __sinceNode(24, __mkdtempDisposable));

// writeFile / appendFile with a `flag`, `flush` or a non-UTF-8 `encoding` go through a descriptor
// (open, write every byte, fsync, close); the plain call stays one native call
const __isUtf8 = (encoding) => encoding === undefined || encoding === null || encoding === 'utf8' || encoding === 'utf-8';
function __writeNeedsFd(options) {
  if (typeof options === 'string') return !__isUtf8(options);
  if (options === null || typeof options !== 'object') return false;
  return options.flag !== undefined || options.flush !== undefined || !__isUtf8(options.encoding);
}
function __writeFlush(options) {
  if (options.flush === undefined || typeof options.flush === 'boolean') return options.flush;
  throw __fsArgumentError('ERR_INVALID_ARG_TYPE', 'The "options.flush" property must be of type boolean.' + __usageReceived(options.flush));
}
function __writeThroughFd(p, data, append, options) {
  const opts = typeof options === 'string' ? { encoding: options } : options;
  const flush = __writeFlush(opts);
  const fd = __openSync(p, opts.flag === undefined ? (append ? 'a' : 'w') : opts.flag, opts.mode);
  try {
    __fdWriteAll(fd, ArrayBuffer.isView(data) ? data : String(data), opts);
    if (flush) __fdOp('fsync', fd);
  } finally { __fs.closeSync(fd); }
}
