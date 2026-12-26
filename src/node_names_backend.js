// ---- names of Node 24 that few files use, of the modules that only the Node environment has ----
if ((globalThis.__ttEnvName || 'node') === 'node') Object.defineProperty(globalThis, Symbol.toStringTag, __hiddenTag('global'));

__lazyCalls(__readline, 'readline', { emitKeypressEvents: 1 });
__lazyNames(__readlinePromises, 'readline', 'Readline');

// Its listeners run in the async context that the emitter was made in.
Object.defineProperty(__events, 'EventEmitterAsyncResource', { get: () => __part('events').EventEmitterAsyncResource, enumerable: true, configurable: true });

Object.defineProperty(__async_hooks, 'asyncWrapProviders', {
  get() {
    const names = 'NONE DIRHANDLE DNSCHANNEL ELDHISTOGRAM FILEHANDLE FILEHANDLECLOSEREQ BLOBREADER FSEVENTWRAP FSREQCALLBACK FSREQPROMISE GETADDRINFOREQWRAP GETNAMEINFOREQWRAP HEAPSNAPSHOT '
      + 'HTTP2SESSION HTTP2STREAM HTTP2PING HTTP2SETTINGS HTTPINCOMINGMESSAGE HTTPCLIENTREQUEST LOCKS JSSTREAM JSUDPWRAP MESSAGEPORT PIPECONNECTWRAP PIPESERVERWRAP PIPEWRAP PROCESSWRAP PROMISE '
      + 'QUERYWRAP QUIC_ENDPOINT QUIC_LOGSTREAM QUIC_SESSION QUIC_STREAM QUIC_UDP SHUTDOWNWRAP SIGNALWRAP STATWATCHER STREAMPIPE TCPCONNECTWRAP TCPSERVERWRAP TCPWRAP TTYWRAP UDPSENDWRAP UDPWRAP '
      + 'SIGINTWATCHDOG WORKER WORKERCPUPROFILE WORKERCPUUSAGE WORKERHEAPPROFILE WORKERHEAPSNAPSHOT WORKERHEAPSTATISTICS WRITEWRAP ZLIB CHECKPRIMEREQUEST PBKDF2REQUEST KEYPAIRGENREQUEST KEYGENREQUEST '
      + 'KEYEXPORTREQUEST ARGON2REQUEST CIPHERREQUEST DERIVEBITSREQUEST HASHREQUEST RANDOMBYTESREQUEST RANDOMPRIMEREQUEST SCRYPTREQUEST SIGNREQUEST TLSWRAP VERIFYREQUEST';
    return Object.freeze(Object.assign(Object.create(null), Object.fromEntries(names.split(' ').map((name, id) => [name, id]))));
  },
  set(value) { __overwrite(this, 'asyncWrapProviders', value); },
  enumerable: true, configurable: true,
});
// `using scope = storage.withScope(value)`: the value until the end of the block
class __RunScope {
  #storage;
  #before;
  #disposed = false;
  constructor(storage, store) {
    this.#storage = storage;
    this.#before = storage.getStore();
    storage.enterWith(store);
  }
  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#storage.enterWith(this.#before);
  }
  [Symbol.dispose]() { this.dispose(); }
}
Object.defineProperty(__RunScope, 'name', { value: 'RunScope' });
Object.defineProperty(__AsyncLocalStorage.prototype, 'withScope', __hiddenValue(function withScope(store) { return new __RunScope(this, store); }));

// ---- net, http and tls: `await using`, and what a listener that rejects does to a connection ----
const __rejection = Symbol.for('nodejs.rejection');
const __serverClosed = (server) => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
// `drop` ends the connection of `event`; every other event becomes an 'error'
const __rejectionTo = (event, drop) => function (error, name, ...args) {
  if (name === event) drop(error, ...args);
  else if (event === 'connection') this.emit('error', error);
  else __net.Server.prototype[__rejection].call(this, error, name, ...args);
};
function __httpRejected(error, request, response) {
  if (response.headersSent || response.writableEnded) { response.destroy(); return; }
  for (const name of response.getHeaderNames()) response.removeHeader(name); // none of them leaks
  response.statusCode = 500;
  response.end(__http.STATUS_CODES[500]);
}
const __dropSocket = (error, socket) => socket.destroy(error);
Object.assign(__net.Server.prototype, { async [Symbol.asyncDispose]() { if (this.listening) await __serverClosed(this); }, [__rejection]: __rejectionTo('connection', __dropSocket) });
for (const { Server } of [__http, __https]) Object.assign(Server.prototype, { async [Symbol.asyncDispose]() { await __serverClosed(this); } });
__http.Server.prototype[__rejection] = __rejectionTo('request', __httpRejected);
__http.OutgoingMessage.prototype[__rejection] = function (error) { this.destroy(error); };
__tls.Server.prototype[__rejection] = __rejectionTo('secureConnection', __dropSocket);
__childProcess.ChildProcess.prototype[Symbol.dispose] = function () { if (!this.killed) this.kill(); };

