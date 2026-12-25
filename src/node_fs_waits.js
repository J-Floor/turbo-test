// ---- async calls that can wait for somebody else ----
// An async file call is done at the call, and its result told later. The opening of a named pipe can wait
// for its other end though, and a read or a write of a pipe, a socket or a terminal for whoever is
// there, which can be the program itself. A thread makes those (src/fs_waits.rs), as Node's pool does.
const __fsWaiting = new Map(); // by the id of the call
const __fsIsPath = (value) => typeof value === 'string' || __fsIsBytes(value) || value instanceof URL;
const __fsCanWait = (target) => {
  const ask = globalThis.__ttFsCanWait; // (Windows has none)
  if (!ask) return false;
  if (!__fsIsPath(target)) return Number.isInteger(target) && ask(target);
  try { return ask(__fsPath(target)); } catch { return false; } // the call itself tells what is wrong with it
};
// A call for a thread: a function that starts it, and gives the outcome to `tell(error, value)`.
const __fsWait = (start, shape = (value) => value, view = undefined) => (tell) => {
  __loop.outside = true;
  __fsWaiting.set(start(), { tell, shape, view });
};
const __openWait = (p, flags, mode) => {
  const call = [__fsCheckedPath(p, 'path'), __openFlags(flags), __fsFileMode(mode, 'mode', 0o666)];
  return __fsWait(() => globalThis.__ttFsWaitOpen(...call));
};
const __bytesPart = (view, offset, length) => {
  __checkRange(view, offset, length);
  return __bytesView(view).subarray(offset, offset + length);
};
const __fdReadWait = (fd, ...args) => {
  const { buffer, offset, length, position } = __readArgs(...args);
  const part = __bytesPart(buffer, offset, length);
  return __fsWait(() => globalThis.__ttFsWaitRead(fd, part.length, __fsPosition(position)), (bytesRead) => ({ bytesRead, buffer }), part);
};
// None for the runner's own three descriptors: a write to them takes its place among the lines of the report.
const __fdWriteWait = (fd, data, ...rest) => {
  if (fd <= 2) return undefined;
  const { view, offset, length, position } = __writeArgs(data, ...rest);
  const part = __bytesPart(view, offset, length);
  return __fsWait(() => globalThis.__ttFsWaitWrite(fd, part, __fsPosition(position)), (bytesWritten) => ({ bytesWritten, buffer: data }));
};
// readv and writev: one call for all the buffers
const __fdReadvWait = (fd, buffers, position) => {
  const all = Buffer.alloc(buffers.reduce((sum, { byteLength }) => sum + byteLength, 0));
  return __fsWait(() => globalThis.__ttFsWaitRead(fd, all.length, __fsPosition(position)), (count) => {
    let from = 0;
    for (const buffer of buffers) {
      const part = all.subarray(from, Math.min(count, from + buffer.byteLength));
      __bytesView(buffer).set(part);
      from += part.length;
    }
    return count;
  }, all);
};
const __fdWritevWait = (fd, buffers, position) => {
  const wait = __fdWriteWait(fd, Buffer.concat(buffers.map(__bytesView)), { position });
  return wait && ((tell) => wait((error, written) => tell(error, written?.bytesWritten)));
};
// The two promise forms of an operation: `now` is done at the call, and `waited` on a thread.
function __fsPromiseForms(waiting, operation, shape = (value) => value) {
  const now = __promised((...args) => shape(operation(...args)));
  const waited = async (...args) => {
    const wait = waiting(...args);
    if (!wait) return now(...args);
    return shape(await new Promise((resolve, reject) => wait((error, value) => (error ? reject(error) : resolve(value)))));
  };
  return { now, waited };
}
const __fsPromised = ({ now, waited }) => (...args) => (__fsCanWait(args[0]) ? waited : now)(...args);
function __fsTellNext(id) {
  const { tell, shape, view } = __fsWaiting.get(id);
  __fsWaiting.delete(id);
  let error = null, value;
  try { value = shape(globalThis.__ttFsWaitResult(view)); } catch (failure) { error = failure; }
  tell(error, value);
  __processTicksAndRejections();
}
// Those that have finished by now; the others come after what these have made ready. A callback can run the
// loop itself, by loading a module that has a top-level await: then that loop has told the rest.
globalThis.__ttFsWaitPump = () => {
  for (let left = globalThis.__ttFsWaitFinished(); left > 0; left--) {
    const id = globalThis.__ttFsWaitNext();
    if (id === undefined) break;
    __fsTellNext(id);
  }
  return true;
};
