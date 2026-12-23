// ---- readFile, writeFile and appendFile with a `signal`, and promised writes of an iterable ----
// Node moves such a file in pieces through a descriptor and looks at the signal before each. The
// calls without one stay a single native call.
const __fsPiece = 512 * 1024;
const __fsHasSignal = (options) => options?.signal !== undefined && options.signal !== null;
const __fsPieces = (data) => typeof data !== 'string' && !ArrayBuffer.isView(data) && Boolean(data?.[Symbol.asyncIterator] || data?.[Symbol.iterator]);
const __fsThrowAborted = (signal) => { if (signal?.aborted) throw __eventsAbortError(signal); };
async function __fsWithHandle(file, flag, options, work) {
  __fsThrowAborted(options.signal);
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
    pieces.push(buffer.subarray(0, bytesRead));
  }
  const all = Buffer.concat(pieces);
  return encoding && encoding !== 'buffer' ? all.toString(encoding) : all;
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
  if (!__fsPieces(data)) return __fsWriteBytes(handle, data, options);
  for await (const piece of data) await __fsWriteBytes(handle, piece, options);
  __fsThrowAborted(options.signal);
}
const __fsOptions = (options) => (typeof options === 'string' ? { encoding: options } : options ?? {});
function __fsWriteAbortable(flag, plain) {
  return (file, data, options) => {
    if (!__fsHasSignal(options) && !__fsPieces(data)) return plain(file, data, options);
    const given = __fsOptions(options);
    return __fsWithHandle(file, flag, given, async (handle) => {
      await __fsWritePieces(handle, data, given);
      if (given.flush) await handle.sync();
    });
  };
}
{
  const { readFile, writeFile, appendFile } = __fs.promises;
  Object.assign(__fs.promises, {
    readFile: (file, options) => (__fsHasSignal(options) ? __fsWithHandle(file, 'r', options, (handle) => __fsReadPieces(handle, options)) : readFile(file, options)),
    writeFile: __fsWriteAbortable('w', writeFile),
    appendFile: __fsWriteAbortable('a', appendFile),
  });
  // fs.<name>(..., { signal }, cb): the same run, its outcome given to the callback
  for (const [name, at] of [['readFile', 1], ['writeFile', 2], ['appendFile', 2]]) {
    const plain = __fs[name];
    __fs[name] = function (...args) {
      const callback = args.at(-1);
      if (!__fsHasSignal(args[at]) || typeof callback !== 'function') return plain.apply(this, args);
      const file = typeof args[0] === 'number' ? __fsBorrowed(args[0]) : args[0];
      __fs.promises[name](file, ...args.slice(1, -1)).then(
        (value) => __fsLater(callback, value === undefined ? [null] : [null, value]), (error) => __fsLater(callback, [error]));
    };
  }
}
// a descriptor of the caller's as a handle: it stays open
function __fsBorrowed(fd) {
  return { fd, read: (...args) => __promisedCall(() => __fdRead(fd, ...args)), write: (...args) => __promisedCall(() => __fdWrite(fd, ...args)), sync: () => __promisedCall(() => __fdOp('fsync', fd)) };
}
