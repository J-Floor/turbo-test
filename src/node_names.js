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
    return [...own, __path.resolve(process.execPath, '..', '..', 'lib', 'node')];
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
