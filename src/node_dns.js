// ---- node:dns's Resolver (Node 8.3; promises.Resolver 10.6) and resolve* ----
// The queries are real DNS over the Resolver's servers. `lookup` is not touched.
const __dnsTypes = { A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, MX: 15, TXT: 16, AAAA: 28, SRV: 33, NAPTR: 35, TLSA: 52, ANY: 255, CAA: 257 };
const __dnsCodes = Object.fromEntries('NODATA FORMERR SERVFAIL NOTFOUND NOTIMP REFUSED BADQUERY BADNAME BADFAMILY BADRESP CONNREFUSED TIMEOUT EOF FILE NOMEM DESTRUCTION BADSTR BADFLAGS NONAME BADHINTS NOTINITIALIZED LOADIPHLPAPI ADDRGETNETWORKPARAMS CANCELLED'.split(' ').map((name) => [name, 'E' + name]));
const __dnsReplyCodes = { 1: 'EFORMERR', 2: 'ESERVFAIL', 3: 'ENOTFOUND', 4: 'ENOTIMP', 5: 'EREFUSED' };
const __dnsError = (code, syscall, hostname) => Object.assign(new Error(syscall + ' ' + code + ' ' + hostname), { errno: undefined, code, syscall, hostname });
const __dnsArgument = (code, message) => Object.assign(new TypeError(message), { code });

// -- transport: one poll timer while any query is out --
const __dnsPending = new Map();
let __dnsTimer = null;
const __dnsNative = (operation, args) => JSON.parse(globalThis.__ttDns(operation, JSON.stringify(args)));
function __dnsSchedule() {
  if (__dnsTimer === null && __dnsPending.size) __dnsTimer = __realTimers.setTimeout(__dnsPoll, 1);
}
function __dnsSettle(id, reply) {
  const resolve = __dnsPending.get(id);
  __dnsPending.delete(id);
  if (resolve) resolve(reply);
}
function __dnsPoll() {
  __dnsTimer = null;
  // at most 1 ms per turn: the event loop's clock must keep up with the timers of the tests
  for (const reply of __dnsNative('poll', { wait: 1 })) __dnsSettle(reply.id, reply);
  __dnsSchedule();
}
function __dnsReset() {
  __dnsPending.clear();
  if (__dnsTimer !== null) __realTimers.clearTimeout(__dnsTimer);
  __dnsTimer = null;
  __dnsNative('reset', {});
  // what a test set on the modules ends with its file
  __dnsOrder = 'verbatim';
  for (const resolver of __dnsDefaults) Object.assign(resolver, { _servers: null, _local: {} });
}

