// ---- names of Node 24 that few files use, in every environment ----
const __hiddenValue = (value) => ({ value, writable: true, enumerable: false, configurable: true });
const __hiddenTag = (value) => ({ value, writable: false, enumerable: false, configurable: true });

__lazyNames(__util, 'mime', 'MIMEType MIMEParams');
__lazyNames(__util, 'util_pace', 'debounce throttle');
__lazyCalls(__util, 'util', { diff: 2, getSystemErrorName: 1, getSystemErrorMap: 0, getSystemErrorMessage: 1, markPromiseAsHandled: 1, convertProcessSignalToExitCode: 1 });
__util.getCallSites = function getCallSites(frameCount = 10, options = undefined) {
  return __part('util').getCallSites(getCallSites, frameCount, options);
};

for (const target of [__assert, __assertStrict]) {
  __lazyCalls(target, 'assert', { partialDeepStrictEqual: 3 });
  __lazyNames(target, 'assert', 'Assert');
}
Object.defineProperties(__AssertionError.prototype, {
  toString: __hiddenValue(function toString() { return `${this.name} [${this.code}]: ${this.message}`; }),
  // without the methods of its values, and only the end of a long text, as Node has it
  [__inspectCustom]: __hiddenValue(function (_, options) {
    const { actual, expected } = this;
    try {
      this.actual = __assertionText(actual);
      this.expected = __assertionText(expected);
      return __nodeInspect(this, { ...options, customInspect: false, depth: 0 });
    } finally { Object.assign(this, { actual, expected }); }
  }),
});
function __assertionText(value) {
  if (typeof value !== 'string') return value;
  const lines = value.split('\n', 11);
  if (lines.length > 10) return lines.slice(0, 10).join('\n') + '\n...';
  return value.length > 512 ? value.slice(512) + '...' : value;
}

for (const [name, value] of Object.entries({ kMaxEventTargetListeners: __kMaxListeners, kMaxEventTargetListenersWarned: __kMaxListenersWarned })) {
  Object.defineProperty(__events, name, { value });
}

