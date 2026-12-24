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