function SecureContext(secureProtocol, secureOptions, minVersion, maxVersion) { return __tlsCreateSecureContext({ secureProtocol, secureOptions, minVersion, maxVersion }); }
SecureContext.prototype = __SecureContext.prototype;
Object.defineProperty(SecureContext.prototype, 'constructor', __hiddenValue(SecureContext));
Object.assign(__tls, {
  SecureContext,
  getCiphers: () => [...__TLS_SUITES_13, ...__TLS_SUITES.map((suite) => __tlsCipher(suite).name)].map((name) => name.toLowerCase()).sort(),
  getCertificateCompressionAlgorithms: () => [], // certificates go uncompressed here
  convertALPNProtocols: function convertALPNProtocols(protocols, out) {
    if (!Array.isArray(protocols) && !ArrayBuffer.isView(protocols)) return;
    const names = __tlsProtocols(protocols).map((name) => Buffer.from(name, 'latin1'));
    out.ALPNProtocols = Buffer.concat(names.flatMap((name) => [Buffer.of(name.length), name]));
  },
});

// There are no HTTP/2 sessions here (connect() and createServer() only load), but these need none.
__lazyNames(__http2, 'http2', 'constants');
__lazyCalls(__http2, 'http2', { getPackedSettings: 1, getUnpackedSettings: 1 });

