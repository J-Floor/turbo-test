// ---- named exports of Node 22's built-ins that the modules above lack ----
// An ES import of a name a module does not have fails the whole file at load time, so every
// public name is here: implemented when that is small. A name without an implementation is a
// named export of the ES module only, a function that throws when used. The object that
// `require` and the default import give lacks it, as before, so that `if (module.name)` and
// `typeof` checks still take their fallback. Each name is in Node 22 (turbo-test#453's baseline).
const __addMissing = (target, entries) => {
  for (const [name, value] of Object.entries(entries)) if (!(name in target)) target[name] = value;
};
// constructable, so that `new` and `extends` report the same error as a call
const __unsupportedExport = (what) => function () { __unavailable(what, 'turbo-test does not support it')(); };
// module object -> the names only its ES module has
const __esmOnly = new Map();
const __addEsmOnly = (target, entries) => __esmOnly.set(target, Object.assign(__esmOnly.get(target) || {}, entries));
const __addUnsupported = (target, module, names) => {
  __addEsmOnly(target, Object.fromEntries(names.split(' ').map((name) => [name, __unsupportedExport(module + '.' + name)])));
};
// what the ES module of a built-in takes its named exports from (runner.rs); an export the
// module has wins over the stand-in
globalThis.__ttEsmExports = (exports) => {
  const extras = __esmOnly.get(exports);
  if (!extras) return exports;
  const names = Object.assign({}, extras);
  for (const name of Object.keys(exports)) if (exports[name] !== undefined || !(name in extras)) names[name] = exports[name];
  return names;
};
const __argTypeError = (name, expected, value) => Object.assign(new TypeError('The "' + name + '" argument must be ' + expected + '.' + __usageReceived(value)), { code: 'ERR_INVALID_ARG_TYPE' });

// stream.duplexPair (Node 22.6): two Duplex ends, each reading what the other writes. A write
// finishes when the other side asks for more.
class __DuplexSide extends __Duplex {
  constructor(options) {
    super(options);
    // as Node's state starts: until the first _read a pushed chunk waits in the buffer, so the
    // write callback runs before the 'data'
    this._rs.sync = true;
  }
  _read() {
    const callback = this._pairCallback;
    this._pairCallback = null;
    if (callback) callback();
  }
  _write(chunk, encoding, callback) {
    if (chunk.length === 0) { __streamTick(callback); return; }
    this._pairOther._pairCallback = callback;
    this._pairOther.push(chunk);
  }
  _final(callback) {
    this._pairOther.on('end', callback);
    this._pairOther.push(null);
  }
  // The other side ends, or is destroyed too after an error, which it is not told.
  _destroy(error, callback) {
    const other = this._pairOther;
    if (!other.destroyed) {
      __streamTick(() => {
        if (other.destroyed) return;
        if (error) other.destroy();
        else other.push(null);
      });
    }
    callback(error);
  }
}
function __duplexPair(options) {
  const sides = [new __DuplexSide(options), new __DuplexSide(options)];
  sides[0]._pairOther = sides[1];
  sides[1]._pairOther = sides[0];
  return sides;
}
// stream's state predicates: null for a value that is no stream of that kind
const __isNodeStream = (stream) => Boolean(stream && (stream._rs || stream._ws));
const __isStreamReadable = (stream) => {
  if (typeof stream?.readable !== 'boolean') return null;
  return !stream.destroyed && stream.readable && !stream.readableEnded;
};
const __isStreamWritable = (stream) => {
  if (typeof stream?.writable !== 'boolean') return null;
  return !stream.destroyed && stream.writable && !stream.writableEnded;
};
function __destroyStream(stream, error) {
  if (!stream || stream.destroyed) return;
  const finished = __finishedDone(stream, __finishedState(stream, {}));
  __streamLetGo(stream);
  stream.destroy(error || (finished ? undefined : __abortError()));
}
// How a stream of any kind fails from the outside; undefined for what is no stream.
function __streamFailure(stream) {
  if (__isAnyNodeStream(stream)) return (error) => stream.destroy(error);
  const readable = __webReadableOf(stream), writable = __webWritableOf(stream);
  if (readable !== undefined) return (error) => readable.controller.kind.error(readable.controller, error);
  return writable === undefined ? undefined : (error) => __webWritableErrorIfNeeded(writable.controller, error);
}
function __addAbortSignal(signal, stream) {
  if (!__webIsObject(signal) || !('aborted' in signal)) throw __webTypeError('signal', 'an instance of AbortSignal', signal);
  const fail = __streamFailure(stream);
  if (fail === undefined) throw __webTypeError('stream', 'an instance of ReadableStream, WritableStream, or Stream', stream);
  const abort = () => fail(__abortError(signal));
  if (signal.aborted) { abort(); return stream; }
  signal.addEventListener('abort', abort, __abortListenOptions);
  __finished(stream, () => signal.removeEventListener('abort', abort));
  return stream;
}
__addMissing(__stream, {
  duplexPair: __duplexPair,
  addAbortSignal: __addAbortSignal,
  destroy: __destroyStream,
  isDestroyed: (stream) => (__isAnyNodeStream(stream) ? Boolean(stream.destroyed) : null),
  isDisturbed: (stream) => Boolean(stream && (__webReadableOf(stream)?.disturbed || stream.readableDidRead || stream.readableAborted)),
  isErrored: (stream) => Boolean(stream && (stream.errored || (__webReadableOf(stream) ?? __webWritableOf(stream))?.state === 'errored')),
  isReadable: (stream) => (__webReadableOf(stream) === undefined ? __isStreamReadable(stream) : __webReadableOf(stream).state === 'readable'),
  isWritable: (stream) => (__webWritableOf(stream) === undefined ? __isStreamWritable(stream) : __webWritableOf(stream).state === 'writable'),
  _isArrayBufferView: (value) => ArrayBuffer.isView(value),
  _isUint8Array: (value) => value instanceof Uint8Array,
  _uint8ArrayToBuffer: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
});

