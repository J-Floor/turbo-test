// ---- the same for the backend-only modules, and the modules that were missing as a whole ----
// (Node 22 names; see node_surface.js)

// http.validateHeaderName / validateHeaderValue (Node 14.3), with Node's errors
const __headerError = (code, message) => Object.assign(new TypeError(message), { code });
function __validateHeaderName(name, label) {
  if (typeof name === 'string' && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name)) return;
  throw __headerError('ERR_INVALID_HTTP_TOKEN', (label || 'Header name') + ' must be a valid HTTP token ["' + String(name) + '"]');
}
function __validateHeaderValue(name, value) {
  if (value === undefined) throw __headerError('ERR_HTTP_INVALID_HEADER_VALUE', 'Invalid value "' + value + '" for header "' + name + '"');
  if (/[^\t\x20-\x7e\x80-\xff]/.test(value)) throw __headerError('ERR_INVALID_CHAR', 'Invalid character in header content ["' + name + '"]');
}
__addMissing(__http, {
  validateHeaderName: __validateHeaderName,
  validateHeaderValue: __validateHeaderValue,
  maxHeaderSize: 16384,
  setMaxIdleHTTPParsers: () => {},
});
// the class requests and server responses extend, for `instanceof`
__addMissing(__http, { OutgoingMessage: __HttpOutgoing });

class __SocketAddress {
  constructor({ address, port = 0, family = 'ipv4', flowlabel = 0 } = {}) {
    const known = String(family).toLowerCase();
    Object.assign(this, { address: address ?? (known === 'ipv6' ? '::' : '127.0.0.1'), port, family: known, flowlabel });
  }
}
__addMissing(__net, { SocketAddress: __SocketAddress, Stream: __net.Socket });
__addMissing(__childProcess, { ChildProcess: __AsyncChildProcess });
__addUnsupported(__dgram, 'dgram', 'Socket');
__addMissing(__http2, { sensitiveHeaders: Symbol('nodejs.http2.sensitiveHeaders') });
__addUnsupported(__http2, 'http2', 'getPackedSettings getUnpackedSettings performServerHandshake');
__addUnsupported(__v8, 'v8', 'DefaultDeserializer DefaultSerializer Deserializer GCProfiler Serializer cachedDataVersionTag getCppHeapStatistics getHeapCodeStatistics getHeapSnapshot isStringOneByteRepresentation queryObjects setHeapSnapshotNearHeapLimit writeHeapSnapshot');
// no coverage is being written, and the heap's spaces are not measured
__addMissing(__v8, { takeCoverage: () => {}, stopCoverage: () => {}, getHeapSpaceStatistics: () => [] });
__addMissing(__vm, { createScript: (code, options) => new __VmScript(code, options) });
__addUnsupported(__vm, 'vm', 'measureMemory');

const __readlinePromises = {
  // as node:readline's interface here: there is no input, a question is answered with ''
  createInterface: () => Object.assign(new __EventEmitter(), { question: () => Promise.resolve(''), close() {}, prompt() {}, write() {} }),
};
__addUnsupported(__readlinePromises, 'readline/promises', 'Interface Readline');
__addMissing(__readline, { clearScreenDown: (stream, callback) => stream.write('\x1b[0J', callback), promises: __readlinePromises });
__addUnsupported(__readline, 'readline', 'Interface emitKeypressEvents');

// dns and tls names no implementation has
for (const [target, module] of [[__dns, 'dns'], [__dns.promises, 'dns/promises']]) __addUnsupported(target, module, 'lookupService resolveTlsa');
__addUnsupported(__tls, 'tls', 'SecureContext convertALPNProtocols createSecurePair getCiphers setDefaultCACertificates');

// node:cluster as the primary process of a cluster without workers
const __cluster = Object.assign(new __EventEmitter(), {
  isMaster: true, isPrimary: true, isWorker: false, workers: {}, settings: {}, SCHED_NONE: 1, SCHED_RR: 2, schedulingPolicy: 2,
});
__addUnsupported(__cluster, 'cluster', 'Worker disconnect fork setupMaster setupPrimary');
const __inspectorPromises = Object.assign({}, __inspector);
Object.defineProperty(__inspectorPromises, 'console', { get: () => globalThis.console, enumerable: true });
// no trace categories are ever enabled
const __traceEvents = { getEnabledCategories: () => undefined };
__addUnsupported(__traceEvents, 'trace_events', 'createTracing');
const __wasi = {};
__addUnsupported(__wasi, 'wasi', 'WASI');
for (const module of [__readlinePromises, __cluster, __inspectorPromises, __traceEvents, __wasi]) module.default = module;
