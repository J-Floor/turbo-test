// ---- net.SocketAddress and net.BlockList, after lib/internal/socketaddress.js and blocklist.js ----
function __blockListNative(request) {
  const response = JSON.parse(globalThis.__ttBlockList(JSON.stringify(request)));
  if (response.error) throw Object.assign(new Error(response.error), { code: response.code });
  return response.value;
}
const __inspectInside = (options) => ({ ...options, depth: options.depth == null ? null : options.depth - 1 });
const __propertyInvalid = (name, value) => __codecError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property '${name}' is invalid. Received ${__util.inspect(value)}`);
function __addressPort(port) {
  const number = typeof port === 'string' && port.trim() !== '' ? Number(port) : port;
  if (Number.isInteger(number) && number >= 0 && number <= 65535) return number;
  throw __codecError(RangeError, 'ERR_SOCKET_BAD_PORT', `options.port should be >= 0 and < 65536.${__usageReceived(port)}.`);
}
// the address as the system writes it
function __addressText(address, family) {
  let label;
  try { ({ label } = __blockListNative({ kind: 'address', address, family })); } catch { /* the error below */ }
  if (label === undefined) throw __codecError(Error, 'ERR_INVALID_ADDRESS', 'Invalid socket address');
  return label.slice('Address: IPv4 '.length);
}
const __addressAny = { ipv4: '127.0.0.1', ipv6: '::' };
function __addressFamily(given = 'ipv4') {
  const family = String(given).toLowerCase();
  if (!Object.hasOwn(__addressAny, family)) throw __propertyInvalid('options.family', given);
  return family;
}
function __addressIn({ address }, family) {
  if (address === undefined) return __addressAny[family];
  if (typeof address !== 'string') throw __usageTypeError('options.address', 'property', 'string', address);
  return address;
}
class __SocketAddress {
  #detail;
  static isSocketAddress(value) { return value !== null && typeof value === 'object' && #detail in value; }
  static parse(input) {
    if (typeof input !== 'string') throw __usageTypeError('input', 'argument', 'string', input);
    try {
      const { hostname, port } = new __nodeURL(`http://${input}`);
      if (hostname.startsWith('[')) return new __SocketAddress({ address: hostname.slice(1, -1), port: port | 0, family: 'ipv6' });
      return new __SocketAddress({ address: hostname, port: port | 0 });
    } catch { return undefined; }
  }
  constructor(options = {}) {
    if (options === null || typeof options !== 'object') throw __usageTypeError('options', 'argument', 'object', options);
    const { port = 0, flowlabel = 0 } = options, family = __addressFamily(options.family), address = __addressIn(options, family);
    const rest = { port: __addressPort(port), family, flowlabel: __integerWithin('options.flowlabel', flowlabel, 0, 4294967295) };
    this.#detail = { address: __addressText(address, family), ...rest };
  }
  get address() { return this.#detail.address; }
  get port() { return this.#detail.port; }
  get family() { return this.#detail.family; }
  get flowlabel() { return this.#detail.flowlabel; }
  toJSON() { return { ...this.#detail }; }
  [Symbol.for('nodejs.util.inspect.custom')](depth, options) {
    if (!__SocketAddress.isSocketAddress(this)) return this; // the prototype
    return depth < 0 ? '[SocketAddress]' : `SocketAddress ${__util.inspect(this.toJSON(), __inspectInside(options))}`;
  }
}

// an address, given as one or as a text with its family
function __blockedAddress(name, value, family = 'ipv4') {
  if (__SocketAddress.isSocketAddress(value)) return value;
  for (const [key, text] of [[name, value], ['family', family]]) if (typeof text !== 'string') throw __usageTypeError(key, 'argument', 'string', text);
  return new __SocketAddress({ address: value, family });
}
function __blockedSubnet(network, prefix, family) {
  const { address, family: known } = __blockedAddress('network', network, family);
  return { kind: 'subnet', address, prefix: __integerWithin('prefix', prefix, 0, known === 'ipv4' ? 32 : 128), family: known };
}
function __blockedRange(start, end, type) {
  const first = __blockedAddress('start', start, type), last = __blockedAddress('end', end, type);
  return [{ kind: 'range', address: first.address, end: last.address, family: first.family }, first];
}
const __blockedList = (name, value) => { if (!Array.isArray(value)) throw __argTypeError(name, 'an instance of Array', value); return value; };
function __parseCidr(cidr) {
  if (typeof cidr !== 'string') throw __usageTypeError('cidr', 'argument', 'string', cidr);
  const [, address, prefix] = /^([^]*)\/([^/]*)$/.exec(cidr) ?? [];
  if (address === undefined) throw __argValueError('cidr', 'must contain a prefix length (e.g. "10.0.0.0/8")', cidr);
  if (!/^(0|-?[1-9]\d*)$/.test(prefix)) throw __argValueError('cidr', 'prefix length must be a valid integer', cidr);
  return [address, Number(prefix), address.includes(':') ? 'ipv6' : 'ipv4'];
}
// The rules as text: a list, or JSON of one. A text that is no rule is passed over.
function __blockedRules(data) {
  const list = typeof data === 'string' ? JSON.parse(data) : data;
  if (Array.isArray(list) && list.every((item) => typeof item === 'string')) return list;
  throw __argTypeError('data', 'of type string or string[]', data);
}
const __blockedKinds = ['Address', 'Subnet', 'Range'];
const __blockListRules = new WeakMap();
class __NodeBlockList {
  static PRIVATE_RANGES = Object.freeze(['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '::1/128', '169.254.0.0/16', 'fe80::/10', 'fc00::/7']);
  static isBlockList(value) { return __blockListRules.has(value); }
  constructor() { __blockListRules.set(this, []); }
  // the newest first; an address is there once
  #add(request) {
    const rules = __blockListRules.get(this), rule = __blockListNative(request);
    if (request.kind !== 'address' || !rules.some(({ label }) => label === rule.label)) rules.unshift(rule);
  }
  #remove(request) {
    const { label } = __blockListNative(request), rules = __blockListRules.get(this);
    const at = rules.findIndex((rule) => rule.label === label);
    if (at !== -1) rules.splice(at, 1);
  }
  addAddress(address, family) { this.addAddresses([__blockedAddress('address', address, family)]); }
  addAddresses(addresses, family) {
    const all = __blockedList('addresses', addresses).map((address, at) => __blockedAddress(`addresses[${at}]`, address, family));
    for (const { address, family: known } of all) this.#add({ kind: 'address', address, family: known });
  }
  addRange(start, end, family) {
    const [request, first] = __blockedRange(start, end, family);
    try { this.#add(request); } catch { throw __argValueError('start', 'must come before end', first); }
  }
  addSubnet(network, prefix, family) { this.#add(__blockedSubnet(network, prefix, family)); }
  addCIDR(cidr) { this.addSubnet(...__parseCidr(cidr)); }
  addCIDRs(cidrs) { for (const parsed of __blockedList('cidrs', cidrs).map(__parseCidr)) this.addSubnet(...parsed); }
  removeAddress(address, family) {
    const { address: text, family: known } = __blockedAddress('address', address, family);
    this.#remove({ kind: 'address', address: text, family: known });
  }
  removeRange(start, end, family) { this.#remove(__blockedRange(start, end, family)[0]); }
  removeSubnet(network, prefix, family) { this.#remove(__blockedSubnet(network, prefix, family)); }
  removeCIDR(cidr) { this.removeSubnet(...__parseCidr(cidr)); }
  clear() { __blockListRules.set(this, []); }
  check(address, family = 'ipv4') {
    let wanted;
    try { wanted = __blockedAddress('address', address, family); } catch (error) {
      if (error.code === 'ERR_INVALID_ARG_TYPE') throw error;
      return false; // neither an address nor a family
    }
    return __blockListNative({ kind: 'check', address: wanted.address, family: wanted.family, rules: __blockListRules.get(this) });
  }
  get rules() {
    const labels = __blockListRules.get(this).map((rule) => rule.label);
    return __blockedKinds.flatMap((kind) => labels.filter((label) => label.startsWith(kind)));
  }
  get size() { return __blockListRules.get(this).length; }
  toJSON() { return this.rules; }
  fromJSON(data) {
    for (const rule of __blockedRules(data)) {
      const [, kind, family, text] = /^(Address|Subnet|Range): (IPv[46]) (.*)$/.exec(rule) ?? [];
      if (kind === 'Subnet') this.addCIDR(text);
      else if (kind === 'Address') this.addAddress(text, family);
      else if (kind === 'Range') this.addRange(...text.split('-'), family);
    }
  }
  [Symbol.for('nodejs.util.inspect.custom')](depth, options) {
    if (!__blockListRules.has(this)) return this; // the prototype
    return depth < 0 ? '[BlockList]' : `BlockList ${__util.inspect({ rules: this.rules }, __inspectInside(options))}`;
  }
}
for (const [type, name] of [[__SocketAddress, 'SocketAddress'], [__NodeBlockList, 'BlockList']]) Object.defineProperty(type, 'name', { value: name });