// util.types: brand checks where the engine offers one, else the object's tag
const __tagOf = (value) => Object.prototype.toString.call(value).slice(8, -1);
const __hasBrand = (method, value) => {
  try { method.call(value); return true; } catch { return false; }
};
const __getterOf = (ctor, key) => Object.getOwnPropertyDescriptor(ctor.prototype, key).get;
const __typedArrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;
const __isMapValue = (value) => __hasBrand(__getterOf(Map, 'size'), value);
const __isSetValue = (value) => __hasBrand(__getterOf(Set, 'size'), value);
const __isArrayBufferValue = (value) => __hasBrand(__getterOf(ArrayBuffer, 'byteLength'), value);
const __isSharedValue = (value) => typeof SharedArrayBuffer === 'function' && __hasBrand(__getterOf(SharedArrayBuffer, 'byteLength'), value);
const __boxedTypes = { Number, String, Boolean, Symbol, BigInt };
const __isBoxedAs = (name, value) => typeof value === 'object' && value !== null && __hasBrand(__boxedTypes[name].prototype.valueOf, value);
const __isGlobalInstance = (name, value) => typeof globalThis[name] === 'function' && value instanceof globalThis[name];
const __typeChecks = {
  isMap: __isMapValue,
  isSet: __isSetValue,
  isWeakMap: (value) => __hasBrand(function () { WeakMap.prototype.has.call(this, {}); }, value),
  isWeakSet: (value) => __hasBrand(function () { WeakSet.prototype.has.call(this, {}); }, value),
  isMapIterator: (value) => __tagOf(value) === 'Map Iterator',
  isSetIterator: (value) => __tagOf(value) === 'Set Iterator',
  isDataView: (value) => __hasBrand(__getterOf(DataView, 'byteLength'), value),
  isArrayBufferView: (value) => ArrayBuffer.isView(value),
  isSharedArrayBuffer: __isSharedValue,
  isAnyArrayBuffer: (value) => __isArrayBufferValue(value) || __isSharedValue(value),
  isAsyncFunction: (value) => typeof value === 'function' && __tagOf(value).startsWith('Async'),
  isGeneratorFunction: (value) => typeof value === 'function' && __tagOf(value).endsWith('GeneratorFunction'),
  isGeneratorObject: (value) => typeof value === 'object' && /^(Async)?Generator$/.test(__tagOf(value)),
  isArgumentsObject: (value) => __tagOf(value) === 'Arguments',
  isModuleNamespaceObject: (value) => __tagOf(value) === 'Module' && !__ttNodeNamespaces.has(value),
  isNumberObject: (value) => __isBoxedAs('Number', value),
  isStringObject: (value) => __isBoxedAs('String', value),
  isBooleanObject: (value) => __isBoxedAs('Boolean', value),
  isSymbolObject: (value) => __isBoxedAs('Symbol', value),
  isBigIntObject: (value) => __isBoxedAs('BigInt', value),
  isBoxedPrimitive: (value) => Object.keys(__boxedTypes).some((name) => __isBoxedAs(name, value)),
  isCryptoKey: (value) => __isGlobalInstance('CryptoKey', value),
  isProxy: (value) => globalThis.__ttIsProxy(value),
  isExternal: (value) => globalThis.__ttIsExternal(value),
  isKeyObject: (value) => typeof __crypto.KeyObject === 'function' && value instanceof __crypto.KeyObject,
};
for (const name of 'Int8 Uint8 Uint8Clamped Int16 Uint16 Int32 Uint32 Float16 Float32 Float64 BigInt64 BigUint64'.split(' ')) {
  __typeChecks['is' + name + 'Array'] = (value) => __typedArrayTag.call(value) === name + 'Array';
}
__addMissing(__util.types, __typeChecks);

