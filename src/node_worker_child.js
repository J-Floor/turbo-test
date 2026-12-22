// The program of the Node process behind one `worker_threads.Worker` (src/node_worker.js sends
// its source to `node -`). It creates the real Worker and relays its events. It must not use
// anything from outside this function.
function __workerChildMain() {
  const { Worker, setEnvironmentData } = require('node:worker_threads');
  const v8 = require('node:v8');
  const { finished } = require('node:stream');
  const SLICE = 393216;
  const STOPPED = 1;
  let worker = null;
  let pieces = [];
  let loadTimer = null;

  function encode(value) {
    const serializer = new v8.Serializer();
    serializer.writeHeader();
    serializer.writeValue(value);
    return serializer.releaseBuffer();
  }
  const wireVersion = encode(null)[1];
  // Version 16 of V8's format differs from 15 only in lengths of 4 GB and more, so an older
  // Node may read it as its own version.
  function decode(bytes) {
    if (bytes[1] === 16 && wireVersion === 15) bytes[1] = 15;
    const deserializer = new v8.Deserializer(bytes);
    deserializer.readHeader();
    return deserializer.readValue();
  }
  function post(type, bytes = Buffer.alloc(0), done = undefined) {
    let at = 0;
    for (; bytes.length - at > SLICE; at += SLICE) {
      process.send({ type, more: true, part: bytes.toString('base64', at, at + SLICE) });
    }
    process.send({ type, part: bytes.toString('base64', at) }, done);
  }
  // The error event's value is an object that Node built on the error's prototype, which V8's
  // format takes for a plain object: send its parts, and build it again on the other side.
  function ownProperties(error) {
    const kept = {};
    for (const name of Object.getOwnPropertyNames(error)) {
      if (name === 'message' || name === 'stack' || name === 'cause') continue;
      try { encode(error[name]); } catch { continue; }
      kept[name] = error[name];
    }
    return kept;
  }
  function describe(error, depth = 0) {
    if (!(error instanceof Error)) return { value: error };
    const type = ['TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError'].find((name) => error instanceof globalThis[name]);
    const parts = { type: type || 'Error', message: String(error.message), stack: String(error.stack), own: ownProperties(error) };
    if (Object.hasOwn(error, 'cause') && depth < 8) parts.cause = describe(error.cause, depth + 1);
    return parts;
  }
  function encodeError(error) {
    const parts = describe(error);
    try { return encode(parts); } catch { return encode({ ...parts, value: String(error), cause: undefined }); }
  }
  function postMessage(value) {
    let bytes;
    try { bytes = encode(value); } catch (error) { post('unsendable', encode(error.message)); return; }
    post('message', bytes);
  }
  function relayOutput(type, stream) {
    stream.on('data', (chunk) => post(type, Buffer.from(chunk)));
    return new Promise((resolve) => finished(stream, resolve));
  }
  function leave(code) {
    clearInterval(loadTimer);
    post('exit', encode(code), () => process.exit(0));
  }
  // The thread ids of a process count its Workers, also one whose constructor throws. Use up the
  // ids of the Workers that the test created before this one, so that both sides see one id.
  function skipThreadIds(count) {
    for (let index = 0; index < count; index++) {
      try { new Worker('', { eval: true, workerData: () => {} }); } catch { /* a function cannot be cloned */ }
    }
  }
  function start({ threadId, environmentData, file, url, options }) {
    for (const [key, value] of environmentData) setEnvironmentData(key, value);
    skipThreadIds(threadId - 1);
    try { worker = new Worker(url ? new URL(url) : file, { ...options, stdout: true, stderr: true }); }
    catch (error) { post('error', encodeError(error)); leave(STOPPED); return; }
    const output = [relayOutput('stdout', worker.stdout), relayOutput('stderr', worker.stderr)];
    worker.on('online', () => post('online', encode(worker.resourceLimits)));
    worker.on('message', postMessage);
    worker.on('messageerror', (error) => post('messageerror', encodeError(error)));
    worker.on('error', (error) => post('error', encodeError(error)));
    worker.on('exit', (code) => Promise.all(output).then(() => leave(code)));
  }
  function postLoad() { post('load', encode(worker.performance.eventLoopUtilization())); }
  function answer(id, promise) {
    promise.then((value) => post('answer', encode({ id, value })), (error) => post('answer', encode({ id, error: describe(error) })));
  }
  const requests = {
    start: (bytes) => start(decode(bytes)),
    message: (bytes) => worker.postMessage(decode(bytes)),
    terminate: () => { if (worker) worker.terminate(); else leave(STOPPED); },
    stdin: (bytes) => worker.stdin.write(bytes),
    stdinEnd: () => worker.stdin.end(),
    load: () => { postLoad(); loadTimer = setInterval(postLoad, 100); },
    ask: (bytes) => { const { id, method, args } = decode(bytes); answer(id, worker[method](...args)); },
  };
  process.on('message', ({ type, part, more }) => {
    pieces.push(Buffer.from(part, 'base64'));
    if (more) return;
    const bytes = pieces.length === 1 ? pieces[0] : Buffer.concat(pieces);
    pieces = [];
    // after a Worker that could not be created, what was sent to it goes nowhere
    if (worker || type === 'start' || type === 'terminate') requests[type](bytes);
  });
  // The test process has gone.
  process.on('disconnect', () => process.exit(0));
}
