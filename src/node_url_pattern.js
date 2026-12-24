// URLPattern, after the WHATWG URL Pattern Standard; the names of the steps are the standard's.
(() => {
const SPECIAL = { http: '80', https: '443', ws: '80', wss: '443', ftp: '21', file: '' };
const isSpecial = (scheme) => Object.hasOwn(SPECIAL, scheme);
const COMPONENTS = ['protocol', 'username', 'password', 'hostname', 'port', 'pathname', 'search', 'hash'];
const fail = () => __codecError(TypeError, 'ERR_INVALID_URL_PATTERN', 'Failed to construct URLPattern');
const NAME_START = /[$_\p{ID_Start}]/u, NAME_PART = /[$\u200c\u200d\p{ID_Continue}]/u;
const isAscii = (char) => char.codePointAt(0) < 128;

// ---- the tokenizer: { type, index, value } ----
const SINGLE = { '*': 'asterisk', '+': 'other-modifier', '?': 'other-modifier', '{': 'open', '}': 'close' };
class Tokenizer {
  constructor(input, lenient) {
    this.input = input; this.lenient = lenient; this.tokens = []; this.index = 0;
    while (this.index < input.length) this.step(this.charAt(this.index));
    this.add('end', this.index, this.index, this.index);
  }
  charAt(at) { return String.fromCodePoint(this.input.codePointAt(at)); }
  add(type, next, from, to) { this.tokens.push({ type, index: this.index, value: this.input.slice(from, to) }); this.index = next; }
  // in a constructor string a fault is a character like others
  fault(next, from) {
    if (!this.lenient) throw fail();
    this.add('invalid-char', next, from, next);
  }
  step(char) {
    const { index } = this, next = index + char.length, take = { '\\': 'escaped', ':': 'named', '(': 'regexp' }[char];
    if (take) this[take](next);
    else this.add(SINGLE[char] ?? 'char', next, index, next);
  }
  escaped(next) {
    if (next >= this.input.length) { this.fault(next, this.index); return; }
    const end = next + this.charAt(next).length;
    this.add('escaped-char', end, next, end);
  }
  named(start) {
    let end = start;
    while (end < this.input.length && (end === start ? NAME_START : NAME_PART).test(this.charAt(end))) end += this.charAt(end).length;
    if (end === start) this.fault(start, this.index);
    else this.add('name', end, start, end);
  }
  regexp(start) {
    const end = this.regexpEnd(start);
    if (end === undefined || end - start < 2) this.fault(start, this.index);
    else this.add('regexp', end, start, end - 1);
  }
  // where the group's closing bracket is behind, or undefined for one that is no regexp of ASCII
  // without groups that capture
  regexpEnd(start) {
    let depth = 1;
    if (this.input[start] === '?') return undefined;
    for (let at = start; at < this.input.length;) {
      const { length, deeper } = this.regexpPiece(at);
      if (length === 0) return undefined;
      at += length;
      depth += deeper;
      if (depth === 0) return at;
    }
    return undefined;
  }
  // the character at `at`, or two after a backslash; none for what cannot be there
  regexpPiece(at) {
    const pair = this.input.slice(at, at + 2), [char] = pair;
    if (char === '\\') return { length: /^\\[\0-\x7f]$/.test(pair) ? 2 : 0, deeper: 0 };
    if (!isAscii(char) || (char === '(' && pair !== '(?')) return { length: 0, deeper: 0 };
    return { length: 1, deeper: { '(': 1, ')': -1 }[char] ?? 0 };
  }
}

// ---- from tokens to parts: { type, value, modifier, name, prefix, suffix } ----
const escapeRegexp = (text) => text.replace(/[.+*?^${}()[\]|/\\]/g, '\\$&');
const escapePattern = (text) => text.replace(/[+*?:{}()\\]/g, '\\$&');
const segmentOf = ({ delimiter }) => (delimiter === '' ? '.+?' : `[^${escapeRegexp(delimiter)}]+?`);
class PatternParser {
  constructor(input, options, encode) {
    this.tokens = new Tokenizer(input, false).tokens; this.options = options; this.encode = encode;
    this.segment = segmentOf(options); this.parts = []; this.pending = ''; this.at = 0; this.numeric = 0;
    while (this.at < this.tokens.length) this.step();
  }
  take(...types) { return types.includes(this.tokens[this.at]?.type) ? this.tokens[this.at++] : undefined; }
  need(type) { if (!this.take(type)) throw fail(); }
  takeMatcher(name) { return this.take('regexp') ?? (name ? undefined : this.take('asterisk')); }
  takeText() {
    let text = '';
    for (let token = this.take('char', 'escaped-char'); token; token = this.take('char', 'escaped-char')) text += token.value;
    return text;
  }
  step() {
    const char = this.take('char'), name = this.take('name'), matcher = this.takeMatcher(name);
    if (name || matcher) this.matched(char?.value ?? '', name, matcher);
    else if (char) this.pending += char.value;
    else this.other();
  }
  other() {
    const escaped = this.take('escaped-char');
    if (escaped) this.pending += escaped.value;
    else if (this.take('open')) this.group();
    else { this.flush(); this.need('end'); }
  }
  matched(prefix, name, matcher) {
    if (prefix !== '' && prefix !== this.options.prefix) { this.pending += prefix; prefix = ''; }
    this.flush();
    this.add(prefix, name, matcher, '');
  }
  group() {
    const prefix = this.takeText(), name = this.take('name'), matcher = this.takeMatcher(name), suffix = this.takeText();
    this.need('close');
    this.add(prefix, name, matcher, suffix);
  }
  flush() {
    if (this.pending === '') return;
    const value = this.encode(this.pending);
    this.pending = '';
    this.parts.push({ type: 'fixed', value, modifier: '' });
  }
  add(prefix, name, matcher, suffix) {
    const modifier = this.modifier();
    if (!name && !matcher) { this.addText(prefix, modifier); return; }
    this.flush();
    const value = this.valueOf(matcher), own = this.nameOf(name);
    this.parts.push({ type: { [this.segment]: 'segment', '.*': 'full' }[value] ?? 'regexp', value, modifier, name: own, prefix: this.encode(prefix), suffix: this.encode(suffix) });
  }
  modifier() { return this.take('other-modifier', 'asterisk')?.value ?? ''; }
  valueOf(matcher) { return matcher === undefined ? this.segment : { asterisk: '.*' }[matcher.type] ?? matcher.value; }
  nameOf(name) {
    const own = name ? name.value : String(this.numeric++);
    if (this.parts.some((part) => part.name === own)) throw fail();
    return own;
  }
  addText(text, modifier) {
    if (modifier === '') { this.pending += text; return; }
    this.flush();
    if (text !== '') this.parts.push({ type: 'fixed', value: this.encode(text), modifier });
  }
}

// ---- from parts to a regexp and back to a pattern ----
const isRepeated = ({ modifier }) => modifier === '*' || modifier === '+';
function regexpOf(part) {
  const { type, value, modifier, prefix, suffix } = part;
  if (type === 'fixed') return `(?:${escapeRegexp(value)})${modifier}`;
  if (prefix + suffix === '') return isRepeated(part) ? `((?:${value})${modifier})` : `(${value})${modifier}`;
  const before = escapeRegexp(prefix), after = escapeRegexp(suffix);
  if (!isRepeated(part)) return `(?:${before}(${value})${after})${modifier}`;
  return `(?:${before}((?:${value})(?:${after}${before}(?:${value}))*)${after})${modifier === '*' ? '?' : ''}`;
}
const isNumeric = (name) => /^\d/.test(name);
const startsName = (text) => text !== '' && NAME_PART.test(String.fromCodePoint(text.codePointAt(0)));
// whether a name would run into what follows it
function needsBraces(part, next, options) {
  if (part.suffix !== '' || !['', options.prefix].includes(part.prefix)) return true;
  return isPlainName(part) && next !== undefined && !next.prefix && !next.suffix && runsOn(next);
}
const isPlainName = ({ name, type, modifier }) => !isNumeric(name) && type === 'segment' && modifier === '';
function runsOn(next) {
  return next.type === 'fixed' ? startsName(next.value) : isNumeric(next.name);
}
const endsWithPrefix = (previous, prefix) => previous?.type === 'fixed' && prefix !== '' && previous.value.endsWith(prefix);
const standsAlone = (part, previous, braces) => !previous || previous.type === 'fixed' || previous.modifier !== '' || braces || part.prefix !== '';
function matcherText(part, previous, braces) {
  const numeric = isNumeric(part.name);
  if (part.type === 'regexp' || (part.type === 'segment' && numeric)) return `(${part.value})`;
  if (part.type === 'segment') return '';
  return numeric && standsAlone(part, previous, braces) ? '*' : '(.*)';
}
const inBraces = (text, braces, modifier) => (braces ? `{${text}}` : text) + modifier;
const nameText = ({ name }) => (isNumeric(name) ? '' : ':' + name);
// what follows a name, escaped where it would be read as a part of it
const suffixText = ({ type, name, suffix }) => (type === 'segment' && !isNumeric(name) && startsName(suffix) ? '\\' : '') + escapePattern(suffix);
function textOf(part, previous, next, options) {
  if (part.type === 'fixed') return inBraces(escapePattern(part.value), part.modifier !== '', part.modifier);
  const braces = needsBraces(part, next, options) || (part.prefix === '' && endsWithPrefix(previous, options.prefix));
  return inBraces(escapePattern(part.prefix) + nameText(part) + matcherText(part, previous, braces) + suffixText(part), braces, part.modifier);
}
class Component {
  constructor(input, options, encode) {
    const { parts } = new PatternParser(input, options, encode), flags = options.ignoreCase ? 'vi' : 'v';
    try { this.regexp = new RegExp(`^${parts.map(regexpOf).join('')}$`, flags); } catch { throw fail(); }
    this.names = parts.filter(({ type }) => type !== 'fixed').map(({ name }) => name);
    this.order = [...this.names.keys()].sort((one, other) => (this.names[one] < this.names[other] ? -1 : 1)); // as Node's result has them
    this.pattern = parts.map((part, at) => textOf(part, parts[at - 1], parts[at + 1], options)).join('');
    this.hasRegExpGroups = parts.some(({ type }) => type === 'regexp');
  }
  match(input) {
    const found = this.regexp.exec(input);
    return found && { groups: Object.fromEntries(this.order.map((at) => [this.names[at], found[at + 1]])), input };
  }
  isSpecial() { return Object.keys(SPECIAL).some((scheme) => this.regexp.test(scheme)); }
}

// ---- what the URL parser makes of a component ----
const parsed = (text, base) => { try { return new __nodeURL(text, base); } catch { return undefined; } };
// `name` of a URL after it was set
function setOn(url, name, value) { url[name] = value; return url[name]; }
const plainUrl = () => new __nodeURL('foo://host');
const encoders = {
  protocol(value) {
    const url = value === '' ? undefined : parsed(`${value}://dummy.test`);
    if (value !== '' && (!url || !/^[a-z][a-z\d+.-]*$/i.test(value))) throw fail();
    return url ? url.protocol.slice(0, -1) : '';
  },
  username: (value) => setOn(plainUrl(), 'username', value),
  password: (value) => setOn(plainUrl(), 'password', value),
  hostname(value) {
    if (value === '') return value;
    const url = /[#/:<>?@[\]^\\|]/.test(value) ? undefined : parsed(`https://${value}`);
    if (!url || url.pathname !== '/') throw fail();
    return url.hostname;
  },
  hostname6(value) {
    if (/[^\da-fA-F:[\]]/.test(value)) throw fail();
    return value.toLowerCase();
  },
  port(value, protocol) {
    if (value === '') return value;
    const [digits] = /^\d+/.exec(value) ?? [];
    if (digits === undefined || Number(digits) > 65535) throw fail();
    return SPECIAL[protocol] === String(Number(digits)) ? '' : String(Number(digits));
  },
  pathname(value) {
    if (value === '') return value;
    const rooted = value[0] === '/', path = setOn(plainUrl(), 'pathname', rooted ? value : `/-${value}`);
    if (!rooted && path.length < 2) throw fail(); // `..` took the marker away
    return rooted ? path : path.slice(2);
  },
  opaquePathname: (value) => (value === '' ? value : new __nodeURL(`data:${value}`).pathname),
  search: (value) => setOn(plainUrl(), 'search', '?' + value).slice(1),
  hash: (value) => setOn(plainUrl(), 'hash', '#' + value).slice(1),
};

// ---- an init, of patterns or of a URL's components ----
const withoutFirst = (mark) => (value) => (value[0] === mark ? value.slice(1) : value);
const trims = { protocol: (value) => value.replace(/:$/, ''), search: withoutFirst('?'), hash: withoutFirst('#') };
const isAbsolute = (path, pattern) => path[0] === '/' || (pattern && /^(\\|\{)\//.test(path));
// what a component comes from the base for: none of these is given
const inherits = { protocol: ['protocol'], username: ['protocol', 'hostname', 'port', 'username'], password: ['protocol', 'hostname', 'port', 'username', 'password'], hostname: ['protocol', 'hostname'],
  port: ['protocol', 'hostname', 'port'], pathname: ['protocol', 'hostname', 'port', 'pathname'], search: ['protocol', 'hostname', 'port', 'pathname', 'search'],
  hash: ['protocol', 'hostname', 'port', 'pathname', 'search', 'hash'] };
const partOfUrl = (url, name) => ({ protocol: (text) => text.slice(0, -1), search: (text) => text.slice(1), hash: (text) => text.slice(1) }[name] ?? String)(url[name]);
function fromBase(init, base, pattern) {
  const result = {}, escape = pattern ? escapePattern : String;
  for (const name of COMPONENTS) {
    if (pattern && (name === 'username' || name === 'password')) continue;
    if (inherits[name].every((other) => init[other] === undefined)) result[name] = escape(partOfUrl(base, name));
  }
  return result;
}
const isOpaque = ({ protocol, pathname }) => !isSpecial(protocol.slice(0, -1)) && pathname[0] !== '/';
function resolvePath(path, base, pattern) {
  if (!base || isOpaque(base) || isAbsolute(path, pattern)) return path;
  const folder = pattern ? escapePattern(base.pathname) : base.pathname;
  return folder.slice(0, folder.lastIndexOf('/') + 1) + path;
}
function encodeInit(name, value, protocol) {
  if (name === 'pathname' && protocol && !isSpecial(protocol)) return encoders.opaquePathname(value);
  return encoders[name](value, protocol);
}
function baseOf({ baseURL }) {
  const base = baseURL === undefined ? undefined : parsed(baseURL);
  if (baseURL !== undefined && !base) throw fail();
  return base;
}
function processInit(init, pattern) {
  const base = baseOf(init), result = base ? fromBase(init, base, pattern) : {};
  for (const name of COMPONENTS.filter((one) => init[one] !== undefined)) {
    const value = (trims[name] ?? String)(name === 'pathname' ? resolvePath(init[name], base, pattern) : init[name]);
    result[name] = pattern ? value : encodeInit(name, value, result.protocol);
  }
  return result;
}

// ---- a constructor string, e.g. `https://*.example.com/:id` ----
const END_STATES = ['init', 'authority', 'done'], STATES = ['protocol', 'authority', 'username', 'password', 'hostname', 'port', 'pathname', 'search', 'hash'];
class StringParser {
  constructor(input) {
    Object.assign(this, { input, tokens: new Tokenizer(input, true).tokens, result: {}, start: 0, at: 0, move: 1, depth: 0, brackets: 0, special: false, state: 'init' });
    while (this.at < this.tokens.length && this.state !== 'done') {
      this.move = 1;
      if (this.tokens[this.at].type === 'end') this.end();
      else if (!this.inGroup()) this[this.state]();
      this.at += this.move;
    }
    if (this.result.hostname !== undefined && this.result.port === undefined) this.result.port = '';
  }
  end() {
    if (this.state === 'init') { this.rewind('init'); if (!this.leave('hash', 'search')) this.change('pathname', 0); }
    else if (this.state === 'authority') this.rewind('hostname');
    else this.change('done', 0);
  }
  inGroup() {
    const { type } = this.tokens[this.at];
    if (type === 'open') { this.depth++; return true; }
    if (this.depth === 0) return false;
    if (type !== 'close') return true;
    this.depth--;
    return false;
  }
  isChar(char, at = this.at) {
    const token = this.tokens[at] ?? this.tokens.at(-1);
    return token.value === char && /char$/.test(token.type);
  }
  isSearch() {
    if (this.isChar('?')) return true;
    if (this.tokens[this.at].value !== '?') return false;
    return !['name', 'regexp', 'close', 'asterisk'].includes(this.tokens[this.at - 1]?.type);
  }
  rewind(state) { this.at = this.start; this.move = 0; this.state = state; }
  // to the first of `states` that starts here
  leave(...states) {
    const starts = { pathname: () => this.isChar('/'), search: () => this.isSearch(), hash: () => this.isChar('#') }, next = states.find((state) => starts[state]());
    if (next) this.change(next, next === 'pathname' ? 0 : 1);
    return next !== undefined;
  }
  change(next, skip) {
    if (!END_STATES.includes(this.state)) this.result[this.state] = this.input.slice(this.tokens[this.start].index, this.tokens[this.at].index);
    if (this.state !== 'init' && next !== 'done') this.fill(next);
    this.state = next; this.at += skip; this.start = this.at; this.move = 0;
  }
  // the components that were jumped over
  fill(next) {
    const from = STATES.indexOf(this.state), to = STATES.indexOf(next), jumped = (name) => { const at = STATES.indexOf(name); return from < at && at < to; };
    for (const name of ['hostname', 'pathname', 'search']) if (jumped(name)) this.result[name] ??= name === 'pathname' && this.special ? '/' : '';
  }
  init() { if (this.isChar(':')) this.rewind('protocol'); }
  protocol() {
    if (!this.isChar(':')) return;
    this.special = new Component(this.input.slice(this.tokens[this.start].index, this.tokens[this.at].index), PLAIN, encoders.protocol).isSpecial();
    if (this.isChar('/', this.at + 1) && this.isChar('/', this.at + 2)) this.change('authority', 3);
    else this.change(this.special ? 'authority' : 'pathname', 1);
  }
  authority() {
    if (this.isChar('@')) this.rewind('username');
    else if (this.isChar('/') || this.isSearch() || this.isChar('#')) this.rewind('hostname');
  }
  username() {
    if (this.isChar(':')) this.change('password', 1);
    else if (this.isChar('@')) this.change('hostname', 1);
  }
  password() { if (this.isChar('@')) this.change('hostname', 1); }
  hostname() {
    if (this.isChar('[')) this.brackets++;
    else if (this.isChar(']')) this.brackets--;
    else if (this.isChar(':') && this.brackets === 0) this.change('port', 1);
    else this.port();
  }
  port() { this.leave('pathname', 'search', 'hash'); }
  pathname() { this.leave('search', 'hash'); }
  search() { this.leave('hash'); }
  hash() {}
}

// ---- the class ----
const PLAIN = { delimiter: '', prefix: '' }, HOST = { delimiter: '.', prefix: '' }, PATH = { delimiter: '/', prefix: '/' };
const isAddress = (host) => /^(\[|\{\[|\\\[)/.test(host) && host.length > 1;
const ownPort = ({ protocol, port }) => (isSpecial(protocol) && port === SPECIAL[protocol] ? '' : port);
function compile(init, ignoreCase) {
  const text = processInit(init, true);
  for (const name of COMPONENTS) text[name] ??= '*';
  text.port = ownPort(text);
  const made = {}, make = (name, options = PLAIN, encode = encoders[name]) => { made[name] = new Component(text[name], options, encode); };
  for (const name of ['protocol', 'username', 'password']) make(name);
  make('hostname', HOST, isAddress(text.hostname) ? encoders.hostname6 : encoders.hostname);
  make('port', PLAIN, (value) => encoders.port(value));
  const path = made.protocol.isSpecial() ? [PATH, encoders.pathname] : [PLAIN, encoders.opaquePathname];
  make('pathname', { ...path[0], ignoreCase }, path[1]);
  for (const name of ['search', 'hash']) make(name, { ...PLAIN, ignoreCase });
  return made;
}
const isObject = (value) => value !== null && (typeof value === 'object' || typeof value === 'function');
const wrongType = (message) => __codecError(TypeError, 'ERR_INVALID_ARG_TYPE', message);
const execFailed = () => __codecError(TypeError, 'ERR_OPERATION_FAILED', 'Failed to exec URLPattern');
function toInit(input) {
  const init = {};
  for (const name of [...COMPONENTS, 'baseURL']) if (input[name] !== undefined) init[name] = `${input[name]}`;
  return init;
}
function patternInit(input, baseURL) {
  if (typeof input !== 'string') {
    if (baseURL !== undefined) throw fail();
    return input;
  }
  const init = new StringParser(input).result;
  if (baseURL !== undefined) init.baseURL = baseURL;
  else if (init.protocol === undefined) throw fail();
  return init;
}
// the components of what is matched, or undefined for what is no URL
function targetOf(input, baseURL) {
  if (typeof input !== 'string') {
    if (baseURL !== undefined) throw execFailed();
    const init = toInit(input);
    try { return processInit(init, false); } catch { return undefined; }
  }
  const url = parsed(input, baseURL);
  return url && Object.fromEntries(COMPONENTS.map((name) => [name, partOfUrl(url, name)]));
}
function checkInput(input, message) { if (typeof input !== 'string' && !isObject(input)) throw wrongType(message); }
function patternInput(input) {
  if (input === null) return {};
  checkInput(input, 'Input must be an object or a string');
  return isObject(input) ? toInit(input) : input;
}
// (input, baseURL, options), or without a base
function readArguments(input, second, third) {
  const [baseURL, options] = typeof second === 'string' ? [second, third] : [undefined, second ?? third];
  if (options !== undefined && !isObject(options)) throw wrongType('options must be an object');
  return { init: patternInput(input), baseURL, ignoreCase: Boolean(options?.ignoreCase) };
}
const RESULT_ORDER = ['hash', 'hostname', 'inputs', 'password', 'pathname', 'port', 'protocol', 'search', 'username'];
let componentsOf;
class Pattern {
  #components;
  constructor(input = {}, second = undefined, third = undefined) {
    const { init, baseURL, ignoreCase } = readArguments(input, second, third);
    this.#components = compile(patternInit(init, baseURL), ignoreCase);
  }
  static {
    componentsOf = (pattern) => {
      if (!isObject(pattern) || !(#components in pattern)) throw new TypeError('Illegal invocation');
      return pattern.#components;
    };
  }
  exec(...args) {
    const components = componentsOf(this), [input = {}, baseURL] = args;
    checkInput(input, 'URLPattern input needs to be a string or an object');
    if (baseURL !== undefined && typeof baseURL !== 'string') throw wrongType('baseURL must be a string');
    const target = targetOf(input, baseURL);
    if (!target) return null;
    const found = Object.fromEntries(COMPONENTS.map((name) => [name, components[name].match(target[name] ?? '')]));
    if (Object.values(found).includes(null)) return null;
    found.inputs = baseURL === undefined ? [input] : [input, baseURL];
    return Object.assign(Object.create(null), Object.fromEntries(RESULT_ORDER.map((name) => [name, found[name]])));
  }
  test(...args) { return this.exec(...args) !== null; }
}
// the class is native in Node, and says so
function URLPattern(...args) {
  if (!new.target) throw __codecError(TypeError, 'ERR_CONSTRUCT_CALL_REQUIRED', 'Cannot call constructor without `new`');
  return Reflect.construct(Pattern, args, new.target);
}
URLPattern.prototype = {};
for (const name of COMPONENTS) Object.defineProperty(URLPattern.prototype, name, { get() { return componentsOf(this)[name].pattern; }, enumerable: true });
Object.defineProperty(URLPattern.prototype, 'hasRegExpGroups', { get() { const components = componentsOf(this); return COMPONENTS.some((name) => components[name].hasRegExpGroups); }, enumerable: true });
for (const name of ['exec', 'test']) Object.defineProperty(URLPattern.prototype, name, { ...Object.getOwnPropertyDescriptor(Pattern.prototype, name), enumerable: true });
Object.defineProperty(URLPattern.prototype, 'constructor', __hiddenValue(URLPattern));
Object.defineProperty(URLPattern.prototype, Symbol.toStringTag, __hiddenTag('URLPattern'));
Object.defineProperty(URLPattern, 'prototype', { writable: false });
return { URLPattern };
})()