function __utilAborted(signal, resource) {
  if (!signal || !('aborted' in signal)) return Promise.reject(__argTypeError('signal', 'an instance of AbortSignal', signal));
  if (resource === null || typeof resource !== 'object') return Promise.reject(__argTypeError('resource', 'of type object', resource));
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => signal.addEventListener('abort', () => resolve(), __abortListenOptions));
}
const __logMonths = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const __logTime = (date) => [date.getHours(), date.getMinutes(), date.getSeconds()].map((part) => String(part).padStart(2, '0')).join(':');
function __utilLog(...args) {
  const now = new Date();
  console.log('%s - %s', now.getDate() + ' ' + __logMonths[now.getMonth()] + ' ' + __logTime(now), __nodeFormat(...args));
}
const __isPrimitiveValue = (value) => value === null || (typeof value !== 'object' && typeof value !== 'function');
__addMissing(__util, {
  aborted: __utilAborted,
  debug: __util.debuglog,
  log: __utilLog,
  toUSVString: (value) => String(value).toWellFormed(),
  transferableAbortController: () => new AbortController(),
  transferableAbortSignal: (signal) => signal,
  isArray: Array.isArray,
  isBoolean: (value) => typeof value === 'boolean',
  isBuffer: (value) => Buffer.isBuffer(value),
  isDate: __utilIsDate,
  isError: (value) => __tagOf(value) === 'Error' || value instanceof Error,
  isFunction: (value) => typeof value === 'function',
  isNull: (value) => value === null,
  isNullOrUndefined: (value) => value === null || value === undefined,
  isNumber: (value) => typeof value === 'number',
  isObject: (value) => value !== null && typeof value === 'object',
  isPrimitive: __isPrimitiveValue,
  isRegExp: (value) => __tagOf(value) === 'RegExp',
  isString: (value) => typeof value === 'string',
  isSymbol: (value) => typeof value === 'symbol',
  isUndefined: (value) => value === undefined,
});
__addUnsupported(__util, 'util', 'getCallSite setTraceSigInt');

__addMissing(__events, {
  usingDomains: false,
  getMaxListeners: (target) => target[__kMaxListeners] ?? target._maxListeners ?? __events.defaultMaxListeners ?? 10,
});
Object.defineProperty(__events, 'captureRejections', {
  get: () => __EventEmitter.prototype[__kCapture],
  set(value) {
    if (typeof value !== 'boolean') throw __usageTypeError('EventEmitter.captureRejections', 'property', 'boolean', value);
    __EventEmitter.prototype[__kCapture] = value;
  },
  enumerable: true,
  configurable: true,
});