// blob: URLs: a Blob is held until its URL is revoked
const __blobUrls = new Map();
__nodeURL.createObjectURL = Object.defineProperty(function createObjectURL(blob) {
  if (!(blob instanceof Blob)) throw __argTypeError('obj', 'an instance of Blob', blob);
  const id = __crypto.randomUUID();
  __blobUrls.set(id, blob);
  return `blob:nodedata:${id}`;
}, 'length', { value: 1 });
const __blobUrlId = (url) => /^blob:nodedata:([^:?#]*)/i.exec(url.trim())?.[1];
__nodeURL.revokeObjectURL = function revokeObjectURL(url) { __blobUrls.delete(__blobUrlId(`${url}`)); };
__buffer.resolveObjectURL = function resolveObjectURL(url) {
  const blob = __blobUrls.get(__blobUrlId(`${url}`));
  return blob?.slice(0, blob.size, blob.type);
};

const __pathUrl = (path) => {
  const url = typeof path === 'string' ? new __nodeURL(path) : path;
  if (!__isUrlLike(url)) throw __argTypeError('path', 'of type string or an instance of URL', path);
  if (url.protocol !== 'file:') throw __codecError(TypeError, 'ERR_INVALID_URL_SCHEME', 'The URL must be of scheme file');
  return url;
};
// the bytes of a path that need not be UTF-8
__urlModule.fileURLToPathBuffer = function fileURLToPathBuffer(path, options = undefined) {
  const url = __pathUrl(path);
  if (options?.windows ?? __ttWin()) return Buffer.from(globalThis.__fileURLToPath(url, { windows: true }));
  if (url.hostname !== '') throw __codecError(TypeError, 'ERR_INVALID_FILE_URL_HOST', `File URL host must be "localhost" or empty on ${process.platform}`);
  return Buffer.from(__qsUnescapeBytes(url.pathname));
};

function __checkBoolean(name, value) {
  if (typeof value !== 'boolean') throw __usageTypeError(name, name.includes('.') ? 'property' : 'argument', 'boolean', value);
}
// module.wrap and its neighbours
const __moduleWrapper = ['(function (exports, require, module, __filename, __dirname) { ', '\n});'];
Object.assign(__module, {
  wrapper: __moduleWrapper,
  wrap: (script) => __moduleWrapper[0] + script + __moduleWrapper[1],
  // stacks here have the source's positions in any case
  getSourceMapsSupport: () => __sourceMaps,
  setSourceMapsSupport(enabled, options = {}) {
    __checkBoolean('enabled', enabled);
    if (options === null || typeof options !== 'object') throw __usageTypeError('options', 'argument', 'object', options);
    const { nodeModules = false, generatedCode = false } = options;
    __checkBoolean('options.nodeModules', nodeModules);
    __checkBoolean('options.generatedCode', generatedCode);
    __sourceMaps = Object.freeze({ __proto__: null, enabled, nodeModules, generatedCode });
  },
});
let __sourceMaps = Object.freeze({ __proto__: null, enabled: false, nodeModules: false, generatedCode: false });
Object.defineProperty(__module, 'globalPaths', {
  get() {
    const home = process.env.HOME;
    const own = home ? [__path.resolve(home, '.node_modules'), __path.resolve(home, '.node_libraries')] : [];
    return [...own, __path.resolve(globalThis.__ttNodeExecutable, '..', '..', 'lib', 'node')];
  },
  set(value) { Object.defineProperty(__module, 'globalPaths', __enumerableValue(value)); },
  enumerable: true, configurable: true,
});
__lazyNames(__module, 'module', 'SourceMap');
__lazyCalls(__module, 'module', { findPackageJSON: 1 });

// process: what Node says about itself comes from the Node of process.execPath
for (const name of 'acorn ada amaro ares brotli cldr icu llhttp merve nbytes ncrypto nghttp2 nghttp3 ngtcp2 openssl simdjson simdutf sqlite tz undici unicode uv uvwasi zlib zstd'.split(' ')) {
  Object.defineProperty(process.versions, name, { get: () => __part('process').versions[name], enumerable: true, configurable: true });
}
for (const name of ['lts', 'sourceUrl', 'headersUrl']) {
  Object.defineProperty(process.release, name, { get: () => __part('process').release[name], enumerable: true, configurable: true });
}
__lazyNames(process, 'process', 'config allowedNodeEnvironmentFlags finalization');
if (globalThis.__ttPlatform !== 'win32') __lazyCalls(process, 'process', { initgroups: 2, setgroups: 1, setegid: 1, seteuid: 1, setgid: 1, setuid: 1 });
Object.assign(process, {
  domain: null, debugPort: 9229, mainModule: undefined,
  features: {
    inspector: true, debug: false, uv: true, ipv6: true, tls_alpn: true, tls_sni: true, tls_ocsp: true, tls: true,
    openssl_is_boringssl: false, cached_builtins: true, require_module: true, quic: false, typescript: 'strip',
  },
  reallyExit() { __refuseEnd('process.reallyExit()'); },
  setSourceMapsEnabled(enabled) { __module.setSourceMapsSupport(enabled, { nodeModules: enabled, generatedCode: enabled }); },
  setUncaughtExceptionCaptureCallback(fn) {
    if (fn !== null && typeof fn !== 'function') throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "fn" argument must be of type function or null.${__usageReceived(fn)}`);
    if (fn !== null && __uncaughtCapture !== null) {
      throw __codecError(Error, 'ERR_UNCAUGHT_EXCEPTION_CAPTURE_ALREADY_SET', '`process.setupUncaughtExceptionCapture()` was called while a capture callback was already active');
    }
    __uncaughtCapture = fn;
  },
  hasUncaughtExceptionCaptureCallback: () => __uncaughtCapture !== null,
});
__runtimeBackendResets.push(() => { __uncaughtCapture = null; __exitCode = undefined; });
let __exitCode;
const __exitCodeOf = (value) => (typeof value === 'string' && value.trim() !== '' && Number.isInteger(Number(value)) ? Number(value) : value);
Object.defineProperties(process, {
  sourceMapsEnabled: { get: () => __sourceMaps.enabled, enumerable: true, configurable: true },
  exitCode: {
    get: () => __exitCode,
    set(value) {
      const code = __exitCodeOf(value ?? undefined);
      if (code !== undefined) __integerWithin('code', code, -(2 ** 31), 2 ** 32 - 1);
      __exitCode = code;
    },
    enumerable: true, configurable: true,
  },
  [Symbol.toStringTag]: __hiddenTag('process'),
});

// streams
__lazyCalls(__stream, 'streams', { compose: 0 });
__Duplex.from = function from(body) { return __part('streams').from(body); };
__Readable.wrap = function wrap(source, options) { return __part('streams').wrapped(source, options); };
__lazyCalls(__Readable.prototype, 'streams', { wrap: 1 });
__Readable.prototype.compose = function compose(stream, options) {
  const { signal } = __operatorOptions(options);
  const composed = __stream.compose(this, stream);
  return signal ? __addAbortSignal(signal, composed) : composed;
};
// `await using`: what has not ended is aborted
const __streamDisposer = (ended) => function () {
  let stopped;
  if (!this.destroyed) {
    stopped = this[ended] ? null : __abortError();
    this.destroy(stopped);
  }
  return new Promise((resolve, reject) => __finished(this, (error) => (error && error !== stopped ? reject(error) : resolve())));
};
for (const [{ prototype }, ended] of [[__Readable, 'readableEnded'], [__Writable, 'writableFinished']]) {
  prototype[Symbol.asyncDispose] = __streamDisposer(ended);
  prototype[Symbol.for('nodejs.rejection')] = function (error) { this.destroy(error); };
}
__Writable.prototype.pipe = function pipe() { __streamErrorOrDestroy(this, __streamError('ERR_STREAM_CANNOT_PIPE', 'Cannot pipe, not readable')); };
__Stream.prototype.eventNames = function eventNames() { return __EventEmitter.prototype.eventNames.call(this); };

// ---- how util.inspect shows the web classes ----
// `shown` gives what is printed for the object; `alone`: without the name of the class. Those of
// fetch show themselves at every depth, as undici has it.
function __fetchShows(type, shown) {
  Object.defineProperty(type.prototype, __inspectCustom, __hiddenValue(function (depth, options) {
    return this === type.prototype ? this : `${this.constructor.name} ${__nodeInspect(shown(this), { ...options, depth: options.depth ?? depth })}`;
  }));
}
function __webShows(type, shown, alone = false) {
  Object.defineProperty(type.prototype, __inspectCustom, __hiddenValue(function (depth, options) {
    const { name } = this.constructor;
    if (this === type.prototype) return this;
    if (depth < 0) return `[${name}]`;
    if (alone) return __nodeInspect(shown(this), options);
    return `${name} ${__nodeInspect(shown(this), { ...options, depth: options.depth == null ? null : options.depth - 1 })}`;
  }));
}
const __webFields = (names) => (object) => Object.fromEntries(names.split(' ').map((name) => [name, object[name]]));
function __formFields(form) {
  const fields = Object.create(null);
  for (const [name, value] of form) {
    if (name in fields) fields[name] = [].concat(fields[name], value);
    else fields[name] = value;
  }
  return Object.assign({}, fields);
}
__fetchShows(Headers, __headersShown);
__fetchShows(FormData, __formFields);
__fetchShows(Request, __webFields('method url headers destination referrer referrerPolicy mode credentials cache redirect integrity keepalive isReloadNavigation isHistoryNavigation signal'));
__fetchShows(Response, __webFields('status statusText headers body bodyUsed ok redirected type url'));
__webShows(Blob, __webFields('size type'));
__webShows(File, __webFields('size type name lastModified'));
__webShows(TextDecoder, __webFields('encoding fatal ignoreBOM'));
__webShows(TextEncoder, __webFields('encoding'), true);
__webShows(TextEncoderStream, __webFields('encoding readable writable'));
__webShows(TextDecoderStream, __webFields('encoding fatal ignoreBOM readable writable'));
for (const type of [CompressionStream, DecompressionStream]) __webShows(type, __webFields('readable writable'));
Object.defineProperty(Request.prototype, 'attribute', { value: undefined, enumerable: true }); // a name that undici lists and does not have
for (const name of ['isReloadNavigation', 'isHistoryNavigation']) Object.defineProperty(Request.prototype, name, { get() { return false; }, enumerable: true, configurable: true });
// a Buffer prints and slices with methods of its own class
__hideOn(Buffer.prototype, { subarray(...range) { return Uint8Array.prototype.subarray.apply(this, range); }, [__inspectCustom](_, options) { return __rawBuffer(this, this.constructor.name, options); } });
function __hideOn(target, values) { for (const name of Reflect.ownKeys(values)) if (!Object.hasOwn(target, name)) Object.defineProperty(target, name, __enumerableValue(values[name])); }

// ---- the classes of crypto.subtle and of the global crypto ----
function __webClass(name, object, getters) {
  const type = { [name]: class { constructor() { throw __codecError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor'); } } }[name];
  for (const key of Object.keys(object)) {
    const value = object[key];
    delete object[key];
    Object.defineProperty(type.prototype, key, getters.includes(key) ? { get: () => value, enumerable: true, configurable: true } : __enumerableValue(value));
  }
  Object.defineProperty(type.prototype, Symbol.toStringTag, __hiddenTag(name));
  Object.setPrototypeOf(object, type.prototype);
  if (!(name in globalThis)) Object.defineProperty(globalThis, name, __hiddenValue(type));
}
__webClass('SubtleCrypto', globalThis.crypto.subtle, []);
__webClass('Crypto', globalThis.crypto, ['subtle']);

// ---- small ones ----
for (const name of ['arch', 'availableParallelism', 'endianness', 'freemem', 'homedir', 'hostname', 'platform', 'release', 'tmpdir', 'totalmem', 'type', 'uptime', 'version', 'machine']) {
  Object.defineProperty(__os[name], Symbol.toPrimitive, { value: () => __os[name](), enumerable: true });
}
Object.defineProperty(__fs.exists, __promisified, { value: (path) => new Promise((resolve) => __fs.exists(path, resolve)), enumerable: true });
Object.defineProperty(__nodeConsole, Symbol.toStringTag, __hiddenTag('console'));
Object.defineProperty(__NodeConsole, Symbol.hasInstance, { value: (object) => object === __nodeConsole || Function.prototype[Symbol.hasInstance].call(__NodeConsole, object) });
__NodeConsole.prototype.dirxml = __NodeConsole.prototype.log;

// ---- messages between contexts ----
Object.defineProperty(__NodeMessageEvent.prototype, 'initMessageEvent', __enumerableValue(function initMessageEvent(type, ...rest) {
  if (!(this instanceof __NodeMessageEvent)) throw new TypeError('Illegal invocation');
  if (arguments.length === 0) throw new TypeError('MessageEvent.initMessageEvent: 1 argument required, but 0 found.');
  const names = ['bubbles', 'cancelable', 'data', 'origin', 'lastEventId', 'source', 'ports'];
  return new __NodeMessageEvent(type, Object.fromEntries(names.map((name, at) => [name, rest[at]]).filter(([, value]) => value !== undefined)));
}));
__lazyNames(__worker_threads, 'channel', 'BroadcastChannel');
__lazyCalls(__worker_threads, 'channel', { receiveMessageOnPort: 1 });
// a global that loads when it is read, and is not listed
function __lazyGlobal(name, read) {
  if (name in globalThis) return;
  const set = (value) => Object.defineProperty(globalThis, name, __hiddenValue(value));
  Object.defineProperty(globalThis, name, { get() { const value = read(); set(value); return value; }, set, enumerable: false, configurable: true });
}
__lazyGlobal('BroadcastChannel', () => __worker_threads.BroadcastChannel);

// ---- URLPattern ----
__lazyNames(__urlModule, 'urlpattern', 'URLPattern');
__lazyGlobal('URLPattern', () => __urlModule.URLPattern);
Url.prototype.parse = function parse(url, parseQueryString, slashesDenoteHost) { return Object.assign(this, __urlModule.parse(url, parseQueryString, slashesDenoteHost)); };
Url.prototype.parseHost = function parseHost() {
  const [port] = /:[0-9]*$/.exec(this.host) ?? [''];
  if (port.length > 1) this.port = port.slice(1);
  const host = this.host.slice(0, this.host.length - port.length);
  if (host) this.hostname = host;
};

// ---- constants ----
const __perfConstants = ['ENTRY_TYPE_GC ENTRY_TYPE_HTTP ENTRY_TYPE_HTTP2 ENTRY_TYPE_NET ENTRY_TYPE_DNS ENTRY_TYPE_QUIC',
  'MILESTONE_TIME_ORIGIN_TIMESTAMP MILESTONE_TIME_ORIGIN MILESTONE_ENVIRONMENT MILESTONE_NODE_START MILESTONE_V8_START MILESTONE_LOOP_START MILESTONE_LOOP_EXIT MILESTONE_BOOTSTRAP_COMPLETE'];
for (const names of __perfConstants) names.split(' ').forEach((name, value) => Object.defineProperty(__perfHooks.constants, 'NODE_PERFORMANCE_' + name, { value }));
Object.assign(__fs.constants, { UV_FS_O_TEMPORARY: 0, UV_FS_O_SHORT_LIVED: 0, UV_FS_O_SEQUENTIAL: 0, UV_FS_O_RANDOM: 0 });
__os.constants.UV_UDP_REUSEADDR = 4;
__os.constants.dlopen = Object.freeze(Object.assign(Object.create(null), globalThis.__ttPlatform === 'linux'
  ? { RTLD_LAZY: 1, RTLD_NOW: 2, RTLD_GLOBAL: 256, RTLD_LOCAL: 0, RTLD_DEEPBIND: 8 }
  : { RTLD_LAZY: 1, RTLD_NOW: 2, RTLD_GLOBAL: 8, RTLD_LOCAL: 4 }));

// ---- the rest of fs and diagnostics_channel ----
Dir.prototype.entries = Dir.prototype[Symbol.asyncIterator];
__fs.WriteStream.prototype.destroySoon = __fs.WriteStream.prototype.end;
Object.defineProperty(__dc.Channel, Symbol.hasInstance, { value: (channel) => Object.getPrototypeOf(channel) === __dc.Channel.prototype, configurable: true });

// A function is called by its name in the module, also where it has another one in this source.
function __nameMembers(target) {
  for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(target))) {
    if (typeof value === 'function' && value !== __noop && /^(__|$)/.test(value.name) && Object.getOwnPropertyDescriptor(value, 'name')?.configurable !== false) Object.defineProperty(value, 'name', { value: name, configurable: true });
  }
}
// the modules that are there by now: one of the backend is a getter until it is loaded
function __nameModules(modules, named = new Set()) {
  for (const { value } of Object.values(Object.getOwnPropertyDescriptors(modules))) if (value !== undefined) named.add(value);
  for (const module of named) __nameMembers(module);
}
__nameModules(globalThis.__nodeBuiltins, new Set([__fs.promises]));