// -- packets --
function __dnsLabels(name) {
  const labels = name.replace(/\.$/, '').split('.').map((label) => Buffer.from(label));
  if (name !== '' && name !== '.' && labels.some((label) => label.length === 0 || label.length > 63)) return null;
  return labels.filter((label) => label.length);
}
// the id (bytes 0 and 1) is chosen at random by the transport
function __dnsPacket(labels, type) {
  const header = Buffer.from([0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
  const question = labels.flatMap((label) => [Buffer.from([label.length]), label]);
  return Buffer.concat([header, ...question, Buffer.from([0, type >> 8, type & 255, 0, 1])]);
}
// a domain name at `offset`: its text and the offset after it, following compression pointers
function __dnsName(packet, offset) {
  const labels = [];
  let end = null;
  for (let jumps = 0; jumps < 128; jumps++) {
    const length = packet[offset];
    if (!length) return { name: labels.join('.'), end: end ?? offset + 1 };
    if (length >= 0xc0) {
      end = end ?? offset + 2;
      offset = ((length & 0x3f) << 8) | packet[offset + 1];
    } else {
      labels.push(packet.toString('utf8', offset + 1, offset + 1 + length));
      offset += 1 + length;
    }
  }
  throw new RangeError('compression loop');
}
// a run of length-prefixed strings from `offset` to `end`
function __dnsStrings(packet, offset, end, count = Infinity) {
  const strings = [];
  while (offset < end && strings.length < count) {
    strings.push(packet.toString('utf8', offset + 1, offset + 1 + packet[offset]));
    offset += 1 + packet[offset];
  }
  return { strings, end: offset };
}
const __dnsIpv6Text = (bytes) => new URL('http://[' + bytes.toString('hex').match(/.{4}/g).join(':') + ']').hostname.slice(1, -1);
function __dnsSoa(packet, offset) {
  const primary = __dnsName(packet, offset);
  const mailbox = __dnsName(packet, primary.end);
  const [serial, refresh, retry, expire, minttl] = [0, 4, 8, 12, 16].map((at) => packet.readUInt32BE(mailbox.end + at));
  return { nsname: primary.name, hostmaster: mailbox.name, serial, refresh, retry, expire, minttl };
}
function __dnsNaptr(packet, offset, end) {
  const { strings: [flags, service, regexp], end: after } = __dnsStrings(packet, offset + 4, end, 3);
  return { flags, service, regexp, replacement: __dnsName(packet, after).name, order: packet.readUInt16BE(offset), preference: packet.readUInt16BE(offset + 2) };
}
function __dnsCaa(packet, offset, end) {
  const tagEnd = offset + 2 + packet[offset + 1];
  return { critical: packet[offset], [packet.toString('latin1', offset + 2, tagEnd)]: packet.toString('utf8', tagEnd, end) };
}
// the certificate's bytes come as an ArrayBuffer of their own
function __dnsTlsa(packet, offset, end) {
  const [certUsage, selector, match] = packet.subarray(offset, offset + 3);
  return { certUsage, selector, match, data: Uint8Array.from(packet.subarray(offset + 3, end)).buffer };
}
const __dnsNameAt = (packet, offset) => __dnsName(packet, offset).name;
const __dnsRecords = {
  1: (packet, offset) => packet.subarray(offset, offset + 4).join('.'),
  28: (packet, offset) => __dnsIpv6Text(packet.subarray(offset, offset + 16)),
  2: __dnsNameAt,
  5: __dnsNameAt,
  12: __dnsNameAt,
  6: __dnsSoa,
  15: (packet, offset) => ({ exchange: __dnsNameAt(packet, offset + 2), priority: packet.readUInt16BE(offset) }),
  16: (packet, offset, end) => __dnsStrings(packet, offset, end).strings,
  33: (packet, offset) => ({ name: __dnsNameAt(packet, offset + 6), port: packet.readUInt16BE(offset + 4), priority: packet.readUInt16BE(offset), weight: packet.readUInt16BE(offset + 2) }),
  35: __dnsNaptr,
  52: __dnsTlsa,
  257: __dnsCaa,
};
const __dnsAddressLengths = { 1: 4, 28: 16 };
function __dnsCheckLength(packet, type, start, end) {
  const expected = __dnsAddressLengths[type];
  if (end > packet.length || (expected && end - start !== expected)) throw new RangeError('bad record length');
}
function __dnsAnswer(packet, offset) {
  const after = __dnsName(packet, offset).end;
  const type = packet.readUInt16BE(after);
  const start = after + 10;
  const end = start + packet.readUInt16BE(after + 8);
  __dnsCheckLength(packet, type, start, end);
  const read = __dnsRecords[type];
  return { type, ttl: packet.readUInt32BE(after + 4), value: read && read(packet, start, end), end };
}
function __dnsDecode(packet) {
  let offset = 12;
  for (let left = packet.readUInt16BE(4); left > 0; left--) offset = __dnsName(packet, offset).end + 4;
  const answers = [];
  for (let left = packet.readUInt16BE(6); left > 0; left--) {
    const answer = __dnsAnswer(packet, offset);
    answers.push(answer);
    offset = answer.end;
  }
  return { code: packet[3] & 15, answers };
}
// a reply as `{ answers }`, or `{ code }` with `again` when another try may answer
function __dnsOutcome(reply) {
  if (reply.code) return { code: reply.code, again: reply.code !== 'ECANCELLED' };
  let decoded;
  try { decoded = __dnsDecode(Buffer.from(reply.data, 'base64')); } catch { return { code: 'EBADRESP', again: true }; }
  if (!decoded.code) return { answers: decoded.answers };
  return { code: __dnsReplyCodes[decoded.code] || 'EBADRESP', again: decoded.code !== 3 && decoded.code !== 1 };
}

// -- servers --
function __dnsServer(text) {
  const bracketed = /^\[(.*)\](?::(\d+))?$/.exec(text) || /^([^:]+):(\d+)$/.exec(text);
  const ip = bracketed ? bracketed[1] : text;
  const port = Number((bracketed && bracketed[2]) || 53);
  if (!globalThis.__ttIsIP(ip) || port > 65535) throw __dnsArgument('ERR_INVALID_IP_ADDRESS', 'Invalid IP address: ' + text);
  return { ip, port };
}
function __dnsServerText({ ip, port }) {
  if (port === 53) return ip;
  return (ip.includes(':') ? '[' + ip + ']' : ip) + ':' + port;
}
function __dnsFileLines(path) {
  try { return __fs.readFileSync(path, 'utf8').split('\n').map((line) => line.replace(/[#;].*/, '').trim().split(/\s+/)); } catch { return []; }
}
function __dnsSystemServers() {
  const found = __dnsFileLines('/etc/resolv.conf').filter((words) => words[0] === 'nameserver' && globalThis.__ttIsIP(words[1])).map((words) => ({ ip: words[1], port: 53 }));
  return found.length ? found : [{ ip: '127.0.0.1', port: 53 }];
}

// -- reverse names --
function __dnsIpv6Bytes(address) {
  const hex = new URL('http://[' + address.replace(/%.*/, '') + ']').hostname.slice(1, -1);
  const [head, tail] = hex.split('::').map((part) => (part ? part.split(':') : []));
  const groups = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  return groups.map((group) => group.padStart(4, '0')).join('');
}
function __dnsArpa(address) {
  if (globalThis.__ttIsIP(address) === 4) return address.split('.').reverse().join('.') + '.in-addr.arpa';
  return [...__dnsIpv6Bytes(address)].reverse().join('.') + '.ip6.arpa';
}

// -- the resolver, answering with promises --
class __DnsCore {
  constructor(options = {}) {
    const { timeout = -1, tries = 4 } = options;
    this._timeout = timeout < 0 ? 5000 : timeout;
    this._tries = tries;
    this._servers = null;
    this._local = {};
    this._queries = new Set();
  }
  getServers() { return this._serverList().map(__dnsServerText); }
  setServers(servers) {
    if (!Array.isArray(servers)) throw __dnsArgument('ERR_INVALID_ARG_TYPE', 'The "servers" argument must be an instance of Array.' + __usageReceived(servers));
    this._servers = servers.map((server) => __dnsServer(String(server)));
  }
  setLocalAddress(first, second) {
    for (const address of [first, second]) {
      if (address === undefined) continue;
      const family = globalThis.__ttIsIP(address);
      if (!family) throw __dnsArgument('ERR_INVALID_ARG_VALUE', 'Invalid IP address: ' + address);
      this._local[family] = address;
    }
  }
  cancel() {
    for (const id of this._queries) __dnsSettle(id, { code: 'ECANCELLED' });
  }
  _serverList() { return this._servers || __dnsSystemServers(); }
  async _exchange(server, packet) {
    const local = this._local[globalThis.__ttIsIP(server.ip)];
    const id = __dnsNative('send', { ...server, local, packet: packet.toString('base64'), timeout: this._timeout });
    // a query that could not be sent answers like a server that refused it
    if (id === null) return { code: 'ECONNREFUSED' };
    this._queries.add(id);
    const reply = await new Promise((resolve) => { __dnsPending.set(id, resolve); __dnsSchedule(); });
    this._queries.delete(id);
    return reply;
  }
  // the answers for `name`, each server tried in turn
  async _ask(name, type, syscall) {
    const labels = __dnsLabels(name);
    if (!labels) throw __dnsError('EBADNAME', syscall, name);
    const packet = __dnsPacket(labels, type);
    const servers = this._serverList();
    let outcome = { code: 'ECONNREFUSED', again: true };
    for (let attempt = 0; outcome.again && attempt < this._tries * servers.length; attempt++) {
      outcome = __dnsOutcome(await this._exchange(servers[attempt % servers.length], packet));
    }
    if (!outcome.answers) throw __dnsError(outcome.code, syscall, name);
    return outcome.answers.filter((answer) => answer.value !== undefined);
  }
  async _records(name, rrtype, syscall) {
    const type = __dnsTypes[rrtype];
    const answers = (await this._ask(name, type, syscall)).filter((answer) => answer.type === type);
    if (!answers.length) throw __dnsError('ENODATA', syscall, name);
    return answers;
  }
  async _values(name, rrtype, syscall) { return (await this._records(name, rrtype, syscall)).map((answer) => answer.value); }
  async _addresses(name, rrtype, syscall, options) {
    const records = await this._records(name, rrtype, syscall);
    return records.map((record) => (options && options.ttl ? { address: record.value, ttl: record.ttl } : record.value));
  }
  async _reverse(address) {
    const known = __dnsFileLines('/etc/hosts').filter((words) => words[0] === address).flatMap((words) => words.slice(1));
    if (known.length) return known;
    return this._values(__dnsArpa(address), 'PTR', 'getHostByAddr').catch((error) => { throw __dnsError(error.code, 'getHostByAddr', address); });
  }
  async _any(name) {
    const answers = await this._ask(name, __dnsTypes.ANY, 'queryAny');
    if (!answers.length) throw __dnsError('ENODATA', 'queryAny', name);
    return answers.map(__dnsAnyRecord);
  }
}
const __dnsTypeNames = Object.fromEntries(Object.entries(__dnsTypes).map(([name, type]) => [type, name]));
function __dnsAnyRecord({ type, ttl, value }) {
  const name = __dnsTypeNames[type];
  if (type === 1 || type === 28) return { address: value, ttl, type: name };
  if (type === 16) return { entries: value, type: name };
  return typeof value === 'string' ? { value, type: name } : { ...value, type: name };
}

// each method: the argument's name, and the query on a core
const __dnsMethods = {
  resolve4: (core, name, options) => core._addresses(name, 'A', 'queryA', options),
  resolve6: (core, name, options) => core._addresses(name, 'AAAA', 'queryAaaa', options),
  resolveCaa: (core, name) => core._values(name, 'CAA', 'queryCaa'),
  resolveCname: (core, name) => core._values(name, 'CNAME', 'queryCname'),
  resolveMx: (core, name) => core._values(name, 'MX', 'queryMx'),
  resolveNaptr: (core, name) => core._values(name, 'NAPTR', 'queryNaptr'),
  resolveNs: (core, name) => core._values(name, 'NS', 'queryNs'),
  resolvePtr: (core, name) => core._values(name, 'PTR', 'queryPtr'),
  resolveSoa: async (core, name) => (await core._values(name, 'SOA', 'querySoa'))[0],
  resolveSrv: (core, name) => core._values(name, 'SRV', 'querySrv'),
  resolveTlsa: (core, name) => core._values(name, 'TLSA', 'queryTlsa'),
  resolveTxt: (core, name) => core._values(name, 'TXT', 'queryTxt'),
  resolveAny: (core, name) => core._any(name),
  reverse: (core, address) => core._reverse(address),
};
const __dnsByType = { A: 'resolve4', AAAA: 'resolve6', ANY: 'resolveAny', CAA: 'resolveCaa', CNAME: 'resolveCname', MX: 'resolveMx', NAPTR: 'resolveNaptr', NS: 'resolveNs', PTR: 'resolvePtr', SOA: 'resolveSoa', SRV: 'resolveSrv', TLSA: 'resolveTlsa', TXT: 'resolveTxt' };
function __dnsCheckName(method, name) {
  if (typeof name !== 'string') throw __dnsArgument('ERR_INVALID_ARG_TYPE', 'The "name" argument must be of type string.' + __usageReceived(name));
  if (method === 'reverse' && !globalThis.__ttIsIP(name)) throw Object.assign(__dnsError('EINVAL', 'getHostByAddr', name), { errno: -22 });
}
function __dnsMethodFor(rrtype) {
  if (rrtype === undefined) return 'resolve4';
  if (Object.hasOwn(__dnsByType, rrtype)) return __dnsByType[rrtype];
  throw __dnsArgument('ERR_INVALID_ARG_VALUE', "The argument 'rrtype' is invalid. Received '" + rrtype + "'");
}
function __dnsRun(core, method, name, options) {
  __dnsCheckName(method, name);
  return __dnsMethods[method](core, name, options);
}
function __dnsAnswerCallback(promise, callback) {
  if (typeof callback !== 'function') throw __dnsArgument('ERR_INVALID_ARG_TYPE', 'The "callback" argument must be of type function.' + __usageReceived(callback));
  promise.then((value) => __realJobs.nextTick(() => callback(null, value)), (error) => __realJobs.nextTick(() => callback(error)));
}

class __DnsResolver extends __DnsCore {
  resolve(name, rrtype, callback) {
    if (typeof rrtype === 'function') { callback = rrtype; rrtype = undefined; }
    __dnsAnswerCallback(__dnsRun(this, __dnsMethodFor(rrtype), name), callback);
  }
}
class __DnsPromisesResolver extends __DnsCore {
  async resolve(name, rrtype) { return __dnsRun(this, __dnsMethodFor(rrtype), name); }
}
for (const method of Object.keys(__dnsMethods)) {
  // (name, callback) or (name, options, callback)
  __DnsResolver.prototype[method] = function (name, callback) {
    const options = typeof callback === 'function' ? undefined : callback;
    __dnsAnswerCallback(__dnsRun(this, method, name, options), options === undefined ? callback : arguments[2]);
  };
  __DnsPromisesResolver.prototype[method] = async function (name, options) { return __dnsRun(this, method, name, options); };
}

// -- the two modules: their own functions use a default resolver --
function __dnsModule(target, resolver) {
  for (const name of [...Object.keys(__dnsMethods), 'resolve', 'getServers', 'setServers']) target[name] = resolver[name].bind(resolver);
  Object.assign(target, __dnsCodes, { Resolver: resolver.constructor, getDefaultResultOrder: () => __dnsOrder, setDefaultResultOrder: __dnsSetOrder });
}
let __dnsOrder = 'verbatim';
function __dnsSetOrder(order) {
  if (!['ipv4first', 'ipv6first', 'verbatim'].includes(order)) throw __dnsArgument('ERR_INVALID_ARG_VALUE', "The argument 'dnsOrder' must be one of: 'verbatim', 'ipv4first', 'ipv6first'. Received '" + order + "'");
  __dnsOrder = order;
}
const __dnsDefaults = [new __DnsResolver(), new __DnsPromisesResolver()];
__dnsModule(__dns, __dnsDefaults[0]);
__dnsModule(__dns.promises, __dnsDefaults[1]);
// as in Node, setServers of either module moves the default resolver of both
__dns.setServers = __dns.promises.setServers = (servers) => { for (const resolver of __dnsDefaults) resolver.setServers(servers); };
Object.assign(__dns, globalThis.__ttPlatform === 'linux' ? { ADDRCONFIG: 32, V4MAPPED: 8, ALL: 16 } : { ADDRCONFIG: 1024, V4MAPPED: 2048, ALL: 256 });