// Module's own names; builtinModules is what `isBuiltin` accepts, without the `node:` prefix
const __isBuiltinModule = (id) => {
  if (typeof id !== 'string') return false;
  const name = id.startsWith('node:') ? id.slice(5) : id;
  return !name.startsWith('node:') && Object.hasOwn(globalThis.__nodeBuiltins, name);
};
__addMissing(__module, {
  isBuiltin: __isBuiltinModule,
  constants: Object.freeze({ compileCacheStatus: Object.freeze({ FAILED: 0, ENABLED: 1, ALREADY_ENABLED: 2, DISABLED: 3 }) }),
  enableCompileCache: () => ({ status: 3, message: 'turbo-test keeps its own cache' }),
  getCompileCacheDir: () => undefined,
  flushCompileCache: () => {},
});
__module.builtinModules.push(...Object.keys(globalThis.__nodeBuiltins).filter((name) => !name.startsWith('node:')).sort());
// Callers run these without asking first. `register` takes the ESM hooks of instrumentation
// libraries and runs none of them; there is no source map to find and nothing to sync.
__addMissing(__module, { register: () => {}, findSourceMap: () => undefined, syncBuiltinESMExports: () => { globalThis.__ttSyncBuiltins(); } });
__addUnsupported(__module, 'module', 'runMain');

const __urlModule = globalThis.__nodeBuiltins.url;
const __urlHostname = (domain) => {
  try { return new URL('http://' + domain).hostname; } catch { return ''; }
};
const __urlAuth = (url) => (url.username || url.password ? { auth: decodeURIComponent(url.username) + ':' + decodeURIComponent(url.password) } : {});
function __urlToHttpOptions(url) {
  return {
    ...url,
    protocol: url.protocol,
    hostname: url.hostname && url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname,
    hash: url.hash,
    search: url.search,
    pathname: url.pathname,
    path: (url.pathname || '') + (url.search || ''),
    href: url.href,
    ...(url.port === '' ? {} : { port: Number(url.port) }),
    ...__urlAuth(url),
  };
}
__addMissing(__urlModule, { Url, domainToASCII: (domain) => __urlHostname(String(domain)), domainToUnicode: (domain) => globalThis.__ttIdnaToUnicode(__urlHostname(String(domain))), resolve: __urlResolve, resolveObject: __urlResolveObject, urlToHttpOptions: __urlToHttpOptions });

const __osMachines = { x64: 'x86_64', arm64: 'arm64', ia32: 'i686' };
const __osMachine = () => {
  const arch = __os.arch();
  if (arch === 'arm64' && __os.platform() === 'linux') return 'aarch64';
  return __osMachines[arch] || arch;
};
__addMissing(__os, { devNull: (globalThis.__ttPlatform === 'win32' ? '\\\\.\\nul' : '/dev/null'), machine: __osMachine });

const __surfaceBytes = (input) => {
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (__isArrayBufferValue(input)) return new Uint8Array(input);
  throw __argTypeError('input', 'an instance of ArrayBuffer, Buffer, or TypedArray', input);
};
const __isUtf8Bytes = (input) => {
  const bytes = __surfaceBytes(input);
  try { new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); return true; } catch { return false; }
};
// buffer.transcode: what the target encoding cannot hold becomes '?'
const __transcodeLimits = { ascii: /[^\x00-\x7f]/gu, latin1: /[^\x00-\xff]/gu, binary: /[^\x00-\xff]/gu, utf8: null, 'utf-8': null, ucs2: null, 'ucs-2': null, utf16le: null, 'utf-16le': null };
function __transcode(source, from, to) {
  if (!(source instanceof Uint8Array)) throw __argTypeError('source', 'an instance of Buffer or Uint8Array', source);
  if (!Object.hasOwn(__transcodeLimits, from) || !Object.hasOwn(__transcodeLimits, to)) {
    throw Object.assign(new Error('Unable to transcode Buffer [U_ILLEGAL_ARGUMENT_ERROR]'), { code: 'U_ILLEGAL_ARGUMENT_ERROR', errno: 1 });
  }
  const bytes = Buffer.from(source.buffer, source.byteOffset, source.byteLength);
  // a byte above 127 is no ascii: the replacement character, where toString drops its high bit
  const text = from === 'ascii' ? bytes.toString('latin1').replace(__transcodeLimits.ascii, '\ufffd') : bytes.toString(from);
  const limit = __transcodeLimits[to];
  return Buffer.from(limit ? text.replace(limit, '?') : text, to);
}
__addMissing(__buffer, {
  INSPECT_MAX_BYTES: 50,
  SlowBuffer: function SlowBuffer(size) { return Buffer.allocUnsafeSlow(size); },
  isAscii: (input) => __surfaceBytes(input).every((byte) => byte < 128),
  isUtf8: __isUtf8Bytes,
  transcode: __transcode,
});

