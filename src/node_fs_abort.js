// ---- readFile, writeFile and appendFile with a `signal`, and promised writes of an iterable ----
// Node moves such a file in pieces through a descriptor and looks at the signal before each. So does
// this for a file that can wait for somebody else (src/node_fs_waits.js). The other calls stay a single
// native call.
const __fsPiece = 512 * 1024;
const __fsHasSignal = (options) => options?.signal !== undefined && options.signal !== null;
const __fsPieces = (data) => typeof data !== 'string' && !ArrayBuffer.isView(data) && Boolean(data?.[Symbol.asyncIterator] || data?.[Symbol.iterator]);
const __fsThrowAborted = (signal) => { if (signal?.aborted) throw __eventsAbortError(signal); };
async function __fsWithHandle(file, flag, options, work) {
  __fsThrowAborted(options.signal);
  if (file instanceof FileHandle) return file._using(() => work(file));
  if (typeof file?.fd === 'number') return work(file);
  const handle = await __fs.promises.open(file, options.flag ?? flag, options.mode);
  try { return await work(handle); } finally { await handle.close(); }
}
async function __fsReadPieces(handle, { signal, encoding }) {
  const pieces = [];
  for (;;) {
    __fsThrowAborted(signal);
    const { bytesRead, buffer } = await handle.read(Buffer.allocUnsafeSlow(__fsPiece), 0, __fsPiece, null);
    if (bytesRead === 0) break;
    const piece = buffer.subarray(0, bytesRead);
    pieces.push(bytesRead < __fsPiece / 2 ? Buffer.from(piece) : piece); // (a pipe gives small ones)
  }
  const all = Buffer.concat(pieces);
  return encoding ? all.toString(encoding) : all;
}
async function __fsWriteBytes(handle, data, { signal, encoding }) {
  const bytes = __bytesOf(data, encoding);
  let done = 0;
  do {
    __fsThrowAborted(signal);
    done += (await handle.write(bytes, done, Math.min(__fsPiece, bytes.byteLength - done), null)).bytesWritten;
  } while (done < bytes.byteLength);
}
async function __fsWritePieces(handle, data, options) {
  if (!__fsPieces(data)) { __fsCheckData(data); return __fsWriteBytes(handle, data, options); }
  for await (const piece of data) await __fsWriteBytes(handle, ArrayBuffer.isView(piece) ? piece : Buffer.from(piece, options.encoding || 'utf8'), options);
  __fsThrowAborted(options.signal);
}
// What is wrong with the options is told at the call, and not when a wait is over.
const __fsCheckEncoding = (encoding) => {
  if (!encoding || encoding === 'buffer' || Buffer.isEncoding(encoding)) return;
  throw __fsArgumentError('ERR_INVALID_ARG_VALUE', `The argument 'encoding' is invalid encoding. Received ${__util.inspect(encoding)}`);
};
// The options as an object: a string is the encoding, and a function (a callback) stands for none.
const __fsGiven = (options) => {
  if (options === undefined || options === null || typeof options === 'function') return {};
  const given = typeof options === 'string' ? { encoding: options } : options;
  if (typeof given !== 'object') throw __fsArgumentError('ERR_INVALID_ARG_TYPE', 'The "options" argument must be one of type string or object.' + __usageReceived(given));
  __fsCheckEncoding(given.encoding);
  return given;
};
const __fsCheckedOptions = (file, options) => {
  const given = __fsGiven(options);
  if (typeof file?.fd !== 'number') { __openFlags(given.flag); __fsFileMode(given.mode, 'mode'); }
  return given;
};
const __fsWriteInPieces = (flag) => (file, data, options) => {
  const given = __fsCheckedOptions(file, options);
  if (!__fsPieces(data)) __fsCheckData(data);
  const pieces = __fsPieces(data) ? data : __bytesOf(data, given.encoding);
  return __fsWithHandle(file, flag, given, async (handle) => {
    await __fsWritePieces(handle, pieces, given);
    if (given.flush) await handle.sync();
  });
};
const __fsInPieces = {
  readFile(file, options) {
    const given = __fsCheckedOptions(file, options);
    return __fsWithHandle(file, 'r', given, (handle) => __fsReadPieces(handle, given));
  },
  writeFile: __fsWriteInPieces('w'),
  appendFile: __fsWriteInPieces('a'),
};
const __fsPromisedPieces = (name) => async (...args) => __fsInPieces[name](...args);
const __fsNeedsPieces = (file, options) => __fsHasSignal(options) || __fsCanWait(file instanceof FileHandle ? file.fd : file);
const __fsWritePromised = (name, plain) => (file, data, options) => {
  const inPieces = typeof file !== 'number' && (__fsPieces(data) || __fsNeedsPieces(file, options));
  return (inPieces ? __fsPromisedPieces(name) : plain)(file, data, options);
};
{
  const { readFile, writeFile, appendFile } = __fs.promises;
  Object.assign(__fs.promises, {
    readFile: (file, options) => (typeof file !== 'number' && __fsNeedsPieces(file, options) ? __fsPromisedPieces('readFile') : readFile)(file, options),
    writeFile: __fsWritePromised('writeFile', writeFile),
    appendFile: __fsWritePromised('appendFile', appendFile),
  });
  // fs.<name>(..., cb): the same run, its outcome given to the callback
  for (const [name, at] of [['readFile', 1], ['writeFile', 2], ['appendFile', 2]]) {
    const plain = __fs[name];
    __fs[name] = function (...args) {
      const callback = args.at(-1);
      if (typeof callback !== 'function' || !__fsNeedsPieces(args[0], args[at])) return plain.apply(this, args);
      if (at === 2) __fsCheckData(args[1]); // (only the promised forms take an iterable)
      const file = typeof args[0] === 'number' ? __fsBorrowed(args[0]) : args[0];
      const work = __fsInPieces[name](file, ...args.slice(1, -1));
      const tell = __finishing(callback);
      const later = (...result) => { __scheduleInternal(() => tell(...result), 0); };
      work.then((value) => (value === undefined ? later(null) : later(null, value)), later);
    };
  }
}
// a descriptor of the caller's as a handle: it stays open
function __fsBorrowed(fd) {
  const [read, write] = [__fdReading, __fdWriting].map(__fsPromised);
  return { fd, read: (...args) => read(fd, ...args), write: (...args) => write(fd, ...args), sync: () => __promisedCall(() => __fdOp('fsync', fd)) };
}
