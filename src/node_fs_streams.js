// Real descriptors; each turn transfers at most 64 KiB.
function __fsStreamOptions(options, writing) {
  const value = typeof options === 'string' ? { encoding: options } : { ...options };
  delete value._handle;
  if (value.fd instanceof FileHandle) Object.assign(value, { _handle: value.fd, fd: value.fd.fd });
  const allowed = new Set(['encoding', 'flags', 'mode', 'fd', 'autoClose', 'emitClose', 'start', 'highWaterMark', 'signal', '_handle']);
  if (!writing) allowed.add('end');
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw __fsArgumentError('ERR_FEATURE_UNAVAILABLE_ON_PLATFORM', `fs stream option ${key} is not supported`);
  }
  return value;
}
function __fsStreamPosition(value, name) {
  if (value === undefined) return null;
  if (name === 'end' && value === Infinity) return value;
  if (!Number.isSafeInteger(value) || value < 0) throw __fsArgumentError('ERR_OUT_OF_RANGE', `${name} must be a non-negative safe integer`, RangeError);
  return value;
}
function __fsStreamValidate(path, options) {
  if (options.fd === undefined) __fsCheckedPath(path, 'path');
  else __fdChecked(options.fd);
  const start = __fsStreamPosition(options.start, 'start');
  const end = __fsStreamPosition(options.end, 'end');
  if (end !== null && end < (start || 0)) throw __fsArgumentError('ERR_OUT_OF_RANGE', 'start must not exceed end', RangeError);
}
const __fsStreamPath = ({ fd }, path) => (fd === null && !__fsIsBytes(path) ? __fsCheckedPath(path, 'path') : path);
function __fsStreamInit(stream, path, options, writing) {
  stream.fd = options.fd === undefined ? null : __fdChecked(options.fd);
  stream.path = __fsStreamPath(stream, path);
  stream.flags = options.flags === undefined ? (writing ? 'w' : 'r') : options.flags;
  stream.mode = options.mode === undefined ? 0o666 : options.mode;
  stream.pos = __fsStreamPosition(options.start, 'start');
  stream.start = options.start;
  stream.bytesRead = 0;
  stream.bytesWritten = 0;
  __fsStreamHandle(stream, options._handle);
  if (options.signal !== undefined) __addAbortSignal(options.signal, stream);
}
// A stream over a FileHandle closes the handle, and ends when the handle is closed.
function __fsStreamHandle(stream, handle) {
  if (!handle) return;
  handle._retain();
  stream._closeFile = () => {
    const closed = handle.close();
    handle._release();
    return closed;
  };
  handle.once('close', () => stream.close());
}
// A call of a stream on a file that can wait for somebody else (src/node_fs_waits.js). As in Node, the
// descriptor of a destroyed stream closes when the call that uses it is over.
const __kFsStreamCall = Symbol('kIsPerformingIO');
const __fsStreamCanWait = (stream) => (stream._canWait ??= __fsCanWait(stream.fd));
function __fsStreamWait(stream, wait, tell) {
  const call = stream[__kFsStreamCall] = { over: undefined };
  wait(__finishing((error, result) => {
    stream[__kFsStreamCall] = undefined;
    const failure = tell(error, result);
    call.over?.(failure);
  }));
}
function __fsStreamConstruct(callback) {
  if (this.fd === null && __fsCanWait(this.path)) {
    __openWait(this.path, this.flags, this.mode)(__finishing((error, fd) => __fsStreamOpened(this, error, fd, callback)));
  } else __whenFinished(() => __fsStreamOpen(this, callback));
}
function __fsStreamOpen(stream, callback) {
  if (stream.fd !== null) { callback(); return; }
  let error = null, fd;
  try { fd = __fs.openSync(stream.path, stream.flags, stream.mode); } catch (failure) { error = failure; }
  __fsStreamOpened(stream, error, fd, callback);
}
function __fsStreamOpened(stream, error, fd, callback) {
  if (error) { callback(error); return; }
  stream.fd = fd;
  stream.emit('open', stream.fd);
  stream.emit('ready');
  callback();
}
function __fsStreamDestroy(error, callback) {
  const call = this[__kFsStreamCall];
  if (call) { call.over = (failure) => __fsStreamDestroy.call(this, error || failure, callback); return; }
  const fd = this.fd;
  this.fd = null;
  if (fd !== null) {
    try {
      if (this._closeFile) { this._closeFile().then(() => callback(error), (failure) => callback(error || failure)); return; }
      __fs.closeSync(fd);
    } catch (failure) { error = error || failure; }
  }
  callback(error);
}
function __fsStreamClose(callback) {
  if (callback) {
    if (this.closed) __realTimers.setImmediate(callback);
    else this.once('close', callback);
  }
  this.destroy();
}
function __fsStreamBaseOptions(options, writing) {
  const base = { highWaterMark: 65536, ...options, signal: undefined, autoDestroy: options.autoClose !== false, construct: __fsStreamConstruct };
  if (writing && options.encoding !== undefined) base.defaultEncoding = options.encoding;
  return base;
}
class __FsReadStream extends __Readable {
  constructor(path, options) {
    const value = __fsStreamOptions(options, false);
    __fsStreamValidate(path, value);
    super(__fsStreamBaseOptions(value, false));
    __fsStreamInit(this, path, value, false);
    this.end = value.end === undefined ? Infinity : __fsStreamPosition(value.end, 'end');
    if (this.end < (this.pos || 0)) throw __fsArgumentError('ERR_OUT_OF_RANGE', 'start must not exceed end', RangeError);
  }
  get pending() { return this.fd === null; }
  get autoClose() { return this._autoDestroy; }
  set autoClose(value) { this._autoDestroy = Boolean(value); }
  _read(size) {
    if (__fsStreamCanWait(this)) __fsStreamReadWait(this, size);
    else __whenFinished(() => __fsStreamRead(this, size));
  }
  _destroy(error, callback) { __fsStreamDestroy.call(this, error, callback); }
  close(callback) { __fsStreamClose.call(this, callback); }
}
function __fsStreamLength(stream, size) {
  const position = stream.pos === null ? stream.bytesRead : stream.pos;
  return Math.min(Math.max(1, size), 65536, stream.end - position + 1);
}
function __fsStreamReadWait(stream, size) {
  const length = __fsStreamLength(stream, size);
  if (length <= 0) { stream.push(null); return; }
  const buffer = Buffer.allocUnsafeSlow(length);
  __fsStreamWait(stream, __fdReadWait(stream.fd, buffer, 0, length, stream.pos), (error, read) => {
    if (stream.destroyed) return error;
    if (error) stream.destroy(error);
    else __fsStreamPush(stream, Buffer.from(buffer.subarray(0, read.bytesRead)), read.bytesRead);
    return undefined;
  });
}
function __fsStreamRead(stream, size) {
  if (stream.destroyed) return;
  const length = __fsStreamLength(stream, size);
  if (length <= 0) { stream.push(null); return; }
  const buffer = Buffer.allocUnsafe(length);
  let count;
  try { count = __fs.readSync(stream.fd, buffer, 0, length, stream.pos); }
  catch (error) { stream.destroy(error); return; }
  __fsStreamPush(stream, buffer.subarray(0, count), count);
}
function __fsStreamPush(stream, bytes, count) {
  stream.bytesRead += count;
  if (stream.pos !== null) stream.pos += count;
  stream.push(count ? bytes : null);
}
class __FsWriteStream extends __Writable {
  constructor(path, options) {
    const value = __fsStreamOptions(options, true);
    __fsStreamValidate(path, value);
    super(__fsStreamBaseOptions(value, true));
    __fsStreamInit(this, path, value, true);
  }
  get pending() { return this.fd === null; }
  get autoClose() { return this._autoDestroy; }
  set autoClose(value) { this._autoDestroy = Boolean(value); }
  _write(chunk, encoding, callback) { __fsStreamWrite(this, chunk, 0, callback); }
  _destroy(error, callback) { __fsStreamDestroy.call(this, error, callback); }
  close(callback) { __fsWriteStreamClose(this, callback); }
}
function __fsWriteStreamClose(stream, callback) {
  if (stream.closed) { if (callback) __realTimers.setImmediate(callback); return; }
  if (callback) stream.once('close', callback);
  if (stream.writableFinished) { stream.destroy(); return; }
  stream.once('finish', () => stream.destroy());
  stream.end();
}
const __fsWriteDestroyed = () => __streamError('ERR_STREAM_DESTROYED', 'Cannot write after destroy');
function __fsStreamWrite(stream, chunk, offset, callback) {
  const wait = __fsStreamCanWait(stream) && __fdWriteWait(stream.fd, chunk, offset, chunk.length - offset, stream.pos);
  if (wait) {
    __fsStreamWait(stream, wait, (error, written) => {
      const failure = error || (stream.destroyed ? __fsWriteDestroyed() : null);
      if (failure) callback(failure);
      else __fsStreamWrote(stream, chunk, offset, written.bytesWritten, callback);
      return failure;
    });
  } else __whenFinished(() => __fsStreamWriteTurn(stream, chunk, offset, callback));
}
function __fsStreamWriteTurn(stream, chunk, offset, callback) {
  if (stream.destroyed) { callback(__fsWriteDestroyed()); return; }
  if (offset === chunk.length) { callback(); return; }
  let count;
  try { count = __fs.writeSync(stream.fd, chunk, offset, Math.min(65536, chunk.length - offset), stream.pos); }
  catch (error) { callback(error); return; }
  if (!count) { callback(__streamError('EIO', 'File write made no progress')); return; }
  __fsStreamCount(stream, count);
  __fsStreamWrite(stream, chunk, offset + count, callback);
}
function __fsStreamWrote(stream, chunk, offset, count, callback) {
  __fsStreamCount(stream, count);
  if (offset + count < chunk.length) __fsStreamWrite(stream, chunk, offset + count, callback);
  else callback();
}
function __fsStreamCount(stream, count) {
  stream.bytesWritten += count;
  if (stream.pos !== null) stream.pos += count;
}
Object.assign(__fs, {
  ReadStream: __FsReadStream,
  WriteStream: __FsWriteStream,
  createReadStream: (path, options) => new __FsReadStream(path, options),
  createWriteStream: (path, options) => new __FsWriteStream(path, options),
});
Object.assign(FileHandle.prototype, {
  createReadStream(options) { return new __FsReadStream(undefined, { ...options, fd: this }); },
  createWriteStream(options) { return new __FsWriteStream(undefined, { ...options, fd: this }); },
  readLines(options) { return __readline.createInterface({ input: this.createReadStream(options), crlfDelay: Infinity }); },
});
