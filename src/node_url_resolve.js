// ---- url.Url, url.resolve and url.resolveObject: Node 22's legacy algorithm (lib/url.js) ----
// url.parse keeps its own parser above; `resolve` needs Node's reading of hosts (a non-slashed
// scheme such as `foo:a` has a host), so it parses with `__resolveParse` here.
function Url() {
  this.protocol = null; this.slashes = null; this.auth = null; this.host = null; this.port = null; this.hostname = null;
  this.hash = null; this.search = null; this.query = null; this.pathname = null; this.path = null; this.href = null;
}
const __slashedProtocols = new Set(['http', 'https', 'ftp', 'gopher', 'file', 'ws', 'wss'].flatMap((name) => [name, name + ':']));
const __isHostlessProtocol = (protocol) => protocol === 'javascript:';
const __unsafeProtocols = new Set(['javascript', 'javascript:']);

// backslashes before the query or fragment read as slashes, and the ends are trimmed
function __resolveClean(input) {
  const text = input.replace(/^[\x00-\x20\xa0\ufeff]+|[\x00-\x20\xa0\ufeff]+$/g, '');
  const split = text.search(/[?#]/);
  const head = split < 0 ? text : text.slice(0, split);
  return head.replace(/\\/g, '/') + text.slice(head.length);
}
const __readsSlashes = (url, rest, expected) => rest.startsWith('//') && !__isHostlessProtocol(url.protocol) && Boolean(expected || /^\/\/[^@/]+@[^@/]+/.test(rest));
// the protocol, and whether `//` starts a host: what is left to read is returned
function __resolveScheme(url, rest, slashesDenoteHost) {
  const protocol = /^[a-z0-9.+-]+:/i.exec(rest)?.[0];
  if (protocol) { url.protocol = protocol.toLowerCase(); rest = rest.slice(protocol.length); }
  if (!__readsSlashes(url, rest, slashesDenoteHost || protocol)) return rest;
  url.slashes = true;
  return rest.slice(2);
}
const __hasHost = (url) => !__isHostlessProtocol(url.protocol) && Boolean(url.slashes || (url.protocol && !__slashedProtocols.has(url.protocol)));
// auth up to the last `@` before the path, then the host up to a character no host has
function __resolveAuthority(url, rest) {
  rest = rest.replace(/[\t\n\r]/g, '');
  const end = rest.search(/[#/?]/);
  const at = rest.slice(0, end < 0 ? rest.length : end).lastIndexOf('@');
  if (at >= 0) url.auth = decodeURIComponent(rest.slice(0, at));
  const after = rest.slice(at + 1);
  const stop = after.search(/[ "%';<>\\^`{|}#/?]/);
  url.host = stop < 0 ? after : after.slice(0, stop);
  return stop < 0 ? '' : after.slice(stop);
}
function __splitPort(url) {
  const port = /:[0-9]*$/.exec(url.host)?.[0];
  if (!port) return url.host;
  url.port = port.slice(1) || null;
  return url.host.slice(0, -port.length);
}
function __setHost(url, name, ipv6) {
  url.hostname = __legacyHostName(name.length > 255 ? '' : name.toLowerCase());
  url.host = (ipv6 ? '[' + url.hostname + ']' : url.hostname) + (url.port ? ':' + url.port : '');
}
function __resolveHostName(url, rest) {
  let name = __splitPort(url);
  const ipv6 = name.startsWith('[') && name.endsWith(']');
  // a character no host name has ends it: the rest belongs to the path
  const bad = ipv6 ? -1 : name.indexOf(':');
  if (bad >= 0) { rest = '/' + name.slice(bad) + rest; name = name.slice(0, bad); }
  __setHost(url, name, ipv6);
  return ipv6 && !rest.startsWith('/') ? '/' + rest : rest;
}
const __autoEscapes = { '\t': '%09', '\n': '%0A', '\r': '%0D', ' ': '%20', '"': '%22', "'": '%27', '<': '%3C', '>': '%3E', '\\': '%5C', '^': '%5E', '`': '%60', '{': '%7B', '|': '%7C', '}': '%7D' };
function __resolveEscape(url, rest) {
  if (__unsafeProtocols.has(url.protocol)) return rest;
  return rest.replace(/[\t\n\r "'<>\\^`{|}]/g, (character) => __autoEscapes[character]);
}
const __needsRootPath = (url) => __slashedProtocols.has(url.protocol) && Boolean(url.hostname) && !url.pathname;
function __resolvePaths(url, rest) {
  const [, pathname, search, hash] = /^([^?#]*)(\?[^#]*)?(#[\s\S]*)?$/.exec(__resolveEscape(url, rest));
  url.hash = hash || null;
  if (search) { url.search = search; url.query = search.slice(1); }
  url.pathname = pathname || null;
  if (__needsRootPath(url)) url.pathname = '/';
  __setPath(url);
}
function __resolveParse(input, slashesDenoteHost) {
  if (typeof input !== 'string') throw __argTypeError('url', 'of type string', input);
  const url = new Url();
  let rest = __resolveScheme(url, __resolveClean(input), slashesDenoteHost);
  if (__hasHost(url)) rest = __resolveHostName(url, __resolveAuthority(url, rest));
  __resolvePaths(url, rest);
  url.href = __resolveFormat(url);
  return url;
}

const __formatAuth = (auth) => (auth ? encodeURIComponent(auth).replace(/%3A/gi, ':') + '@' : '');
function __formatAuthority(url) {
  if (url.host) return __formatAuth(url.auth) + url.host;
  if (!url.hostname) return '';
  const name = url.hostname.includes(':') && !url.hostname.startsWith('[') ? '[' + url.hostname + ']' : url.hostname;
  return __formatAuth(url.auth) + name + (url.port ? ':' + url.port : '');
}
// only the slashed protocols get `//`, unless the URL had them
function __formatHost(url, protocol, pathname) {
  const host = __formatAuthority(url);
  if (!url.slashes && !__slashedProtocols.has(protocol)) return [host, pathname];
  if (url.slashes || host) return ['//' + host, __rooted(pathname)];
  return [protocol.startsWith('file') ? '//' : host, pathname];
}
const __rooted = (pathname) => (pathname && !pathname.startsWith('/') ? '/' + pathname : pathname);
const __prefixed = (text, mark) => (text && !text.startsWith(mark) ? mark + text : text || '');
function __resolveFormat(url) {
  const protocol = __prefixed(url.protocol, '').replace(/([^:])$/, '$1:');
  const path = (url.pathname || '').replace(/[?#]/g, (character) => (character === '#' ? '%23' : '%3F'));
  const [host, pathname] = __formatHost(url, protocol, path);
  return protocol + host + pathname + __prefixed(url.search, '?').replace(/#/g, '%23') + __prefixed(url.hash, '#');
}

// -- resolveObject: the steps of Node's, in its order --
const __formatted = (result) => { result.href = __resolveFormat(result); return result; };
const __setPath = (result) => { if (result.pathname !== null || result.search !== null) result.path = (result.pathname || '') + (result.search || ''); };
function __resolveSameProtocol(result, relative) {
  const rest = Object.fromEntries(Object.entries(relative).filter(([key]) => key !== 'protocol'));
  Object.assign(result, rest);
  if (__slashedProtocols.has(result.protocol) && result.hostname && !result.pathname) result.path = result.pathname = '/';
  return __formatted(result);
}
function __nameHost(url) {
  url.host ||= '';
  url.hostname ||= '';
}
// a slashed scheme other than the base's: the first path part is the host
function __hostFromPath(result, relative) {
  const parts = (relative.pathname || '').split('/');
  while (parts.length && !(relative.host = parts.shift()));
  __nameHost(relative);
  if (parts[0] !== '') parts.unshift('');
  if (parts.length < 2) parts.unshift('');
  result.pathname = parts.join('/');
}
const __lacksHost = (relative) => !relative.host && !/^file:?$/.test(relative.protocol) && !__isHostlessProtocol(relative.protocol);
function __takeAuthority(result, relative) {
  Object.assign(result, { search: relative.search, query: relative.query, auth: relative.auth, port: relative.port });
  result.host = relative.host || '';
  result.hostname = relative.hostname || relative.host;
}
function __resolveOtherProtocol(result, relative) {
  if (!__slashedProtocols.has(relative.protocol)) { Object.assign(result, relative); return __formatted(result); }
  result.protocol = relative.protocol;
  if (__lacksHost(relative)) __hostFromPath(result, relative);
  else result.pathname = relative.pathname;
  __takeAuthority(result, relative);
  if (result.pathname || result.search) __setPath(result);
  result.slashes ||= relative.slashes;
  return __formatted(result);
}
// `foo:`-like URLs keep their host as the first path part while the path is worked out
function __prependHost(path, host) {
  if (path[0] === '') path[0] = host;
  else path.unshift(host);
}
function __dropRelativeHost(result, relative, paths) {
  relative.hostname = null;
  relative.port = null;
  result.auth = null;
  if (relative.host) __prependHost(paths.relative, relative.host);
  relative.host = null;
}
function __hostIntoPath(result, relative, paths) {
  result.hostname = '';
  result.port = null;
  if (result.host) __prependHost(paths.source, result.host);
  result.host = '';
  if (relative.protocol) __dropRelativeHost(result, relative, paths);
  paths.mustEndAbs &&= paths.relative[0] === '' || paths.source[0] === '';
}
function __takeHost(result, relative) {
  if (relative.host || relative.host === '') {
    if (result.host !== relative.host) result.auth = null;
    result.host = relative.host;
    result.port = relative.port;
  }
  if (relative.hostname || relative.hostname === '') {
    if (result.hostname !== relative.hostname) result.auth = null;
    result.hostname = relative.hostname;
  }
}
function __authInHost(result) {
  if (!result.host || result.host.indexOf('@') <= 0) return;
  const parts = result.host.split('@');
  result.auth = parts.shift();
  result.host = result.hostname = parts.shift();
}
function __searchOnly(result, relative, paths) {
  if (paths.noLeadingSlashes) {
    result.hostname = result.host = paths.source.shift();
    __authInHost(result);
  }
  result.search = relative.search;
  result.query = relative.query;
  __setPath(result);
  return __formatted(result);
}
// drop `.`, apply `..`; returns how many `..` went above the start
function __removeDots(path) {
  let up = 0;
  for (let index = path.length - 1; index >= 0; index--) {
    const part = path[index];
    if (part === '.') path.splice(index, 1);
    else if (part === '..') { path.splice(index, 1); up++; }
    else if (up) { path.splice(index, 1); up--; }
  }
  return up;
}
function __trailingSlash(result, relative, path) {
  const last = path[path.length - 1];
  if (last === '') return true;
  return Boolean(result.host || relative.host || path.length > 1) && (last === '.' || last === '..');
}
function __rootPath(path) {
  if (path[0] !== '' && !path[0]?.startsWith('/')) path.unshift('');
}
function __normalizePath(result, relative, paths) {
  const path = paths.source;
  const trailing = __trailingSlash(result, relative, path);
  let up = __removeDots(path);
  if (!paths.mustEndAbs && !paths.removeAllDots) while (up--) path.unshift('..');
  if (paths.mustEndAbs) __rootPath(path);
  if (trailing && path.join('/').slice(-1) !== '/') path.push('');
}
const __mustRoot = (result, paths) => Boolean(paths.mustEndAbs || (result.host && paths.source.length));
const __isAbsolutePath = (path) => path[0] === '' || Boolean(path[0]?.startsWith('/'));
function __hostFromSource(result, paths, absolute) {
  result.hostname = result.host = absolute ? '' : paths.source.shift() ?? '';
  __authInHost(result);
}
function __joinPath(result, relative, paths) {
  const path = paths.source;
  const absolute = __isAbsolutePath(path);
  if (paths.noLeadingSlashes) __hostFromSource(result, paths, absolute);
  if (!absolute && __mustRoot(result, paths)) path.unshift('');
  result.pathname = path.length ? path.join('/') : null;
  if (!path.length) result.path = null;
}
const __startsAbsolute = (url) => Boolean(url.pathname && url.pathname.charAt(0) === '/');
const __segments = (pathname) => (pathname && pathname.split('/')) || [];
const __isNonSlashed = (protocol) => Boolean(protocol && !__slashedProtocols.has(protocol));
function __resolvePlan(result, relative) {
  const isRelAbs = Boolean(relative.host) || __startsAbsolute(relative);
  const mustEndAbs = Boolean(isRelAbs || __startsAbsolute(result) || (result.host && relative.pathname));
  return {
    source: __segments(result.pathname), relative: __segments(relative.pathname), isRelAbs, mustEndAbs,
    removeAllDots: mustEndAbs, noLeadingSlashes: __isNonSlashed(result.protocol),
  };
}
// the path to work on; false when only the query changes
function __choosePath(result, relative, paths) {
  if (paths.isRelAbs) {
    __takeHost(result, relative);
    paths.source = paths.relative;
  } else if (paths.relative.length) {
    paths.source.pop();
    paths.source = paths.source.concat(paths.relative);
  } else if (relative.search !== null && relative.search !== undefined) {
    return false;
  } else {
    return true;
  }
  result.search = relative.search;
  result.query = relative.query;
  return true;
}
function __resolveRelative(result, relative) {
  const paths = __resolvePlan(result, relative);
  if (paths.noLeadingSlashes) __hostIntoPath(result, relative, paths);
  if (!__choosePath(result, relative, paths)) return __searchOnly(result, relative, paths);
  if (!paths.source.length) {
    result.pathname = null;
    result.path = result.search ? '/' + result.search : null;
    return __formatted(result);
  }
  __normalizePath(result, relative, paths);
  __joinPath(result, relative, paths);
  __setPath(result);
  result.auth = relative.auth || result.auth;
  result.slashes ||= relative.slashes;
  return __formatted(result);
}
function __resolveObject(base, input) {
  const relative = typeof input === 'string' ? __resolveParse(input, true) : input;
  const result = Object.assign(new Url(), base);
  result.hash = relative.hash;
  if (relative.href === '') return __formatted(result);
  if (relative.slashes && !relative.protocol) return __resolveSameProtocol(result, relative);
  if (relative.protocol && relative.protocol !== result.protocol) return __resolveOtherProtocol(result, relative);
  return __resolveRelative(result, relative);
}
function __urlResolveObject(source, relative) {
  if (!source) return relative;
  return __resolveObject(__resolveParse(source, true), relative);
}
const __urlResolve = (source, relative) => __resolveFormat(__resolveObject(__resolveParse(source, true), relative));
Url.prototype.resolve = function (relative) { return __resolveFormat(__resolveObject(this, relative)); };
Url.prototype.resolveObject = function (relative) { return __resolveObject(this, relative); };
Url.prototype.format = function () { return __legacyUrlFormat(this); };