// the console's other methods, in the manner of its `group` and `count`. This is the global
// console, so none of them may throw: code calls console.createTask where it finds it.
function __consoleTask(name) {
  if (typeof name !== 'string' || !name) throw __argTypeError('name', 'a non-empty string', name);
  return { run: (task) => task() };
}
__addMissing(__nodeConsole, {
  createTask: __consoleTask, context: () => Object.assign({}, __nodeConsole),
  clear: __noop, countReset: __noop, dirxml: __nodeConsole.log, groupCollapsed: __nodeConsole.group,
  profile: __noop, profileEnd: __noop, timeLog: __noop, timeStamp: __noop,
});

__addMissing(globalThis.__nodeBuiltins.querystring, {
  unescapeBuffer: (text, decodeSpaces) => Buffer.from(__qsUnescapeBytes(decodeSpaces ? String(text).replace(/\+/g, ' ') : String(text))),
});
__path.win32.win32 = __path.win32;

__addMissing(__fs, {
  F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1,
  FileReadStream: __fs.ReadStream,
  FileWriteStream: __fs.WriteStream,
  openAsBlob: async (path, options = {}) => new Blob([__fs.readFileSync(path)], { type: options.type || '' }),
});
// fs.writev / readv (Node 12.9 / 13.13): one buffer after the other, up to a short count
const __checkBuffers = (buffers) => {
  if (Array.isArray(buffers) && buffers.every((buffer) => ArrayBuffer.isView(buffer))) return;
  throw __fsArgumentError('ERR_INVALID_ARG_TYPE', 'The "buffers" argument must be an ArrayBufferView[].' + __usageReceived(buffers));
};
const __vectorSync = (one) => (fd, buffers, position) => {
  __checkBuffers(buffers);
  const start = __fsPosition(position);
  let total = 0;
  for (const buffer of buffers) {
    const count = one(fd, buffer, 0, buffer.byteLength, start < 0 ? null : start + total);
    total += count;
    if (count < buffer.byteLength) break;
  }
  return total;
};
const __vectorCallback = (sync, waiting) => (fd, buffers, ...rest) => {
  const callback = rest.pop();
  __checkBuffers(buffers);
  const wait = __fsCanWait(fd) && waiting(fd, buffers, rest[0]);
  if (wait) { wait(__finishing((error, count) => (error ? callback(error) : callback(null, count, buffers)))); return; }
  __streamTick(() => {
    let count;
    try { count = sync(fd, buffers, rest[0]); } catch (error) { callback(error); return; }
    callback(null, count, buffers);
  });
};
const __writevSync = __vectorSync((...args) => __fs.writeSync(...args));
const __readvSync = __vectorSync((...args) => __fs.readSync(...args));
// fs.glob (Node 22.0): the matches of globSync, to a callback or one by one
function __globCallback(pattern, options, callback) {
  if (typeof options === 'function') { callback = options; options = {}; }
  __streamTick(() => {
    let matches;
    try { matches = __fs.globSync(pattern, options); } catch (error) { callback(error); return; }
    callback(null, matches);
  });
}
async function* __globIterator(pattern, options) { yield* __fs.globSync(pattern, options); }
__addMissing(__fs, { writevSync: __writevSync, readvSync: __readvSync, writev: __vectorCallback(__writevSync, __fdWritevWait), readv: __vectorCallback(__readvSync, __fdReadvWait), glob: __globCallback });
// the names in what `util.promisify` gives for them
for (const [name, ...names] of [['read', 'bytesRead', 'buffer'], ['write', 'bytesWritten', 'buffer'], ['readv', 'bytesRead', 'buffers'], ['writev', 'bytesWritten', 'buffer']]) __utilPromisifyArgs.set(__fs[name], names);
__addMissing(__fs.promises, { glob: __globIterator });
__addUnsupported(__assert, 'assert', 'CallTracker');
__addUnsupported(__assertStrict, 'assert', 'CallTracker');

const __perfHooks = globalThis.__nodeBuiltins.perf_hooks;

__addMissing(__worker_threads, { isInternalThread: false, threadName: '' });
__addUnsupported(__worker_threads, 'worker_threads', 'moveMessagePortToContext postMessageToThread');
