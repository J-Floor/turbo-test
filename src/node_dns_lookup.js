// ---- node:dns's lookup: the names as the system knows them (/etc/hosts, DNS and the rest) ----
// After Node v24's lib/dns.js (MIT). node:net, node:http and node:dgram ask through it too, so that a
// test's own function in its place is used.
const __dnsFamilies = [0, 4, 6];
const __dnsOrders = ['verbatim', 'ipv4first', 'ipv6first'];
const __dnsFamilyNames = { __proto__: null, IPv4: 4, IPv6: 6 };
const __dnsOptionError = (message) => __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', message);
function __dnsOneOf(value, known, name) {
  if (known.includes(value)) return;
  const shown = known.map((one) => __util.inspect(one)).join(', ');
  throw __dnsOptionError(`The ${name.includes('.') ? 'property' : 'argument'} '${name}' must be one of: ${shown}. Received ${__util.inspect(value)}`);
}
// A name that is given to the system ends at a zero byte.
function __dnsCheckText(value, name) {
  const kind = name.includes('.') ? 'property' : 'argument';
  if (typeof value !== 'string') throw __usageTypeError(name, kind, 'string', value);
  if (value.includes('\0')) throw __dnsOptionError(`The ${kind} '${name}' must be a string without null bytes. Received ${__util.inspect(value)}`);
}
const __dnsChecks = {
  hints(hints) {
    if (typeof hints !== 'number') throw __usageTypeError('options.hints', 'property', 'number', hints);
    if ((hints >>> 0) & ~(__dns.ADDRCONFIG | __dns.ALL | __dns.V4MAPPED)) throw __dnsOptionError(`The argument 'hints' is invalid. Received ${hints >>> 0}`);
    return { hints: hints >>> 0 };
  },
  family(family) {
    __dnsOneOf(family, __dnsFamilies, 'options.family');
    return { family };
  },
  all(all) {
    if (typeof all !== 'boolean') throw __usageTypeError('options.all', 'property', 'boolean', all);
    return { all };
  },
  verbatim(verbatim) {
    if (typeof verbatim !== 'boolean') throw __usageTypeError('options.verbatim', 'property', 'boolean', verbatim);
    return { order: verbatim ? 'verbatim' : 'ipv4first' };
  },
  order(order) {
    __dnsOneOf(order, __dnsOrders, 'options.order');
    return { order };
  },
};
function __dnsLookupOptions(options) {
  const question = { family: 0, hints: 0, all: false, order: __dnsOrder };
  if (typeof options === 'number') { __dnsOneOf(options, __dnsFamilies, 'family'); return { ...question, family: options }; }
  if (options !== undefined && typeof options !== 'object') throw __argTypeError('options', 'of type object or integer', options);
  for (const [name, check] of Object.entries(__dnsChecks)) if (options?.[name] != null) Object.assign(question, check(options[name]));
  return question;
}
// Only the form with a callback takes a family by its name.
function __dnsNamedFamily(options) {
  const family = __dnsFamilyNames[options?.family];
  return family ? { ...options, family } : options;
}
const __dnsLookupError = (host, { errno, code }) => Object.assign(__dnsError(code, 'getaddrinfo', host), { errno });
// A lookup is an entry of node_tcp.js's table until the poll brings its answer. All who ask the same
// in the meantime wait for that answer, and get it in the order in which they asked: datagrams to
// one name leave in the order of their send().
class __DnsLookup {
  constructor(id, host, family, hints) {
    Object.assign(this, { _tcpRef: true, _id: id, _waiting: [] });
    const { failed } = __udpNative({ op: 'lookup', id, host, family, hints });
    if (failed) { __streamTick(() => this._settle({ failed })); return; }
    __tcpSockets.set(id, this);
    __tcpPreparePoll();
  }
  _tcpLate() { return false; }
  _tcpDispatch(event) {
    __tcpSockets.delete(this._id);
    this._settle(event);
  }
  _settle(event) { for (const answer of this._waiting) __deliverHostEvent(answer, event); }
}
const __dnsAscii = (host) => (/^[\0-\x7f]*$/.test(host) ? host : __urlHostname(host) || host);
function __dnsSystemLookup(host, { family, hints, order }, callback) {
  const name = __dnsAscii(host), id = `${family} ${hints} ${name}`;
  const lookup = __tcpSockets.get(id) ?? new __DnsLookup(id, name, family, hints);
  const resource = new __AsyncResource('GETADDRINFOREQWRAP');
  lookup._waiting.push(({ failed, addresses }) => {
    const answer = failed ? [__dnsLookupError(host, failed)] : [null, __dnsOrdered(addresses, order)];
    try { resource.runInAsyncScope(callback, undefined, ...answer); } finally { resource.emitDestroy(); }
  });
}
function __dnsOrdered(addresses, order) {
  const found = addresses.map((address) => ({ address, family: globalThis.__ttIsIP(address) }));
  if (order === 'verbatim') return found;
  const first = order === 'ipv4first' ? 4 : 6;
  return [...found.filter(({ family }) => family === first), ...found.filter(({ family }) => family !== first)];
}
let __dnsWarned = false;
function __dnsNoName(host) {
  if (__dnsWarned) return;
  __dnsWarned = true;
  process.emitWarning(`The provided hostname "${host}" is not a valid hostname, and is supported in the dns module solely for compatibility.`, 'DeprecationWarning', 'DEP0118');
}
// `callback` gets the addresses found; no name has none.
function __dnsFind(host, question, callback) {
  const family = host ? globalThis.__ttIsIP(host) : 0;
  if (host && !family) { __dnsSystemLookup(host, question, callback); return; }
  if (!host) __dnsNoName(host);
  __streamTick(() => callback(null, family ? [{ address: host, family }] : []));
}
// What one address is told as: without a name there is none, of the family that was asked for.
const __dnsFirst = ([found], { family }) => found ?? { address: null, family: family === 6 ? 6 : 4 };
__dns.lookup = function lookup(hostname, options, callback) {
  if (hostname) __dnsCheckText(hostname, 'hostname');
  if (typeof options === 'function') { callback = options; options = undefined; }
  if (typeof callback !== 'function') throw __argTypeError('callback', 'of type function', callback);
  const question = __dnsLookupOptions(__dnsNamedFamily(options));
  __dnsFind(hostname, question, (error, found) => {
    if (error) { callback(error); return; }
    if (question.all) { callback(null, found); return; }
    const { address, family } = __dnsFirst(found, question);
    callback(null, address, family);
  });
  return {};
};
__utilPromisifyArgs.set(__dns.lookup, ['address', 'family']);
__dns.promises.lookup = function lookup(hostname, options) {
  if (hostname) __dnsCheckText(hostname, 'hostname');
  const question = __dnsLookupOptions(options);
  return new Promise((resolve, reject) => {
    __dnsFind(hostname, question, (error, found) => (error ? reject(error) : resolve(question.all ? found : __dnsFirst(found, question))));
  });
};
