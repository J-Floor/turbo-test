// ---- process.stdin, process.stdout and process.stderr: made at the first use, new for each file ----
// The text (a string, or bytes decoded as UTF-8) goes to the process's stream before write()
// returns (native `__ttWrite`); `--silent` drops it like console output (turbo-test#70).
function __stdioText(stream, chunk, encoding) {
  if (typeof chunk === 'string') {
    if (/^utf-?8$/i.test(encoding)) return chunk;
    chunk = Buffer.from(chunk, encoding);
  }
  // a character cut in two by the caller's chunks is written once it is whole
  return stream._bytes.decode(chunk, { stream: true });
}
const __stdioWritable = { decodeStrings: false };
class __StdioWriteStream extends __Writable {
  constructor(fd) {
    super(__stdioWritable);
    this.fd = fd; this._type = 'pipe'; this._isStdio = true;
    this._bytes = new TextDecoder('utf-8', { ignoreBOM: true });
  }
  _write(chunk, encoding, callback) {
    const text = __stdioText(this, chunk, encoding);
    if (text && !globalThis.__TT_SILENT) globalThis.__ttWrite(this.fd, text);
    callback();
  }
  // As Node's dummyDestroy: the end and the close are told, and the stream takes writes again.
  _destroy(error, callback) {
    callback(error);
    Object.assign(this, { _life: { destroyed: false, closed: false, errored: null }, _errorEmitted: false });
    __writableInit(this, __stdioWritable);
  }
  destroySoon() { this.destroy(); }
}
// The run's own stdin, read when a test asks for it. Test files share it, so the first to read
// gets the data; at its end every one sees the end. A terminal talks to the runner, not to the
// tests: there nothing arrives, as for a file under `node --test`.
function __stdinHold(waiting) { globalThis.__ttStdinWait?.(waiting); }
function __stdinPoll(stream) {
  const chunk = globalThis.__ttStdinRead?.() ?? false;
  if (chunk === false) return;
  if (chunk === true) {
    __stdinHold(true);
    stream._poll = __realTimers.setTimeout(__lookingAt(() => { stream._poll = null; __stdinPoll(stream); }), 1);
    return;
  }
  __stdinHold(false);
  stream.push(chunk.length ? Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length) : null);
}
function __stdinRest(stream) {
  if (stream._poll === null) return;
  __realTimers.clearTimeout(stream._poll);
  stream._poll = null; stream._rs.reading = false;
  __stdinHold(false);
}
class __StdinStream extends __Readable {
  constructor() {
    super();
    this.fd = 0; this._poll = null;
    this.on('pause', () => __stdinRest(this));
  }
  _read() { if (this._poll === null) __stdinPoll(this); }
  _destroy(error, callback) { __stdinRest(this); callback(error); }
  // a run does not stay alive for a stream the way a Node process does
  ref() { return this; }
  unref() { return this; }
}
let __stdioStreams = {};
__loop.pollers.push(() => __stdioStreams.stdin?._poll);
for (const [name, make] of Object.entries({ stdin: () => new __StdinStream(), stdout: () => new __StdioWriteStream(1), stderr: () => new __StdioWriteStream(2) })) {
  Object.defineProperty(process, name, { get: () => (__stdioStreams[name] ??= make()), enumerable: true, configurable: true });
}
__runtimeBackendResets.push(() => { __stdioStreams = {}; __stdinHold(false); });
process.openStdin = function openStdin() { process.stdin.resume(); return process.stdin; };
// Node's pipeline ends process.stdout too, where pipe() leaves it open.
function __pipelineEndStdio(streams) {
  const last = streams[streams.length - 1];
  if (last._isStdio) streams[streams.length - 2].once('end', () => last.end());
}