// ---- WebAssembly: V8 makes it anew for each context ----
// the bytes of a Response with a module in it
async function __wasmBytes(source) {
  const response = await source;
  if (!(response instanceof Response)) throw __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "source" argument must be an instance of Response or an Promise resolving to Response.${__usageReceived(response)}`);
  const type = response.headers.get('content-type');
  if (type !== 'application/wasm') throw __codecError(TypeError, 'ERR_WEBASSEMBLY_RESPONSE', `WebAssembly response has unsupported MIME type '${type}'`);
  if (!response.ok) throw __codecError(TypeError, 'ERR_WEBASSEMBLY_RESPONSE', `WebAssembly response has status code ${response.status}`);
  if (response.bodyUsed) throw __codecError(TypeError, 'ERR_WEBASSEMBLY_RESPONSE', 'WebAssembly response body has already been used');
  return response.arrayBuffer();
}
// V8 ends a compilation in a task of the event loop, which would sleep until something else is due.
// Meanwhile a turn is a millisecond of real time: a clock that jumps would run into the test's timeout.
// One interval for all of them: with one each, some would always be due, and V8's tasks never had a turn.
let __wasmTurns;
function __wasmStarted() {
  const { gen } = __loop;
  if (__loop.compiling++ === 0) __wasmTurns = __realTimers.setInterval(__noop, 1);
  return () => {
    // (one of an earlier file is not counted any more)
    if (gen === __loop.gen && --__loop.compiling === 0) __realTimers.clearInterval(__wasmTurns);
  };
}
function __wasmAwaited(name, length, run) {
  const awaited = { [name](...args) {
    const done = __wasmStarted();
    const result = run(...args);
    result.then(done, done);
    return result;
  } }[name];
  Object.defineProperty(awaited, 'length', { value: length, configurable: true });
  Object.defineProperty(WebAssembly, name, __enumerableValue(awaited));
}
if (typeof WebAssembly === 'object') {
  const { compile, instantiate } = WebAssembly;
  __wasmAwaited('compile', 1, compile);
  __wasmAwaited('instantiate', 1, instantiate);
  for (const [name, run] of [['compile', compile], ['instantiate', instantiate]]) {
    __wasmAwaited(name + 'Streaming', 1, async (source, ...rest) => {
      const bytes = await __wasmBytes(source);
      try { return await run(bytes, ...rest); } catch (error) { error.message = String(error.message).replace(`${name}()`, `${name}Streaming()`); throw error; }
    });
  }
}

// ---- v8, locks and the rest ----
__lazyNames(__v8, 'v8', 'Serializer Deserializer DefaultSerializer DefaultDeserializer');
__lazyCalls(__v8, 'v8', { serialize: 1, deserialize: 1, getHeapSnapshot: 1, writeHeapSnapshot: 2 });
Object.assign(__v8, {
  cachedDataVersionTag: () => globalThis.__ttHeapFacts('version'),
  isStringOneByteRepresentation(content) {
    if (typeof content !== 'string') throw __usageTypeError('content', 'argument', 'string', content);
    return globalThis.__ttHeapFacts('one byte', content);
  },
  getHeapSpaceStatistics: () => JSON.parse(globalThis.__ttHeapFacts('spaces')),
  getHeapCodeStatistics() {
    const names = ['code_and_metadata_size', 'bytecode_and_metadata_size', 'external_script_source_size', 'cpu_profiler_metadata_size'];
    return Object.fromEntries(globalThis.__ttHeapFacts('code').map((size, index) => [names[index], size]));
  },
});
__runtimeBackendResets.push(() => { __tlsOwnRoots = null; });
__lazyNames(__worker_threads, 'locks', 'locks');
Object.defineProperty(__NodeNavigator.prototype, 'locks', { get() { return __part('locks').locks; }, enumerable: true, configurable: true });
// as in Node, which has it on macOS only
if (process.platform !== 'darwin') __fs.promises.lchmod = async function lchmod(path, mode) { throw __codecError(Error, 'ERR_METHOD_NOT_IMPLEMENTED', 'The lchmod() method is not implemented'); };
// Its functions get their names when a module is first asked for: that costs more than all else here.
const __namedLater = new Set([__async_hooks, __childProcess, __crypto, __dgram, __dns, __dns.promises, __http, __https, __net, __readline, __tls, __tty, __v8, __vm, __zlib]);
function __nameLater(name, module) {
  const settle = (value) => Object.defineProperty(__nodeBuiltins, name, __enumerableValue(value));
  const get = () => {
    settle(module);
    if (module === __zlib && !module.constants) __zlibFillConstants();
    __nameModules({}, new Set([module, module.promises ?? module]));
    return module;
  };
  Object.defineProperty(__nodeBuiltins, name, { get, set: settle, enumerable: true, configurable: true });
}
// the certificate that this side shows, and what the handshake agreed on
const __tlsGroups = { X25519: ['X25519', 253], secp256r1: ['prime256v1', 256], secp384r1: ['secp384r1', 384] };
function __tlsCheckExport(length, label) {
  if (typeof length !== 'number') throw __usageTypeError('length', 'argument', 'number', length);
  if (length !== length >>> 0 || length === 0) throw __codecError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "length" is out of range. It must be ${Number.isInteger(length) ? '>= 1 && <= 4294967295' : 'an integer'}. Received ${length}`);
  if (typeof label !== 'string') throw __usageTypeError('label', 'argument', 'string', label);
}
function __tlsCheckExportContext(context) {
  if (context !== undefined && !ArrayBuffer.isView(context)) throw __argTypeError('context', 'an instance of Buffer, TypedArray, or DataView', context);
}
Object.assign(__tls.TLSSocket.prototype, {
  getEphemeralKeyInfo: function getEphemeralKeyInfo() {
    if (this.destroyed || this._tls.server || this._tls.isServer) return null;
    const [name, size] = __tlsGroups[this._tls.group] ?? [];
    return name ? { type: 'ECDH', name, size } : {};
  },
  exportKeyingMaterial: function exportKeyingMaterial(length, label, context) {
    __tlsCheckExport(length, label);
    __tlsCheckExportContext(context);
    if (!this._tls.secured) throw __codecError(Error, 'ERR_TLS_INVALID_STATE', 'TLS socket connection must be securely established');
    const made = __tcpNative('export', { id: this._tcpId, length, label, context: context && Buffer.from(context.buffer, context.byteOffset, context.byteLength).toString('base64') });
    if (made === null) throw new Error('No session');
    return Buffer.from(made, 'base64');
  },
  getCertificate: function getCertificate() { return this.destroyed ? null : this.getX509Certificate()?.toLegacyObject() ?? {}; },
  getX509Certificate: function getX509Certificate() {
    const [own] = [(this._tls.server?._tlsContext ?? this._tls.context)?.cert ?? []].flat();
    return own && new __X509Certificate(own);
  },
});
