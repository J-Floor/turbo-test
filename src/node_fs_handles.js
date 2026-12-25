// ---- fs access / chmod / rename / open + FileHandle (turbo-test#420) ----
// Real syscalls through the natives in src/fs_handles.rs, failing with Node's errors; the
// argument checks and FileHandle's closed state live here. The descriptor natives exist on unix
// hosts only: elsewhere these calls report ERR_FEATURE_UNAVAILABLE_ON_PLATFORM.
const __fsNative = (name, api) => {
  const native = globalThis[name];
  if (typeof native === 'function') return native;
  throw Object.assign(new Error(`fs.${api} is not supported by turbo-test on this platform`), { code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' });
};
const __fsAccessMode = (mode) => {
  if (mode === undefined) return 0;
  if (typeof mode !== 'number') throw __fsArgumentError('ERR_INVALID_ARG_TYPE', 'The "mode" argument must be of type number');
  if (!Number.isInteger(mode) || mode < 0 || mode > 7) throw __fsArgumentError('ERR_OUT_OF_RANGE', `The value of "mode" is out of range. It must be an integer >= 0 && <= 7. Received ${mode}`, RangeError);
  return mode;
};
// Node's parseFileMode: a uint32, or a string of octal digits
const __fsOctalMode = (mode, name) => {
  if (/^[0-7]+$/.test(mode)) return parseInt(mode, 8);
  throw __fsArgumentError('ERR_INVALID_ARG_VALUE', `The argument '${name}' must be a 32-bit unsigned integer or an octal string. Received '${mode}'`);
};
const __fsFileMode = (mode, name, fallback) => {
  if (mode === undefined || mode === null) return fallback;
  if (typeof mode === 'string') return __fsOctalMode(mode, name);
  if (!Number.isInteger(mode) || mode < 0 || mode > 4294967295) throw __fsArgumentError('ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be >= 0 && <= 4294967295. Received ${mode}`, RangeError);
  return mode;
};
const __accessSync = (p, mode) => { __fsNative('__fs_access', 'access')(__fsCheckedPath(p, 'path'), __fsAccessMode(mode)); };
const __chmodSync = (p, mode) => { __fsNative('__fs_chmod', 'chmod')(__fsCheckedPath(p, 'path'), __fsFileMode(mode, 'mode')); };
const __renameSync = (from, to) => { __fsNative('__fs_rename', 'rename')(__fsCheckedPath(from, 'oldPath'), __fsCheckedPath(to, 'newPath')); };
const __linkSync = (existing, link) => { __fsNative('__fs_link', 'link')(__fsCheckedPath(existing, 'existingPath'), __fsCheckedPath(link, 'newPath')); };
const __openFlags = (flags) => {
  if (flags === undefined || flags === null) return __fsNative('__fs_openFlags', 'open')('r');
  if (typeof flags === 'number') return __fsInteger(flags, 'flags', -(2 ** 31), 2 ** 31 - 1);
  const value = typeof flags === 'string' ? __fsNative('__fs_openFlags', 'open')(flags) : undefined;
  if (value === undefined) throw __fsArgumentError('ERR_INVALID_ARG_VALUE', `The argument 'flags' is invalid. Received ${__util.inspect(flags)}`);
  return value;
};
// a call on a closed FileHandle: Node's EBADF 'file closed'
const __fileClosed = (syscall) => Object.assign(new Error('file closed'), { code: 'EBADF', syscall });
const __bytesOf = (data, encoding) => (typeof data === 'string' ? Buffer.from(data, encoding || 'utf8') : data);
// What can be written: nothing else is made a string.
const __fsCheckData = (data, name = 'data') => {
  if (typeof data === 'string' || ArrayBuffer.isView(data)) return;
  throw __fsArgumentError('ERR_INVALID_ARG_TYPE', `The "${name}" argument must be of type string or an instance of Buffer, TypedArray, or DataView.` + __usageReceived(data));
};
// read(buffer, offset, length, position) / read(buffer, options) / read(options) / read()
const __isOptions = (value) => value !== null && typeof value === 'object' && !ArrayBuffer.isView(value);
// (offset, length, position) or an options object after the view; the length defaults to the rest
const __viewArgs = (view, offset, length, position) => {
  if (__isOptions(offset)) ({ offset, length, position } = offset);
  offset = offset || 0;
  return { offset, length: length === undefined ? view.byteLength - offset : length, position };
};
const __readArgs = (buffer, ...rest) => {
  if (__isOptions(buffer)) return __readArgs(buffer.buffer, buffer);
  if (buffer === undefined) buffer = Buffer.alloc(16384);
  const { offset, length, position } = __viewArgs(buffer, ...rest);
  return { buffer, offset, length, position: __fsReadPosition(position, length) };
};
// Where a write, a readv or a writev goes: only a whole number of 0 or more is a place in the file, and
// anything else (such as the encoding of write(fd, string, encoding)) is the current position, -1.
const __fsPosition = (position) => (Number.isSafeInteger(position) && position >= 0 ? position : -1);
// A read refuses what is no position.
const __fsReadPosition = (position, length) => {
  if (position === null || position === undefined) return -1;
  if (typeof position === 'bigint') return __fsBigPosition(position, 2n ** 63n - 1n - BigInt(Math.trunc(length) || 0));
  if (typeof position === 'number') return __fsInteger(position, 'position', -1, Number.MAX_SAFE_INTEGER);
  throw __fsArgumentError('ERR_INVALID_ARG_TYPE', 'The "position" argument must be of type bigint or integer.' + __usageReceived(position));
};
const __fsBigPosition = (position, last) => {
  if (position >= -1n && position <= last) return Number(position);
  const received = String(position).replace(/\B(?=(\d{3})+$)/g, '_');
  throw __fsArgumentError('ERR_OUT_OF_RANGE', `The value of "position" is out of range. It must be >= -1 && <= ${last}. Received ${received}n`, RangeError);
};
const __checkRange = (view, offset, length) => {
  if (!(offset >= 0 && length >= 0 && offset + length <= view.byteLength)) throw __fsArgumentError('ERR_OUT_OF_RANGE', 'The value of "length" is out of range.', RangeError);
};
const __bytesView = (view) => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
// Node's validateInt32(fd, 'fd', 0)
const __fdChecked = (fd) => {
  if (typeof fd !== 'number') throw __fsArgumentError('ERR_INVALID_ARG_TYPE', 'The "fd" argument must be of type number.' + __usageReceived(fd));
  if (!Number.isInteger(fd) || fd < 0 || fd > 2147483647) throw __fsArgumentError('ERR_OUT_OF_RANGE', `The value of "fd" is out of range. It must be >= 0 && <= 2147483647. Received ${fd}`, RangeError);
  return fd;
};
// the descriptor calls shared by FileHandle, the *Sync forms and the callback API (turbo-test#433)
const __fdTransfer = (native, fd, view, offset, length, position) => {
  __checkRange(view, offset, length);
  return __fsNative(native, 'read')(fd, __bytesView(view), offset, length, position);
};
const __fdRead = (fd, ...args) => {
  const { buffer, offset, length, position } = __readArgs(...args);
  return { bytesRead: __fdTransfer('__fs_read', fd, buffer, offset, length, position), buffer };
};
// write(buffer, offset, length, position) / write(buffer, options) / write(string, position, encoding)
const __writeArgs = (data, offset, length, position) => {
  __fsCheckData(data, 'buffer');
  if (typeof data !== 'string') {
    const args = __viewArgs(data, offset, length, position);
    return { ...args, view: data, position: __fsPosition(args.position) };
  }
  const view = Buffer.from(data, length || 'utf8');
  return { view, offset: 0, length: view.length, position: __fsPosition(offset) };
};
const __fdWrite = (fd, data, ...rest) => {
  const { view, offset, length, position } = __writeArgs(data, ...rest);
  return { bytesWritten: __fdTransfer('__fs_write', fd, view, offset, length, position), buffer: data };
};
// the rest of the file from the current position
const __fdReadAll = (fd, options) => {
  const chunks = [];
  for (let chunk = Buffer.alloc(65536), n; (n = __fdTransfer('__fs_read', fd, chunk, 0, chunk.length, -1)) > 0; chunk = Buffer.alloc(65536)) chunks.push(chunk.subarray(0, n));
  const all = Buffer.concat(chunks), encoding = __encodingOf(options);
  return encoding ? all.toString(encoding) : all;
};
// every byte, at the current position (the end in append mode)
const __fdWriteAll = (fd, data, options) => {
  const bytes = __bytesOf(data, __encodingOf(options));
  for (let done = 0; done < bytes.byteLength;) done += __fdTransfer('__fs_write', fd, bytes, done, bytes.byteLength - done, -1);
};
// FileHandle.read takes null for a length that is not given; fs.read reads nothing then.
const __handleReadArgs = (buffer, offset, length, position) => {
  // (by name: options can inherit them)
  const given = (options) => ({ buffer: options.buffer, offset: options.offset, length: options.length ?? undefined, position: options.position });
  if (__isOptions(buffer)) return [given(buffer)];
  return __isOptions(offset) ? [buffer, given(offset)] : [buffer, offset, length ?? undefined, position];
};
const __handleResult = (result) => ({ __proto__: null, ...result });
const __forHandle = (read) => (fd, ...args) => read(fd, ...__handleReadArgs(...args));
const __fdReading = __fsPromiseForms(__forHandle(__fdReadWait), __forHandle(__fdRead), __handleResult);
const __fdWriting = __fsPromiseForms(__fdWriteWait, __fdWrite, __handleResult);
const __fdOp = (op, fd, value) => __fsNative('__fs_fdOp', op)(op, fd, value);
class FileHandle extends __EventEmitter {
  #fd; #uses = 1; #closing; #settle;
  constructor(fd) { super(); this.#fd = fd; }
  get fd() { return this.#fd; }
  #open(syscall) { if (this.#fd < 0) throw __fileClosed(syscall); return this.#fd; }
  // As Node: close() waits for the calls that still use the descriptor.
  async _using(work) {
    this._retain();
    try { return await work(); } finally { this._release(); }
  }
  #transfer(syscall, { now, waited }, args) {
    if (__fsCanWait(this.#fd)) return this._using(() => waited(this.#fd, ...args));
    return this.#fd < 0 ? __promisedCall(() => this.#open(syscall)) : now(this.#fd, ...args);
  }
  read(...args) { return this.#transfer('read', __fdReading, args); }
  write(...args) { return this.#transfer('write', __fdWriting, args); }
  readFile(options) {
    if (__fsCanWait(this.#fd)) return this._using(() => __fsReadPieces(this, __fsGiven(options)));
    return __promisedCall(() => __fdReadAll(this.#open('read'), __fsGiven(options)));
  }
  writeFile(data, options) {
    if (this.#fd < 0) return __promisedCall(() => this.#open('write'));
    if (__fsCanWait(this.#fd) || __fsPieces(data)) return this._using(() => __fsWritePieces(this, data, __fsGiven(options)));
    return __promisedCall(() => { __fsCheckData(data); __fdWriteAll(this.#open('write'), data, __fsGiven(options)); });
  }
  appendFile(data, options) { return this.writeFile(data, options); }
  stat(options) { return __promisedCall(() => __fdStat(this.#open('fstat'), options)); }
  truncate(len) { return __promisedCall(() => { __fdOp('ftruncate', this.#open('ftruncate'), len || 0); }); }
  sync() { return __promisedCall(() => { __fdOp('fsync', this.#open('fsync')); }); }
  datasync() { return __promisedCall(() => { __fdOp('fdatasync', this.#open('fdatasync')); }); }
  chmod(mode) { return __promisedCall(() => { __fdOp('fchmod', this.#open('fchmod'), __fsFileMode(mode, 'mode')); }); }
  // As Node: a stream over the handle holds the descriptor, so that close() waits for what the
  // stream still has to write; 'close' tells the stream to finish.
  close() {
    if (this.#fd < 0) return Promise.resolve();
    if (this.#closing) return this.#closing;
    this.#closing = new Promise((resolve, reject) => { this.#settle = { resolve, reject }; });
    this._release();
    this.emit('close');
    return this.#closing;
  }
  _retain() { this.#uses++; }
  _release() {
    if (--this.#uses) return;
    const fd = this.#fd;
    this.#fd = -1;
    try { __fdOp('close', fd); this.#settle.resolve(); } catch (error) { this.#settle.reject(error); }
  }
  [Symbol.asyncDispose]() { return this.close(); }
}
const __openSync = (p, flags, mode) => __fsNative('__fs_open', 'open')(__fsCheckedPath(p, 'path'), __openFlags(flags), __fsFileMode(mode, 'mode', 0o666));
Object.assign(__fs, { accessSync: __accessSync, chmodSync: __chmodSync, renameSync: __renameSync });
// the descriptor *Sync forms (turbo-test#433)
Object.assign(__fs, {
  openSync: __openSync,
  closeSync: (fd) => { __fdOp('close', __fdChecked(fd)); },
  readSync: (fd, ...args) => __fdRead(__fdChecked(fd), ...args).bytesRead,
  writeSync: (fd, ...args) => __fdWrite(__fdChecked(fd), ...args).bytesWritten,
  fstatSync: (fd, options) => __fdStat(__fdChecked(fd), options),
  ftruncateSync: (fd, len) => { __fdOp('ftruncate', __fdChecked(fd), len || 0); },
  fsyncSync: (fd) => { __fdOp('fsync', __fdChecked(fd)); },
  fdatasyncSync: (fd) => { __fdOp('fdatasync', __fdChecked(fd)); },
  fchmodSync: (fd, mode) => { __fdOp('fchmod', __fdChecked(fd), __fsFileMode(mode, 'mode')); },
});
// truncateSync(path, len): like Node, open the file r+ and ftruncate it; a descriptor is
// forwarded to ftruncateSync. A negative length is 0.
const __truncateLength = (len) => {
  if (len === undefined) return 0;
  if (typeof len !== 'number') throw __fsArgumentError('ERR_INVALID_ARG_TYPE', 'The "len" argument must be of type number.' + __usageReceived(len));
  if (!Number.isInteger(len)) throw __fsArgumentError('ERR_OUT_OF_RANGE', `The value of "len" is out of range. It must be an integer. Received ${len}`, RangeError);
  if (!Number.isSafeInteger(len)) throw __fsArgumentError('ERR_OUT_OF_RANGE', `The value of "len" is out of range. It must be >= -9007199254740991 && <= 9007199254740991. Received ${String(len).replace(/\B(?=(\d{3})+$)/g, '_')}`, RangeError);
  return Math.max(0, len);
};
const __truncateSync = (p, len) => {
  if (typeof p === 'number') { __fs.ftruncateSync(p, __truncateLength(len)); return; }
  const fd = __openSync(p, 'r+');
  try { __fs.ftruncateSync(fd, __truncateLength(len)); } finally { __fs.closeSync(fd); }
};
// the callback form looks at the length before it opens the file
const __truncateChecked = (p, len) => { __truncateSync(p, __truncateLength(len)); };
Object.assign(__fs, { linkSync: __linkSync, truncateSync: __truncateSync });
Object.assign(__fs.promises, {
  access: __promised(__accessSync),
  chmod: __promised(__chmodSync),
  rename: __promised(__renameSync),
  realpath: __promised(__realpathNative),
  open: __fsPromised(__fsPromiseForms(__openWait, __openSync, (fd) => new FileHandle(fd))),
  link: __promised(__linkSync),
  truncate: __promised(__truncateSync),
});
